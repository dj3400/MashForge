import zlib from "node:zlib";

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crcBuf]);
}

export type PixelFn = (x: number, y: number) => [number, number, number, number];

export function encodePng(width: number, height: number, pixel: PixelFn): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  let offset = 0;
  for (let y = 0; y < height; y += 1) {
    raw[offset] = 0;
    offset += 1;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixel(x, y);
      raw[offset] = Math.max(0, Math.min(255, Math.round(r)));
      raw[offset + 1] = Math.max(0, Math.min(255, Math.round(g)));
      raw[offset + 2] = Math.max(0, Math.min(255, Math.round(b)));
      raw[offset + 3] = Math.max(0, Math.min(255, Math.round(a)));
      offset += 4;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    signature,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export function hashColor(seed: string): [number, number, number] {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hue = (hash >>> 0) % 360;
  const c = 0.72;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = 0.2;
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

export function makeGemTexture(seed: string, size = 16): Buffer {
  const [r, g, b] = hashColor(seed);
  return encodePng(size, size, (x, y) => {
    const cx = (size - 1) / 2;
    const cy = (size - 1) / 2;
    const dx = Math.abs(x - cx) / (size / 2);
    const dy = Math.abs(y - cy) / (size / 2);
    const diamond = dx + dy;
    if (diamond > 0.92) return [0, 0, 0, 0];
    const edge = diamond > 0.78 ? 0.55 : 1;
    const shine = Math.max(0, 1 - Math.hypot(x - size * 0.34, y - size * 0.32) / (size * 0.34));
    const shade = 0.55 + 0.45 * (1 - diamond);
    return [
      r * shade * edge + shine * 150,
      g * shade * edge + shine * 150,
      b * shade * edge + shine * 150,
      255,
    ];
  });
}

export function makePackIcon(seed: string, size = 64): Buffer {
  const [r, g, b] = hashColor(seed);
  return encodePng(size, size, (x, y) => {
    const nx = x / size;
    const ny = y / size;
    const border = nx < 0.06 || nx > 0.94 || ny < 0.06 || ny > 0.94;
    if (border) return [18, 18, 18, 255];
    const cx = Math.abs(nx - 0.5);
    const cy = Math.abs(ny - 0.5);
    const diamond = cx + cy;
    if (diamond < 0.34) {
      const shine = Math.max(0, 1 - Math.hypot(nx - 0.42, ny - 0.38) / 0.22);
      return [r + shine * 90, g + shine * 90, b + shine * 90, 255];
    }
    const stripe = Math.floor((nx + ny) * 8) % 2 === 0 ? 0.9 : 0.75;
    return [r * 0.35 * stripe, g * 0.35 * stripe, b * 0.35 * stripe, 255];
  });
}
