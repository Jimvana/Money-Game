const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const frameWidth = 96;
const frameHeight = 120;
const frames = 8;
const width = frameWidth * frames;
const height = frameHeight;
const scale = 1;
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

const rect = (frame, x, y, w, h, color) => {
  const c = rgba(color);
  const left = frame * frameWidth + x * scale;
  const top = y * scale;
  for (let py = 0; py < h * scale; py += 1) {
    for (let px = 0; px < w * scale; px += 1) {
      setPixel(left + px, top + py, c);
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
      const xi = points[i][0] * scale;
      const yi = points[i][1] * scale;
      const xj = points[j][0] * scale;
      const yj = points[j][1] * scale;
      const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
      if (intersect) hit = !hit;
    }
    return hit;
  };

  for (let y = minY * scale; y <= maxY * scale; y += 1) {
    for (let x = minX * scale; x <= maxX * scale; x += 1) {
      if (inside(x, y)) setPixel(offsetX + x, y, c);
    }
  }
};

const drawPound = (frame, originX, originY, color) => {
  const c = color;
  rect(frame, originX + 3, originY + 0, 8, 2, c);
  rect(frame, originX + 1, originY + 2, 2, 3, c);
  rect(frame, originX + 3, originY + 5, 6, 2, c);
  rect(frame, originX + 2, originY + 7, 2, 5, c);
  rect(frame, originX + 0, originY + 10, 11, 2, c);
};

const drawPoundSized = (frame, originX, originY, size, color) => {
  const c = color;
  rect(frame, originX + 3 * size, originY + 0 * size, 8 * size, 2 * size, c);
  rect(frame, originX + 1 * size, originY + 2 * size, 2 * size, 3 * size, c);
  rect(frame, originX + 3 * size, originY + 5 * size, 6 * size, 2 * size, c);
  rect(frame, originX + 2 * size, originY + 7 * size, 2 * size, 5 * size, c);
  rect(frame, originX + 0 * size, originY + 10 * size, 11 * size, 2 * size, c);
};

const drawPoundPop = (frame) => {
  const pop = Math.min(frame, 7);
  const sizes = [0, 1, 1, 2, 2, 3, 3, 3];
  const size = sizes[pop];
  if (!size) return;

  const x = 51 - size * 2;
  const y = 68 - pop * 3;
  const shadow = "#7a4a11";
  const gold = pop % 2 === 0 ? "#ffd166" : "#fbbf24";
  drawPoundSized(frame, x + 2, y + 2, size, shadow);
  drawPoundSized(frame, x, y, size, gold);

  if (size > 1) {
    rect(frame, x + 11, y + 2, 2, 2, "#ffe08a");
    rect(frame, x - 3, y + 7, 2, 2, "#ffe08a");
  }

  if (size > 2) {
    rect(frame, x + 13, y + 10, 2, 2, "#fff1b8");
    rect(frame, x + 4, y - 4, 2, 2, "#fff1b8");
  }
};

const drawOffice = (frame) => {
  iso(frame, [[8, 100], [42, 83], [82, 97], [48, 116]], "#3e4a50");
  iso(frame, [[16, 22], [42, 7], [76, 24], [47, 40]], "#2f4a5a");
  iso(frame, [[20, 24], [42, 12], [70, 25], [47, 37]], "#18314a");
  iso(frame, [[34, 16], [43, 11], [52, 16], [43, 21]], "#a9aa93");

  iso(frame, [[16, 22], [47, 40], [47, 101], [16, 83]], "#183b58");
  iso(frame, [[47, 40], [76, 24], [76, 84], [47, 101]], "#f2ecd5");
  iso(frame, [[51, 42], [73, 30], [73, 83], [51, 95]], "#7a8174");

  rect(frame, 14, 23, 3, 61, "#081422");
  rect(frame, 45, 39, 3, 63, "#081422");
  rect(frame, 74, 24, 3, 61, "#081422");
  rect(frame, 18, 83, 29, 4, "#081422");
  rect(frame, 47, 99, 30, 4, "#081422");

  for (let row = 0; row < 5; row += 1) {
    const y = 32 + row * 11;
    rect(frame, 20, y, 4, 8, "#1d6683");
    rect(frame, 26, y + 2, 5, 8, "#2c90a6");
    rect(frame, 34, y + 4, 5, 8, "#38b2c1");
    rect(frame, 19, y + 9, 24, 3, "#071320");

    rect(frame, 53, y + 2, 5, 8, "#38b2c1");
    rect(frame, 61, y - 1, 5, 8, "#5eead4");
    rect(frame, 68, y - 4, 5, 8, "#2c90a6");
    rect(frame, 51, y + 10, 23, 3, "#2d2f37");
  }

  rect(frame, 50, 31, 25, 8, "#f8f4df");
  rect(frame, 55, 34, 3, 2, "#1f2937");
  rect(frame, 63, 31, 3, 2, "#1f2937");
  rect(frame, 70, 29, 3, 2, "#1f2937");

  rect(frame, 27, 89, 12, 14, "#071320");
  rect(frame, 31, 92, 6, 11, "#123955");
  rect(frame, 57, 82, 10, 17, "#f8e4bd");
  rect(frame, 61, 88, 5, 11, "#0f293b");
  rect(frame, 69, 76, 7, 18, "#f8e4bd");
  rect(frame, 70, 78, 5, 4, "#c95236");
  rect(frame, 21, 88, 5, 16, "#e8dbc4");
  rect(frame, 45, 88, 5, 16, "#e8dbc4");

  drawPoundPop(frame);
};

for (let frame = 0; frame < frames; frame += 1) drawOffice(frame);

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

const outPath = path.join(__dirname, "..", "public", "assets", "debt-office-sprite.png");
fs.writeFileSync(outPath, png);
console.log(`Wrote ${outPath} (${width}x${height})`);
