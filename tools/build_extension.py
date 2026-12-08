#!/usr/bin/env python3
"""Build a loadable zip of the Chrome extension.

Usage: python3 tools/build_extension.py
Output: dist/midgard-cheats-<version>.zip
"""
import json
import os
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT = ROOT / "extension"
DIST = ROOT / "dist"


def main() -> None:
    manifest = json.loads((EXT / "manifest.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    DIST.mkdir(exist_ok=True)
    out = DIST / f"midgard-cheats-{version}.zip"
    count = 0
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for path in sorted(EXT.rglob("*")):
            if path.is_dir() or path.name == ".DS_Store":
                continue
            z.write(path, path.relative_to(EXT))
            count += 1
    print(f"wrote {out} ({count} files, {out.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
