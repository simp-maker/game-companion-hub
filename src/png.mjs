// Tiny PNG reader/writer (no dependencies) used to shrink Minecraft screenshots before sending them to a model.
// Handles what Minecraft writes: 8-bit RGB or RGBA, not interlaced.
import zlib from "node:zlib";

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** v0.60.0: true when the bytes are a whole PNG (signature at the start, the IEND chunk at the very end). Minecraft writes
 * a screenshot in a background thread - an empty or half-written file was read and reported as "not a PNG". */
export function pngComplete(buf) {
  if (!buf || buf.length < 45 || !buf.subarray(0, 8).equals(SIG)) return false;
  return buf.toString("latin1", buf.length - 8, buf.length - 4) === "IEND";
}

/** -> { width, height, data: Buffer of RGB bytes } */
export function decodePng(buf) {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(SIG)) throw new Error("PNG 파일이 아니에요.");
  let pos = 8, width = 0, height = 0, channels = 0;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString("latin1", pos + 4, pos + 8), body = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      const depth = body[8], color = body[9], interlace = body[12];
      if (depth !== 8 || (color !== 2 && color !== 6) || interlace !== 0) throw new Error("지원하지 않는 PNG 형식이에요.");
      channels = color === 6 ? 4 : 3;
    } else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  if (!width || !height || width * height > 40_000_000) throw new Error("PNG 크기를 읽지 못했어요.");
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(width * height * 3);
  let prev = Buffer.alloc(stride), cur = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const off = y * (stride + 1), filter = raw[off];
    for (let x = 0; x < stride; x++) {
      const v = raw[off + 1 + x], a = x >= channels ? cur[x - channels] : 0, b = prev[x], c = x >= channels ? prev[x - channels] : 0;
      let r;
      if (filter === 0) r = v; else if (filter === 1) r = v + a; else if (filter === 2) r = v + b; else if (filter === 3) r = v + ((a + b) >> 1);
      else { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      cur[x] = r & 0xff;
    }
    for (let x = 0, o = y * width * 3; x < width; x++, o += 3) { const i = x * channels; out[o] = cur[i]; out[o + 1] = cur[i + 1]; out[o + 2] = cur[i + 2]; }
    [prev, cur] = [cur, prev];
  }
  return { width, height, data: out };
}

export function encodePng({ width, height, data }) {
  const stride = width * 3, raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const chunk = (type, body) => { const b = Buffer.alloc(12 + body.length); b.writeUInt32BE(body.length, 0); b.write(type, 4, "latin1"); body.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + body.length)), 8 + body.length); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([SIG, chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]);
}

/** Box-average downscale so the longer side is at most maxSide. */
export function shrink(img, maxSide = 768) {
  const scale = Math.max(img.width, img.height) / maxSide;
  if (scale <= 1) return img;
  const w = Math.max(1, Math.round(img.width / scale)), h = Math.max(1, Math.round(img.height / scale));
  const out = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * img.height / h), y1 = Math.max(y0 + 1, Math.floor((y + 1) * img.height / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * img.width / w), x1 = Math.max(x0 + 1, Math.floor((x + 1) * img.width / w));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0, i = (yy * img.width + x0) * 3; xx < x1; xx++, i += 3) { r += img.data[i]; g += img.data[i + 1]; b += img.data[i + 2]; n++; }
      const o = (y * w + x) * 3; out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n;
    }
  }
  return { width: w, height: h, data: out };
}

/** v0.58.0: the middle part of a picture (frac of its width and height, around the centre = the crosshair). */
export function cropCenter(img, frac = 0.4) {
  const w = Math.max(1, Math.round(img.width * frac)), h = Math.max(1, Math.round(img.height * frac));
  const x0 = Math.floor((img.width - w) / 2), y0 = Math.floor((img.height - h) / 2);
  const out = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) img.data.copy(out, y * w * 3, ((y0 + y) * img.width + x0) * 3, ((y0 + y) * img.width + x0 + w) * 3);
  return { width: w, height: h, data: out };
}
export function shotForModel(buf, maxSide = 768) {
  const full = decodePng(buf);
  const small = encodePng(shrink(full, maxSide));
  const mid = cropCenter(full, 0.4);
  const zoom = encodePng(shrink(mid, Math.min(maxSide, 768)));
  const s = shrink(full, maxSide);
  return { dataUrl: "data:image/png;base64," + small.toString("base64"), zoom: "data:image/png;base64," + zoom.toString("base64"), width: s.width, height: s.height };
}
/** PNG file bytes -> { dataUrl, width, height, bytes } shrunk for a vision model. */
export function shrinkPngForModel(buf, maxSide = 768) {
  const small = shrink(decodePng(buf), maxSide);
  const png = encodePng(small);
  return { dataUrl: "data:image/png;base64," + png.toString("base64"), width: small.width, height: small.height, bytes: png.length };
}
