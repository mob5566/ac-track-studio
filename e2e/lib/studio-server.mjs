import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { STUDIO_DIST_DIR } from './constants.mjs';

export class StudioBuildMissingError extends Error {
  constructor(distDir, indexHtmlPath) {
    super(
      `Studio build output missing: expected "${indexHtmlPath}" (distDir="${distDir}"). ` +
        `Run 'pnpm -r build' before executing UI E2E tests.`
    );
    this.name = 'StudioBuildMissingError';
    this.code = 'STUDIO_BUILD_MISSING';
    this.distDir = distDir;
    this.indexHtmlPath = indexHtmlPath;
  }
}

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.dds': 'application/octet-stream',
  '.kn5': 'application/octet-stream',
  '.glb': 'model/gltf-binary',
  '.ai': 'application/octet-stream',
  '.zip': 'application/zip',
  '.txt': 'text/plain; charset=utf-8',
  '.ini': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
});

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function sendText(res, statusCode, text, method = 'GET') {
  const buf = Buffer.from(text, 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': String(buf.byteLength),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (method === 'HEAD') {
    res.end();
  } else {
    res.end(buf);
  }
}

function bindListenAndClose(server, host, port) {
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  return new Promise((resolve, reject) => {
    const onStartupError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onStartupError);
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      const url = `http://${host}:${actualPort}`;
      let closePromise = null;
      const close = () => {
        if (closePromise) return closePromise;
        closePromise = new Promise((resClose) => {
          server.close(() => resClose());
          server.closeIdleConnections?.();
          server.closeAllConnections?.();
          for (const sock of sockets) {
            sock.destroy();
          }
          sockets.clear();
        });
        return closePromise;
      };
      resolve({ url, port: actualPort, close });
    };
    server.once('error', onStartupError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

/**
 * Starts a pure-Node static + SPA HTTP server for built apps/studio/dist.
 * Throws StudioBuildMissingError immediately if index.html does not exist.
 */
export async function startStudioServer(options = {}) {
  const distDir = path.resolve(options.distDir ?? STUDIO_DIST_DIR);
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 0;
  const indexHtmlPath = path.join(distDir, 'index.html');

  try {
    const st = await fs.stat(indexHtmlPath);
    if (!st.isFile()) {
      throw new StudioBuildMissingError(distDir, indexHtmlPath);
    }
  } catch (err) {
    if (err instanceof StudioBuildMissingError) throw err;
    throw new StudioBuildMissingError(distDir, indexHtmlPath);
  }

  const rootDir = distDir;
  const rootPrefix = rootDir.endsWith(path.sep) ? rootDir : rootDir + path.sep;

  const server = http.createServer((req, res) => {
    (async () => {
      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        sendText(res, 405, 'Method Not Allowed', method);
        return;
      }

      // Inspect raw req.url BEFORE WHATWG URL normalization so /../ is never silently collapsed.
      const rawUrl = req.url || '/';
      const rawPathname = rawUrl.split('?', 1)[0].split('#', 1)[0];

      if (rawPathname.includes('\0') || /%00/i.test(rawPathname)) {
        sendText(res, 400, 'Bad Request: null byte in path', method);
        return;
      }

      let decodedPath;
      try {
        decodedPath = decodeURIComponent(rawPathname);
      } catch {
        sendText(res, 400, 'Bad Request: malformed URL encoding', method);
        return;
      }

      if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
        sendText(res, 400, 'Bad Request: illegal path characters', method);
        return;
      }

      if (decodedPath.split('/').some((seg) => seg === '..')) {
        sendText(res, 403, 'Forbidden: path traversal blocked', method);
        return;
      }

      const relPath = decodedPath.replace(/^\/+/, '');
      const resolvedPath = path.resolve(rootDir, relPath);
      if (resolvedPath !== rootDir && !resolvedPath.startsWith(rootPrefix)) {
        sendText(res, 403, 'Forbidden: path outside root', method);
        return;
      }

      let targetFile = resolvedPath === rootDir ? indexHtmlPath : resolvedPath;
      let stat = null;
      try {
        stat = await fs.stat(targetFile);
        if (stat.isDirectory()) {
          targetFile = path.join(targetFile, 'index.html');
          stat = await fs.stat(targetFile);
        }
      } catch (err) {
        if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
          stat = null;
        } else {
          throw err;
        }
      }

      if (stat && stat.isFile()) {
        const body = await fs.readFile(targetFile);
        res.writeHead(200, {
          'Content-Type': getMimeType(targetFile),
          'Content-Length': String(body.byteLength),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        if (method === 'HEAD') {
          res.end();
        } else {
          res.end(body);
        }
        return;
      }

      // Missing resource: 404 for explicit file extensions, SPA fallback for extensionless routes.
      const hasExtension = path.extname(decodedPath) !== '';
      if (hasExtension) {
        sendText(res, 404, 'Not Found', method);
        return;
      }

      const indexBody = await fs.readFile(indexHtmlPath);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': String(indexBody.byteLength),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(indexBody);
      }
    })().catch((err) => {
      if (!res.headersSent) {
        sendText(res, 500, `Internal Server Error: ${err?.message || String(err)}`);
      } else {
        res.end();
      }
    });
  });

  return bindListenAndClose(server, host, port);
}

/**
 * Starts an ephemeral in-memory HTTP server serving a route map (used by --self-test Gate D).
 */
export async function startMemoryServer(routes, options = {}) {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 0;

  const routeMap = new Map();
  if (routes instanceof Map) {
    for (const [k, v] of routes.entries()) {
      routeMap.set(k, v);
    }
  } else if (routes && typeof routes === 'object') {
    for (const [k, v] of Object.entries(routes)) {
      routeMap.set(k, v);
    }
  }

  const server = http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      sendText(res, 405, 'Method Not Allowed', method);
      return;
    }

    const pathname = (req.url || '/').split('?', 1)[0].split('#', 1)[0];
    if (!routeMap.has(pathname)) {
      sendText(res, 404, 'Not Found', method);
      return;
    }

    const spec = routeMap.get(pathname);
    let status = 200;
    let contentType = 'text/html; charset=utf-8';
    let extraHeaders = {};
    let bodyBuf;

    if (typeof spec === 'string') {
      bodyBuf = Buffer.from(spec, 'utf8');
    } else {
      status = spec.status ?? 200;
      contentType = spec.contentType ?? 'text/html; charset=utf-8';
      extraHeaders = spec.headers ?? {};
      if (typeof spec.body === 'string') {
        bodyBuf = Buffer.from(spec.body, 'utf8');
      } else if (spec.body instanceof Uint8Array) {
        bodyBuf = Buffer.from(spec.body.buffer, spec.body.byteOffset, spec.body.byteLength);
      } else {
        bodyBuf = Buffer.alloc(0);
      }
    }

    res.writeHead(status, {
      'Content-Type': contentType,
      'Content-Length': String(bodyBuf.byteLength),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    });
    if (method === 'HEAD') {
      res.end();
    } else {
      res.end(bodyBuf);
    }
  });

  return bindListenAndClose(server, host, port);
}
