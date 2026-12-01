"""Make the square black backdrop around the circular logo transparent."""
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "resources" / "icon.png"
ICO = ROOT / "resources" / "icon.ico"


def main() -> None:
    img = Image.open(SRC).convert("RGBA")
    w, h = img.size
    px = img.load()
    cx, cy = (w - 1) / 2.0, (h - 1) / 2.0
    radius = min(w, h) / 2.0 - 0.5
    r2 = radius * radius

    cleared = 0
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            dx, dy = x - cx, y - cy
            outside = dx * dx + dy * dy > r2
            near_black = r <= 20 and g <= 20 and b <= 20
            if outside and near_black:
                px[x, y] = (0, 0, 0, 0)
                cleared += 1

    img.save(SRC, "PNG")
    print(f"saved {SRC} ({w}x{h}), cleared={cleared}")

    sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    img.resize((256, 256), Image.Resampling.LANCZOS).save(ICO, format="ICO", sizes=sizes)
    print(f"saved {ICO} ({ICO.stat().st_size} bytes)")

    check = Image.open(SRC).convert("RGBA")
    print("corner", check.getpixel((0, 0)), "center", check.getpixel((w // 2, h // 2)))


if __name__ == "__main__":
    main()
