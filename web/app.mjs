import {
  DEFAULT_WATERMARK_TEXT,
  PRESETS,
  applyAntiParseShield,
  embedBlindWatermark,
  extractBlindWatermark,
  injectPngCopyrightChunks,
  readPngTextChunks,
  renderVisibleWatermarkCanvas,
} from './shield-core.mjs';

const STORAGE_KEY = 'pixelshield.prefs.v1';

const state = {
  activeTab: 'shield',
  presetId: 'balanced',
  watermarkText: DEFAULT_WATERMARK_TEXT,
  blindId: '',
  visibleOpacity: PRESETS.balanced.visibleOpacity,
  visibleDensity: PRESETS.balanced.visibleDensity,
  edgeNoise: PRESETS.balanced.edgeNoise,
  hatchAmp: PRESETS.balanced.hatchAmp,
  chromaShift: PRESETS.balanced.chromaShift,
  waveAmp: PRESETS.balanced.waveAmp,
  guilloche: PRESETS.balanced.guilloche,
  blindEnabled: true,
  blindStrength: PRESETS.balanced.blindStrength,
  format: 'image/png',
  sourceImage: null, // HTMLImageElement
  sourceName: 'image',
  sourceUrl: '',
  outputBlob: null,
  outputUrl: '',
  outputWidth: 0,
  outputHeight: 0,
  processing: false,
  reprocessTimer: null,
};

const $ = (id) => document.getElementById(id);

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    if (saved.watermarkText) state.watermarkText = String(saved.watermarkText).slice(0, 80);
    if (saved.blindId) state.blindId = String(saved.blindId).slice(0, 32);
    if (saved.presetId && PRESETS[saved.presetId]) applyPresetValues(saved.presetId, false);
    if (saved.format === 'image/webp' || saved.format === 'image/png') state.format = saved.format;
  } catch {}
}

function savePrefs() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      watermarkText: state.watermarkText,
      blindId: state.blindId,
      presetId: state.presetId,
      format: state.format,
    }));
  } catch {}
}

function applyPresetValues(presetId, syncUi = true) {
  const p = PRESETS[presetId] || PRESETS.balanced;
  state.presetId = p.id;
  state.visibleOpacity = p.visibleOpacity;
  state.visibleDensity = p.visibleDensity;
  state.edgeNoise = p.edgeNoise;
  state.hatchAmp = p.hatchAmp;
  state.chromaShift = p.chromaShift;
  state.waveAmp = p.waveAmp;
  state.guilloche = p.guilloche;
  state.blindEnabled = p.blindEnabled;
  state.blindStrength = p.blindStrength;
  if (syncUi) syncControlInputs();
}

function syncControlInputs() {
  $('watermarkInput').value = state.watermarkText;
  $('blindIdInput').value = state.blindId;
  $('opacityRange').value = Math.round(state.visibleOpacity * 100);
  $('opacityVal').textContent = `${Math.round(state.visibleOpacity * 100)}%`;
  $('noiseRange').value = Math.round(state.edgeNoise);
  $('noiseVal').textContent = `${Math.round(state.edgeNoise)}`;
  $('densityRange').value = Math.round(state.visibleDensity * 100);
  $('densityVal').textContent = `${state.visibleDensity.toFixed(2)}x`;
  $('blindToggle').checked = state.blindEnabled;
  $('guillocheToggle').checked = state.guilloche;
  $('formatSelect').value = state.format;
  for (const btn of document.querySelectorAll('.preset-btn')) {
    btn.classList.toggle('active', btn.dataset.preset === state.presetId);
  }
  const p = PRESETS[state.presetId] || PRESETS.balanced;
  $('advSummary').textContent = `高级微调与技术边界（${p.shortDesc}）`;
}

function formatBytes(n) {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(2)} MB`;
}

function loadFileToImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('无法读取该图片，请确认是常见图片格式（PNG/JPG/WebP）'));
    };
    img.src = url;
  });
}

function deriveBlindPayload() {
  const custom = state.blindId.trim();
  if (custom) return custom;
  const wm = state.watermarkText.trim().replace(/^©\s*/, '');
  const encoder = new TextEncoder();
  let trimmed = wm || 'PixelShield';
  // Keep within 32 UTF-8 bytes cleanly.
  while (encoder.encode(trimmed).length > 32 && trimmed.length > 1) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed;
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('图片编码失败'));
    }, mime, quality);
  });
}

async function processCurrentImage({ scrollOnFirst = false } = {}) {
  if (!state.sourceImage) return;
  state.processing = true;
  const t0 = performance.now();
  const img = state.sourceImage;
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  try {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);

    // Layer 1: Anti-Parse / Anti-Trace Pixel Shield
    const imgData = ctx.getImageData(0, 0, w, h);
    const shielded = applyAntiParseShield(imgData.data, w, h, {
      edgeNoise: state.edgeNoise,
      hatchAmp: state.hatchAmp,
      chromaShift: state.chromaShift,
      waveAmp: state.waveAmp,
      watermarkText: state.watermarkText,
    });
    imgData.data.set(shielded);
    ctx.putImageData(imgData, 0, 0);

    // Layer 2: Visible Anti-Removal Copyright Mesh
    renderVisibleWatermarkCanvas(ctx, w, h, {
      watermarkText: state.watermarkText,
      visibleOpacity: state.visibleOpacity,
      visibleDensity: state.visibleDensity,
      fontSizeRatio: (PRESETS[state.presetId] || PRESETS.balanced).fontSizeRatio,
      guilloche: state.guilloche,
    });

    // Layer 3: Invisible 8x8 2D-DCT Blind Watermark (applied AFTER visible layer so visible strokes don't erase it)
    let blindMeta = null;
    const blindPayload = deriveBlindPayload();
    if (state.blindEnabled && blindPayload) {
      const postData = ctx.getImageData(0, 0, w, h);
      const res = embedBlindWatermark(postData.data, w, h, blindPayload, {
        strength: state.blindStrength,
      });
      postData.data.set(res.rgba);
      ctx.putImageData(postData, 0, 0);
      blindMeta = { payload: blindPayload, repeats: res.repeats };
    }

    // Layer 4: Zero-EXIF export + PNG iTXt Copyright & W3C TDM-Reservation injection
    let outBlob = await canvasToBlob(canvas, state.format, state.format === 'image/webp' ? 0.92 : undefined);
    if (state.format === 'image/png') {
      const rawBuf = new Uint8Array(await outBlob.arrayBuffer());
      const taggedBuf = injectPngCopyrightChunks(rawBuf, {
        copyright: state.watermarkText || DEFAULT_WATERMARK_TEXT,
        preset: state.presetId,
        blindId: blindMeta ? blindMeta.payload : '',
      });
      outBlob = new Blob([taggedBuf], { type: 'image/png' });
    }

    if (state.outputUrl) URL.revokeObjectURL(state.outputUrl);
    state.outputBlob = outBlob;
    state.outputUrl = URL.createObjectURL(outBlob);
    state.outputWidth = w;
    state.outputHeight = h;

    const elapsedMs = Math.max(1, Math.round(performance.now() - t0));
    const wasHidden = $('resultCard').hidden;
    $('resultCard').hidden = false;
    $('previewImg').src = state.outputUrl;
    $('comparePill').textContent = '已加盾预览';

    const layers = [
      state.edgeNoise > 0 ? '反解析像素干扰' : '',
      state.visibleOpacity > 0.005 && state.watermarkText.trim() ? '抗去除版权水印' : '',
      blindMeta ? `DCT盲水印(${blindMeta.repeats}x冗余)` : '',
      state.format === 'image/png' ? '去EXIF+版权元数据' : '去EXIF',
    ].filter(Boolean);

    $('resultMetaText').textContent = `${w}×${h} · ${formatBytes(outBlob.size)} · 耗时 ${elapsedMs}ms · ${layers.join(' + ')}`;
    $('copyBtn').disabled = false;
    $('downloadBtn').disabled = false;

    if (scrollOnFirst && wasHidden) {
      $('resultCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  } catch (err) {
    showToast(`处理失败：${err?.message || err}`);
  } finally {
    state.processing = false;
  }
}

function scheduleReprocess() {
  if (!state.sourceImage) return;
  clearTimeout(state.reprocessTimer);
  state.reprocessTimer = setTimeout(() => {
    void processCurrentImage({ scrollOnFirst: false });
  }, 160);
}

async function handleIncomingShieldFile(file) {
  if (!file || !file.type.startsWith('image/')) {
    showToast('请粘贴或选择图片文件（PNG / JPG / WebP）');
    return;
  }
  try {
    const { img, url } = await loadFileToImage(file);
    if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
    state.sourceImage = img;
    state.sourceUrl = url;
    const rawName = String(file.name || 'pasted-image').replace(/\.[^.]+$/, '');
    state.sourceName = rawName || 'image';
    await processCurrentImage({ scrollOnFirst: true });
    showToast('加盾完成，可直接复制或下载');
  } catch (err) {
    showToast(err?.message || '图片加载失败');
  }
}

async function handleCopyOutput() {
  if (!state.outputBlob) return;
  try {
    // Clipboard API requires image/png in most browsers; convert on the fly if user picked WebP.
    let pngBlob = state.outputBlob;
    if (pngBlob.type !== 'image/png') {
      const { img, url } = await loadFileToImage(pngBlob);
      try {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext('2d').drawImage(img, 0, 0);
        pngBlob = await canvasToBlob(c, 'image/png');
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    if (!navigator.clipboard || typeof window.ClipboardItem === 'undefined') {
      throw new Error('当前浏览器不支持一键复制图片，请右键图片复制或点击下载');
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
    showToast('✅ 已复制到剪贴板，可直接 Ctrl+V 粘贴使用');
  } catch (err) {
    showToast(`复制受限：${err?.message || '请右键图片复制或点下载'}`);
  }
}

function handleDownloadOutput() {
  if (!state.outputUrl || !state.outputBlob) return;
  const ext = state.format === 'image/webp' ? 'webp' : 'png';
  const a = document.createElement('a');
  a.href = state.outputUrl;
  a.download = `${state.sourceName}-pixelshield.${ext}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast('⬇️ 已开始下载');
}

async function handlePasteButtonClick() {
  if (!navigator.clipboard?.read) {
    showToast('请直接按 Ctrl+V（Mac 按 ⌘+V）粘贴截图或图片');
    return;
  }
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const imgType = item.types.find((t) => t.startsWith('image/'));
      if (imgType) {
        const blob = await item.getType(imgType);
        const file = new File([blob], 'clipboard.png', { type: imgType });
        if (state.activeTab === 'verify') await handleIncomingVerifyFile(file);
        else await handleIncomingShieldFile(file);
        return;
      }
    }
    showToast('剪贴板中没有图片，请先截图或复制一张图片');
  } catch {
    showToast('请直接按 Ctrl+V（Mac 按 ⌘+V）粘贴图片');
  }
}

// --- Verify Tab: Extract Blind DCT Watermark + PNG Copyright Metadata ---

async function handleIncomingVerifyFile(file) {
  if (!file || !file.type.startsWith('image/')) {
    showToast('请粘贴或上传需要验权的图片');
    return;
  }
  const box = $('verifyResult');
  box.innerHTML = '<div class="verify-box"><div class="verify-label">正在提取频域盲水印与版权元数据…</div></div>';
  try {
    const rawBytes = new Uint8Array(await file.arrayBuffer());
    const pngMeta = readPngTextChunks(rawBytes);

    const { img, url } = await loadFileToImage(file);
    let blindRes;
    try {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      blindRes = extractBlindWatermark(data, c.width, c.height);
    } finally {
      URL.revokeObjectURL(url);
    }

    const esc = (s) => String(s || '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

    const blindHtml = blindRes.found
      ? `<div class="verify-box ok">
          <div class="verify-label">✅ 检测到 2D-DCT 频域盲水印（多数投票置信度 ${blindRes.confidence}% · 冗余 ${blindRes.repeats}x）</div>
          <div class="verify-val">${esc(blindRes.text)}</div>
        </div>`
      : `<div class="verify-box warn">
          <div class="verify-label">未检测到 PixelShield 频域盲水印（已扫描 ${blindRes.totalBlocks} 个 8×8 频域块）</div>
          <div style="font-size:12.5px;color:#64748b;">可能未开启盲水印，或图片被极度裁切/强二次压缩。</div>
        </div>`;

    const metaEntries = Object.entries(pngMeta);
    const metaHtml = metaEntries.length > 0
      ? `<div class="verify-box">
          <div class="verify-label">PNG 版权元数据块（iTXt / tEXt）</div>
          <table class="meta-table">${metaEntries.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>
        </div>`
      : `<div class="verify-box">
          <div class="verify-label">PNG 版权元数据块</div>
          <div style="font-size:12.5px;color:#64748b;">未发现 PNG 版权块（非 PNG 或已被社交平台剥离元数据；此时优先依赖上方频域盲水印存证）。</div>
        </div>`;

    box.innerHTML = blindHtml + metaHtml;
  } catch (err) {
    box.innerHTML = `<div class="verify-box warn"><div class="verify-val">验权失败：${String(err?.message || err)}</div></div>`;
  }
}

// --- Event Wiring ---

function switchTab(tab) {
  state.activeTab = tab === 'verify' ? 'verify' : 'shield';
  $('tabShield').classList.toggle('active', state.activeTab === 'shield');
  $('tabVerify').classList.toggle('active', state.activeTab === 'verify');
  $('panelShield').hidden = state.activeTab !== 'shield';
  $('panelVerify').hidden = state.activeTab !== 'verify';
}

function wireDropzone(zoneEl, inputEl, handler) {
  zoneEl.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    inputEl.click();
  });
  zoneEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inputEl.click(); }
  });
  inputEl.addEventListener('change', () => {
    const file = inputEl.files?.[0];
    if (file) void handler(file);
    inputEl.value = '';
  });
  for (const ev of ['dragenter', 'dragover']) {
    zoneEl.addEventListener(ev, (e) => { e.preventDefault(); zoneEl.classList.add('drag-over'); });
  }
  for (const ev of ['dragleave', 'drop']) {
    zoneEl.addEventListener(ev, (e) => { e.preventDefault(); zoneEl.classList.remove('drag-over'); });
  }
  zoneEl.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) void handler(file);
  });
}

function init() {
  loadPrefs();
  syncControlInputs();

  $('tabShield').addEventListener('click', () => switchTab('shield'));
  $('tabVerify').addEventListener('click', () => switchTab('verify'));

  wireDropzone($('shieldDropzone'), $('shieldFileInput'), handleIncomingShieldFile);
  wireDropzone($('verifyDropzone'), $('verifyFileInput'), handleIncomingVerifyFile);

  $('uploadBtn').addEventListener('click', () => $('shieldFileInput').click());
  $('pasteBtn').addEventListener('click', () => void handlePasteButtonClick());
  $('verifyUploadBtn').addEventListener('click', () => $('verifyFileInput').click());
  $('verifyPasteBtn').addEventListener('click', () => void handlePasteButtonClick());

  // Global paste anywhere on the page!
  document.addEventListener('paste', (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imgItem = items.find((it) => it.type.startsWith('image/'));
    if (!imgItem) return;
    const file = imgItem.getAsFile();
    if (!file) return;
    e.preventDefault();
    if (state.activeTab === 'verify') void handleIncomingVerifyFile(file);
    else void handleIncomingShieldFile(file);
  });

  $('watermarkInput').addEventListener('input', (e) => {
    state.watermarkText = e.target.value;
    savePrefs();
    scheduleReprocess();
  });

  $('blindIdInput').addEventListener('input', (e) => {
    state.blindId = e.target.value;
    savePrefs();
    scheduleReprocess();
  });

  for (const btn of document.querySelectorAll('.preset-btn')) {
    btn.addEventListener('click', () => {
      applyPresetValues(btn.dataset.preset, true);
      savePrefs();
      scheduleReprocess();
    });
  }

  $('opacityRange').addEventListener('input', (e) => {
    state.visibleOpacity = Number(e.target.value) / 100;
    $('opacityVal').textContent = `${e.target.value}%`;
    scheduleReprocess();
  });

  $('noiseRange').addEventListener('input', (e) => {
    state.edgeNoise = Number(e.target.value);
    state.hatchAmp = Math.round((state.edgeNoise * 0.45) * 10) / 10;
    $('noiseVal').textContent = `${e.target.value}`;
    scheduleReprocess();
  });

  $('densityRange').addEventListener('input', (e) => {
    state.visibleDensity = Number(e.target.value) / 100;
    $('densityVal').textContent = `${state.visibleDensity.toFixed(2)}x`;
    scheduleReprocess();
  });

  $('blindToggle').addEventListener('change', (e) => {
    state.blindEnabled = e.target.checked;
    scheduleReprocess();
  });

  $('guillocheToggle').addEventListener('change', (e) => {
    state.guilloche = e.target.checked;
    scheduleReprocess();
  });

  $('formatSelect').addEventListener('change', (e) => {
    state.format = e.target.value;
    savePrefs();
    scheduleReprocess();
  });

  $('copyBtn').addEventListener('click', () => void handleCopyOutput());
  $('downloadBtn').addEventListener('click', () => handleDownloadOutput());

  // Press-and-hold compare with original image.
  const showOriginal = () => {
    if (!state.sourceUrl) return;
    $('previewImg').src = state.sourceUrl;
    $('comparePill').textContent = '原图对比中';
  };
  const showShielded = () => {
    if (!state.outputUrl) return;
    $('previewImg').src = state.outputUrl;
    $('comparePill').textContent = '已加盾预览';
  };
  const cmpBtn = $('compareBtn');
  cmpBtn.addEventListener('pointerdown', showOriginal);
  cmpBtn.addEventListener('pointerup', showShielded);
  cmpBtn.addEventListener('pointerleave', showShielded);
  cmpBtn.addEventListener('pointercancel', showShielded);
}

init();
