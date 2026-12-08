"""Draws assets/icon.png: an envelope with a check mark, 512 x 512. Run: python3 scripts/make-icon.py (needs Pillow)."""
from pathlib import Path

from PIL import Image, ImageDraw

SIZE = 512
S = 4  # drawn at 4x, then scaled down for smooth edges
img = Image.new("RGBA", (SIZE * S, SIZE * S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle((0, 0, SIZE * S, SIZE * S), radius=112 * S, fill=(23, 37, 84, 255))
# Envelope
left, top, right, bottom = 84 * S, 140 * S, 428 * S, 380 * S
d.rounded_rectangle((left, top, right, bottom), radius=28 * S, fill=(241, 245, 249, 255))
d.line([(left + 18 * S, top + 22 * S), (256 * S, 280 * S), (right - 18 * S, top + 22 * S)], fill=(100, 116, 139, 255), width=18 * S, joint="curve")
# Check badge
cx, cy, r = 392 * S, 368 * S, 84 * S
d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(22, 163, 74, 255), outline=(23, 37, 84, 255), width=14 * S)
d.line([(cx - 40 * S, cy + 2 * S), (cx - 10 * S, cy + 32 * S), (cx + 42 * S, cy - 30 * S)], fill=(255, 255, 255, 255), width=22 * S, joint="curve")
out = Path(__file__).resolve().parent.parent / "assets" / "icon.png"
out.parent.mkdir(exist_ok=True)
img.resize((SIZE, SIZE), Image.LANCZOS).save(out, optimize=True)
print(out)
