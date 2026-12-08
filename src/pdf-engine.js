import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import JSZip from 'jszip';

/**
 * Parse a 1-based page range string like "1-3, 5, 7-9" into an array of 0-based page indices.
 * Preserves order and validates bounds against totalPages.
 */
export function parsePageRanges(rangeStr, totalPages) {
  if (!rangeStr || !rangeStr.trim()) {
    return Array.from({ length: totalPages }, (_, i) => i);
  }
  const indices = [];
  const seen = new Set();
  const parts = rangeStr.split(',').map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    if (part.includes('-')) {
      const [startRaw, endRaw] = part.split('-').map((s) => Number.parseInt(s.trim(), 10));
      if (!Number.isInteger(startRaw) || !Number.isInteger(endRaw)) {
        throw new Error(`Invalid range "${part}"`);
      }
      const start = Math.max(1, Math.min(startRaw, endRaw));
      const end = Math.min(totalPages, Math.max(startRaw, endRaw));
      if (start > totalPages || end < 1) continue;
      for (let p = start; p <= end; p++) {
        if (!seen.has(p - 1)) {
          seen.add(p - 1);
          indices.push(p - 1);
        }
      }
    } else {
      const pageNum = Number.parseInt(part, 10);
      if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > totalPages) {
        throw new Error(`Page "${part}" is out of bounds (1-${totalPages})`);
      }
      if (!seen.has(pageNum - 1)) {
        seen.add(pageNum - 1);
        indices.push(pageNum - 1);
      }
    }
  }
  if (indices.length === 0) {
    throw new Error('No valid pages matched the specified range.');
  }
  return indices;
}

/**
 * Parse comma-separated groups of ranges for splitting into multiple PDFs,
 * e.g. "1-2, 3-4" -> [[0,1], [2,3]]
 */
export function parseSplitGroups(rangeStr, totalPages) {
  const parts = (rangeStr || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) {
    return Array.from({ length: totalPages }, (_, i) => [i]);
  }
  return parts.map((part) => parsePageRanges(part, totalPages));
}

export async function getPdfPageCount(bytes) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  return doc.getPageCount();
}

export async function mergePdfs(fileBuffers) {
  if (!fileBuffers || fileBuffers.length < 2) {
    throw new Error('Please add at least 2 PDF files to merge.');
  }
  const merged = await PDFDocument.create();
  for (const bytes of fileBuffers) {
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const copied = await merged.copyPages(src, src.getPageIndices());
    for (const page of copied) {
      merged.addPage(page);
    }
  }
  return merged.save({ useObjectStreams: true });
}

export async function splitPdf(bytes, { mode = 'all', ranges = '', baseName = 'document' } = {}) {
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const total = src.getPageCount();

  if (mode === 'extract') {
    const indices = parsePageRanges(ranges, total);
    const out = await PDFDocument.create();
    const copied = await out.copyPages(src, indices);
    copied.forEach((p) => out.addPage(p));
    const pdfBytes = await out.save({ useObjectStreams: true });
    return {
      isZip: false,
      filename: `${baseName}_extracted.pdf`,
      bytes: pdfBytes,
      mimeType: 'application/pdf',
      outputCount: 1,
    };
  }

  const groups = mode === 'ranges'
    ? parseSplitGroups(ranges, total)
    : Array.from({ length: total }, (_, i) => [i]);

  if (groups.length === 1) {
    const out = await PDFDocument.create();
    const copied = await out.copyPages(src, groups[0]);
    copied.forEach((p) => out.addPage(p));
    const pdfBytes = await out.save({ useObjectStreams: true });
    return {
      isZip: false,
      filename: `${baseName}_part1.pdf`,
      bytes: pdfBytes,
      mimeType: 'application/pdf',
      outputCount: 1,
    };
  }

  const zip = new JSZip();
  for (let idx = 0; idx < groups.length; idx++) {
    const out = await PDFDocument.create();
    const copied = await out.copyPages(src, groups[idx]);
    copied.forEach((p) => out.addPage(p));
    const partBytes = await out.save({ useObjectStreams: true });
    zip.file(`${baseName}_part_${idx + 1}.pdf`, partBytes);
  }
  const zipBytes = await zip.generateAsync({ type: 'uint8array' });
  return {
    isZip: true,
    filename: `${baseName}_split.zip`,
    bytes: zipBytes,
    mimeType: 'application/zip',
    outputCount: groups.length,
  };
}

/**
 * Reorder, remove, and/or rotate individual pages.
 * pageOps: Array<{ index: number, rotate?: number }>
 */
export async function organizePdf(bytes, pageOps) {
  if (!pageOps || pageOps.length === 0) {
    throw new Error('At least one page must remain in the PDF.');
  }
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  const indices = pageOps.map((op) => op.index);
  const copied = await out.copyPages(src, indices);
  copied.forEach((page, i) => {
    const extraAngle = pageOps[i].rotate || 0;
    if (extraAngle !== 0) {
      const current = page.getRotation().angle;
      page.setRotation(degrees((current + extraAngle) % 360));
    }
    out.addPage(page);
  });
  return out.save({ useObjectStreams: true });
}

export async function rotatePdf(bytes, { angle = 90, ranges = '' } = {}) {
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const total = src.getPageCount();
  const targetIndices = new Set(parsePageRanges(ranges, total));
  src.getPages().forEach((page, idx) => {
    if (targetIndices.has(idx)) {
      const current = page.getRotation().angle;
      page.setRotation(degrees((current + angle) % 360));
    }
  });
  return src.save({ useObjectStreams: true });
}

/**
 * Structural PDF compression using object streams and metadata stripping.
 * When rasterizeFn is supplied (in browser for 'medium'/'high' levels), pages can be rasterized.
 */
export async function compressPdf(bytes, { level = 'lossless', rasterizePages } = {}) {
  if (level !== 'lossless' && typeof rasterizePages === 'function') {
    const quality = level === 'high' ? 0.45 : 0.72;
    const scale = level === 'high' ? 1.1 : 1.5;
    const jpegPages = await rasterizePages(bytes, { scale, quality });
    const out = await PDFDocument.create();
    for (const item of jpegPages) {
      const img = await out.embedJpg(item.jpegBytes);
      const page = out.addPage([item.widthPt, item.heightPt]);
      page.drawImage(img, { x: 0, y: 0, width: item.widthPt, height: item.heightPt });
    }
    return out.save({ useObjectStreams: true });
  }

  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, src.getPageIndices());
  copied.forEach((p) => out.addPage(p));
  return out.save({ useObjectStreams: true, addDefaultPage: false });
}

function hexToRgb(hex) {
  const clean = (hex || '#E5322D').replace('#', '');
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  return rgb(Number.isFinite(r) ? r : 0.9, Number.isFinite(g) ? g : 0.2, Number.isFinite(b) ? b : 0.18);
}

export async function watermarkPdf(
  bytes,
  { text = 'CONFIDENTIAL', fontSize = 48, opacity = 0.25, rotation = 45, colorHex = '#E5322D' } = {}
) {
  if (!text.trim()) {
    throw new Error('Watermark text cannot be empty.');
  }
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const color = hexToRgb(colorHex);

  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const textWidth = font.widthOfTextAtSize(text, fontSize);
    const rad = (rotation * Math.PI) / 180;
    const x = width / 2 - (textWidth / 2) * Math.cos(rad);
    const y = height / 2 - (textWidth / 2) * Math.sin(rad);
    page.drawText(text, {
      x,
      y,
      size: fontSize,
      font,
      color,
      opacity: Math.min(1, Math.max(0.05, opacity)),
      rotate: degrees(rotation),
    });
  }
  return doc.save({ useObjectStreams: true });
}

export async function addPageNumbersPdf(
  bytes,
  { position = 'bottom-center', format = 'n-of-total', fontSize = 12, startFrom = 1, margin = 24 } = {}
) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  const total = pages.length;

  pages.forEach((page, idx) => {
    const num = startFrom + idx;
    let label = `${num}`;
    if (format === 'n-of-total') label = `${num} / ${startFrom + total - 1}`;
    else if (format === 'page-n-of-total') label = `Page ${num} of ${startFrom + total - 1}`;

    const { width, height } = page.getSize();
    const textWidth = font.widthOfTextAtSize(label, fontSize);

    let x = (width - textWidth) / 2;
    let y = margin;
    if (position.includes('left')) x = margin;
    if (position.includes('right')) x = width - textWidth - margin;
    if (position.includes('top')) y = height - margin - fontSize;

    page.drawText(label, {
      x,
      y,
      size: fontSize,
      font,
      color: rgb(0.2, 0.22, 0.25),
    });
  });

  return doc.save({ useObjectStreams: true });
}

export async function imagesToPdf(imageItems, { pageSize = 'fit', margin = 20 } = {}) {
  if (!imageItems || imageItems.length === 0) {
    throw new Error('Please add at least one image.');
  }
  const doc = await PDFDocument.create();
  const presets = {
    a4: [595.28, 841.89],
    letter: [612, 792],
  };

  for (const item of imageItems) {
    const embedded = item.isPng
      ? await doc.embedPng(item.bytes)
      : await doc.embedJpg(item.bytes);

    if (pageSize === 'fit') {
      const page = doc.addPage([embedded.width + margin * 2, embedded.height + margin * 2]);
      page.drawImage(embedded, {
        x: margin,
        y: margin,
        width: embedded.width,
        height: embedded.height,
      });
    } else {
      const [pw, ph] = presets[pageSize] || presets.a4;
      const page = doc.addPage([pw, ph]);
      const maxW = pw - margin * 2;
      const maxH = ph - margin * 2;
      const scale = Math.min(maxW / embedded.width, maxH / embedded.height);
      const w = embedded.width * scale;
      const h = embedded.height * scale;
      page.drawImage(embedded, {
        x: (pw - w) / 2,
        y: (ph - h) / 2,
        width: w,
        height: h,
      });
    }
  }
  return doc.save({ useObjectStreams: true });
}
