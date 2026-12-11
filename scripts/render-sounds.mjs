#!/usr/bin/env node
// Renders the sounds of an agent at work (web/js/foley.js) to WAV files, so you can listen without opening the office.
// Each file plays one activity at the level the office uses with the camera close (HEAR_GAIN in web/js/hear.js), and
// chime.wav is the "done" chime at its own level, to compare. It prints each file's peak and its loudest 50 ms.
//
//   node scripts/render-sounds.mjs [out folder]        # default: dist/sounds
//
// It renders offline in headless Chromium (Playwright), with fixed random numbers, so each run gives the same files.
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUT = resolve(process.argv[2] || join(ROOT, 'dist', 'sounds'));
const foley = readFileSync(join(ROOT, 'web/js/foley.js'), 'utf8');
const gain = Number(readFileSync(join(ROOT, 'web/js/hear.js'), 'utf8').match(/const HEAR_GAIN = ([\d.]+)/)?.[1]);
if (!gain) throw new Error('web/js/hear.js has no HEAR_GAIN: update this script');

const browser = await chromium.launch();
const page = await browser.newPage();
await page.addScriptTag({ content: foley });
const files = await page.evaluate(async gain => {
  const RATE = 48000, WALK = Math.PI / 9, RUN = Math.PI / 15;   // the swing of each limb (STRIDE in motion.js)
  const SHOT = 1.9, TAP = Math.PI / 13;                         // HOOP_PERIOD in furniture.js; ARCADE_TAP in motion.js
  const shot = (at, result) => [[at + .38 * SHOT, 'ballRelease', {}], [at + .68 * SHOT, 'hoopShot', { result }],
    ...(result === 'swish' ? [[at + .72 * SHOT, 'scoreBleep', {}]] : []), [at + .8 * SHOT, 'chuteBounce', {}]];
  const seeded = seed => () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const steps = (every, n, opts) => Array.from({ length: n }, (_, i) => [.3 + i * every, 'footstep', { foot: i % 2 ? 'L' : 'R', ...opts }]);
  const scenes = {
    typing: [8, rng => FOLEY.typingSchedule(rng, 7.5).map(s => [.3 + s.dt, 'keyStroke', { kind: s.kind }])],
    walking: [4, () => steps(WALK, 10, { pace: 'walk', surface: 'wood' })],
    'walking-rug': [4, () => steps(WALK, 10, { pace: 'walk', surface: 'carpet' })],
    running: [3, () => [...steps(RUN, 10, { pace: 'run', surface: 'wood' }), [.3 + 10 * RUN, 'skid', {}]]],
    reading: [6, () => [[.3, 'pageTurn', {}], [3.2, 'pageTurn', {}]]],
    cup: [3, () => [[.3, 'cupSetDown', {}], [1.6, 'cupSetDown', {}]]],
    door: [2.6, () => [[.3, 'doorOpen', {}], [1.8, 'doorClose', {}]]],
    coffee: [6, () => [[.3, 'coffeeMachine', {}], [5.3, 'cupPickUp', {}]]],             // the cup comes out BREW_MS later (motion.js)
    ...Object.fromEntries(['sofa', 'beanbag', 'pouf', 'armchair'].map(seat => [seat, [2.4, () => [[.3, 'cushionSit', { seat }], [1.8, 'cushionRise', { seat }]]]])),
    hoops: [6.2, () => [...shot(0, 'swish'), ...shot(SHOT, 'rim'), ...shot(2 * SHOT, 'board')]],
    arcade: [7, () => [...Array.from({ length: 26 }, (_, i) => [.3 + i * TAP, 'arcadeButton', {}]),
      ...Array.from({ length: 28 }, (_, i) => [.3 + i * FOLEY.TUNE_STEP, 'chiptune', { step: i }]), [3.2, 'coinBlip', {}]]],
    waiting: [8, () => [[.3, 'throatClear', {}], [3, 'knuckleTap', {}], [6, 'knuckleTap', {}]]],
    stuck: [5, () => [[.3, 'sigh', {}], [2.8, 'sigh', {}]]],
    cheer: [4, () => [[.3, 'cheer', {}], [2, 'cheer', { big: true }]]],
    sip: [3, () => [[.3, 'sip', {}], [1.6, 'sip', {}]]],
    'arcade-tune': [7.6, () => [...Array.from({ length: 32 }, (_, i) => [.3 + i * FOLEY.TUNE_STEP, 'chiptune', { step: i }]), [3.2, 'coinBlip', {}]]],
  };
  const wav = data => {
    const b = new DataView(new ArrayBuffer(44 + data.length * 2)), s = (o, t) => [...t].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
    s(0, 'RIFF'); b.setUint32(4, 36 + data.length * 2, true); s(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
    b.setUint32(24, RATE, true); b.setUint32(28, RATE * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); s(36, 'data'); b.setUint32(40, data.length * 2, true);
    data.forEach((v, i) => b.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 32767, true));
    let str = ''; const u = new Uint8Array(b.buffer); for (let i = 0; i < u.length; i += 32768) str += String.fromCharCode(...u.subarray(i, i + 32768));
    return btoa(str);
  };
  const dB = v => v > 0 ? +(20 * Math.log10(v)).toFixed(1) : -Infinity;
  const stats = data => {
    let peak = 0, loud = 0; const w = RATE / 20;
    for (const v of data) peak = Math.max(peak, Math.abs(v));
    for (let i = 0; i + w <= data.length; i += w / 4) { let e = 0; for (let j = i; j < i + w; j++) e += data[j] * data[j]; loud = Math.max(loud, Math.sqrt(e / w)); }
    return { peak: dB(peak), loudest50ms: dB(loud) };
  };
  const out = {};
  for (const [name, [seconds, events]] of Object.entries(scenes)) {
    const ctx = new OfflineAudioContext(1, seconds * RATE, RATE), bus = ctx.createGain(), rng = seeded(7);
    bus.gain.value = gain; bus.connect(ctx.destination);
    for (const [t, cue, opts] of events(rng)) FOLEY[cue](ctx, bus, t, { gain: 1, rng, ...opts });
    const data = (await ctx.startRendering()).getChannelData(0);
    out[name] = { wav: wav(data), ...stats(data) };
  }
  // The "done" chime, as watchdogs.js plays it: one sine tone at 309 Hz that fades out.
  const ctx = new OfflineAudioContext(1, 2 * RATE, RATE), o = ctx.createOscillator(), v = ctx.createGain();
  o.frequency.value = 309; v.gain.setValueAtTime(0, .1); v.gain.linearRampToValueAtTime(.2, .115); v.gain.exponentialRampToValueAtTime(.001, 1.25);
  o.connect(v).connect(ctx.destination); o.start(.1); o.stop(1.3);
  const data = (await ctx.startRendering()).getChannelData(0);
  out.chime = { wav: wav(data), ...stats(data) };
  return out;
}, gain);
await browser.close();

mkdirSync(OUT, { recursive: true });
for (const [name, { wav, peak, loudest50ms }] of Object.entries(files)) {
  writeFileSync(join(OUT, `${name}.wav`), Buffer.from(wav, 'base64'));
  console.log(`${`${name}.wav`.padEnd(18)} peak ${String(peak).padStart(6)} dBFS   loudest 50 ms ${String(loudest50ms).padStart(6)} dBFS`);
}
console.log(`\nSaved in ${OUT}`);
