import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';
import {
  addPageNumbersPdf,
  compressPdf,
  getPdfPageCount,
  imagesToPdf,
  mergePdfs,
  organizePdf,
  parsePageRanges,
  rotatePdf,
  splitPdf,
  watermarkPdf,
} from '../src/pdf-engine.js';

async function makeSamplePdf(pageCount) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([400, 600]);
    page.drawText(`Sample Page ${i + 1}`, { x: 40, y: 540, size: 18 });
  }
  return doc.save();
}

// Minimal valid 1x1 red PNG
const SAMPLE_PNG = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
    'base64'
  )
);

test('parsePageRanges handles single pages and ranges', () => {
  assert.deepEqual(parsePageRanges('1-3, 5', 6), [0, 1, 2, 4]);
  assert.deepEqual(parsePageRanges('', 3), [0, 1, 2]);
  assert.throws(() => parsePageRanges('10', 3));
});

test('mergePdfs combines page counts accurately', async () => {
  const a = await makeSamplePdf(2);
  const b = await makeSamplePdf(3);
  const merged = await mergePdfs([a, b]);
  assert.equal(await getPdfPageCount(merged), 5);
});

test('splitPdf supports all, ranges (ZIP), and extract modes', async () => {
  const pdf = await makeSamplePdf(4);

  const allRes = await splitPdf(pdf, { mode: 'all', baseName: 'doc' });
  assert.equal(allRes.isZip, true);
  assert.equal(allRes.outputCount, 4);
  const zip = await JSZip.loadAsync(allRes.bytes);
  assert.equal(Object.keys(zip.files).length, 4);

  const extractRes = await splitPdf(pdf, { mode: 'extract', ranges: '2-3', baseName: 'doc' });
  assert.equal(extractRes.isZip, false);
  assert.equal(await getPdfPageCount(extractRes.bytes), 2);
});

test('organizePdf reorders, removes, and rotates pages', async () => {
  const pdf = await makeSamplePdf(3);
  const out = await organizePdf(pdf, [
    { index: 2, rotate: 90 },
    { index: 0, rotate: 0 },
  ]);
  const doc = await PDFDocument.load(out);
  assert.equal(doc.getPageCount(), 2);
  assert.equal(doc.getPage(0).getRotation().angle, 90);
  assert.equal(doc.getPage(1).getRotation().angle, 0);
});

test('rotatePdf rotates only targeted pages', async () => {
  const pdf = await makeSamplePdf(3);
  const out = await rotatePdf(pdf, { angle: 180, ranges: '2' });
  const doc = await PDFDocument.load(out);
  assert.equal(doc.getPage(0).getRotation().angle, 0);
  assert.equal(doc.getPage(1).getRotation().angle, 180);
  assert.equal(doc.getPage(2).getRotation().angle, 0);
});

test('compressPdf produces a valid PDF with same page count', async () => {
  const pdf = await makeSamplePdf(2);
  const out = await compressPdf(pdf, { level: 'lossless' });
  assert.equal(await getPdfPageCount(out), 2);
});

test('watermarkPdf and addPageNumbersPdf preserve page counts', async () => {
  const pdf = await makeSamplePdf(2);
  const wm = await watermarkPdf(pdf, { text: 'DRAFT', fontSize: 36, opacity: 0.3, rotation: 45 });
  assert.equal(await getPdfPageCount(wm), 2);

  const numbered = await addPageNumbersPdf(wm, { position: 'bottom-center', format: 'n-of-total' });
  assert.equal(await getPdfPageCount(numbered), 2);
});

test('imagesToPdf creates PDF from PNG images', async () => {
  const out = await imagesToPdf(
    [
      { bytes: SAMPLE_PNG, isPng: true },
      { bytes: SAMPLE_PNG, isPng: true },
    ],
    { pageSize: 'a4', margin: 20 }
  );
  assert.equal(await getPdfPageCount(out), 2);
});
