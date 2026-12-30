import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PRESETS,
  applyAntiParseShield,
  embedBlindWatermark,
  extractBlindWatermark,
  injectPngCopyrightChunks,
  isPngBytes,
  mulberry32,
  readPngTextChunks,
} from '../web/shield-core.mjs';

function makeGradientRgba(w, h) {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      buf[i] = Math.round((x / w) * 220 + 20);
      buf[i + 1] = Math.round((y / h) * 200 + 30);
      buf[i + 2] = Math.round(((x + y) / (w + h)) * 180 + 40);
      buf[i + 3] = 255;
    }
  }
  return buf;
}

function makeSolidRgba(w, h, r, g, b) {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = 255;
  }
  return buf;
}

function meanAbsDiff(a, b) {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < a.length; i += 4) {
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    count += 3;
  }
  return sum / count;
}

test('applyAntiParseShield produces deterministic bounded perturbations scaling with preset strength', () => {
  const w = 160;
  const h = 120;
  const src = makeGradientRgba(w, h);
  // Add sharp vertical text-like edge lines in the center
  for (let y = 20; y < 100; y += 1) {
    for (let x = 60; x < 64; x += 1) {
      const idx = (y * w + x) * 4;
      src[idx] = 10; src[idx + 1] = 10; src[idx + 2] = 10;
    }
  }

  const lightA = applyAntiParseShield(src, w, h, { ...PRESETS.light, watermarkText: 'test-seed' });
  const lightB = applyAntiParseShield(src, w, h, { ...PRESETS.light, watermarkText: 'test-seed' });
  assert.deepEqual(lightA, lightB, 'Same seed must produce deterministic shield');

  const balanced = applyAntiParseShield(src, w, h, { ...PRESETS.balanced, watermarkText: 'test-seed' });
  const strong = applyAntiParseShield(src, w, h, { ...PRESETS.strong, watermarkText: 'test-seed' });

  const dLight = meanAbsDiff(src, lightA);
  const dBalanced = meanAbsDiff(src, balanced);
  const dStrong = meanAbsDiff(src, strong);

  assert.ok(dLight > 0.5 && dLight < 8, `Expected light diff in (0.5, 8), got ${dLight}`);
  assert.ok(dBalanced > dLight, `Expected balanced (${dBalanced}) > light (${dLight})`);
  assert.ok(dStrong > dBalanced, `Expected strong (${dStrong}) > balanced (${dBalanced})`);
  // Alpha channel preserved
  for (let i = 3; i < strong.length; i += 4) assert.equal(strong[i], 255);
});

test('8x8 2D-DCT blind watermark round-trips UTF-8 Chinese + ASCII on photos and pure-white slides and survives noise', () => {
  const w = 320;
  const h = 240;
  const payload = '© DemoAuthor·PixelShield';

  // 1. Clean unwatermarked image must return found=false (no false positive)
  const cleanPhoto = makeGradientRgba(w, h);
  assert.equal(extractBlindWatermark(cleanPhoto, w, h).found, false);

  // 2. Embed after AntiParse shield on photo
  const shielded = applyAntiParseShield(cleanPhoto, w, h, PRESETS.balanced);
  const embedded = embedBlindWatermark(shielded, w, h, payload, { strength: PRESETS.balanced.blindStrength });
  assert.ok(embedded.repeats >= 4, `Expected >=4 block repeats, got ${embedded.repeats}`);
  const extracted = extractBlindWatermark(embedded.rgba, w, h);
  assert.equal(extracted.found, true);
  assert.equal(extracted.text, payload);
  assert.ok(extracted.confidence >= 95, `Expected >=95% confidence, got ${extracted.confidence}`);

  // 3. Survives simulated lossy compression / random ±8 noise
  const noisy = new Uint8ClampedArray(embedded.rgba);
  const rand = mulberry32(42);
  for (let i = 0; i < noisy.length; i += 4) {
    const n = Math.round((rand() * 2 - 1) * 8);
    noisy[i] = Math.max(0, Math.min(255, noisy[i] + n));
    noisy[i + 1] = Math.max(0, Math.min(255, noisy[i + 1] + n));
    noisy[i + 2] = Math.max(0, Math.min(255, noisy[i + 2] + n));
  }
  const extractedNoisy = extractBlindWatermark(noisy, w, h);
  assert.equal(extractedNoisy.found, true);
  assert.equal(extractedNoisy.text, payload);
  assert.ok(extractedNoisy.confidence >= 80, `Expected >=80% confidence after noise, got ${extractedNoisy.confidence}`);

  // 4. Works even on pure-white background slides (255,255,255)
  const whiteSlide = makeSolidRgba(w, h, 255, 255, 255);
  const embeddedWhite = embedBlindWatermark(whiteSlide, w, h, 'PS-WHITE-2026', { strength: 28 });
  const extractedWhite = extractBlindWatermark(embeddedWhite.rgba, w, h);
  assert.equal(extractedWhite.found, true);
  assert.equal(extractedWhite.text, 'PS-WHITE-2026');
});

test('injectPngCopyrightChunks embeds spec-compliant UTF-8 iTXt copyright & TDM-Reservation metadata', () => {
  // Minimal valid 1x1 PNG (base64)
  const minimalPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  assert.equal(isPngBytes(minimalPng), true);

  const tagged = injectPngCopyrightChunks(minimalPng, {
    copyright: '© 版权所有 · 禁止AI解析与二改',
    preset: 'balanced',
    blindId: 'PS:demo-author',
  });
  assert.equal(isPngBytes(tagged), true);
  assert.ok(tagged.length > minimalPng.length);

  const parsed = readPngTextChunks(tagged);
  assert.equal(parsed.Copyright, '© 版权所有 · 禁止AI解析与二改');
  assert.equal(parsed['TDM-Reservation'], '1');
  assert.equal(parsed['PixelShield-Preset'], 'balanced');
  assert.equal(parsed['PixelShield-BlindID'], 'PS:demo-author');
  assert.ok(parsed['AI-Usage'].includes('Prohibited'));
});
