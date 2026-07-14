// Generate Chrome extension icons from the 1228x1228 transparent-background gourd PNG.
//
// Pipeline:
//   1. Read source PNG (RGB, no alpha) -- 1228x1228
//   2. Decode RGBA pixels (add a=255 since ct=2 == RGB)
//   3. Knockout background pixels: RGB all >=200 (white/light-gray) -> alpha=0
//   4. Emit gourd-source.png at native resolution (preserves detail)
//   5. Downsample to 16/32/48/128 with alpha-weighted area averaging
//
// Run: node _build_icons.js
// Source PNG path is hard-coded; change SOURCE_PNG to re-run against a different logo.

const fs = require('fs');
const zlib = require('zlib');

const SOURCE_PNG = 'C:\\Users\\Watchin\\AppData\\Roaming\\Qoder\\SharedClientCache\\cache\\images\\task-ca4\\Gourd_v2-aaefb97d.png';
const OUT_DIR = 'd:\\应用开发\\浏览器插件\\Gourd\\assets\\icons\\';

const buf = fs.readFileSync(SOURCE_PNG);
let pos = 8, ihdr = null, idats = [];
while (pos < buf.length) {
  const len = buf.readUInt32BE(pos); pos += 4;
  const t = buf.slice(pos, pos + 4).toString('ascii'); pos += 4;
  const d = buf.slice(pos, pos + len); pos += len; pos += 4;
  if (t === 'IHDR') ihdr = { w: d.readUInt32BE(0), h: d.readUInt32BE(4), bd: d[8], ct: d[9] };
  else if (t === 'IDAT') idats.push(d);
  else if (t === 'IEND') break;
}

const W = ihdr.w, H = ihdr.h;
const BPP = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ihdr.ct];
const raw = zlib.inflateSync(Buffer.concat(idats));
const stride = W * BPP + 1;
let prev = new Uint8Array(W * BPP);
const pixels = new Uint8Array(W * H * 4);
for (let y = 0; y < H; y++) {
  const f = raw[y * stride];
  const row = raw.slice(y * stride + 1, y * stride + stride);
  const out = new Uint8Array(W * BPP);
  for (let x = 0; x < W * BPP; x++) {
    const left = x >= BPP ? out[x - BPP] : 0;
    const up = prev[x];
    const upLeft = x >= BPP ? prev[x - BPP] : 0;
    let v;
    if (f === 0) v = row[x];
    else if (f === 1) v = (row[x] + left) & 0xff;
    else if (f === 2) v = (row[x] + up) & 0xff;
    else if (f === 3) v = (row[x] + ((left + up) >> 1)) & 0xff;
    else if (f === 4) {
      const p = left + up - upLeft;
      const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
      v = (row[x] + (pa <= pb && pa <= pc ? left : (pb <= pc ? up : upLeft))) & 0xff;
    } else v = row[x];
    out[x] = v;
  }
  if (ihdr.ct === 2) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      pixels[p] = out[x * 3];
      pixels[p + 1] = out[x * 3 + 1];
      pixels[p + 2] = out[x * 3 + 2];
      pixels[p + 3] = 255;
    }
  } else if (ihdr.ct === 6) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      pixels[p] = out[x * 4];
      pixels[p + 1] = out[x * 4 + 1];
      pixels[p + 2] = out[x * 4 + 2];
      pixels[p + 3] = out[x * 4 + 3];
    }
  }
  prev = out;
}
console.log('Decoded', W + 'x' + H, 'ct=' + ihdr.ct);

// Knockout near-white background (RGB all >=200 -> alpha=0).
let knocked = 0, opaque = 0;
for (let i = 0; i < W * H; i++) {
  const p = i * 4;
  const r = pixels[p], g = pixels[p + 1], b = pixels[p + 2];
  if (r >= 200 && g >= 200 && b >= 200) {
    pixels[p + 3] = 0;
    pixels[p] = 0; pixels[p + 1] = 0; pixels[p + 2] = 0;
    knocked++;
  } else {
    opaque++;
  }
}
console.log('Knockout:', knocked, 'pixels. Opaque kept:', opaque);

// PNG writer (RGBA, 8-bit, no filter)
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function writePng(file, w, h, rgba) {
  const ih = Buffer.alloc(13);
  ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4);
  ih[8] = 8; ih[9] = 6; ih[10] = 0; ih[11] = 0; ih[12] = 0;
  const bpr = w * 4;
  const raw = Buffer.alloc((bpr + 1) * h);
  const rgbaBuf = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  for (let y = 0; y < h; y++) {
    raw[y * (bpr + 1)] = 0;
    rgbaBuf.copy(raw, y * (bpr + 1) + 1, y * bpr, (y + 1) * bpr);
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });
  const sig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  fs.writeFileSync(file, Buffer.concat([sig, chunk('IHDR', ih), chunk('IDAT', compressed), chunk('IEND', Buffer.alloc(0))]));
}

function alphaWeightedDownsample(src, srcW, srcH, dstW, dstH) {
  const dst = new Uint8Array(dstW * dstH * 4);
  for (let dy = 0; dy < dstH; dy++) {
    const y0 = Math.floor(dy * srcH / dstH);
    const y1 = Math.max(y0 + 1, Math.floor((dy + 1) * srcH / dstH));
    for (let dx = 0; dx < dstW; dx++) {
      const x0 = Math.floor(dx * srcW / dstW);
      const x1 = Math.max(x0 + 1, Math.floor((dx + 1) * srcW / dstW));
      let accR = 0, accG = 0, accB = 0, accA = 0, npix = 0;
      for (let sy = y0; sy < y1; sy++)
        for (let sx = x0; sx < x1; sx++) {
          const si = (sy * srcW + sx) * 4;
          const a = src[si + 3];
          accR += src[si] * a;
          accG += src[si + 1] * a;
          accB += src[si + 2] * a;
          accA += a;
          npix++;
        }
      const di = (dy * dstW + dx) * 4;
      if (accA === 0) {
        dst[di] = 0; dst[di + 1] = 0; dst[di + 2] = 0; dst[di + 3] = 0;
      } else {
        dst[di] = Math.round(accR / accA);
        dst[di + 1] = Math.round(accG / accA);
        dst[di + 2] = Math.round(accB / accA);
        // alpha: simple average of source alphas (0..255)
        dst[di + 3] = Math.round(accA / npix);
      }
    }
  }
  return dst;
}

// Generate all required Chrome extension icons.
writePng(OUT_DIR + 'gourd-source.png', 256, 256, alphaWeightedDownsample(pixels, W, H, 256, 256));
console.log('Saved gourd-source.png (256)');

for (const s of [16, 32, 48, 128]) {
  const dst = alphaWeightedDownsample(pixels, W, H, s, s);
  writePng(OUT_DIR + 'icon-' + s + '.png', s, s, dst);
  console.log('Saved icon-' + s + '.png');
}

// Reference design file at 1024.
writePng(OUT_DIR + 'gourd-design.png', 1024, 1024, alphaWeightedDownsample(pixels, W, H, 1024, 1024));
console.log('Saved gourd-design.png (1024)');
