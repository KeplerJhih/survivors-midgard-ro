#!/usr/bin/env python3
"""Minimal CDP WebSocket client for local verification.

Usage: python3 tools/cdp_eval.py '<js expression>'
Connects to the page at http://127.0.0.1:9229 whose URL contains midgardsurvivors.
"""
import base64
import json
import os
import socket
import struct
import sys
import urllib.parse
import urllib.request


def page_ws(port=9229):
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=3) as r:
        pages = json.load(r)
    for p in pages:
        if p.get("type") == "page" and "midgardsurvivors" in p.get("url", ""):
            return p["webSocketDebuggerUrl"]
    raise SystemExit("game page not found")


def ws_connect(url):
    u = urllib.parse.urlparse(url)
    sock = socket.create_connection((u.hostname, u.port), timeout=10)
    key = base64.b64encode(os.urandom(16)).decode()
    req = (
        f"GET {u.path} HTTP/1.1\r\n"
        f"Host: {u.hostname}:{u.port}\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        f"Sec-WebSocket-Key: {key}\r\n"
        "Sec-WebSocket-Version: 13\r\n"
        "Origin: http://127.0.0.1\r\n"
        "\r\n"
    )
    sock.sendall(req.encode())
    buf = b""
    while b"\r\n\r\n" not in buf:
        chunk = sock.recv(4096)
        if not chunk:
            raise SystemExit("handshake failed")
        buf += chunk
    return sock


def send_text(sock, text):
    data = text.encode()
    mask = os.urandom(4)
    header = bytearray([0x81])
    n = len(data)
    if n < 126:
        header.append(0x80 | n)
    elif n < 65536:
        header.append(0x80 | 126)
        header += struct.pack("!H", n)
    else:
        header.append(0x80 | 127)
        header += struct.pack("!Q", n)
    header += mask
    masked = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
    sock.sendall(bytes(header) + masked)


def recv_frame(sock):
    def read_exact(n):
        out = b""
        while len(out) < n:
            chunk = sock.recv(n - len(out))
            if not chunk:
                raise SystemExit("socket closed")
            out += chunk
        return out

    b1, b2 = read_exact(2)
    opcode = b1 & 0x0F
    length = b2 & 0x7F
    if length == 126:
        length = struct.unpack("!H", read_exact(2))[0]
    elif length == 127:
        length = struct.unpack("!Q", read_exact(8))[0]
    masked = b2 & 0x80
    mask = read_exact(4) if masked else None
    payload = read_exact(length)
    if mask:
        payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    return opcode, payload


def main():
    expr = sys.argv[1] if len(sys.argv) > 1 else "document.title"
    sock = ws_connect(page_ws())
    send_text(sock, json.dumps({
        "id": 1,
        "method": "Runtime.evaluate",
        "params": {"expression": expr, "returnByValue": True, "awaitPromise": True},
    }))
    while True:
        opcode, payload = recv_frame(sock)
        if opcode == 9:  # ping
            # pong
            data = payload
            mask = os.urandom(4)
            sock.sendall(bytes([0x8A, 0x80 | len(data)]) + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))
            continue
        if opcode == 8:
            raise SystemExit("closed")
        if opcode == 1:
            msg = json.loads(payload.decode())
            if msg.get("id") == 1:
                print(json.dumps(msg, ensure_ascii=False, indent=2))
                return


if __name__ == "__main__":
    main()
