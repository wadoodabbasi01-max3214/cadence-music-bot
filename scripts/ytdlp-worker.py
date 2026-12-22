"""Persistent yt-dlp worker for Sada-e-Dil.

Imports yt-dlp once, then runs yt-dlp CLI jobs on behalf of the Node daemon
(scripts/ytdlp-daemon.mjs) without paying the Python startup cost each time.
Connects to the daemon over a loopback TCP socket and exchanges JSON lines.
"""
import io
import json
import os
import socket
import sys
import time
import traceback


def main():
    zip_path = os.path.abspath(sys.argv[1])
    host = sys.argv[2]
    port = int(sys.argv[3])
    worker_id = os.environ.get("YTDLP_WORKER_ID", str(os.getpid()))

    sys.path.insert(0, zip_path)
    real_stdout = sys.stdout
    try:
        import yt_dlp  # noqa: F401
        from yt_dlp import main as ytdlp_main
    except BaseException:
        real_stdout.write(json.dumps({"type": "worker-failed", "id": worker_id, "err": traceback.format_exc()}) + "\n")
        real_stdout.flush()
        return 1

    sock = socket.create_connection((host, port), timeout=30)
    sock.settimeout(None)

    def send(obj):
        sock.sendall((json.dumps(obj) + "\n").encode("utf-8"))

    send({"type": "worker", "id": worker_id})
    buffer = b""
    while True:
        chunk = sock.recv(65536)
        if not chunk:
            break
        buffer += chunk
        while b"\n" in buffer:
            raw, buffer = buffer.split(b"\n", 1)
            line = raw.decode("utf-8", "replace").strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if msg.get("type") != "job":
                continue

            started = time.time()
            out_buf = io.StringIO()
            err_buf = io.StringIO()
            old = (sys.argv, sys.stdout, sys.stderr)
            sys.argv = ["yt-dlp", *msg.get("args", [])]
            sys.stdout, sys.stderr = out_buf, err_buf
            code = 0
            try:
                ytdlp_main()
            except SystemExit as exc:
                value = exc.code
                code = value if isinstance(value, int) else (0 if value is None else 1)
            except BaseException:
                err_buf.write(traceback.format_exc())
                code = 1
            finally:
                sys.argv, sys.stdout, sys.stderr = old

            send(
                {
                    "type": "done",
                    "id": msg.get("id"),
                    "code": code,
                    "out": out_buf.getvalue(),
                    "err": err_buf.getvalue()[-8000:],
                    "ms": int((time.time() - started) * 1000),
                }
            )
    return 0


if __name__ == "__main__":
    sys.exit(main())
