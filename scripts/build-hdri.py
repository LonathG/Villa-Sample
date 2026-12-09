"""Downsamples Poly Haven .hdr skies to 1024x512 flat RGBE for image-based lighting and records
where the sun is (brightest region) so the engine can rotate each HDRI to match its sun light.
Usage: python3 scripts/build-hdri.py <in.hdr> <out.hdr>  -> prints JSON {azimuth_deg, elevation_deg}"""
import sys, json, numpy as np

def read_hdr(path):
    b = open(path, 'rb').read()
    i = 0
    while True:
        j = b.index(b'\n', i); line = b[i:j]; i = j + 1
        if line.startswith(b'-Y') or line.startswith(b'+Y'):
            p = line.split(); h, w = int(p[1]), int(p[3]); break
    img = np.zeros((h, w, 4), np.uint8)
    for y in range(h):
        if b[i] == 2 and b[i + 1] == 2:
            i += 4
            for c in range(4):
                x = 0
                while x < w:
                    n = b[i]; i += 1
                    if n > 128:
                        n -= 128; img[y, x:x + n, c] = b[i]; i += 1
                    else:
                        img[y, x:x + n, c] = np.frombuffer(b[i:i + n], np.uint8); i += n
                    x += n
        else:
            img[y] = np.frombuffer(b[i:i + w * 4], np.uint8).reshape(w, 4); i += w * 4
    e = img[..., 3].astype(np.float32)
    f = np.where(e > 0, np.ldexp(1.0, (e - 136).astype(np.int32)), 0)
    return img[..., :3].astype(np.float32) * f[..., None]

def write_hdr(path, rgb):
    h, w, _ = rgb.shape
    m = rgb.max(axis=2)
    mant, ex = np.frexp(m)
    scale = np.where(m > 1e-32, mant * 256.0 / np.maximum(m, 1e-32), 0)
    out = np.zeros((h, w, 4), np.uint8)
    out[..., :3] = np.clip(rgb * scale[..., None], 0, 255).astype(np.uint8)
    out[..., 3] = np.where(m > 1e-32, ex + 128, 0).astype(np.uint8)
    with open(path, 'wb') as f:
        f.write(b'#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y %d +X %d\n' % (h, w))
        f.write(out.tobytes())

src, dst = sys.argv[1], sys.argv[2]
img = read_hdr(src)
H, W = img.shape[:2]
k = W // 1024
small = img[:H // k * k, :W // k * k].reshape(H // k, k, W // k, k, 3).mean(axis=(1, 3))
write_hdr(dst, small.astype(np.float32))
lum = small @ np.array([0.2126, 0.7152, 0.0722])
y, x = np.unravel_index(np.argmax(lum), lum.shape)
h, w = lum.shape
u, v = (x + 0.5) / w, (y + 0.5) / h
print(json.dumps({"u": round(u, 4), "v": round(v, 4), "elevation_deg": round(90 - v * 180, 2), "peak": float(lum.max())}))
