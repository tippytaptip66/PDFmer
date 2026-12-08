import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const distDir = path.resolve('dist');
fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(path.join(distDir, 'icons'), { recursive: true });
fs.mkdirSync(path.join(distDir, 'vendor'), { recursive: true });

// Copy static HTML, CSS, and manifest.json
for (const file of ['manifest.json', 'popup.html', 'popup.css', 'workspace.html', 'workspace.css']) {
  fs.copyFileSync(path.join('src', file), path.join(distDir, file));
}

// Copy pdf.js worker locally for Manifest V3 CSP compliance (no external CDN)
const workerSrc = path.resolve('node_modules/pdfjs-dist/build/pdf.worker.min.mjs');
fs.copyFileSync(workerSrc, path.join(distDir, 'vendor/pdf.worker.min.mjs'));

// Generate crisp PNG icons programmatically (no external deps)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createIconPng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const r = size * 0.22;
  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      // Rounded square mask
      const dx = Math.max(0, r - x, x - (size - 1 - r));
      const dy = Math.max(0, r - y, y - (size - 1 - r));
      const dist = Math.hypot(dx, dy);
      if (dist > r + 0.5) {
        raw[idx] = 0; raw[idx + 1] = 0; raw[idx + 2] = 0; raw[idx + 3] = 0;
        continue;
      }
      // Brand red (#E5322D) with a simple white heart/document glyph
      const nx = (x / size) * 2 - 1;
      const ny = (y / size) * 2 - 1;
      // Heart equation (flipped for screen y)
      const hx = nx * 1.45;
      const hy = -ny * 1.45 - 0.1;
      const inHeart = Math.pow(hx * hx + hy * hy - 0.36, 3) - hx * hx * Math.pow(hy, 3) <= 0;

      if (inHeart) {
        raw[idx] = 255; raw[idx + 1] = 255; raw[idx + 2] = 255; raw[idx + 3] = 255;
      } else {
        raw[idx] = 229; raw[idx + 1] = 50; raw[idx + 2] = 45; raw[idx + 3] = 255;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const size of [16, 48, 128]) {
  fs.writeFileSync(path.join(distDir, 'icons', `icon${size}.png`), createIconPng(size));
}

// Bundle popup.js and workspace.js
await esbuild.build({
  entryPoints: ['src/popup.js', 'src/workspace.js'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome114'],
  outdir: distDir,
  minify: true,
  sourcemap: false,
});

console.log('Built PDFCraft extension to', distDir);
