#!/usr/bin/env python3
"""Assemble dist/pay-gap.html from the page sources, the SheetJS build and the engine WASM.

Usage: build.py --glue <wasm-bindgen no-modules .js> --wasm <_bg.wasm> --raw-sha <sha256 of the raw
cargo blob> --commit <engine commit> --out <file>

Everything the page needs goes inline: the engine is gzipped and base64-encoded into a data block
(the page gunzips it with DecompressionStream at load), the SheetJS reader and the wasm-bindgen glue
are inline scripts. Nothing is fetched. The script fails when an input would break that promise.
"""
import argparse
import base64
import gzip
import hashlib
import pathlib
import re
import sys

HERE = pathlib.Path(__file__).resolve().parent


def read(p):
    return pathlib.Path(p).read_text(encoding="utf-8")


def must_be_inlinable(name, text):
    """An inline script ends at "</script". "<!--" is harmless in a regex literal; it only starts the
    parser's double-escaped state when a "<script" follows it, so that pair is refused."""
    low = text.lower()
    if "</script" in low:
        sys.exit(f"build.py: {name} contains '</script'; it cannot be inlined as a script")
    if "<!--" in low and "<script" in low:
        sys.exit(f"build.py: {name} contains '<!--' and '<script'; it cannot be inlined as a script")


def neutralise_glue_fetch(glue):
    """The wasm-bindgen initialiser carries a branch that fetches the module when it is given a URL
    or a Request. The page always hands it a compiled module, so the branch never runs; it is
    replaced by a throw so the built file holds no fetch call at all. The build stops when the
    expected text is missing (a wasm-bindgen upgrade moved it), so this never fails silently."""
    pat = re.compile(r"(\w+)\s*=\s*fetch\(\s*\1\s*\)\s*;")
    new, n = pat.subn(lambda m: "throw new Error('network access is disabled');", glue)
    return new, n


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--glue", required=True)
    ap.add_argument("--wasm", required=True)
    ap.add_argument("--raw-sha", required=True)
    ap.add_argument("--commit", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()

    src = HERE / "src"
    page = read(src / "page.html")
    css = read(src / "page.css")
    i18n = read(src / "i18n.js")
    app = read(src / "app.js")
    xlsx = read(HERE / "vendor" / "xlsx.mini.min.js")
    glue = read(a.glue)

    glue, n = neutralise_glue_fetch(glue)
    print(f"glue: replaced {n} fetch call(s)")
    if n != 1:
        sys.exit("build.py: expected exactly one fetch call in the wasm-bindgen glue; its layout changed")

    for name, text in (("xlsx", xlsx), ("glue", glue), ("i18n", i18n), ("app", app)):
        must_be_inlinable(name, text)

    wasm = pathlib.Path(a.wasm).read_bytes()
    gz = gzip.compress(wasm, compresslevel=9, mtime=0)
    b64 = base64.b64encode(gz).decode("ascii")

    meta = (
        f"<!-- pay-gap.html | engine commit {a.commit} | raw wasm sha256 {a.raw_sha} | "
        f"wasm {len(wasm)} bytes, gzip {len(gz)} bytes -->"
    )
    out = page
    for marker, value in (
        ("/*@@CSS@@*/", css),
        ("/*@@WASM_GZ_B64@@*/", b64),
        ("/*@@XLSX@@*/", xlsx),
        ("/*@@GLUE@@*/", glue),
        ("/*@@I18N@@*/", i18n),
        ("/*@@APP@@*/", app),
    ):
        if out.count(marker) != 1:
            sys.exit(f"build.py: marker {marker} not found exactly once in page.html")
        out = out.replace(marker, value)
    out = out.replace("<!doctype html>", "<!doctype html>\n" + meta, 1)

    dest = pathlib.Path(a.out)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(out, encoding="utf-8")
    h = hashlib.sha256(out.encode("utf-8")).hexdigest()
    print(f"wrote {dest} ({len(out.encode('utf-8'))} bytes, sha256 {h})")


if __name__ == "__main__":
    main()
