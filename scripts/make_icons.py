"""Generate PWA / touch icons for 拾光集 from simple brand shapes."""

from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "web"


def make(size: int, name: str) -> None:
    scale = size * 4
    image = Image.new("RGBA", (scale, scale), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    radius = int(scale * 0.23)
    draw.rounded_rectangle((0, 0, scale - 1, scale - 1), radius=radius, fill=(20, 63, 57, 255))
    draw.ellipse((int(scale * 0.55), int(scale * -0.25), int(scale * 1.35), int(scale * 0.55)),
                 fill=(33, 89, 79, 255))
    draw.rounded_rectangle((0, 0, scale - 1, scale - 1), radius=radius,
                           outline=(20, 63, 57, 255), width=max(2, scale // 90))
    left, top, right, bottom = scale * 0.26, scale * 0.20, scale * 0.74, scale * 0.81
    points = [
        (left, top + scale * 0.07), (left + scale * 0.07, top),
        (right - scale * 0.07, top), (right, top + scale * 0.07),
        (right, bottom), (scale * 0.5, scale * 0.66), (left, bottom),
    ]
    draw.polygon(points, fill=(245, 241, 232, 255))
    draw.line([(left + scale * 0.115, top + scale * 0.13),
               (left + scale * 0.115, bottom - scale * 0.12)],
              fill=(222, 216, 202, 255), width=max(2, scale // 100))
    cx, cy, dot = scale * 0.5, scale * 0.43, scale * 0.085
    draw.ellipse((cx - dot, cy - dot, cx + dot, cy + dot), fill=(224, 138, 69, 255))
    image = image.resize((size, size), Image.Resampling.LANCZOS)
    image.save(OUT / name)


if __name__ == "__main__":
    make(512, "icon-512.png")
    make(192, "icon-192.png")
    Image.open(OUT / "icon-192.png").save(OUT / "apple-touch-icon.png")
    print("icons written to", OUT)
