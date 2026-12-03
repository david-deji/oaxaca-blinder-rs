#!/usr/bin/env python3
"""Check 1 of the pay-gap page: the built file holds no way to reach the network or to keep state.

Usage: check-inline.py dist/pay-gap.html
Prints every pattern with its hit count and the distinct contexts around the hits (the engine blob is
masked out first, it is one long base64 line). Exit 0 always: a hit is judged by reading the
contexts, and the report records the judgement.
"""
import re
import sys

PATTERNS = [
    ("http://", r"http://"),
    ("https://", r"https://"),
    ("src=", r"\bsrc\s*="),
    ("href=", r"\bhref\s*="),
    ("import(", r"\bimport\s*\("),
    ("fetch(", r"\bfetch\s*\("),
    ("XMLHttpRequest", r"XMLHttpRequest"),
    ("WebSocket", r"WebSocket"),
    ("localStorage", r"localStorage"),
    ("sessionStorage", r"sessionStorage"),
    ("indexedDB", r"indexedDB"),
    ("serviceWorker", r"serviceWorker"),
    ("document.cookie", r"document\.cookie"),
    ("new Worker", r"new\s+(Shared)?Worker\b"),
    ("sendBeacon", r"sendBeacon"),
    ("EventSource", r"EventSource"),
    ("<link", r"<link\b"),
    ("<img", r"<img\b"),
    ("@import / url(", r"@import|url\s*\("),
]


def main():
    text = open(sys.argv[1], encoding="utf-8").read()
    # mask the base64 engine block
    text = re.sub(r'(<script type="application/octet-stream" id="engine-gz">)[^<]*(</script>)', r"\1[engine]\2", text)
    print(f"file bytes (engine block masked): {len(text)}")
    for label, pat in PATTERNS:
        hits = [m for m in re.finditer(pat, text)]
        print(f"\n{label}: {len(hits)} hit(s)")
        seen = set()
        for m in hits:
            a = max(0, m.start() - 50)
            b = min(len(text), m.end() + 70)
            ctx = text[a:b].replace("\n", " ")
            key = re.sub(r"\s+", " ", ctx)
            if key in seen:
                continue
            seen.add(key)
            if len(seen) <= 12:
                print("   ...", key)
        if len(seen) > 12:
            print(f"   ({len(seen) - 12} more distinct contexts)")


if __name__ == "__main__":
    main()
