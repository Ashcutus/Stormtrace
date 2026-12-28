import { inflateSync } from "node:zlib";

const CRC = Uint32Array.from({ length: 256 }, (_, value) => { for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1; return value; });
const checksum = (bytes) => { let crc = 0xffffffff; for (let i = 0; i < bytes.length; i += 1) crc = CRC[(crc ^ bytes[i]) & 255] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0; };

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** Pixels of a PNG as { width, height, data } in RGBA, for the providers that read pictures. Node has no decoder of its own. */
export function decodePng(input, { maxPixels = 8_000_000 } = {}) {
  const file = Buffer.from(input.buffer ?? input, input.byteOffset ?? 0, input.byteLength);
  if (file.length < 57 || !file.subarray(0, 8).equals(SIGNATURE)) throw new Error("not a PNG");
  let header = null, palette = null, clear = null, ended = false;
  const parts = [];
  for (let at = 8; at + 12 <= file.length;) {
    const length = file.readUInt32BE(at), kind = file.toString("latin1", at + 4, at + 8), body = file.subarray(at + 8, at + 8 + length);
    if (at + 12 + length > file.length) throw new Error("truncated PNG");
    // A damaged picture must not pass for lightning that was seen, or for a quiet sky.
    if (checksum(file.subarray(at + 4, at + 8 + length)) !== file.readUInt32BE(at + 8 + length) || (kind === "IHDR") !== (at === 8) || (kind === "IHDR" && (length !== 13 || body[10] || body[11]))) throw new Error("malformed PNG");
    if (kind === "IHDR") header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], colour: body[9], interlaced: body[12] };
    else if (kind === "PLTE") palette = body;
    else if (kind === "tRNS") clear = body;
    else if (kind === "IDAT") parts.push(body);
    else if (kind === "IEND") { ended = true; break; }
    at += 12 + length;
  }
  if (!ended) throw new Error("truncated PNG");
  const { width, height, depth, colour, interlaced } = header ?? {}, channels = CHANNELS[colour];
  if (!width || !height || width * height > maxPixels || !channels || interlaced || !(depth === 8 || ((colour === 3 || colour === 0) && [1, 2, 4].includes(depth))) || (colour === 3 && !palette)) throw new Error("unsupported PNG");
  const stride = Math.ceil(width * channels * depth / 8), step = Math.max(1, channels * depth / 8);
  const raw = inflateSync(Buffer.concat(parts), { maxOutputLength: (stride + 1) * height });
  if (raw.length !== (stride + 1) * height) throw new Error("truncated PNG");
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0, row = 1, out = 0; y < height; y += 1, row += stride + 1) {
    const filter = raw[row - 1], above = row - stride - 1;
    if (filter > 4) throw new Error("unsupported PNG");
    if (filter) for (let x = 0; x < stride; x += 1) {
      const left = x >= step ? raw[row + x - step] : 0, up = y ? raw[above + x] : 0;
      if (filter === 1) raw[row + x] += left;
      else if (filter === 2) raw[row + x] += up;
      else if (filter === 3) raw[row + x] += (left + up) >> 1;
      else {
        const corner = x >= step && y ? raw[above + x - step] : 0, guess = left + up - corner;
        const a = Math.abs(guess - left), b = Math.abs(guess - up), c = Math.abs(guess - corner);
        raw[row + x] += a <= b && a <= c ? left : b <= c ? up : corner;
      }
    }
    for (let x = 0; x < width; x += 1, out += 4) {
      if (channels === 1) {
        const value = depth === 8 ? raw[row + x] : (raw[row + (x * depth >> 3)] >> (8 - depth - (x * depth & 7))) & ((1 << depth) - 1);
        if (colour === 3) {
          if (value * 3 + 2 >= palette.length) throw new Error("malformed PNG");
          data[out] = palette[value * 3]; data[out + 1] = palette[value * 3 + 1]; data[out + 2] = palette[value * 3 + 2]; data[out + 3] = clear?.[value] ?? 255;
        } else { data[out] = data[out + 1] = data[out + 2] = value * 255 / ((1 << depth) - 1); data[out + 3] = clear?.length >= 2 && clear.readUInt16BE(0) === value ? 0 : 255; }
      } else {
        const from = row + x * channels, grey = channels === 2;
        data[out] = raw[from]; data[out + 1] = raw[from + (grey ? 0 : 1)]; data[out + 2] = raw[from + (grey ? 0 : 2)];
        data[out + 3] = channels === 4 ? raw[from + 3] : grey ? raw[from + 1] : clear?.length >= 6 && clear.readUInt16BE(0) === data[out] && clear.readUInt16BE(2) === data[out + 1] && clear.readUInt16BE(4) === data[out + 2] ? 0 : 255;
      }
    }
  }
  return { width, height, data };
}
