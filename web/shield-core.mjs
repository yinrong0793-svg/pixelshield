/**
 * PixelShield Core — 100% pure-JS client-side image protection & blind watermark engine.
 * Zero AI calls, zero external dependencies, works identically in Browser & Node.js.
 *
 * Four programmatic defense layers:
 *   1. Anti-Parse / Anti-Trace Pixel Shield (edge-adaptive micro-noise, chromatic micro-shear,
 *      diagonal frequency hatching, optional subtle geometric micro-wave)
 *   2. Visible Anti-Removal Copyright Mesh (jittered dual-tone tiled text + guilloche micro-lines)
 *   3. Frequency-Domain Blind Watermark (8x8 orthonormal 2D-DCT differential mid-frequency
 *      basis projection (2,3)-(3,2) with CRC-8 + majority voting — fast & compression-resilient)
 *   4. Zero-EXIF + PNG tEXt Copyright / W3C TDM-Reservation / AI-Usage Metadata Injector
 */

export const PRESETS = {
  light: {
    id: 'light',
    label: '轻度保真',
    shortDesc: '保画质 · 轻水印 + 频域盲水印 + 版权元数据',
    visibleOpacity: 0.14,
    visibleDensity: 0.85,
    fontSizeRatio: 0.028,
    guilloche: false,
    edgeNoise: 5,
    hatchAmp: 2.5,
    chromaShift: 0,
    waveAmp: 0,
    blindEnabled: true,
    blindStrength: 22,
  },
  balanced: {
    id: 'balanced',
    label: '平衡防护（推荐）',
    shortDesc: '防扣图/防转编辑 + 抗去斜纹 + 频域盲水印',
    visibleOpacity: 0.24,
    visibleDensity: 1.0,
    fontSizeRatio: 0.032,
    guilloche: true,
    edgeNoise: 12,
    hatchAmp: 5.5,
    chromaShift: 1,
    waveAmp: 0.55,
    blindEnabled: true,
    blindStrength: 30,
  },
  strong: {
    id: 'strong',
    label: '强防解析',
    shortDesc: '强边缘扰动 + 色偏微移 + 双层网纹 + 盲水印',
    visibleOpacity: 0.36,
    visibleDensity: 1.35,
    fontSizeRatio: 0.036,
    guilloche: true,
    edgeNoise: 22,
    hatchAmp: 10.5,
    chromaShift: 2,
    waveAmp: 1.35,
    blindEnabled: true,
    blindStrength: 38,
  },
};

export const DEFAULT_WATERMARK_TEXT = '© 版权所有 · 禁止AI解析与二改';

// --- Deterministic PRNG (Mulberry32) ---

export function hashString32(str) {
  let h = 2166136261 >>> 0;
  const s = String(str || '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clampByte = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

// --- Layer 1: Anti-Parse / Anti-Trace Pixel Shield ---

/**
 * Apply pure programmatic anti-parse / anti-vectorize / anti-inpaint perturbations
 * onto an RGBA Uint8ClampedArray (mutates a new buffer and returns it).
 */
export function applyAntiParseShield(srcRgba, width, height, opts = {}) {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const len = w * h * 4;
  if (!srcRgba || srcRgba.length < len) {
    throw new Error('Invalid RGBA buffer dimensions');
  }

  const edgeNoise = Math.max(0, Number(opts.edgeNoise ?? 12));
  const hatchAmp = Math.max(0, Number(opts.hatchAmp ?? 5.5));
  const chromaShift = Math.max(0, Math.min(4, Math.round(Number(opts.chromaShift ?? 1))));
  const waveAmp = Math.max(0, Math.min(3.5, Number(opts.waveAmp ?? 0.55)));
  const seed = hashString32(opts.seed || opts.watermarkText || DEFAULT_WATERMARK_TEXT);
  const rand = mulberry32(seed);

  const out = new Uint8ClampedArray(len);

  // Precompute subtle wave lookup tables so inner loop stays fast on 4K images.
  const waveFreqY = Math.max(24, Math.round(h / 14));
  const waveFreqX = Math.max(24, Math.round(w / 14));
  const phaseX = rand() * Math.PI * 2;
  const phaseY = rand() * Math.PI * 2;
  const dxByRow = new Float32Array(h);
  const dyByCol = new Float32Array(w);
  if (waveAmp > 0.05) {
    for (let y = 0; y < h; y += 1) dxByRow[y] = Math.sin((y / waveFreqY) * Math.PI * 2 + phaseX) * waveAmp;
    for (let x = 0; x < w; x += 1) dyByCol[x] = Math.cos((x / waveFreqX) * Math.PI * 2 + phaseY) * waveAmp;
  }

  // Pass 1: Subtle geometric micro-wave + chromatic micro-shear.
  const sampleChannel = (buf, fx, fy, ch) => {
    const x0 = fx < 0 ? 0 : fx >= w - 1 ? w - 1 : fx | 0;
    const y0 = fy < 0 ? 0 : fy >= h - 1 ? h - 1 : fy | 0;
    const x1 = x0 + 1 < w ? x0 + 1 : x0;
    const y1 = y0 + 1 < h ? y0 + 1 : y0;
    const tx = fx - x0;
    const ty = fy - y0;
    if (tx <= 0.001 && ty <= 0.001) return buf[(y0 * w + x0) * 4 + ch];
    const i00 = (y0 * w + x0) * 4 + ch;
    const i10 = (y0 * w + x1) * 4 + ch;
    const i01 = (y1 * w + x0) * 4 + ch;
    const i11 = (y1 * w + x1) * 4 + ch;
    const top = buf[i00] + (buf[i10] - buf[i00]) * tx;
    const bot = buf[i01] + (buf[i11] - buf[i01]) * tx;
    return top + (bot - top) * ty;
  };

  if (waveAmp > 0.05 || chromaShift > 0) {
    for (let y = 0; y < h; y += 1) {
      const dx = dxByRow[y];
      const bandShift = chromaShift > 0 ? (((y >> 3) & 1) === 0 ? chromaShift : -chromaShift) : 0;
      const rowOffset = y * w;
      for (let x = 0; x < w; x += 1) {
        const idx = (rowOffset + x) * 4;
        const sx = x + dx;
        const sy = y + dyByCol[x];
        if (waveAmp > 0.05) {
          out[idx] = clampByte(sampleChannel(srcRgba, sx + bandShift, sy, 0));
          out[idx + 1] = clampByte(sampleChannel(srcRgba, sx, sy, 1));
          out[idx + 2] = clampByte(sampleChannel(srcRgba, sx - bandShift, sy, 2));
          out[idx + 3] = srcRgba[idx + 3];
        } else {
          const rx = Math.max(0, Math.min(w - 1, x + bandShift));
          const bx = Math.max(0, Math.min(w - 1, x - bandShift));
          out[idx] = srcRgba[(rowOffset + rx) * 4];
          out[idx + 1] = srcRgba[idx + 1];
          out[idx + 2] = srcRgba[(rowOffset + bx) * 4 + 2];
          out[idx + 3] = srcRgba[idx + 3];
        }
      }
    }
  } else {
    out.set(srcRgba.subarray(0, len));
  }

  // Pass 2: Edge-adaptive adversarial-style micro-noise + diagonal high-frequency hatching.
  if (edgeNoise > 0 || hatchAmp > 0) {
    const luma = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < len; i += 4, p += 1) {
      luma[p] = (out[i] * 77 + out[i + 1] * 150 + out[i + 2] * 29) >> 8;
    }

    for (let y = 0; y < h; y += 1) {
      const row = y * w;
      const yPrev = y > 0 ? y - 1 : 0;
      const yNext = y + 1 < h ? y + 1 : h - 1;
      for (let x = 0; x < w; x += 1) {
        const p = row + x;
        const idx = p * 4;
        if (out[idx + 3] === 0) continue;

        const xPrev = x > 0 ? x - 1 : 0;
        const xNext = x + 1 < w ? x + 1 : w - 1;
        const gx = Math.abs(luma[row + xNext] - luma[row + xPrev]);
        const gy = Math.abs(luma[yNext * w + x] - luma[yPrev * w + x]);
        const edgeStrength = Math.min(1, (gx + gy) / 48);

        // Diagonal cross-hatch micro-texture breaks flat-color vectorization & naive OCR segmentation.
        const diag1 = ((x + y) & 3) === 0 ? 1 : ((x + y) & 3) === 2 ? -1 : 0;
        const diag2 = ((x - y + 1024) % 7) === 0 ? 0.65 : 0;
        const hatch = hatchAmp * (diag1 * 0.7 + diag2 * 0.5);

        // Concentrate higher-amplitude pseudo-random jitter along edges (text strokes, shapes, borders).
        const r = rand() * 2 - 1;
        const noiseScale = edgeNoise * (0.28 + 0.92 * edgeStrength);
        const delta = r * noiseScale + hatch;

        // Slight channel decorrelation resists monochrome de-noising filters.
        const rDelta = delta * 1.08;
        const gDelta = delta * 0.94;
        const bDelta = delta * 1.05;

        out[idx] = clampByte(out[idx] + rDelta);
        out[idx + 1] = clampByte(out[idx + 1] + gDelta);
        out[idx + 2] = clampByte(out[idx + 2] + bDelta);
      }
    }
  }

  return out;
}

// --- Layer 2: Visible Anti-Removal Copyright Mesh (Canvas 2D) ---

/**
 * Draw jittered dual-tone tiled copyright watermark & optional anti-inpaint guilloche micro-lines
 * directly onto a CanvasRenderingContext2D.
 */
export function renderVisibleWatermarkCanvas(ctx, width, height, opts = {}) {
  const text = String(opts.watermarkText ?? DEFAULT_WATERMARK_TEXT).trim();
  const opacity = Math.max(0, Math.min(0.85, Number(opts.visibleOpacity ?? 0.24)));
  if (!text || opacity <= 0.005) return;

  const density = Math.max(0.4, Math.min(2.2, Number(opts.visibleDensity ?? 1.0)));
  const fontSizeRatio = Math.max(0.015, Math.min(0.08, Number(opts.fontSizeRatio ?? 0.032)));
  const guilloche = opts.guilloche !== false;
  const seed = hashString32(`vis:${text}:${width}x${height}`);
  const rand = mulberry32(seed);

  const minDim = Math.min(width, height);
  const fontSize = Math.max(13, Math.min(54, Math.round(minDim * fontSizeRatio)));
  const fontSpec = `600 ${fontSize}px "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`;

  ctx.save();

  // Optional anti-inpaint security guilloche weave (breaks clean background cloning).
  if (guilloche) {
    const waveStep = Math.max(36, Math.round(minDim / (11 * density)));
    ctx.lineWidth = Math.max(0.8, minDim / 1100);
    for (let y = -waveStep; y < height + waveStep; y += waveStep) {
      const phase = rand() * Math.PI * 2;
      const amp = Math.max(4, waveStep * 0.16);
      ctx.beginPath();
      for (let x = 0; x <= width; x += 18) {
        const wy = y + Math.sin(x / 52 + phase) * amp;
        if (x === 0) ctx.moveTo(x, wy);
        else ctx.lineTo(x, wy);
      }
      ctx.strokeStyle = `rgba(255, 255, 255, ${(opacity * 0.34).toFixed(3)})`;
      ctx.stroke();

      ctx.beginPath();
      for (let x = 0; x <= width; x += 18) {
        const wy = y + 1.5 + Math.sin(x / 52 + phase + 0.5) * amp;
        if (x === 0) ctx.moveTo(x, wy);
        else ctx.lineTo(x, wy);
      }
      ctx.strokeStyle = `rgba(15, 23, 42, ${(opacity * 0.28).toFixed(3)})`;
      ctx.stroke();
    }
  }

  ctx.font = fontSpec;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const measured = Math.max(fontSize * 4, ctx.measureText(text).width);
  const stepX = Math.max(fontSize * 5, Math.round((measured + fontSize * 2.6) / density));
  const stepY = Math.max(fontSize * 2.8, Math.round((fontSize * 4.4) / density));

  // Cover expanded diagonal bounding box so rotated tiles reach all four corners.
  const pad = Math.hypot(width, height) * 0.35;
  let rowIdx = 0;
  for (let y = -pad; y < height + pad; y += stepY) {
    const stagger = (rowIdx & 1) ? stepX * 0.5 : 0;
    rowIdx += 1;
    for (let x = -pad + stagger; x < width + pad; x += stepX) {
      // Slight random angle + offset jitter defeats periodic FFT watermark removal.
      const jx = (rand() - 0.5) * fontSize * 0.9;
      const jy = (rand() - 0.5) * fontSize * 0.7;
      const angle = (-26 + (rand() - 0.5) * 6) * (Math.PI / 180);

      ctx.save();
      ctx.translate(x + jx, y + jy);
      ctx.rotate(angle);

      // Dual-tone dark outline + light core guarantees readability on both white & black photos.
      ctx.lineWidth = Math.max(1.5, fontSize * 0.09);
      ctx.strokeStyle = `rgba(15, 23, 42, ${(opacity * 0.78).toFixed(3)})`;
      ctx.strokeText(text, 0, 0);

      ctx.fillStyle = `rgba(255, 255, 255, ${(opacity * 0.95).toFixed(3)})`;
      ctx.fillText(text, 0, 0);
      ctx.restore();
    }
  }

  ctx.restore();
}

// --- Layer 3: Invisible 8x8 2D-DCT Differential Blind Watermark ---

const DCT_MAGIC = [0xa5, 0x5a]; // 16-bit sync header
const MAX_BLIND_PAYLOAD_BYTES = 32;

function buildDctBasis(u, v) {
  const basis = new Float64Array(64);
  const au = u === 0 ? Math.SQRT1_2 * 0.5 : 0.5;
  const av = v === 0 ? Math.SQRT1_2 * 0.5 : 0.5;
  for (let y = 0; y < 8; y += 1) {
    const cy = Math.cos(((2 * y + 1) * u * Math.PI) / 16);
    for (let x = 0; x < 8; x += 1) {
      const cx = Math.cos(((2 * x + 1) * v * Math.PI) / 16);
      basis[y * 8 + x] = au * av * cy * cx;
    }
  }
  return basis;
}

const BASIS_23 = buildDctBasis(2, 3);
const BASIS_32 = buildDctBasis(3, 2);
const DIFF_BASIS = new Float64Array(64);
for (let i = 0; i < 64; i += 1) DIFF_BASIS[i] = BASIS_23[i] - BASIS_32[i];

function crc8(bytes) {
  let crc = 0x00;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b += 1) {
      crc = (crc & 0x80) ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

export function encodeBlindPayloadBits(text) {
  const encoder = new TextEncoder();
  let raw = encoder.encode(String(text || '').trim());
  if (raw.length > MAX_BLIND_PAYLOAD_BYTES) {
    raw = raw.subarray(0, MAX_BLIND_PAYLOAD_BYTES);
  }
  const frame = new Uint8Array(2 + 1 + raw.length + 1);
  frame[0] = DCT_MAGIC[0];
  frame[1] = DCT_MAGIC[1];
  frame[2] = raw.length;
  frame.set(raw, 3);
  frame[3 + raw.length] = crc8(frame.subarray(2, 3 + raw.length));

  const bits = new Uint8Array(frame.length * 8);
  for (let i = 0; i < frame.length; i += 1) {
    for (let b = 0; b < 8; b += 1) {
      bits[i * 8 + b] = (frame[i] >> (7 - b)) & 1;
    }
  }
  return bits;
}

function bitsToBytes(bits, byteCount) {
  const out = new Uint8Array(byteCount);
  for (let i = 0; i < byteCount; i += 1) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) {
      val = (val << 1) | (bits[i * 8 + b] ? 1 : 0);
    }
    out[i] = val;
  }
  return out;
}

/**
 * Embed an invisible frequency-domain blind watermark into RGBA pixel data (in-place or copy).
 * Uses orthonormal mid-frequency DCT pair (2,3) vs (3,2) repeated across all 8x8 blocks.
 */
export function embedBlindWatermark(rgba, width, height, payloadText, { strength = 30 } = {}) {
  const w = Math.floor(width);
  const h = Math.floor(height);
  const bxCount = Math.floor(w / 8);
  const byCount = Math.floor(h / 8);
  const out = new Uint8ClampedArray(rgba);
  if (bxCount === 0 || byCount === 0) return { rgba: out, embeddedBlocks: 0, bitCount: 0, repeats: 0 };

  const cleanText = String(payloadText || '').trim();
  if (!cleanText) return { rgba: out, embeddedBlocks: 0, bitCount: 0, repeats: 0 };

  const bits = encodeBlindPayloadBits(cleanText);
  const bitCount = bits.length;
  const totalBlocks = bxCount * byCount;
  const margin = Math.max(8, Math.min(80, Number(strength) || 30));

  let blockIdx = 0;
  for (let by = 0; by < byCount; by += 1) {
    const y0 = by * 8;
    for (let bx = 0; bx < bxCount; bx += 1) {
      const x0 = bx * 8;
      const bit = bits[blockIdx % bitCount];
      blockIdx += 1;

      // Compute diff = <Y, BASIS_23 - BASIS_32>
      let diff = 0;
      let k = 0;
      for (let dy = 0; dy < 8; dy += 1) {
        const row = (y0 + dy) * w + x0;
        for (let dx = 0; dx < 8; dx += 1) {
          const idx = (row + dx) * 4;
          const lum = 0.299 * out[idx] + 0.587 * out[idx + 1] + 0.114 * out[idx + 2];
          diff += lum * DIFF_BASIS[k];
          k += 1;
        }
      }

      // Enforce diff >= +margin for bit=1, diff <= -margin for bit=0.
      let delta = 0;
      if (bit === 1 && diff < margin) delta = margin - diff;
      else if (bit === 0 && diff > -margin) delta = -margin - diff;
      if (delta === 0) continue;

      // Since ||DIFF_BASIS||^2 = ||B23||^2 + ||B32||^2 = 2, scale = delta / 2.
      const scale = delta * 0.5;
      k = 0;
      for (let dy = 0; dy < 8; dy += 1) {
        const row = (y0 + dy) * w + x0;
        for (let dx = 0; dx < 8; dx += 1) {
          const idx = (row + dx) * 4;
          const adj = scale * DIFF_BASIS[k];
          k += 1;
          out[idx] = clampByte(out[idx] + adj);
          out[idx + 1] = clampByte(out[idx + 1] + adj);
          out[idx + 2] = clampByte(out[idx + 2] + adj);
        }
      }
    }
  }

  return {
    rgba: out,
    embeddedBlocks: totalBlocks,
    bitCount,
    repeats: Math.floor(totalBlocks / bitCount),
  };
}

/**
 * Extract the hidden DCT blind watermark from an RGBA pixel buffer via multi-length
 * CRC-8 verified majority voting across all 8x8 blocks.
 */
export function extractBlindWatermark(rgba, width, height) {
  const w = Math.floor(width);
  const h = Math.floor(height);
  const bxCount = Math.floor(w / 8);
  const byCount = Math.floor(h / 8);
  const totalBlocks = bxCount * byCount;
  if (totalBlocks < 32) {
    return { found: false, text: '', confidence: 0, totalBlocks };
  }

  // Precompute per-block diff values once (super fast: O(pixels)).
  const diffs = new Float32Array(totalBlocks);
  let blockIdx = 0;
  for (let by = 0; by < byCount; by += 1) {
    const y0 = by * 8;
    for (let bx = 0; bx < bxCount; bx += 1) {
      const x0 = bx * 8;
      let diff = 0;
      let k = 0;
      for (let dy = 0; dy < 8; dy += 1) {
        const row = (y0 + dy) * w + x0;
        for (let dx = 0; dx < 8; dx += 1) {
          const idx = (row + dx) * 4;
          const lum = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
          diff += lum * DIFF_BASIS[k];
          k += 1;
        }
      }
      diffs[blockIdx] = diff;
      blockIdx += 1;
    }
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  let best = null;

  // Test candidate payload byte lengths (1..32 bytes => frame length 5..36 bytes).
  for (let payloadLen = 1; payloadLen <= MAX_BLIND_PAYLOAD_BYTES; payloadLen += 1) {
    const frameBytesLen = 4 + payloadLen;
    const bitCount = frameBytesLen * 8;
    if (totalBlocks < bitCount) break;

    const votes = new Float64Array(bitCount);
    const agree = new Uint32Array(bitCount);
    const counts = new Uint32Array(bitCount);

    for (let i = 0; i < totalBlocks; i += 1) {
      const pos = i % bitCount;
      const d = diffs[i];
      // Soft-clipped vote prevents a single extreme high-contrast block from dominating.
      const wVote = Math.max(-40, Math.min(40, d));
      votes[pos] += wVote;
      counts[pos] += 1;
    }

    const decodedBits = new Uint8Array(bitCount);
    for (let b = 0; b < bitCount; b += 1) {
      decodedBits[b] = votes[b] >= 0 ? 1 : 0;
    }

    const bytes = bitsToBytes(decodedBits, frameBytesLen);
    if (bytes[0] !== DCT_MAGIC[0] || bytes[1] !== DCT_MAGIC[1]) continue;
    if (bytes[2] !== payloadLen) continue;
    const expectedCrc = crc8(bytes.subarray(2, 3 + payloadLen));
    if (bytes[3 + payloadLen] !== expectedCrc) continue;

    // Calculate majority vote agreement ratio for confidence reporting.
    for (let i = 0; i < totalBlocks; i += 1) {
      const pos = i % bitCount;
      const bit = diffs[i] >= 0 ? 1 : 0;
      if (bit === decodedBits[pos]) agree[pos] += 1;
    }
    let agreeSum = 0;
    let totalCount = 0;
    for (let b = 0; b < bitCount; b += 1) {
      agreeSum += agree[b];
      totalCount += counts[b];
    }
    const confidence = totalCount > 0 ? Math.round((agreeSum / totalCount) * 1000) / 10 : 0;
    const text = decoder.decode(bytes.subarray(3, 3 + payloadLen));
    if (!best || confidence > best.confidence) {
      best = { found: true, text, confidence, payloadLen, repeats: Math.floor(totalBlocks / bitCount), totalBlocks };
    }
  }

  return best || { found: false, text: '', confidence: 0, totalBlocks };
}

// --- Layer 4: Pure-JS PNG tEXt Copyright & TDM/AI-Opt-Out Metadata Injector ---

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function writeU32BE(buf, offset, val) {
  buf[offset] = (val >>> 24) & 0xff;
  buf[offset + 1] = (val >>> 16) & 0xff;
  buf[offset + 2] = (val >>> 8) & 0xff;
  buf[offset + 3] = val & 0xff;
}

function readU32BE(buf, offset) {
  return ((buf[offset] << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3]) >>> 0;
}

function encodeLatin1(str) {
  const s = String(str || '');
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    out[i] = code <= 0xff ? code : 0x3f;
  }
  return out;
}

function buildPngItxtChunk(keyword, text) {
  // iTXt supports full UTF-8 (Chinese & symbols) per PNG spec:
  // keyword \0 compression_flag(0) compression_method(0) language_tag(\0) translated_keyword(\0) utf8_text
  const keyBytes = encodeLatin1(String(keyword || 'Comment').slice(0, 79));
  const valBytes = new TextEncoder().encode(String(text || ''));
  const dataLen = keyBytes.length + 5 + valBytes.length;
  const chunk = new Uint8Array(12 + dataLen);
  writeU32BE(chunk, 0, dataLen);
  chunk[4] = 0x69; chunk[5] = 0x54; chunk[6] = 0x58; chunk[7] = 0x74; // 'iTXt'
  let pos = 8;
  chunk.set(keyBytes, pos); pos += keyBytes.length;
  chunk[pos++] = 0; // null separator after keyword
  chunk[pos++] = 0; // uncompressed
  chunk[pos++] = 0; // compression method 0
  chunk[pos++] = 0; // empty language tag
  chunk[pos++] = 0; // empty translated keyword
  chunk.set(valBytes, pos);
  const crc = crc32(chunk.subarray(4, 8 + dataLen));
  writeU32BE(chunk, 8 + dataLen, crc);
  return chunk;
}

export function isPngBytes(bytes) {
  if (!bytes || bytes.length < 33) return false;
  for (let i = 0; i < 8; i += 1) if (bytes[i] !== PNG_SIG[i]) return false;
  return true;
}

/**
 * Inject standard PNG iTXt metadata chunks (Copyright, AI-Usage, TDM-Reservation, Software)
 * right before the first IDAT chunk, keeping the PNG 100% spec-compliant.
 */
export function injectPngCopyrightChunks(pngBytes, meta = {}) {
  const src = pngBytes instanceof Uint8Array ? pngBytes : new Uint8Array(pngBytes);
  if (!isPngBytes(src)) return src;

  const entries = [
    ['Copyright', String(meta.copyright || DEFAULT_WATERMARK_TEXT)],
    ['AI-Usage', 'Prohibited - No AI training, reverse parsing, or editable reconstruction'],
    ['TDM-Reservation', '1'],
    ['Software', 'PixelShield (Pure Programmatic Copyright Shield)'],
    ...(meta.preset ? [['PixelShield-Preset', String(meta.preset)]] : []),
    ...(meta.blindId ? [['PixelShield-BlindID', String(meta.blindId)]] : []),
  ];
  const extraChunks = entries.map(([k, v]) => buildPngItxtChunk(k, v));

  // Locate first IDAT chunk.
  let offset = 8;
  let insertAt = -1;
  while (offset + 12 <= src.length) {
    const len = readU32BE(src, offset);
    const type = String.fromCharCode(src[offset + 4], src[offset + 5], src[offset + 6], src[offset + 7]);
    if (type === 'IDAT') {
      insertAt = offset;
      break;
    }
    offset += 12 + len;
  }
  if (insertAt < 0) return src;

  const extraLen = extraChunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(src.length + extraLen);
  out.set(src.subarray(0, insertAt), 0);
  let pos = insertAt;
  for (const ch of extraChunks) {
    out.set(ch, pos);
    pos += ch.length;
  }
  out.set(src.subarray(insertAt), pos);
  return out;
}

/**
 * Read iTXt / tEXt copyright metadata chunks from a PNG byte array.
 */
export function readPngTextChunks(pngBytes) {
  const src = pngBytes instanceof Uint8Array ? pngBytes : new Uint8Array(pngBytes);
  const meta = {};
  if (!isPngBytes(src)) return meta;
  const decoder = new TextDecoder('utf-8', { fatal: false });

  let offset = 8;
  while (offset + 12 <= src.length) {
    const len = readU32BE(src, offset);
    const type = String.fromCharCode(src[offset + 4], src[offset + 5], src[offset + 6], src[offset + 7]);
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > src.length) break;

    if (type === 'iTXt' && len > 5) {
      let sep = dataStart;
      while (sep < dataEnd && src[sep] !== 0) sep += 1;
      const key = decoder.decode(src.subarray(dataStart, sep));
      const compFlag = src[sep + 1];
      if (compFlag === 0) {
        let p = sep + 3; // skip compFlag + compMethod
        while (p < dataEnd && src[p] !== 0) p += 1; p += 1; // skip language tag
        while (p < dataEnd && src[p] !== 0) p += 1; p += 1; // skip translated keyword
        if (p <= dataEnd) meta[key] = decoder.decode(src.subarray(p, dataEnd));
      }
    } else if (type === 'tEXt' && len > 1) {
      let sep = dataStart;
      while (sep < dataEnd && src[sep] !== 0) sep += 1;
      const key = decoder.decode(src.subarray(dataStart, sep));
      meta[key] = decoder.decode(src.subarray(sep + 1, dataEnd));
    }

    offset = dataEnd + 4;
  }
  return meta;
}
