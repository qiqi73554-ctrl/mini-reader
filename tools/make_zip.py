# -*- coding: utf-8 -*-
"""把 site/ 打包成跨平台路径分隔符的 zip（index.html 位于压缩包根目录）。"""
import os
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
OUT = ROOT / "极简阅读器-PWA.zip"


def main() -> None:
    files = sorted(p for p in SITE.rglob("*") if p.is_file())
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in files:
            arcname = p.relative_to(SITE).as_posix()
            zf.write(p, arcname)
    with zipfile.ZipFile(OUT) as zf:
        for info in zf.infolist():
            print(f"{info.filename}  ({info.file_size} bytes)")
    print(f"\nwrote {OUT.name}  ({OUT.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
