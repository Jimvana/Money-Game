const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const frameWidth = 96;
const frameHeight = 120;
const frames = 8;
const width = frameWidth * frames;
const height = frameHeight;
const pixels = Buffer.alloc(width * height * 4, 0);

const rgba = (hex, alpha = 255) => {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255, alpha];
};

const setPixel = (x, y, color) => {
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const index = (y * width + x) * 4;
  pixels[index] = color[0];
  pixels[index + 1] = color[1];
  pixels[index + 2] = color[2];
  pixels[index + 3] = color[3];
};

const rect = (frame, x, y, w, h, color, alpha = 255) => {
  const c = rgba(color, alpha);
  const left = frame * frameWidth + x;
  for (let py = 0; py < h; py += 1) {
    for (let px = 0; px < w; px += 1) {
      setPixel(left + px, y + py, c);
    }
  }
};

const iso = (frame, points, color) => {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const minX = Math.floor(Math.min(...xs));
  const maxX = Math.ceil(Math.max(...xs));
  const minY = Math.floor(Math.min(...ys));
  const maxY = Math.ceil(Math.max(...ys));
  const c = rgba(color);
  const offsetX = frame * frameWidth;

  const inside = (x, y) => {
    let hit = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
      const [xi, yi] = points[i];
      const [xj, yj] = points[j];
      const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
      if (intersect) hit = !hit;
    }
    return hit;
  };

  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      if (inside(x, y)) setPixel(offsetX + x, y, c);
    }
  }
};

const drawCoin = (frame, x, y, shine = false) => {
  rect(frame, x + 1, y, 5, 1, "#fff1a8");
  rect(frame, x, y + 1, 7, 4, "#fbbf24");
  rect(frame, x + 1, y + 5, 5, 1, "#a16207");
  rect(frame, x + 2, y + 2, 2, 2, shine ? "#fff7c2" : "#fde68a");
};

const drawBank = (frame) => {
  iso(frame, [[8, 101], [43, 82], [83, 96], [48, 116]], "#334155");

  iso(frame, [[16, 33], [45, 15], [76, 33], [47, 50]], "#f8d36b");
  iso(frame, [[21, 34], [45, 20], [70, 34], [47, 47]], "#fff1a8");
  iso(frame, [[37, 24], [45, 19], [54, 24], [45, 29]], "#8b5a12");

  iso(frame, [[16, 33], [47, 50], [47, 96], [16, 78]], "#14532d");
  iso(frame, [[47, 50], [76, 33], [76, 79], [47, 96]], "#facc15");
  iso(frame, [[52, 51], [72, 39], [72, 78], [52, 90]], "#eab308");

  rect(frame, 14, 34, 3, 45, "#052e16");
  rect(frame, 45, 50, 3, 47, "#052e16");
  rect(frame, 74, 34, 3, 46, "#7a4a11");

  for (let row = 0; row < 3; row += 1) {
    const y = 45 + row * 12;
    rect(frame, 20, y, 5, 8, "#bbf7d0");
    rect(frame, 28, y + 2, 5, 8, "#86efac");
    rect(frame, 36, y + 4, 5, 8, "#4ade80");
    rect(frame, 19, y + 10, 24, 3, "#052e16");

    rect(frame, 54, y + 3, 5, 8, "#fff7c2");
    rect(frame, 62, y, 5, 8, "#fde68a");
    rect(frame, 69, y - 3, 5, 8, "#fef3c7");
    rect(frame, 52, y + 11, 22, 3, "#8b5a12");
  }

  rect(frame, 28, 82, 12, 16, "#052e16");
  rect(frame, 32, 86, 5, 12, "#166534");
  rect(frame, 55, 77, 10, 17, "#fef3c7");
  rect(frame, 59, 83, 5, 11, "#92400e");
  rect(frame, 68, 72, 7, 18, "#fef3c7");

  rect(frame, 24, 31, 42, 5, "#fef3c7");
  rect(frame, 29, 32, 3, 2, "#92400e");
  rect(frame, 38, 29, 3, 2, "#92400e");
  rect(frame, 48, 31, 3, 2, "#92400e");
  rect(frame, 58, 29, 3, 2, "#92400e");

  rect(frame, 19, 88, 5, 15, "#fef3c7");
  rect(frame, 43, 88, 5, 15, "#fef3c7");
  rect(frame, 67, 82, 5, 17, "#fef3c7");

  const coinSets = [
    [],
    [[44, 30]],
    [[39, 39], [51, 31]],
    [[35, 51], [46, 43], [58, 35]],
    [[32, 63], [43, 55], [54, 47], [64, 39]],
    [[29, 75], [40, 67], [51, 59], [61, 51], [69, 43]],
    [[31, 87], [42, 78], [53, 70], [64, 62], [70, 54]],
    [[38, 91], [49, 83], [60, 75], [70, 67]],
  ];

  coinSets[frame].forEach(([x, y], index) => drawCoin(frame, x, y, (frame + index) % 2 === 0));
};

for (let frame = 0; frame < frames; frame += 1) drawBank(frame);

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}

const crc32 = (buffer) => {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

const chunk = (type, data) => {
  const typeBuffer = Buffer.from(type);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  typeBuffer.copy(out, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 8 + data.length);
  return out;
};

const raw = Buffer.alloc((width * 4 + 1) * height);
for (let y = 0; y < height; y += 1) {
  const row = y * (width * 4 + 1);
  raw[row] = 0;
  pixels.copy(raw, row + 1, y * width * 4, (y + 1) * width * 4);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(width, 0);
ihdr.writeUInt32BE(height, 4);
ihdr[8] = 8;
ihdr[9] = 6;

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

const outPath = path.join(__dirname, "..", "public", "assets", "bank-sprite.png");
fs.writeFileSync(outPath, png);
console.log(`Wrote ${outPath} (${width}x${height})`);
