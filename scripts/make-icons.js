'use strict';
// Draws the app / tray icons (an open-bottom ring) as PNGs without any image dependency.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function crc32(buffer) {
  let crc = ~0;
  for (const byte of buffer) { crc ^= byte; for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  return ~crc >>> 0;
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(8 + data.length + 4);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), 8 + data.length);
  return out;
}

function png(size, colour, background) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const c = (size - 1) / 2;
  const outer = size * 0.44;
  const inner = size * 0.27;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x - c; const dy = y - c;
      const r = Math.hypot(dx, dy);
      // Ring minus the bottom opening (60 degrees either side of straight down).
      const angle = Math.atan2(dx, dy) * 180 / Math.PI;
      const ring = r <= outer && r >= inner && Math.abs(angle) > 38;
      const edge = Math.min(1, Math.max(0, Math.min(outer - r, r - inner) + 0.5));
      const alpha = ring ? edge : 0;
      const offset = y * (size * 4 + 1) + 1 + x * 4;
      const pick = alpha > 0 ? colour : background;
      raw[offset] = pick[0]; raw[offset + 1] = pick[1]; raw[offset + 2] = pick[2];
      raw[offset + 3] = alpha > 0 ? Math.round(alpha * 255) : background[3];
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const out = path.join(__dirname, '..', 'assets');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'tray.png'), png(32, [255, 255, 255], [0, 0, 0, 0]));
fs.writeFileSync(path.join(out, 'icon.png'), png(512, [178, 168, 255], [24, 26, 31, 255]));
console.log('icons written to', out);
