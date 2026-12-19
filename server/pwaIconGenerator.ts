import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function pointToSegmentDist(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function pointInPolygon(px: number, py: number, poly: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function renderCollectorIconPng(size: number, maskable: boolean): Buffer {
  // Raw RGBA scanlines with filter byte 0 per row
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);

  // Normalized coordinate space [-1, 1]
  // For maskable icons, scale inner artwork by 0.74 so 100% of emblem stays well inside central 80% safe zone (13%+ padding on all sides)
  const artScale = maskable ? 0.74 : 0.88;

  const boltPoly: Array<[number, number]> = [
    [0.11, -0.55],
    [-0.33, 0.07],
    [-0.02, 0.07],
    [-0.11, 0.55],
    [0.33, -0.07],
    [0.02, -0.07],
  ];

  const cornerRadius = maskable ? 0 : size * 0.18;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * stride;
    raw[rowOffset] = 0; // PNG filter: None

    for (let x = 0; x < size; x++) {
      const pxOffset = rowOffset + 1 + x * 4;

      // Rounded rect alpha for non-maskable 'any' icons; full-bleed opaque for maskable
      let alpha = 255;
      if (!maskable && cornerRadius > 0) {
        const dx = Math.max(cornerRadius - x, 0, x - (size - 1 - cornerRadius));
        const dy = Math.max(cornerRadius - y, 0, y - (size - 1 - cornerRadius));
        const distCorner = Math.hypot(dx, dy);
        if (distCorner > cornerRadius + 0.6) {
          alpha = 0;
        } else if (distCorner > cornerRadius - 0.6) {
          alpha = Math.round(255 * (cornerRadius + 0.6 - distCorner) / 1.2);
        }
      }

      if (alpha === 0) {
        raw[pxOffset] = 0;
        raw[pxOffset + 1] = 0;
        raw[pxOffset + 2] = 0;
        raw[pxOffset + 3] = 0;
        continue;
      }

      // Base slate-900 background (#0f172a -> 15, 23, 42)
      let r = 15;
      let g = 23;
      let b = 42;

      const nx = ((x + 0.5) / size * 2 - 1) / artScale;
      const ny = ((y + 0.5) / size * 2 - 1) / artScale;
      const rad = Math.hypot(nx, ny);

      // Subtle outer radar ring (#1e293b -> 30, 41, 59)
      if (Math.abs(rad - 0.72) < 0.045) {
        r = 30;
        g = 41;
        b = 59;
      }

      // Electric blue inner radar arc (#2563eb -> 37, 99, 235)
      const angle = Math.atan2(ny, nx);
      if (Math.abs(rad - 0.50) < 0.038 && !(angle > -0.9 && angle < -0.2)) {
        r = 37;
        g = 99;
        b = 235;
      }

      // Emerald verification status node (#10b981 -> 16, 185, 129)
      const dotDist = Math.hypot(nx - 0.46, ny + 0.44);
      if (dotDist <= 0.105) {
        r = 16;
        g = 185;
        b = 129;
      }

      // Central collector lightning bolt (#38bdf8 -> 56, 189, 248)
      if (pointInPolygon(nx, ny, boltPoly)) {
        r = 56;
        g = 189;
        b = 248;
      } else {
        // Anti-aliased edge smoothing on bolt segments
        let minEdge = 999;
        for (let i = 0; i < boltPoly.length; i++) {
          const [x1, y1] = boltPoly[i];
          const [x2, y2] = boltPoly[(i + 1) % boltPoly.length];
          minEdge = Math.min(minEdge, pointToSegmentDist(nx, ny, x1, y1, x2, y2));
        }
        const aaWidth = 1.6 / size / artScale;
        if (minEdge < aaWidth) {
          const blend = 1 - minEdge / aaWidth;
          r = Math.round(r * (1 - blend) + 56 * blend);
          g = Math.round(g * (1 - blend) + 189 * blend);
          b = Math.round(b * (1 - blend) + 248 * blend);
        }
      }

      raw[pxOffset] = r;
      raw[pxOffset + 1] = g;
      raw[pxOffset + 2] = b;
      raw[pxOffset + 3] = alpha;
    }
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth 8
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function ensurePwaIcons(publicDir: string): void {
  try {
    if (!fs.existsSync(publicDir)) {
      fs.mkdirSync(publicDir, { recursive: true });
    }

    const specs: Array<{ filename: string; size: number; maskable: boolean }> = [
      { filename: 'pwa-192x192.png', size: 192, maskable: false },
      { filename: 'pwa-512x512.png', size: 512, maskable: false },
      { filename: 'pwa-maskable-512x512.png', size: 512, maskable: true },
      { filename: 'apple-touch-icon.png', size: 180, maskable: true },
    ];

    for (const spec of specs) {
      const target = path.join(publicDir, spec.filename);
      if (!fs.existsSync(target)) {
        const pngBuf = renderCollectorIconPng(spec.size, spec.maskable);
        fs.writeFileSync(target, pngBuf);
      }
    }
  } catch (err) {
    console.warn('[PWA Icons] Could not auto-generate PNG icons:', err);
  }
}
