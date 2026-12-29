#!/usr/bin/env python3
"""Persistent NDJSON Playwright Chromium (WebGL2 SwiftShader) RPC daemon for AC Track Studio E2E."""

import base64
import importlib.metadata
import io
import json
import math
import os
import shutil
import signal
import sys
import tempfile
import traceback
from pathlib import Path

os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", "/opt/ms-playwright")

from PIL import Image, __version__ as PIL_VERSION
from playwright.sync_api import sync_playwright

CHROMIUM_ARGS = [
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--disable-gpu-sandbox",
]

PLAYWRIGHT_VERSION = importlib.metadata.version("playwright")


def write_response(payload):
    sys.stdout.write(json.dumps(payload, separators=(",", ":"), ensure_ascii=True) + "\n")
    sys.stdout.flush()


def close_session_safe(session):
    if session is None:
        return
    try:
        ctx = session.get("context")
        if ctx is not None:
            ctx.close()
    except Exception:
        pass
    if session.get("ownsDownloadsDir"):
        dl_dir = session.get("downloadsDir")
        if dl_dir and os.path.isdir(dl_dir):
            try:
                shutil.rmtree(dl_dir, ignore_errors=True)
            except Exception:
                pass


def handle_inspect_canvas(page, params):
    selector = params["selector"]
    timeout_ms = int(params.get("timeoutMs", 10000))
    png_bytes = page.locator(selector).first.screenshot(timeout=timeout_ms, type="png")
    im = Image.open(io.BytesIO(png_bytes)).convert("RGBA")
    w, h = im.size
    raw = im.tobytes()

    if w <= 0 or h <= 0 or len(raw) == 0:
        return {
            "width": w,
            "height": h,
            "centerRgba": [0, 0, 0, 0],
            "cornerRgba": [0, 0, 0, 0],
            "uniqueColors": 0,
            "nonBackgroundRatio": 0.0,
            "meanRgb": [0.0, 0.0, 0.0],
            "stddevRgb": [0.0, 0.0, 0.0],
            "isBlank": True,
            "pngBase64": base64.b64encode(png_bytes).decode("ascii"),
        }

    def rgba_at(x, y):
        idx = (y * w + x) * 4
        return [raw[idx], raw[idx + 1], raw[idx + 2], raw[idx + 3]]

    corner_x = min(2, w - 1)
    corner_y = min(2, h - 1)
    center_x = w // 2
    center_y = h // 2
    corner = rgba_at(corner_x, corner_y)
    center = rgba_at(center_x, center_y)
    br, bg, bb = corner[0], corner[1], corner[2]

    total_pixels = w * h
    step = 1 if total_pixels <= 100_000 else max(1, int(math.sqrt(total_pixels / 65_536)))

    unique = set()
    non_bg = 0
    count = 0
    sum_r = 0.0
    sum_g = 0.0
    sum_b = 0.0
    sum_r2 = 0.0
    sum_g2 = 0.0
    sum_b2 = 0.0

    for y in range(0, h, step):
        row_off = y * w * 4
        for x in range(0, w, step):
            idx = row_off + x * 4
            r = raw[idx]
            g = raw[idx + 1]
            b = raw[idx + 2]
            unique.add((r, g, b))
            if abs(r - br) + abs(g - bg) + abs(b - bb) > 8:
                non_bg += 1
            sum_r += r
            sum_g += g
            sum_b += b
            sum_r2 += r * r
            sum_g2 += g * g
            sum_b2 += b * b
            count += 1

    unique.add((corner[0], corner[1], corner[2]))
    unique.add((center[0], center[1], center[2]))

    mean_r = sum_r / count
    mean_g = sum_g / count
    mean_b = sum_b / count
    std_r = math.sqrt(max(0.0, (sum_r2 / count) - mean_r * mean_r))
    std_g = math.sqrt(max(0.0, (sum_g2 / count) - mean_g * mean_g))
    std_b = math.sqrt(max(0.0, (sum_b2 / count) - mean_b * mean_b))

    unique_count = len(unique)
    return {
        "width": w,
        "height": h,
        "centerRgba": center,
        "cornerRgba": corner,
        "uniqueColors": unique_count,
        "nonBackgroundRatio": non_bg / count,
        "meanRgb": [round(mean_r, 3), round(mean_g, 3), round(mean_b, 3)],
        "stddevRgb": [round(std_r, 3), round(std_g, 3), round(std_b, 3)],
        "isBlank": unique_count <= 1,
        "pngBase64": base64.b64encode(png_bytes).decode("ascii"),
    }


def handle_compare_canvas_pngs(params):
    bytes_a = base64.b64decode(params["pngBase64A"])
    bytes_b = base64.b64decode(params["pngBase64B"])
    im_a = Image.open(io.BytesIO(bytes_a)).convert("RGBA")
    im_b = Image.open(io.BytesIO(bytes_b)).convert("RGBA")
    if im_a.size != im_b.size:
        raise ValueError(f"Canvas PNG size mismatch: {im_a.size} vs {im_b.size}")
    w, h = im_a.size
    raw_a = im_a.tobytes()
    raw_b = im_b.tobytes()
    if raw_a == raw_b:
        return {"width": w, "height": h, "changedPixelRatio": 0.0, "meanAbsDiff": 0.0}
    total_pixels = w * h
    if total_pixels == 0:
        return {"width": 0, "height": 0, "changedPixelRatio": 0.0, "meanAbsDiff": 0.0}
    step = 1 if total_pixels <= 150_000 else max(1, int(math.sqrt(total_pixels / 100_000)))
    changed = 0
    abs_diff_sum = 0
    sampled = 0
    for y in range(0, h, step):
        row_off = y * w * 4
        for x in range(0, w, step):
            idx = row_off + x * 4
            dr = abs(raw_a[idx] - raw_b[idx])
            dg = abs(raw_a[idx + 1] - raw_b[idx + 1])
            db = abs(raw_a[idx + 2] - raw_b[idx + 2])
            da = abs(raw_a[idx + 3] - raw_b[idx + 3])
            if (dr + dg + db + da) > 8:
                changed += 1
            abs_diff_sum += dr + dg + db
            sampled += 1
    return {
        "width": w,
        "height": h,
        "changedPixelRatio": changed / sampled,
        "meanAbsDiff": abs_diff_sum / (sampled * 3.0),
    }


def dispatch_session_command(cmd, session, params):
    page = session["page"]
    context = session["context"]
    logs = session["logs"]

    if cmd == "goto":
        url = params["url"]
        wait_until = params.get("waitUntil", "networkidle")
        timeout_ms = int(params.get("timeoutMs", 20000))
        resp = page.goto(url, wait_until=wait_until, timeout=timeout_ms)
        return {"url": page.url, "status": resp.status if resp else None}

    if cmd == "reload":
        wait_until = params.get("waitUntil", "networkidle")
        timeout_ms = int(params.get("timeoutMs", 20000))
        resp = page.reload(wait_until=wait_until, timeout=timeout_ms)
        return {"url": page.url, "status": resp.status if resp else None}

    if cmd == "wait_for_selector":
        selector = params["selector"]
        state = params.get("state", "visible")
        timeout_ms = int(params.get("timeoutMs", 10000))
        page.locator(selector).first.wait_for(state=state, timeout=timeout_ms)
        return {"ok": True}

    if cmd == "wait_for_function":
        expr = params["expression"]
        timeout_ms = int(params.get("timeoutMs", 10000))
        if params.get("hasArg"):
            page.wait_for_function(expr, arg=params.get("arg"), timeout=timeout_ms)
        else:
            page.wait_for_function(expr, timeout=timeout_ms)
        return {"ok": True}

    if cmd == "wait_for_timeout":
        ms = int(params.get("ms", 0))
        page.wait_for_timeout(ms)
        return {"ok": True}

    if cmd == "click":
        selector = params["selector"]
        timeout_ms = int(params.get("timeoutMs", 10000))
        kwargs = {"timeout": timeout_ms}
        if "force" in params and params["force"] is not None:
            kwargs["force"] = bool(params["force"])
        if "button" in params and params["button"] is not None:
            kwargs["button"] = str(params["button"])
        if "clickCount" in params and params["clickCount"] is not None:
            kwargs["click_count"] = int(params["clickCount"])
        if "position" in params and params["position"] is not None:
            kwargs["position"] = params["position"]
        page.locator(selector).first.click(**kwargs)
        return {"ok": True}

    if cmd == "fill":
        selector = params["selector"]
        value = str(params.get("value", ""))
        timeout_ms = int(params.get("timeoutMs", 10000))
        force = bool(params.get("force", False))
        page.locator(selector).first.fill(value, timeout=timeout_ms, force=force)
        return {"ok": True}

    if cmd == "select_option":
        selector = params["selector"]
        value = str(params["value"])
        timeout_ms = int(params.get("timeoutMs", 10000))
        selected = page.locator(selector).first.select_option(value, timeout=timeout_ms)
        return {"selected": list(selected)}

    if cmd == "set_checked":
        selector = params["selector"]
        checked = bool(params["checked"])
        timeout_ms = int(params.get("timeoutMs", 10000))
        force = bool(params.get("force", False))
        page.locator(selector).first.set_checked(checked, timeout=timeout_ms, force=force)
        return {"checked": checked}

    if cmd == "press":
        selector = params["selector"]
        key = str(params["key"])
        timeout_ms = int(params.get("timeoutMs", 10000))
        page.locator(selector).first.press(key, timeout=timeout_ms)
        return {"ok": True}

    if cmd == "drag_on_element":
        selector = params["selector"]
        from_frac = params.get("fromFrac", [0.3, 0.5])
        to_frac = params.get("toFrac", [0.7, 0.5])
        steps = max(1, int(params.get("steps", 10)))
        button = str(params.get("button", "left"))
        timeout_ms = int(params.get("timeoutMs", 10000))
        loc = page.locator(selector).first
        loc.wait_for(state="visible", timeout=timeout_ms)
        box = loc.bounding_box(timeout=timeout_ms)
        if box is None or box["width"] <= 0 or box["height"] <= 0:
            raise RuntimeError(f"Element '{selector}' has no visible bounding box")
        x1 = box["x"] + box["width"] * float(from_frac[0])
        y1 = box["y"] + box["height"] * float(from_frac[1])
        x2 = box["x"] + box["width"] * float(to_frac[0])
        y2 = box["y"] + box["height"] * float(to_frac[1])
        page.mouse.move(x1, y1)
        page.mouse.down(button=button)
        page.mouse.move(x2, y2, steps=steps)
        page.mouse.up(button=button)
        return {"from": [x1, y1], "to": [x2, y2]}

    if cmd == "wheel_on_element":
        selector = params["selector"]
        delta_x = float(params.get("deltaX", 0))
        delta_y = float(params.get("deltaY", -240))
        frac = params.get("frac", [0.5, 0.5])
        timeout_ms = int(params.get("timeoutMs", 10000))
        loc = page.locator(selector).first
        loc.wait_for(state="visible", timeout=timeout_ms)
        box = loc.bounding_box(timeout=timeout_ms)
        if box is None or box["width"] <= 0 or box["height"] <= 0:
            raise RuntimeError(f"Element '{selector}' has no visible bounding box")
        cx = box["x"] + box["width"] * float(frac[0])
        cy = box["y"] + box["height"] * float(frac[1])
        page.mouse.move(cx, cy)
        page.mouse.wheel(delta_x, delta_y)
        return {"at": [cx, cy]}

    if cmd == "is_visible":
        selector = params["selector"]
        return {"visible": bool(page.locator(selector).first.is_visible())}

    if cmd == "get_text":
        selector = params["selector"]
        timeout_ms = int(params.get("timeoutMs", 10000))
        text = page.locator(selector).first.text_content(timeout=timeout_ms)
        return {"text": "" if text is None else text}

    if cmd == "get_value":
        selector = params["selector"]
        timeout_ms = int(params.get("timeoutMs", 10000))
        value = page.locator(selector).first.input_value(timeout=timeout_ms)
        return {"value": value}

    if cmd == "get_attribute":
        selector = params["selector"]
        attr_name = str(params["attrName"])
        timeout_ms = int(params.get("timeoutMs", 10000))
        value = page.locator(selector).first.get_attribute(attr_name, timeout=timeout_ms)
        return {"value": value}

    if cmd == "count":
        selector = params["selector"]
        return {"count": int(page.locator(selector).count())}

    if cmd == "evaluate":
        expr = params["expression"]
        if params.get("hasArg"):
            val = page.evaluate(expr, params.get("arg"))
        else:
            val = page.evaluate(expr)
        return {"value": val}

    if cmd == "add_init_script":
        script = str(params["script"])
        context.add_init_script(script)
        return {"ok": True}

    if cmd == "upload_bytes":
        selector = params["selector"]
        filename = str(params["filename"])
        mime_type = str(params.get("mimeType") or "application/octet-stream")
        raw = base64.b64decode(params["dataBase64"])
        timeout_ms = int(params.get("timeoutMs", 10000))
        page.locator(selector).first.set_input_files(
            {"name": filename, "mimeType": mime_type, "buffer": raw},
            timeout=timeout_ms,
        )
        return {"filename": filename, "size": len(raw)}

    if cmd == "upload_files":
        selector = params["selector"]
        file_paths = [str(p) for p in params["filePaths"]]
        timeout_ms = int(params.get("timeoutMs", 10000))
        page.locator(selector).first.set_input_files(file_paths, timeout=timeout_ms)
        return {"count": len(file_paths)}

    if cmd == "expect_download":
        selector = params["selector"]
        timeout_ms = int(params.get("timeoutMs", 20000))
        with page.expect_download(timeout=timeout_ms) as dl_info:
            page.locator(selector).first.click(timeout=timeout_ms)
        dl = dl_info.value
        suggested = dl.suggested_filename or "download.bin"
        safe_name = os.path.basename(suggested) or "download.bin"
        dl_dir = session["downloadsDir"]
        os.makedirs(dl_dir, exist_ok=True)
        dest_path = os.path.join(dl_dir, safe_name)
        if os.path.exists(dest_path):
            stem, ext = os.path.splitext(safe_name)
            idx = 1
            while os.path.exists(os.path.join(dl_dir, f"{stem}_{idx}{ext}")):
                idx += 1
            dest_path = os.path.join(dl_dir, f"{stem}_{idx}{ext}")
        dl.save_as(dest_path)
        with open(dest_path, "rb") as f:
            raw = f.read()
        return {
            "suggestedFilename": suggested,
            "filePath": dest_path,
            "size": len(raw),
            "dataBase64": base64.b64encode(raw).decode("ascii"),
        }

    if cmd == "inspect_canvas":
        return handle_inspect_canvas(page, params)

    if cmd == "probe_webgl2":
        info = page.evaluate(
            """() => {
              const c = document.createElement('canvas');
              const gl = c.getContext('webgl2');
              if (!gl) {
                return { supported: false, version: null, renderer: null, maxTextureSize: null };
              }
              const ext = gl.getExtension('WEBGL_debug_renderer_info');
              const renderer = ext
                ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
                : gl.getParameter(gl.RENDERER);
              const out = {
                supported: true,
                version: gl.getParameter(gl.VERSION),
                renderer,
                maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
              };
              const lose = gl.getExtension('WEBGL_lose_context');
              if (lose) lose.loseContext();
              return out;
            }"""
        )
        return info

    if cmd == "get_logs":
        snapshot = {
            "console": list(logs["console"]),
            "pageErrors": list(logs["pageErrors"]),
            "requestFailed": list(logs["requestFailed"]),
        }
        if params.get("clear"):
            logs["console"].clear()
            logs["pageErrors"].clear()
            logs["requestFailed"].clear()
        return snapshot

    if cmd == "screenshot":
        save_path = str(params["savePath"])
        full_page = bool(params.get("fullPage", False))
        timeout_ms = int(params.get("timeoutMs", 15000))
        Path(save_path).parent.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=save_path, full_page=full_page, timeout=timeout_ms)
        return {"path": save_path, "size": os.path.getsize(save_path)}

    raise ValueError(f"Unknown session command: {cmd}")


def main():
    def _handle_signal(signum, frame):
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)

    sessions = {}
    session_seq = 0
    browser = None

    with sync_playwright() as p:
        try:
            browser = p.chromium.launch(headless=True, args=CHROMIUM_ARGS)
            while True:
                raw_line = sys.stdin.readline()
                if raw_line == "":
                    break
                line = raw_line.strip()
                if not line:
                    continue

                req_id = None
                try:
                    req = json.loads(line)
                    req_id = req.get("id")
                    cmd = req.get("cmd")
                    session_id = req.get("sessionId")
                    params = req.get("params") or {}

                    if cmd == "ping":
                        write_response(
                            {
                                "id": req_id,
                                "ok": True,
                                "result": {
                                    "ok": True,
                                    "playwrightVersion": PLAYWRIGHT_VERSION,
                                    "pythonVersion": sys.version.split()[0],
                                    "pilVersion": PIL_VERSION,
                                },
                            }
                        )
                        continue

                    if cmd == "shutdown":
                        write_response({"id": req_id, "ok": True, "result": {"shutdown": True}})
                        break

                    if cmd == "compare_canvas_pngs":
                        result = handle_compare_canvas_pngs(params)
                        write_response({"id": req_id, "ok": True, "result": result})
                        continue

                    if cmd == "create_session":
                        session_seq += 1
                        sid = f"s{session_seq}"
                        vp = params.get("viewport") or {"width": 1440, "height": 900}
                        viewport = {
                            "width": int(vp.get("width", 1440)),
                            "height": int(vp.get("height", 900)),
                        }
                        dl_dir = params.get("downloadsDir")
                        owns_dl = False
                        if not dl_dir:
                            dl_dir = tempfile.mkdtemp(prefix="ac-e2e-dl-")
                            owns_dl = True
                        else:
                            os.makedirs(dl_dir, exist_ok=True)

                        context = browser.new_context(viewport=viewport, accept_downloads=True)
                        page = context.new_page()
                        logs = {"console": [], "pageErrors": [], "requestFailed": []}

                        page.on(
                            "console",
                            lambda msg, _logs=logs: _logs["console"].append(
                                {"type": msg.type, "text": msg.text}
                            ),
                        )
                        page.on(
                            "pageerror",
                            lambda err, _logs=logs: _logs["pageErrors"].append(
                                {
                                    "message": getattr(err, "message", str(err)),
                                    "stack": getattr(err, "stack", None) or "",
                                }
                            ),
                        )
                        page.on(
                            "requestfailed",
                            lambda r, _logs=logs: _logs["requestFailed"].append(
                                {"url": r.url, "failure": r.failure or "failed"}
                            ),
                        )

                        sessions[sid] = {
                            "id": sid,
                            "context": context,
                            "page": page,
                            "logs": logs,
                            "downloadsDir": dl_dir,
                            "ownsDownloadsDir": owns_dl,
                        }
                        write_response({"id": req_id, "ok": True, "result": {"sessionId": sid}})
                        continue

                    if cmd == "close_session":
                        sess = sessions.pop(session_id, None)
                        close_session_safe(sess)
                        write_response(
                            {"id": req_id, "ok": True, "result": {"closed": sess is not None}}
                        )
                        continue

                    if session_id not in sessions:
                        raise KeyError(f"Unknown or closed sessionId: {session_id}")

                    result = dispatch_session_command(cmd, sessions[session_id], params)
                    write_response({"id": req_id, "ok": True, "result": result})

                except SystemExit:
                    raise
                except Exception as exc:
                    write_response(
                        {
                            "id": req_id,
                            "ok": False,
                            "error": {
                                "type": type(exc).__name__,
                                "message": str(exc),
                                "traceback": traceback.format_exc(),
                            },
                        }
                    )
        finally:
            for sid in list(sessions.keys()):
                close_session_safe(sessions.pop(sid, None))
            if browser is not None:
                try:
                    browser.close()
                except Exception:
                    pass


if __name__ == "__main__":
    main()
