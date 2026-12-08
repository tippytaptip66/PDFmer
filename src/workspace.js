import * as pdfjsLib from 'pdfjs-dist';
import JSZip from 'jszip';
import { CATEGORIES, TOOLS, getToolById, getToolSvgIcon } from './tools-registry.js';
import {
  addPageNumbersPdf,
  compressPdf,
  getPdfPageCount,
  imagesToPdf,
  mergePdfs,
  organizePdf,
  rotatePdf,
  splitPdf,
  watermarkPdf,
} from './pdf-engine.js';

// Point pdf.js to the local worker bundled in dist/vendor/ (MV3 CSP compliant)
pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.mjs';

const state = {
  view: 'home', // 'home' | 'tool'
  activeCategory: 'all',
  tool: TOOLS[0],
  files: [], // Array<{ id, name, size, bytes, pageCount, previewUrl? }>
  organizePages: [], // Array<{ uid, index, rotate, dataUrl }>
  result: null, // { filename, bytes, mimeType, summary }
};

// DOM refs
const homeView = document.getElementById('home-view');
const toolView = document.getElementById('tool-view');
const categoryPillsEl = document.getElementById('category-pills');
const toolsGridEl = document.getElementById('tools-grid');
const fileInput = document.getElementById('file-input');
const dropzoneStage = document.getElementById('dropzone-stage');
const editorStage = document.getElementById('editor-stage');
const resultStage = document.getElementById('result-stage');
const toolHeading = document.getElementById('tool-heading');
const toolSubtitle = document.getElementById('tool-subtitle');
const selectFilesBtn = document.getElementById('select-files-btn');
const dropHint = document.getElementById('drop-hint');
const fileSummary = document.getElementById('file-summary');
const itemsContainer = document.getElementById('items-container');
const optionsBody = document.getElementById('options-body');
const sidebarTitle = document.getElementById('sidebar-title');
const processBtn = document.getElementById('process-btn');
const errorBox = document.getElementById('error-box');
const sortAzBtn = document.getElementById('sort-az-btn');
const sortZaBtn = document.getElementById('sort-za-btn');
const addMoreBtn = document.getElementById('add-more-btn');
const clearFilesBtn = document.getElementById('clear-files-btn');
const resultHeading = document.getElementById('result-heading');
const resultDetails = document.getElementById('result-details');
const downloadBtn = document.getElementById('download-btn');

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function stripExt(name) {
  return name.replace(/\.[^.]+$/, '') || 'document';
}

function showError(msg) {
  if (!msg) {
    errorBox.classList.add('hidden');
    errorBox.textContent = '';
  } else {
    errorBox.textContent = msg;
    errorBox.classList.remove('hidden');
  }
}

function updateNavActive() {
  document.querySelectorAll('.nav-link').forEach((btn) => {
    const toolId = btn.dataset.tool;
    const isAll = btn.id === 'nav-all-tools';
    if (state.view === 'home' && isAll) btn.classList.add('active');
    else if (state.view === 'tool' && toolId === state.tool.id) btn.classList.add('active');
    else btn.classList.remove('active');
  });
}

function renderHome() {
  state.view = 'home';
  homeView.classList.remove('hidden');
  toolView.classList.add('hidden');
  updateNavActive();

  categoryPillsEl.innerHTML = '';
  CATEGORIES.forEach((cat) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pill-btn${state.activeCategory === cat.id ? ' active' : ''}`;
    btn.textContent = cat.label;
    btn.addEventListener('click', () => {
      state.activeCategory = cat.id;
      renderHome();
    });
    categoryPillsEl.appendChild(btn);
  });

  toolsGridEl.innerHTML = '';
  const visibleTools =
    state.activeCategory === 'all'
      ? TOOLS
      : TOOLS.filter((t) => t.category === state.activeCategory);

  visibleTools.forEach((tool) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'tool-card';
    card.innerHTML = `
      <div class="tool-icon-box" style="background:${tool.color}">${getToolSvgIcon(tool.icon)}</div>
      <h3>${tool.title}</h3>
      <p>${tool.shortDesc}</p>
    `;
    card.addEventListener('click', () => openTool(tool.id));
    toolsGridEl.appendChild(card);
  });
}

function openTool(toolId) {
  state.view = 'tool';
  state.tool = getToolById(toolId);
  state.files = [];
  state.organizePages = [];
  state.result = null;
  showError('');

  const url = new URL(window.location.href);
  url.searchParams.set('tool', state.tool.id);
  window.history.replaceState({}, '', url);

  homeView.classList.add('hidden');
  toolView.classList.remove('hidden');
  updateNavActive();

  toolHeading.textContent = state.tool.heading;
  toolSubtitle.textContent = state.tool.subtitle;
  selectFilesBtn.textContent = state.tool.ctaLabel;
  dropHint.textContent = state.tool.dropLabel;
  fileInput.accept = state.tool.accept;
  fileInput.multiple = state.tool.multiFile;
  sidebarTitle.textContent = `${state.tool.title} Options`;
  processBtn.textContent = state.tool.actionLabel;

  renderToolOptions();
  setStage('dropzone');
}

function setStage(stage) {
  dropzoneStage.classList.toggle('hidden', stage !== 'dropzone');
  editorStage.classList.toggle('hidden', stage !== 'editor');
  resultStage.classList.toggle('hidden', stage !== 'result');
}

function renderToolOptions() {
  const id = state.tool.id;
  if (id === 'merge') {
    optionsBody.innerHTML = `
      <p class="field-help">Drag or use the arrow buttons on each file card to set the merge order. Add at least 2 PDF files.</p>
    `;
  } else if (id === 'split') {
    optionsBody.innerHTML = `
      <label class="radio-card">
        <input type="radio" name="split-mode" value="all" checked />
        <div>
          <strong>Split every page</strong>
          <span>Export each page as its own PDF inside a ZIP archive.</span>
        </div>
      </label>
      <label class="radio-card">
        <input type="radio" name="split-mode" value="ranges" />
        <div>
          <strong>Split by range groups</strong>
          <span>Each comma-separated range becomes a separate PDF.</span>
        </div>
      </label>
      <label class="radio-card">
        <input type="radio" name="split-mode" value="extract" />
        <div>
          <strong>Extract selected pages</strong>
          <span>Combine chosen pages into one single PDF.</span>
        </div>
      </label>
      <div class="field-group" id="split-range-group">
        <label for="opt-split-ranges">Page ranges (e.g. 1-3, 5, 7-9)</label>
        <input id="opt-split-ranges" type="text" placeholder="1-3, 4-6" />
      </div>
    `;
  } else if (id === 'organize') {
    optionsBody.innerHTML = `
      <p class="field-help">Use the controls on each page thumbnail to reorder, rotate 90°, or delete pages before saving.</p>
    `;
  } else if (id === 'compress') {
    optionsBody.innerHTML = `
      <label class="radio-card">
        <input type="radio" name="compress-level" value="lossless" checked />
        <div>
          <strong>Lossless Optimization</strong>
          <span>Preserves crisp vector text and re-packs object streams.</span>
        </div>
      </label>
      <label class="radio-card">
        <input type="radio" name="compress-level" value="medium" />
        <div>
          <strong>Recommended Compression</strong>
          <span>Re-encodes pages at balanced quality for smaller size.</span>
        </div>
      </label>
      <label class="radio-card">
        <input type="radio" name="compress-level" value="high" />
        <div>
          <strong>Extreme Compression</strong>
          <span>Maximum size reduction for large scanned PDFs.</span>
        </div>
      </label>
    `;
  } else if (id === 'pdf-to-jpg') {
    optionsBody.innerHTML = `
      <div class="field-group">
        <label for="opt-img-format">Image format</label>
        <select id="opt-img-format">
          <option value="jpeg" selected>JPG (.jpg)</option>
          <option value="png">PNG (.png)</option>
        </select>
      </div>
      <div class="field-group">
        <label for="opt-img-scale">Resolution scale</label>
        <select id="opt-img-scale">
          <option value="1">Standard (1x)</option>
          <option value="2" selected>High (2x)</option>
          <option value="3">Ultra (3x)</option>
        </select>
      </div>
    `;
  } else if (id === 'jpg-to-pdf') {
    optionsBody.innerHTML = `
      <div class="field-group">
        <label for="opt-page-size">Page size</label>
        <select id="opt-page-size">
          <option value="fit" selected>Fit to image size</option>
          <option value="a4">A4 (210 × 297 mm)</option>
          <option value="letter">US Letter (8.5 × 11 in)</option>
        </select>
      </div>
      <div class="field-group">
        <label for="opt-margin">Margin (pt)</label>
        <input id="opt-margin" type="number" min="0" max="100" value="20" />
      </div>
    `;
  } else if (id === 'rotate') {
    optionsBody.innerHTML = `
      <div class="field-group">
        <label for="opt-rotate-angle">Rotation angle</label>
        <select id="opt-rotate-angle">
          <option value="90" selected>90° Clockwise</option>
          <option value="180">180° Flip</option>
          <option value="270">90° Counter-clockwise (270°)</option>
        </select>
      </div>
      <div class="field-group">
        <label for="opt-rotate-ranges">Pages to rotate (blank = all)</label>
        <input id="opt-rotate-ranges" type="text" placeholder="e.g. 1-3, 5" />
      </div>
    `;
  } else if (id === 'watermark') {
    optionsBody.innerHTML = `
      <div class="field-group">
        <label for="opt-wm-text">Watermark text</label>
        <input id="opt-wm-text" type="text" value="CONFIDENTIAL" />
      </div>
      <div class="field-group">
        <label for="opt-wm-size">Font size</label>
        <input id="opt-wm-size" type="number" min="12" max="140" value="48" />
      </div>
      <div class="field-group">
        <label for="opt-wm-opacity">Opacity (<span id="wm-opacity-val">25%</span>)</label>
        <input id="opt-wm-opacity" type="range" min="10" max="90" value="25" />
      </div>
      <div class="field-group">
        <label for="opt-wm-angle">Rotation angle (°)</label>
        <input id="opt-wm-angle" type="number" min="-180" max="180" value="45" />
      </div>
    `;
    const opacityInput = document.getElementById('opt-wm-opacity');
    const opacityVal = document.getElementById('wm-opacity-val');
    opacityInput.addEventListener('input', () => {
      opacityVal.textContent = `${opacityInput.value}%`;
    });
  } else if (id === 'page-numbers') {
    optionsBody.innerHTML = `
      <div class="field-group">
        <label for="opt-pn-position">Position</label>
        <select id="opt-pn-position">
          <option value="bottom-center" selected>Bottom Center</option>
          <option value="bottom-right">Bottom Right</option>
          <option value="bottom-left">Bottom Left</option>
          <option value="top-right">Top Right</option>
          <option value="top-center">Top Center</option>
        </select>
      </div>
      <div class="field-group">
        <label for="opt-pn-format">Format</label>
        <select id="opt-pn-format">
          <option value="n-of-total" selected>1 / 10</option>
          <option value="page-n-of-total">Page 1 of 10</option>
          <option value="n">1</option>
        </select>
      </div>
      <div class="field-group">
        <label for="opt-pn-start">Starting number</label>
        <input id="opt-pn-start" type="number" min="1" value="1" />
      </div>
    `;
  }
}

async function handleSelectedFiles(fileList) {
  showError('');
  const incoming = Array.from(fileList || []);
  if (incoming.length === 0) return;

  const isMulti = state.tool.multiFile;
  const loaded = [];
  for (const file of incoming) {
    const buffer = new Uint8Array(await file.arrayBuffer());
    const item = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: file.name,
      size: file.size,
      bytes: buffer,
      type: file.type,
      pageCount: null,
      previewUrl: null,
    };

    if (state.tool.id === 'jpg-to-pdf') {
      item.previewUrl = URL.createObjectURL(file);
    } else {
      try {
        item.pageCount = await getPdfPageCount(buffer);
      } catch {
        showError(`Could not read "${file.name}". Please ensure it is a valid PDF.`);
        return;
      }
    }
    loaded.push(item);
  }

  state.files = isMulti ? [...state.files, ...loaded] : [loaded[0]];

  if (state.tool.id === 'organize') {
    await buildOrganizeThumbnails(state.files[0].bytes);
  }

  renderEditorItems();
  setStage('editor');
}

async function buildOrganizeThumbnails(pdfBytes) {
  state.organizePages = [];
  const loadingTask = pdfjsLib.getDocument({ data: pdfBytes.slice() });
  const pdf = await loadingTask.promise;
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 0.45 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport }).promise;
    state.organizePages.push({
      uid: `pg-${p}-${Math.random().toString(36).slice(2, 6)}`,
      index: p - 1,
      originalNumber: p,
      rotate: 0,
      dataUrl: canvas.toDataURL('image/png'),
    });
  }
}

async function rasterizePdfWithPdfJs(pdfBytes, { scale = 1.5, quality = 0.72 }) {
  const loadingTask = pdfjsLib.getDocument({ data: pdfBytes.slice() });
  const pdf = await loadingTask.promise;
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const baseViewport = page.getViewport({ scale: 1 });
    const renderViewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(renderViewport.width));
    canvas.height = Math.max(1, Math.floor(renderViewport.height));
    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport: renderViewport }).promise;
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    const jpegBytes = new Uint8Array(await blob.arrayBuffer());
    pages.push({
      jpegBytes,
      widthPt: baseViewport.width,
      heightPt: baseViewport.height,
    });
  }
  return pages;
}

function renderEditorItems() {
  const isMulti = state.tool.multiFile;
  addMoreBtn.classList.toggle('hidden', !isMulti);
  sortAzBtn.classList.toggle('hidden', !isMulti);
  sortZaBtn.classList.toggle('hidden', !isMulti);

  itemsContainer.innerHTML = '';

  if (state.tool.id === 'organize') {
    fileSummary.textContent = `${state.files[0]?.name || ''} • ${state.organizePages.length} pages`;
    state.organizePages.forEach((pg, idx) => {
      const card = document.createElement('div');
      card.className = 'item-card';
      card.innerHTML = `
        <div class="item-thumb">
          <img src="${pg.dataUrl}" alt="Page ${pg.originalNumber}" style="transform: rotate(${pg.rotate}deg)" />
        </div>
        <div class="item-name">Page ${pg.originalNumber}</div>
        <div class="item-controls">
          <button class="mini-btn" data-act="left" ${idx === 0 ? 'disabled' : ''} title="Move left">←</button>
          <button class="mini-btn" data-act="rot" title="Rotate 90°">↻</button>
          <button class="mini-btn" data-act="right" ${idx === state.organizePages.length - 1 ? 'disabled' : ''} title="Move right">→</button>
          <button class="mini-btn danger" data-act="del" title="Delete page">✕</button>
        </div>
      `;
      card.querySelector('[data-act="left"]').addEventListener('click', () => {
        if (idx > 0) {
          [state.organizePages[idx - 1], state.organizePages[idx]] = [state.organizePages[idx], state.organizePages[idx - 1]];
          renderEditorItems();
        }
      });
      card.querySelector('[data-act="right"]').addEventListener('click', () => {
        if (idx < state.organizePages.length - 1) {
          [state.organizePages[idx + 1], state.organizePages[idx]] = [state.organizePages[idx], state.organizePages[idx + 1]];
          renderEditorItems();
        }
      });
      card.querySelector('[data-act="rot"]').addEventListener('click', () => {
        pg.rotate = (pg.rotate + 90) % 360;
        renderEditorItems();
      });
      card.querySelector('[data-act="del"]').addEventListener('click', () => {
        if (state.organizePages.length <= 1) {
          showError('At least one page must remain.');
          return;
        }
        state.organizePages.splice(idx, 1);
        renderEditorItems();
      });
      itemsContainer.appendChild(card);
    });
    return;
  }

  const totalSize = state.files.reduce((acc, f) => acc + f.size, 0);
  fileSummary.textContent = `${state.files.length} file${state.files.length === 1 ? '' : 's'} • ${formatBytes(totalSize)}`;

  state.files.forEach((f, idx) => {
    const card = document.createElement('div');
    card.className = 'item-card';
    const thumbContent = f.previewUrl
      ? `<img src="${f.previewUrl}" alt="${f.name}" />`
      : `<div class="pdf-badge"><span>PDF</span><small>${f.pageCount ?? '?'} pages</small></div>`;

    card.innerHTML = `
      <div class="item-thumb">${thumbContent}</div>
      <div class="item-name">${f.name}</div>
      <div class="item-meta">${formatBytes(f.size)}</div>
      <div class="item-controls">
        ${isMulti ? `<button class="mini-btn" data-act="left" ${idx === 0 ? 'disabled' : ''}>←</button>` : ''}
        ${isMulti ? `<button class="mini-btn" data-act="right" ${idx === state.files.length - 1 ? 'disabled' : ''}>→</button>` : ''}
        <button class="mini-btn danger" data-act="del">Remove</button>
      </div>
    `;
    if (isMulti) {
      card.querySelector('[data-act="left"]').addEventListener('click', () => {
        if (idx > 0) {
          [state.files[idx - 1], state.files[idx]] = [state.files[idx], state.files[idx - 1]];
          renderEditorItems();
        }
      });
      card.querySelector('[data-act="right"]').addEventListener('click', () => {
        if (idx < state.files.length - 1) {
          [state.files[idx + 1], state.files[idx]] = [state.files[idx], state.files[idx + 1]];
          renderEditorItems();
        }
      });
    }
    card.querySelector('[data-act="del"]').addEventListener('click', () => {
      state.files.splice(idx, 1);
      if (state.files.length === 0) setStage('dropzone');
      else renderEditorItems();
    });
    itemsContainer.appendChild(card);
  });
}

async function convertImageFileToJpgOrPngBytes(fileItem) {
  if (fileItem.type === 'image/png') {
    return { bytes: fileItem.bytes, isPng: true };
  }
  if (fileItem.type === 'image/jpeg') {
    return { bytes: fileItem.bytes, isPng: false };
  }
  // Convert WebP or other browser-supported image via canvas to PNG
  const img = new Image();
  img.src = fileItem.previewUrl;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext('2d').drawImage(img, 0, 0);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return { bytes: new Uint8Array(await blob.arrayBuffer()), isPng: true };
}

async function runTool() {
  showError('');
  if (state.files.length === 0) return;

  processBtn.disabled = true;
  const originalLabel = processBtn.textContent;
  processBtn.textContent = 'Processing locally…';

  try {
    const id = state.tool.id;
    const base = stripExt(state.files[0].name);
    let outBytes;
    let filename = `${base}_processed.pdf`;
    let mimeType = 'application/pdf';
    let summary = '';

    if (id === 'merge') {
      outBytes = await mergePdfs(state.files.map((f) => f.bytes));
      filename = `${base}_merged.pdf`;
      summary = `Merged ${state.files.length} PDF files (${formatBytes(outBytes.byteLength)}).`;
    } else if (id === 'split') {
      const mode = document.querySelector('input[name="split-mode"]:checked').value;
      const ranges = document.getElementById('opt-split-ranges').value;
      const res = await splitPdf(state.files[0].bytes, { mode, ranges, baseName: base });
      outBytes = res.bytes;
      filename = res.filename;
      mimeType = res.mimeType;
      summary = `Created ${res.outputCount} output file${res.outputCount > 1 ? 's' : ''} (${formatBytes(outBytes.byteLength)}).`;
    } else if (id === 'organize') {
      outBytes = await organizePdf(state.files[0].bytes, state.organizePages);
      filename = `${base}_organized.pdf`;
      summary = `Saved ${state.organizePages.length} organized pages (${formatBytes(outBytes.byteLength)}).`;
    } else if (id === 'compress') {
      const level = document.querySelector('input[name="compress-level"]:checked').value;
      const before = state.files[0].size;
      outBytes = await compressPdf(state.files[0].bytes, {
        level,
        rasterizePages: rasterizePdfWithPdfJs,
      });
      filename = `${base}_compressed.pdf`;
      const savedPct = Math.round(((before - outBytes.byteLength) / before) * 100);
      summary = `Original: ${formatBytes(before)} → Compressed: ${formatBytes(outBytes.byteLength)}${savedPct > 0 ? ` (${savedPct}% smaller)` : ''}.`;
    } else if (id === 'pdf-to-jpg') {
      const fmt = document.getElementById('opt-img-format').value;
      const scale = Number.parseFloat(document.getElementById('opt-img-scale').value) || 2;
      const ext = fmt === 'png' ? 'png' : 'jpg';
      const mime = fmt === 'png' ? 'image/png' : 'image/jpeg';

      const loadingTask = pdfjsLib.getDocument({ data: state.files[0].bytes.slice() });
      const pdf = await loadingTask.promise;

      if (pdf.numPages === 1) {
        const page = await pdf.getPage(1);
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, 0.92));
        outBytes = new Uint8Array(await blob.arrayBuffer());
        filename = `${base}_page1.${ext}`;
        mimeType = mime;
        summary = `Converted 1 page to ${ext.toUpperCase()} (${formatBytes(outBytes.byteLength)}).`;
      } else {
        const zip = new JSZip();
        for (let p = 1; p <= pdf.numPages; p++) {
          const page = await pdf.getPage(p);
          const viewport = page.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
          const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, 0.92));
          zip.file(`${base}_page_${p}.${ext}`, new Uint8Array(await blob.arrayBuffer()));
        }
        outBytes = await zip.generateAsync({ type: 'uint8array' });
        filename = `${base}_images.zip`;
        mimeType = 'application/zip';
        summary = `Rendered ${pdf.numPages} pages as ${ext.toUpperCase()} in a ZIP (${formatBytes(outBytes.byteLength)}).`;
      }
    } else if (id === 'jpg-to-pdf') {
      const pageSize = document.getElementById('opt-page-size').value;
      const margin = Number.parseInt(document.getElementById('opt-margin').value, 10) || 0;
      const prepared = [];
      for (const item of state.files) {
        prepared.push(await convertImageFileToJpgOrPngBytes(item));
      }
      outBytes = await imagesToPdf(prepared, { pageSize, margin });
      filename = `${base}_images.pdf`;
      summary = `Combined ${state.files.length} image${state.files.length > 1 ? 's' : ''} into a PDF (${formatBytes(outBytes.byteLength)}).`;
    } else if (id === 'rotate') {
      const angle = Number.parseInt(document.getElementById('opt-rotate-angle').value, 10) || 90;
      const ranges = document.getElementById('opt-rotate-ranges').value;
      outBytes = await rotatePdf(state.files[0].bytes, { angle, ranges });
      filename = `${base}_rotated.pdf`;
      summary = `Rotated PDF pages by ${angle}° (${formatBytes(outBytes.byteLength)}).`;
    } else if (id === 'watermark') {
      const text = document.getElementById('opt-wm-text').value;
      const fontSize = Number.parseInt(document.getElementById('opt-wm-size').value, 10) || 48;
      const opacity = (Number.parseInt(document.getElementById('opt-wm-opacity').value, 10) || 25) / 100;
      const rotation = Number.parseInt(document.getElementById('opt-wm-angle').value, 10) || 45;
      outBytes = await watermarkPdf(state.files[0].bytes, { text, fontSize, opacity, rotation });
      filename = `${base}_watermarked.pdf`;
      summary = `Stamped "${text}" watermark (${formatBytes(outBytes.byteLength)}).`;
    } else if (id === 'page-numbers') {
      const position = document.getElementById('opt-pn-position').value;
      const format = document.getElementById('opt-pn-format').value;
      const startFrom = Number.parseInt(document.getElementById('opt-pn-start').value, 10) || 1;
      outBytes = await addPageNumbersPdf(state.files[0].bytes, { position, format, startFrom });
      filename = `${base}_numbered.pdf`;
      summary = `Added page numbers (${formatBytes(outBytes.byteLength)}).`;
    }

    state.result = { filename, bytes: outBytes, mimeType, summary };
    resultHeading.textContent = `${state.tool.title} complete!`;
    resultDetails.textContent = `${filename} — ${summary}`;
    downloadBtn.textContent = `Download ${filename}`;
    setStage('result');
    triggerDownload();
  } catch (err) {
    showError(err?.message || 'An error occurred while processing the PDF.');
  } finally {
    processBtn.disabled = false;
    processBtn.textContent = originalLabel;
  }
}

function triggerDownload() {
  if (!state.result) return;
  const blob = new Blob([state.result.bytes], { type: state.result.mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = state.result.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// Event listeners
document.getElementById('brand-home-link').addEventListener('click', (e) => {
  e.preventDefault();
  window.history.replaceState({}, '', 'workspace.html');
  renderHome();
});

document.getElementById('nav-all-tools').addEventListener('click', () => {
  window.history.replaceState({}, '', 'workspace.html');
  renderHome();
});

document.querySelectorAll('.nav-link[data-tool]').forEach((btn) => {
  btn.addEventListener('click', () => openTool(btn.dataset.tool));
});

selectFilesBtn.addEventListener('click', () => {
  fileInput.value = '';
  fileInput.click();
});

addMoreBtn.addEventListener('click', () => {
  fileInput.value = '';
  fileInput.click();
});

clearFilesBtn.addEventListener('click', () => {
  state.files = [];
  state.organizePages = [];
  showError('');
  setStage('dropzone');
});

sortAzBtn.addEventListener('click', () => {
  state.files.sort((a, b) => a.name.localeCompare(b.name));
  renderEditorItems();
});

sortZaBtn.addEventListener('click', () => {
  state.files.sort((a, b) => b.name.localeCompare(a.name));
  renderEditorItems();
});

fileInput.addEventListener('change', (e) => handleSelectedFiles(e.target.files));

// Full-canvas drag and drop
['dragenter', 'dragover'].forEach((evtName) => {
  toolView.addEventListener(evtName, (e) => {
    e.preventDefault();
    toolView.classList.add('drag-over');
  });
});

['dragleave', 'drop'].forEach((evtName) => {
  toolView.addEventListener(evtName, (e) => {
    e.preventDefault();
    toolView.classList.remove('drag-over');
  });
});

toolView.addEventListener('drop', (e) => {
  if (e.dataTransfer?.files?.length) {
    handleSelectedFiles(e.dataTransfer.files);
  }
});

processBtn.addEventListener('click', runTool);
downloadBtn.addEventListener('click', triggerDownload);
document.getElementById('restart-tool-btn').addEventListener('click', () => openTool(state.tool.id));
document.getElementById('back-home-btn').addEventListener('click', () => {
  window.history.replaceState({}, '', 'workspace.html');
  renderHome();
});

// Initialize route from URL
const initialTool = new URLSearchParams(window.location.search).get('tool');
if (initialTool) {
  openTool(initialTool);
} else {
  renderHome();
}
