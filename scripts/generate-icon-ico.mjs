import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

const SRC_PNG = path.resolve('public', 'pwa-512x512.png');
const OUT_ICO = path.resolve('resources', 'icon.ico');
const SIZES = [16, 32, 48, 64, 128, 256];

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodeRgbaPng(buf) {
  const sig = buf.subarray(0, 8).toString('hex');
  if (sig !== '89504e470d0a1a0a') throw new Error('Source file is not a valid PNG');

  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatParts = [];

  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2) || interlace !== 0) {
    throw new Error(
      `Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace})`
    );
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const inflated = zlib.inflateSync(Buffer.concat(idatParts));
  const raw = Buffer.alloc(height * stride);

  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)];
    const srcOff = y * (stride + 1) + 1;
    const dstOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = inflated[srcOff + x];
      const a = x >= bpp ? raw[dstOff + x - bpp] : 0;
      const b = y > 0 ? raw[dstOff - stride + x] : 0;
      const c = y > 0 && x >= bpp ? raw[dstOff - stride + x - bpp] : 0;
      let out;
      if (filter === 0) out = val;
      else if (filter === 1) out = (val + a) & 0xff;
      else if (filter === 2) out = (val + b) & 0xff;
      else if (filter === 3) out = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) out = (val + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Unsupported PNG scanline filter: ${filter}`);
      raw[dstOff + x] = out;
    }
  }

  // Normalize to RGBA
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    if (bpp === 4) {
      rgba[i * 4] = raw[i * 4];
      rgba[i * 4 + 1] = raw[i * 4 + 1];
      rgba[i * 4 + 2] = raw[i * 4 + 2];
      rgba[i * 4 + 3] = raw[i * 4 + 3];
    } else {
      rgba[i * 4] = raw[i * 3];
      rgba[i * 4 + 1] = raw[i * 3 + 1];
      rgba[i * 4 + 2] = raw[i * 3 + 2];
      rgba[i * 4 + 3] = 255;
    }
  }
  return { width, height, rgba };
}

function resizeAreaAverage(src, dstSize) {
  const { width: sw, height: sh, rgba } = src;
  const out = Buffer.alloc(dstSize * dstSize * 4);
  const scaleX = sw / dstSize;
  const scaleY = sh / dstSize;

  for (let dy = 0; dy < dstSize; dy++) {
    const sy0 = Math.floor(dy * scaleY);
    const sy1 = Math.min(sh, Math.ceil((dy + 1) * scaleY));
    for (let dx = 0; dx < dstSize; dx++) {
      const sx0 = Math.floor(dx * scaleX);
      const sx1 = Math.min(sw, Math.ceil((dx + 1) * scaleX));
      let r = 0,
        g = 0,
        b = 0,
        a = 0,
        count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          const idx = (sy * sw + sx) * 4;
          r += rgba[idx];
          g += rgba[idx + 1];
          b += rgba[idx + 2];
          a += rgba[idx + 3];
          count += 1;
        }
      }
      const oidx = (dy * dstSize + dx) * 4;
      out[oidx] = Math.round(r / count);
      out[oidx + 1] = Math.round(g / count);
      out[oidx + 2] = Math.round(b / count);
      out[oidx + 3] = Math.round(a / count);
    }
  }
  return out;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: 1 = icon
  header.writeUInt16LE(images.length, 4);

  const dirEntries = [];
  let offset = 6 + images.length * 16;
  const payloads = [];

  for (const img of images) {
    const entry = Buffer.alloc(16);
    entry[0] = img.size >= 256 ? 0 : img.size;
    entry[1] = img.size >= 256 ? 0 : img.size;
    entry[2] = 0; // color palette count
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bit count
    entry.writeUInt32LE(img.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    payloads.push(img.png);
    offset += img.png.length;
  }
  return Buffer.concat([header, ...dirEntries, ...payloads]);
}

if (!fs.existsSync(SRC_PNG)) {
  console.error(`[generate-icon] 未找到源文件: ${SRC_PNG}`);
  process.exit(1);
}

const decoded = decodeRgbaPng(fs.readFileSync(SRC_PNG));
const images = SIZES.map((size) => {
  const resized = resizeAreaAverage(decoded, size);
  return { size, png: encodeRgbaPng(size, size, resized) };
});

fs.mkdirSync(path.dirname(OUT_ICO), { recursive: true });
const icoBuf = buildIco(images);
fs.writeFileSync(OUT_ICO, icoBuf);
console.log(
  `[generate-icon] 已从 public/pwa-512x512.png 生成多尺寸图标: ${OUT_ICO} (${SIZES.join('/')}, ${Math.round(icoBuf.length / 1024)} KB)`
);
