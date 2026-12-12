#!/usr/bin/env python3
"""
rig_bridge.py - lets an OpenWebRX+ page on THIS computer read and set a radio's
frequency and mode (companion to the rig_sync receiver plugin).

It talks to the radio through Hamlib's rigctld (started for you, or an existing
one) and offers a tiny HTTP API on 127.0.0.1 only, so other computers can't
reach it. Browsers may only use it from the OpenWebRX+ addresses you allow.

  GET /state                 -> {"ok":true,"freq":14074000,"mode":"USB"}
  GET /set?freq=14074000     -> set frequency (Hz)
  GET /set?mode=USB          -> set mode (Hamlib mode name)

Examples:
  # start rigctld for a Yaesu FTDX-3000 (Hamlib model 1037) on /dev/ttyUSB0
  rig_bridge.py --model 1037 --device /dev/ttyUSB0 --baud 38400 \\
      --allow-origin http://localhost:8073 --allow-origin http://192.168.1.10:8073

  # use a rigctld that is already running on port 4532
  rig_bridge.py --use-rigctld 127.0.0.1:4532 --allow-origin http://localhost:8073

Find your radio's model number with:  rigctl -l | grep -i <name>

Copyright (c) 2026 VE6DHE - License: MIT
"""
import argparse, atexit, json, socket, subprocess, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

MODES = {"USB", "LSB", "CW", "CWR", "AM", "FM", "FMN", "PKTUSB", "PKTLSB", "RTTY", "RTTYR"}

ap = argparse.ArgumentParser(description="HTTP bridge between OpenWebRX+ (rig_sync plugin) and Hamlib rigctld")
g = ap.add_mutually_exclusive_group(required=True)
g.add_argument("--model", help="Hamlib rig model number (starts rigctld), see: rigctl -l")
g.add_argument("--use-rigctld", metavar="HOST:PORT", help="use an already running rigctld instead")
ap.add_argument("--device", help="serial port of the radio's CAT interface (with --model)")
ap.add_argument("--baud", default="38400", help="CAT baud rate (with --model), default 38400")
ap.add_argument("--rigctld-port", type=int, default=4532, help="port for the rigctld we start, default 4532")
ap.add_argument("--http-port", type=int, default=8075, help="bridge HTTP port on 127.0.0.1, default 8075")
ap.add_argument("--allow-origin", action="append", default=[], metavar="URL",
                help="OpenWebRX+ page address allowed to use the bridge, e.g. http://localhost:8073 "
                     "(repeat for each address you open OpenWebRX+ with)")
ap.add_argument("--min-freq", type=int, default=30_000, help="lowest frequency the page may set (Hz)")
ap.add_argument("--max-freq", type=int, default=60_000_000, help="highest frequency the page may set (Hz)")
args = ap.parse_args()

if args.model and not args.device:
    ap.error("--model needs --device")
ALLOWED = {o.rstrip("/") for o in args.allow_origin}
if not ALLOWED:
    ALLOWED = {"http://localhost:8073", "http://127.0.0.1:8073"}

if args.use_rigctld:
    host, _, port = args.use_rigctld.rpartition(":")
    RIGCTLD = (host or "127.0.0.1", int(port))
    rigctld = None
else:
    RIGCTLD = ("127.0.0.1", args.rigctld_port)
    rigctld = subprocess.Popen(
        ["rigctld", "-m", args.model, "-r", args.device, "-s", args.baud,
         "-T", RIGCTLD[0], "-t", str(RIGCTLD[1])],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    atexit.register(rigctld.terminate)

lock = threading.Lock()
conn = None


def rig(cmd):
    """Send one rigctld command, return its response lines."""
    global conn
    with lock:
        for attempt in (1, 2):
            try:
                if conn is None:
                    conn = socket.create_connection(RIGCTLD, timeout=3)
                conn.sendall(("+" + cmd + "\n").encode())   # '+' = extended response, ends with RPRT
                buf = b""
                while b"RPRT" not in buf or not buf.endswith(b"\n"):
                    chunk = conn.recv(4096)
                    if not chunk:
                        raise ConnectionError("rigctld closed")
                    buf += chunk
                return buf.decode(errors="replace").splitlines()
            except Exception:
                try:
                    conn and conn.close()
                except Exception:
                    pass
                conn = None
                if attempt == 2:
                    raise
                time.sleep(0.5)


def value(lines, key):
    for l in lines:
        if l.startswith(key + ":"):
            return l.split(":", 1)[1].strip()
    return None


def ok(lines):
    return any(l.strip() == "RPRT 0" for l in lines)


class Handler(BaseHTTPRequestHandler):
    def _origin_ok(self):
        o = self.headers.get("Origin")
        # No Origin header = not a web page (e.g. curl on this computer): allowed.
        # A web page may only use the bridge if its exact address was allowed.
        return o is None or o.rstrip("/") in ALLOWED

    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        o = self.headers.get("Origin")
        if o and self._origin_ok():
            self.send_header("Access-Control-Allow-Origin", o)
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Vary", "Origin")
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._send(204 if self._origin_ok() else 403, {})

    def do_GET(self):
        if not self._origin_ok():
            return self._send(403, {"ok": False, "error": "origin not allowed"})
        u = urlparse(self.path)
        q = parse_qs(u.query)
        try:
            if u.path == "/state":
                f = value(rig("f"), "Frequency")
                m = value(rig("m"), "Mode")
                if f is None or m is None:
                    return self._send(503, {"ok": False, "error": "radio not responding"})
                return self._send(200, {"ok": True, "freq": int(float(f)), "mode": m})
            if u.path == "/set":
                res = {"ok": True}
                if "mode" in q:
                    mode = q["mode"][0].upper()
                    if mode not in MODES:
                        return self._send(400, {"ok": False, "error": "bad mode"})
                    res["ok"] &= ok(rig("M " + mode + " -1"))
                if "freq" in q:
                    f = int(float(q["freq"][0]))
                    if not (args.min_freq <= f <= args.max_freq):
                        return self._send(400, {"ok": False, "error": "freq out of range"})
                    res["ok"] &= ok(rig("F " + str(f)))
                return self._send(200, res)
            return self._send(404, {"ok": False, "error": "not found"})
        except Exception as e:
            return self._send(503, {"ok": False, "error": str(e)})

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    if rigctld:
        time.sleep(1.5)  # let rigctld open the port
        if rigctld.poll() is not None:
            sys.exit("rigctld failed to start (is the radio on, the port right, or the port in use?)")
    print("rig bridge on http://127.0.0.1:%d, rigctld %s:%d, allowed pages: %s"
          % (args.http_port, RIGCTLD[0], RIGCTLD[1], ", ".join(sorted(ALLOWED))), flush=True)
    try:
        ThreadingHTTPServer(("127.0.0.1", args.http_port), Handler).serve_forever()
    finally:
        if rigctld:
            rigctld.terminate()
