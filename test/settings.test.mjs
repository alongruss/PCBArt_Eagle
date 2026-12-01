import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { sanitizeSettings, defaultSettings } from '../src/settings.js';

test('settings: missing or malformed input gives defaults', () => {
  for (const raw of [null, undefined, 42, 'x', [], { params: 'x', view: 7 }]) {
    assert.deepEqual(sanitizeSettings(raw), defaultSettings());
  }
});

test('settings: valid saved values round-trip', () => {
  const saved = {
    params: { ...defaultSettings().params, widthMm: 100, gridPx: 800, marginMm: 2, thicknessMm: 1.0, dither: true, preset: 'custom',
      tones: [{ bits: 0 }, { bits: 1 }, { bits: 5 }], thresholds: [80, 170] },
    view: { mode: 'backlit', mask: 'black', finish: 'hasl', light: 60 },
  };
  assert.deepEqual(sanitizeSettings(saved), saved);
});

test('settings: saved custom tones survive while a preset is in use', () => {
  const custom = { tones: [{ bits: 1 }, { bits: 4 }, { bits: 16 }], thresholds: [60, 120] };
  assert.deepEqual(sanitizeSettings({ params: { custom } }).params.custom, custom);
  assert.equal('custom' in sanitizeSettings({ params: { custom: { tones: 'x' } } }).params, false);
  assert.deepEqual(sanitizeSettings({ params: { custom: { tones: custom.tones, thresholds: ['<b>', 2] } } }).params.custom.thresholds, [85, 171]);
});

test('settings: markup in thresholds is rejected (stored XSS)', () => {
  const s = sanitizeSettings({ params: { thresholds: ['64"><img src=x onerror="alert(1)">', 85, 128, 171, 213] } });
  assert.ok(s.params.thresholds.every((v) => Number.isInteger(v)));
  assert.deepEqual(s.params.thresholds, defaultSettings().params.thresholds);
});

test('settings: inherited keys and wrong types cannot brick startup', () => {
  const s = sanitizeSettings({
    params: { preset: 'constructor', widthMm: '80', thicknessMm: 'thick', gamma: NaN, invert: 'yes', tones: [{ bits: 1 }, { bits: 2 }] },
    view: { mask: '__proto__', finish: 'constructor', mode: 'sideways', light: 'bright' },
  });
  const d = defaultSettings();
  assert.equal(s.params.preset, 'custom');
  assert.equal(s.params.widthMm, d.params.widthMm);
  assert.equal(s.params.thicknessMm, d.params.thicknessMm);
  assert.equal(s.params.gamma, d.params.gamma);
  assert.equal(s.params.invert, false);
  assert.deepEqual(s.view, d.view);
});

test('settings: unknown keys are dropped and numbers clamped', () => {
  const s = sanitizeSettings({ params: { evil: '<b>', widthMm: 9999, gridPx: 3, gamma: 10 }, view: { light: 500, extra: 1 } });
  assert.equal('evil' in s.params, false);
  assert.equal('extra' in s.view, false);
  assert.equal(s.params.widthMm, 500);
  assert.equal(s.params.gridPx, 50);
  assert.equal(s.params.gamma, 3);
  assert.equal(s.view.light, 90);
});

test('settings: thresholds must be increasing integers matching the tone count', () => {
  const tones = [{ bits: 0 }, { bits: 1 }, { bits: 2 }];
  assert.deepEqual(sanitizeSettings({ params: { tones, thresholds: [200, 100] } }).params.thresholds, [85, 171]);
  assert.deepEqual(sanitizeSettings({ params: { tones, thresholds: [10] } }).params.thresholds, [85, 171]);
  assert.deepEqual(sanitizeSettings({ params: { tones, thresholds: [10, 300] } }).params.thresholds, [85, 171]);
  assert.deepEqual(sanitizeSettings({ params: { tones, thresholds: [10, 20] } }).params.thresholds, [10, 20]);
});

test('csp: the importmap hash in index.html matches its content', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const map = html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1];
  assert.ok(!/[\r\n]/.test(map), 'keep the importmap on one line so CRLF checkouts hash the same');
  const hash = `'sha256-${createHash('sha256').update(map).digest('base64')}'`;
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.ok(csp.includes(hash), `CSP must allow ${hash}`);
});
