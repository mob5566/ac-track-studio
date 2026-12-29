import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DRIVER_PATH = fileURLToPath(new URL('./playwright_driver.py', import.meta.url));

const HTML_TAGS = new Set([
  'a', 'aside', 'body', 'button', 'canvas', 'div', 'footer', 'form',
  'h1', 'h2', 'h3', 'h4', 'header', 'html', 'img', 'input', 'label',
  'li', 'main', 'nav', 'p', 'section', 'select', 'span', 'svg',
  'table', 'textarea', 'ul',
]);

export class UiBridgeError extends Error {
  constructor(message, { remoteError = null, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'UiBridgeError';
    this.remoteError = remoteError;
  }
}

function testIdToSelector(testId) {
  const s = String(testId ?? '');
  if (!s) throw new UiBridgeError('testId must be a non-empty string');
  return `[data-testid=${JSON.stringify(s)}]`;
}

function resolveSelectorOrTestId(testIdOrSelector) {
  const s = String(testIdOrSelector ?? '').trim();
  if (!s) throw new UiBridgeError('selector or testId must be a non-empty string');
  if (/[#.\[\]>+~:*,\s=]/.test(s) || HTML_TAGS.has(s.toLowerCase())) {
    return s;
  }
  return testIdToSelector(s);
}

function bytesToBase64(input) {
  if (Buffer.isBuffer(input)) return input.toString('base64');
  if (ArrayBuffer.isView(input)) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength).toString('base64');
  }
  if (input instanceof ArrayBuffer) {
    return Buffer.from(input).toString('base64');
  }
  throw new TypeError('Expected Uint8Array, Buffer, or ArrayBuffer');
}

function base64ToU8(b64) {
  const buf = Buffer.from(b64, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function sleep(ms) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}

function resolveUrl(pathOrUrl, baseUrl) {
  const target = String(pathOrUrl ?? '/');
  if (/^(https?:|about:|data:)/i.test(target)) {
    return target;
  }
  if (!baseUrl) {
    throw new UiBridgeError(
      `Cannot resolve relative URL "${target}" without a session baseUrl`
    );
  }
  return new URL(target, baseUrl).href;
}

/**
 * Spawns one persistent Python 3.12 Playwright Chromium (WebGL2 SwiftShader) daemon
 * over NDJSON stdio and returns a UiBridge controller.
 */
export async function createUiBridge(options = {}) {
  const pythonBin = options.pythonBin || 'python3';
  const startupTimeoutMs = options.startupTimeoutMs ?? 30_000;

  const child = spawn(pythonBin, ['-B', '-u', DRIVER_PATH], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/ms-playwright',
      PYTHONUNBUFFERED: '1',
      PYTHONDONTWRITEBYTECODE: '1',
    },
  });

  let nextId = 1;
  const pending = new Map();
  const stderrLines = [];
  let stderrRemainder = '';
  let stdoutBuf = '';
  let closed = false;
  let exited = false;
  let exitInfo = null;
  let closePromise = null;

  const pushStderr = (chunk) => {
    stderrRemainder += chunk;
    let nl;
    while ((nl = stderrRemainder.indexOf('\n')) !== -1) {
      const line = stderrRemainder.slice(0, nl).replace(/\r$/, '');
      stderrRemainder = stderrRemainder.slice(nl + 1);
      if (line) {
        stderrLines.push(line);
        if (stderrLines.length > 100) stderrLines.shift();
      }
    }
  };

  const formatStderrTail = () => {
    const tail = stderrRemainder.trim()
      ? [...stderrLines, stderrRemainder.trim()]
      : stderrLines;
    return tail.length > 0 ? `\n--- driver stderr ---\n${tail.join('\n')}` : '';
  };

  const rejectAllPending = (reason) => {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(reason);
    }
  };

  child.stdin.on('error', () => {
    // Broken pipe during unexpected child exit is surfaced via pending RPC rejection.
  });

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', pushStderr);

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk;
    let nl;
    while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (!line) continue;

      let msg;
      try {
        msg = JSON.parse(line);
      } catch (err) {
        rejectAllPending(
          new UiBridgeError(
            `Malformed NDJSON from playwright_driver.py: ${err.message} (line=${line.slice(0, 200)})${formatStderrTail()}`
          )
        );
        continue;
      }

      const entry = pending.get(msg.id);
      if (!entry) continue;
      clearTimeout(entry.timer);
      pending.delete(msg.id);

      if (msg.ok === true) {
        entry.resolve(msg.result);
      } else {
        const errType = msg.error?.type || 'RemoteError';
        const errMsg = msg.error?.message || 'Unknown Playwright driver error';
        const tb = msg.error?.traceback ? `\n${msg.error.traceback}` : '';
        entry.reject(
          new UiBridgeError(`[${entry.cmd}] ${errType}: ${errMsg}${tb}`, {
            remoteError: msg.error || null,
          })
        );
      }
    }
  });

  const exitPromise = new Promise((resolveExit) => {
    child.once('error', (err) => {
      exited = true;
      exitInfo = { error: err };
      rejectAllPending(
        new UiBridgeError(
          `Failed to spawn playwright_driver.py: ${err.message}${formatStderrTail()}`,
          { cause: err }
        )
      );
      resolveExit(exitInfo);
    });

    child.once('exit', (code, signal) => {
      exited = true;
      exitInfo = { code, signal };
      if (pending.size > 0) {
        rejectAllPending(
          new UiBridgeError(
            `playwright_driver.py exited unexpectedly (code=${code}, signal=${signal})${formatStderrTail()}`
          )
        );
      }
      resolveExit(exitInfo);
    });
  });

  function rpc(cmd, params = {}, sessionId = null, rpcTimeoutMs = null) {
    if (closed || exited) {
      return Promise.reject(
        new UiBridgeError(
          `Cannot invoke "${cmd}": UiBridge is already ${exited ? 'exited' : 'closed'}`
        )
      );
    }

    const id = nextId++;
    const deadline = rpcTimeoutMs ?? ((params?.timeoutMs ?? 20_000) + 15_000);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(
          new UiBridgeError(
            `RPC timeout after ${deadline}ms waiting for "${cmd}"${formatStderrTail()}`
          )
        );
      }, deadline);
      timer.unref?.();

      pending.set(id, { resolve, reject, timer, cmd });

      const payload =
        sessionId != null
          ? { id, cmd, sessionId, params }
          : { id, cmd, params };

      try {
        child.stdin.write(JSON.stringify(payload) + '\n');
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(
          new UiBridgeError(`Failed writing "${cmd}" to driver stdin: ${err.message}`, {
            cause: err,
          })
        );
      }
    });
  }

  async function close() {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      if (!exited && !closed) {
        try {
          await rpc('shutdown', {}, null, 3000);
        } catch {
          // Proceed to stdin close / signal escalation below.
        }
      }
      closed = true;
      try {
        child.stdin.end();
      } catch {
        // Ignore already-closed stdin.
      }

      if (!exited) {
        await Promise.race([exitPromise, sleep(3000)]);
      }
      if (!exited) {
        try {
          child.kill('SIGTERM');
        } catch {
          // Process may have exited concurrently.
        }
        await Promise.race([exitPromise, sleep(1000)]);
      }
      if (!exited) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore.
        }
        await Promise.race([exitPromise, sleep(1000)]);
      }
    })();
    return closePromise;
  }

  async function compareCanvasPngs(pngBytesA, pngBytesB) {
    return rpc('compare_canvas_pngs', {
      pngBase64A: bytesToBase64(pngBytesA),
      pngBase64B: bytesToBase64(pngBytesB),
    });
  }

  async function newSession({
    baseUrl = null,
    downloadsDir = null,
    viewport = { width: 1440, height: 900 },
  } = {}) {
    const created = await rpc('create_session', {
      baseUrl,
      downloadsDir,
      viewport,
    });
    const sessionId = created.sessionId;
    let sessionClosed = false;

    const sessionRpc = (cmd, params = {}, rpcTimeoutMs = null) => {
      if (sessionClosed) {
        return Promise.reject(new UiBridgeError(`Session "${sessionId}" is already closed`));
      }
      return rpc(cmd, params, sessionId, rpcTimeoutMs);
    };

    const session = {
      sessionId,
      baseUrl,

      // Navigation & Waits
      async goto(pathOrUrl = '/', { waitUntil = 'networkidle', timeoutMs = 20_000 } = {}) {
        const url = resolveUrl(pathOrUrl, baseUrl);
        return sessionRpc('goto', { url, waitUntil, timeoutMs });
      },

      async reload({ waitUntil = 'networkidle', timeoutMs = 20_000 } = {}) {
        return sessionRpc('reload', { waitUntil, timeoutMs });
      },

      async waitForTestId(testId, { state = 'visible', timeoutMs = 10_000 } = {}) {
        return sessionRpc('wait_for_selector', {
          selector: testIdToSelector(testId),
          state,
          timeoutMs,
        });
      },

      async waitForSelector(selector, { state = 'visible', timeoutMs = 10_000 } = {}) {
        return sessionRpc('wait_for_selector', { selector, state, timeoutMs });
      },

      async waitForFunction(jsExpr, arg = undefined, { timeoutMs = 10_000 } = {}) {
        const expression = typeof jsExpr === 'function' ? jsExpr.toString() : String(jsExpr);
        const hasArg = arg !== undefined && arg !== null;
        return sessionRpc('wait_for_function', {
          expression,
          arg: hasArg ? arg : null,
          hasArg,
          timeoutMs,
        });
      },

      async waitForTimeout(ms) {
        const waitMs = Math.max(0, Number(ms) || 0);
        return sessionRpc('wait_for_timeout', { ms: waitMs }, waitMs + 10_000);
      },

      // Interactions
      async clickTestId(testId, opts = {}) {
        return sessionRpc('click', {
          selector: testIdToSelector(testId),
          ...opts,
        });
      },

      async click(selector, opts = {}) {
        return sessionRpc('click', { selector, ...opts });
      },

      async fillTestId(testId, value, opts = {}) {
        return sessionRpc('fill', {
          selector: testIdToSelector(testId),
          value: String(value),
          ...opts,
        });
      },

      async fill(selector, value, opts = {}) {
        return sessionRpc('fill', {
          selector,
          value: String(value),
          ...opts,
        });
      },

      async selectTestId(testId, value, opts = {}) {
        return sessionRpc('select_option', {
          selector: testIdToSelector(testId),
          value: String(value),
          ...opts,
        });
      },

      async setCheckedTestId(testId, checked, opts = {}) {
        return sessionRpc('set_checked', {
          selector: testIdToSelector(testId),
          checked: Boolean(checked),
          ...opts,
        });
      },

      async press(selector, key, opts = {}) {
        return sessionRpc('press', {
          selector: resolveSelectorOrTestId(selector),
          key: String(key),
          ...opts,
        });
      },

      async dragOnElement(
        selectorOrTestId,
        {
          fromFrac = [0.3, 0.5],
          toFrac = [0.7, 0.5],
          steps = 10,
          button = 'left',
          timeoutMs = 10_000,
        } = {}
      ) {
        return sessionRpc('drag_on_element', {
          selector: resolveSelectorOrTestId(selectorOrTestId),
          fromFrac,
          toFrac,
          steps,
          button,
          timeoutMs,
        });
      },

      async wheelOnElement(
        selectorOrTestId,
        { deltaX = 0, deltaY = -240, frac = [0.5, 0.5], timeoutMs = 10_000 } = {}
      ) {
        return sessionRpc('wheel_on_element', {
          selector: resolveSelectorOrTestId(selectorOrTestId),
          deltaX,
          deltaY,
          frac,
          timeoutMs,
        });
      },

      // Queries
      async isVisibleTestId(testId) {
        const res = await sessionRpc('is_visible', {
          selector: testIdToSelector(testId),
        });
        return Boolean(res.visible);
      },

      async getTextTestId(testId, opts = {}) {
        const res = await sessionRpc('get_text', {
          selector: testIdToSelector(testId),
          ...opts,
        });
        return res.text;
      },

      async getValueTestId(testId, opts = {}) {
        const res = await sessionRpc('get_value', {
          selector: testIdToSelector(testId),
          ...opts,
        });
        return res.value;
      },

      async getAttributeTestId(testId, attrName, opts = {}) {
        const res = await sessionRpc('get_attribute', {
          selector: testIdToSelector(testId),
          attrName: String(attrName),
          ...opts,
        });
        return res.value;
      },

      async count(selector) {
        const res = await sessionRpc('count', { selector });
        return res.count;
      },

      async evaluate(jsFnOrExpr, arg) {
        const expression =
          typeof jsFnOrExpr === 'function' ? jsFnOrExpr.toString() : String(jsFnOrExpr);
        const hasArg = arguments.length >= 2 && arg !== undefined;
        const res = await sessionRpc('evaluate', {
          expression,
          arg: hasArg ? arg : null,
          hasArg,
        });
        return res.value;
      },

      async addInitScript(jsSource) {
        const script =
          typeof jsSource === 'function' ? `(${jsSource.toString()})();` : String(jsSource);
        return sessionRpc('add_init_script', { script });
      },

      // File Upload & Download Capture
      async uploadBytesToTestId(
        testId,
        { filename, bytes, mimeType = 'application/octet-stream', timeoutMs = 10_000 }
      ) {
        return sessionRpc('upload_bytes', {
          selector: testIdToSelector(testId),
          filename: String(filename),
          mimeType,
          dataBase64: bytesToBase64(bytes),
          timeoutMs,
        });
      },

      async uploadFilesToTestId(testId, filePathsArray, opts = {}) {
        const filePaths = Array.isArray(filePathsArray) ? filePathsArray : [filePathsArray];
        return sessionRpc('upload_files', {
          selector: testIdToSelector(testId),
          filePaths: filePaths.map(String),
          ...opts,
        });
      },

      async expectDownloadByTestId(testId, { timeoutMs = 20_000 } = {}) {
        const res = await sessionRpc('expect_download', {
          selector: testIdToSelector(testId),
          timeoutMs,
        });
        return {
          suggestedFilename: res.suggestedFilename,
          filePath: res.filePath,
          size: res.size,
          bytes: base64ToU8(res.dataBase64),
        };
      },

      // WebGL2 & Canvas Pixel Verification
      async inspectCanvas(testIdOrSelector = 'viewport-canvas', { timeoutMs = 10_000 } = {}) {
        const res = await sessionRpc('inspect_canvas', {
          selector: resolveSelectorOrTestId(testIdOrSelector),
          timeoutMs,
        });
        const pngBytes = base64ToU8(res.pngBase64);
        return {
          width: res.width,
          height: res.height,
          centerRgba: res.centerRgba,
          cornerRgba: res.cornerRgba,
          uniqueColors: res.uniqueColors,
          nonBackgroundRatio: res.nonBackgroundRatio,
          meanRgb: res.meanRgb,
          stddevRgb: res.stddevRgb,
          isBlank: res.isBlank,
          pngBytes,
        };
      },

      compareCanvasPngs,

      async probeWebGL2() {
        return sessionRpc('probe_webgl2', {});
      },

      // Diagnostics & Cleanup
      async getLogs({ clear = false } = {}) {
        return sessionRpc('get_logs', { clear: Boolean(clear) });
      },

      async assertNoPageErrors({ allowConsolePatterns = [], ignoreConsoleErrors = false } = {}) {
        const logs = await this.getLogs({ clear: false });
        const pageErrors = logs.pageErrors || [];
        const consoleErrors = ignoreConsoleErrors
          ? []
          : (logs.console || []).filter((entry) => {
              if (entry.type !== 'error') return false;
              return !allowConsolePatterns.some((pat) =>
                pat instanceof RegExp ? pat.test(entry.text) : entry.text.includes(String(pat))
              );
            });

        if (pageErrors.length > 0 || consoleErrors.length > 0) {
          const details = [];
          if (pageErrors.length > 0) {
            details.push(
              `Uncaught pageErrors (${pageErrors.length}):\n` +
                pageErrors.map((e) => `  - ${e.message}${e.stack ? `\n    ${e.stack}` : ''}`).join('\n')
            );
          }
          if (consoleErrors.length > 0) {
            details.push(
              `Console errors (${consoleErrors.length}):\n` +
                consoleErrors.map((e) => `  - ${e.text}`).join('\n')
            );
          }
          assert.fail(`Browser reported unexpected runtime errors:\n${details.join('\n')}`);
        }
      },

      async screenshot(savePath, { fullPage = false, timeoutMs = 15_000 } = {}) {
        return sessionRpc('screenshot', {
          savePath: String(savePath),
          fullPage: Boolean(fullPage),
          timeoutMs,
        });
      },

      async close() {
        if (sessionClosed) return;
        sessionClosed = true;
        if (closed || exited) return;
        try {
          await rpc('close_session', {}, sessionId, 5000);
        } catch {
          // Safe in finally blocks even if bridge shut down concurrently.
        }
      },
    };

    return session;
  }

  const bridge = {
    get pid() {
      return child.pid;
    },
    ping() {
      return rpc('ping', {}, null, startupTimeoutMs);
    },
    newSession,
    compareCanvasPngs,
    close,
  };

  // Startup handshake ensures Chromium is launched and responsive before returning.
  try {
    await bridge.ping();
  } catch (err) {
    await close();
    throw err;
  }

  return bridge;
}
