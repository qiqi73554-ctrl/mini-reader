# -*- coding: utf-8 -*-
"""生成「极简阅读器」的 PWA 图标（纸色底 + 宋体「读」字）。"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent / "site"
OUT = ROOT / "icons"
OUT.mkdir(exist_ok=True)

BG = "#EFE7D8"
INK = "#2E2A24"
FONT_CANDIDATES = [
    r"C:\Windows\Fonts\simsun.ttc",
    r"C:\Windows\Fonts\STSONG.TTF",
    r"C:\Windows\Fonts\msyh.ttc",
]


def pick_font(size: int) -> ImageFont.FreeTypeFont:
    for path in FONT_CANDIDATES:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    raise SystemExit("找不到可用字体")


def render(size: int, glyph_ratio: float) -> Image.Image:
    """超采样绘制，保证缩放后边缘平滑。"""
    ss = 4
    big = size * ss
    img = Image.new("RGB", (big, big), BG)
    draw = ImageDraw.Draw(img)
    font = pick_font(int(big * glyph_ratio))
    text = "读"

    # 用字形外框精确居中
    bbox = draw.textbbox((0, 0), text, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    x = (big - tw) / 2 - bbox[0]
    y = (big - th) / 2 - bbox[1]
    draw.text((x, y), text, font=font, fill=INK)
    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    targets = {
        "icon-512.png": (512, 0.60),
        "icon-192.png": (192, 0.60),
        "apple-touch-icon.png": (180, 0.60),
        "icon-maskable-512.png": (512, 0.46),  # 预留 maskable 安全区
    }
    for name, (size, ratio) in targets.items():
        render(size, ratio).save(OUT / name, "PNG", optimize=True)
        print("wrote", OUT / name, f"{size}x{size}")


if __name__ == "__main__":
    main()
