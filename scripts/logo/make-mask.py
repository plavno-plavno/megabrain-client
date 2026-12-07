# Маска логотипа-спирали для renderer/public/media/logo-mask.png: 4 витка, линия 32 px (в масштабе исходного логотипа 980×980).
# Запуск из каталога scripts/logo: python3 make-mask.py ../../renderer/public/media/logo-mask.png (нужен Pillow).
import sys, math
sys.path.insert(0, ".")
import spiral as gen
from PIL import Image, ImageDraw
RINGS, OUTER, W = 4, 283.2, 32.0
gen.RINGS = RINGS; gen.STEP = OUTER / RINGS; gen.W = W
gen.T0 = 92.0
gen.T_END = 360 * (RINGS - 2) + 530 + 250.0  # после последнего перехода внутреннее кольцо почти замыкается
OX, OY, S, SS = 180, 182, 620, 4
pts = gen.pts(2400)
L = []; R = []
for i, (t, x, y) in enumerate(pts):
    x0, y0 = pts[max(0, i - 1)][1:]; x1, y1 = pts[min(len(pts) - 1, i + 1)][1:]
    dx, dy = x1 - x0, y1 - y0; d = math.hypot(dx, dy) or 1
    nx, ny = -dy / d, dx / d; w = gen.width(t) / 2
    L.append(((x + nx * w - OX) * SS, (y + ny * w - OY) * SS)); R.append(((x - nx * w - OX) * SS, (y - ny * w - OY) * SS))
img = Image.new("L", (S * SS, S * SS), 0); dr = ImageDraw.Draw(img)
dr.polygon(L + R[::-1], fill=255)
t, x, y = pts[-1]; r = W / 2 * SS; cx, cy = (x - OX) * SS, (y - OY) * SS
dr.ellipse((cx - r, cy - r, cx + r, cy + r), fill=255)  # круглый внутренний конец
a = img.resize((S, S), Image.LANCZOS)
out = Image.new("RGBA", (S, S), (255, 255, 255, 0)); out.putalpha(a)
out.save(sys.argv[1], optimize=True)
prev = Image.new("RGB", (S, S), (255, 255, 255)); prev.paste((88, 89, 91), mask=a); prev.save("preview4.png")
