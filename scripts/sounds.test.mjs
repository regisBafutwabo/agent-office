import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { between } from './office-source.mjs';

const seeded = seed => () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const FOLEY = vm.runInContext(`${readFileSync(new URL('../web/js/foley.js', import.meta.url), 'utf8')}\nFOLEY`, vm.createContext({}));

// hear.js asks foley.js for typing a few seconds at a time and plays each stroke at its time from the start.
test('typing comes in word bursts at a person’s pace, with spaces and pauses, inside the time asked for', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const s = FOLEY.typingSchedule(seeded(seed), 30), at = s.map(e => e.dt);
    assert.ok(at.every((t, i) => t >= 0 && t < 30 && (i === 0 || t >= at[i - 1])), `seed ${seed}: strokes in order, inside 30 s`);
    assert.ok(s.every(e => ['key', 'space', 'enter', 'backspace'].includes(e.kind)), `seed ${seed}: only known keys`);
    const gaps = at.slice(1).map((t, i) => t - at[i]).sort((x, y) => x - y), median = gaps[gaps.length >> 1];
    assert.ok(median > .06 && median < .25, `seed ${seed}: a stroke every ${median.toFixed(3)} s in a burst`);
    assert.ok(s.length / 30 > 2.5 && s.length / 30 < 10, `seed ${seed}: ${(s.length / 30).toFixed(1)} strokes a second overall`);
    assert.ok(s.filter(e => e.kind === 'space').length >= 15, `seed ${seed}: words end with a space`);
    assert.ok(gaps.at(-1) > .35, `seed ${seed}: it stops to think now and then`);
  }
  assert.equal(FOLEY.typingSchedule(seeded(9), 0).length, 0);
});

// The legs ease toward their swing (LIMB_EASE), so the foot you see lands a little after sin(w·t) peaks.
function legs() {
  const context = vm.createContext({ speed: 1 });
  vm.runInContext(between('const STRIDE', 'const COFFEE_MS'), context);
  vm.runInContext(between('function swingEnds', '// What each pose sounds like'), context);
  return vm.runInContext('({ STRIDE, LIMB_EASE, ARCADE_TAP, swingEnds, cycleAt })', context);
}
for (const [pace, who] of [['walk', 'a walking'], ['run', 'a sprinting']]) test(`${who} agent’s steps land when the leg you see is at the end of its swing`, () => {
  const c = legs(), w = c.STRIDE[pace], dt = 1 / 600, ends = [];
  let leg = 0, prev = 0, rising = true;
  for (let t = 0; t < 6; t += dt) {
    leg += (Math.sin(t * w) - leg) * (1 - Math.exp(-dt * c.LIMB_EASE));
    if (t > 1 && rising && leg < prev) ends.push([t - dt, 'R']);    // the left leg is furthest back: the right foot lands
    if (t > 1 && !rising && leg > prev) ends.push([t - dt, 'L']);
    rising = leg > prev; prev = leg;
  }
  const heard = c.swingEnds(1, 6, w);
  assert.equal(heard.length, ends.length);
  heard.forEach(([t, foot], i) => {
    assert.equal(foot, ends[i][1]);
    assert.ok(Math.abs(t - ends[i][0]) < .005, `step ${i} at ${t.toFixed(3)} s, the leg's end at ${ends[i][0].toFixed(3)} s`);
  });
  assert.equal(c.swingEnds(2, 2, w).length, 0, 'nothing in an empty stretch');
});

test('an arcade button clicks when the hand you see is at its lowest', () => {
  const c = legs(), w = c.ARCADE_TAP, dt = 1 / 600, presses = [];
  let hand = 0, prev = 0, rising = true;
  for (let t = 0; t < 6; t += dt) {                                 // motion.js bobs the arm as |sin|: lowest at its peaks
    hand += (Math.abs(Math.sin(t * w)) - hand) * (1 - Math.exp(-dt * c.LIMB_EASE));
    if (t > 1 && rising && hand < prev) presses.push(t - dt);
    rising = hand > prev; prev = hand;
  }
  const heard = c.swingEnds(1, 6, w, 2 * w);
  assert.equal(heard.length, presses.length);
  heard.forEach(([t], i) => assert.ok(Math.abs(t - presses[i]) < .005, `click ${i} at ${t.toFixed(3)} s, the hand down at ${presses[i].toFixed(3)} s`));
});

test('the hoop sounds fall once a shot, at their point in the cycle', () => {
  const c = legs();
  assert.equal(c.cycleAt(0, 1.9 * 3, 1.9, .38).length, 3);
  assert.equal(c.cycleAt(0, 1.9, 1.9, .38)[0], .38 * 1.9);
  assert.equal(c.cycleAt(.38 * 1.9, 1.9, 1.9, .38).length, 0, 'a mark at the start of the stretch was heard the frame before');
  assert.equal(c.cycleAt(.7, .38 * 1.9, 1.9, .38).length, 1, 'a mark at the end of the stretch is heard now');
  assert.equal(c.cycleAt(1.9 + .75, 1.9 + .78, 1.9, .38).length, 0);
});

// The agent's own small sounds (a throat cleared, knocks, a sigh, a cheer, a sip), rendered offline in headless
// Chromium as the office mixes them with the camera close. Each must be heard, stay soft, and start and end at silence,
// so none clicks.
test('the waiting, stuck, cheering and sipping sounds are soft, and start and end without a click', async () => {
  const { chromium } = await import('@playwright/test');
  const hearGain = Number(readFileSync(new URL('../web/js/hear.js', import.meta.url), 'utf8').match(/const HEAR_GAIN = ([\d.]+)/)[1]);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.addScriptTag({ content: readFileSync(new URL('../web/js/foley.js', import.meta.url), 'utf8') });
    const renders = await page.evaluate(async gain => {
      const RATE = 48000, AT = .1, out = [];
      const cues = [['throatClear', {}], ['knuckleTap', {}], ['sigh', {}], ['cheer', {}], ['cheer', { big: true }], ['sip', {}]];
      for (const [cue, o] of cues) for (const seed of [1, 2, 3]) {
        let s = seed; const rng = () => (s = (Math.imul(1664525, s) + 1013904223) >>> 0) / 4294967296;
        const ctx = new OfflineAudioContext(1, 3 * RATE, RATE), bus = ctx.createGain();
        bus.gain.value = gain; bus.connect(ctx.destination);
        FOLEY[cue](ctx, bus, AT, { gain: 1, rng, ...o });
        const d = (await ctx.startRendering()).getChannelData(0), at = AT * RATE, ms = RATE / 1000;
        let peak = 0, loud = 0, last = 0, sum = 0;
        for (let i = 0; i < d.length; i++) { peak = Math.max(peak, Math.abs(d[i])); sum += d[i]; if (Math.abs(d[i]) > 1e-5) last = i; }
        for (let i = 0; i + 50 * ms <= d.length; i += 10 * ms) { let e = 0; for (let j = i; j < i + 50 * ms; j++) e += d[j] * d[j]; loud = Math.max(loud, Math.sqrt(e / (50 * ms))); }
        const edge = (from, to) => { let m = 0; for (let i = Math.max(0, from); i < to; i++) m = Math.max(m, Math.abs(d[i])); return m; };
        out.push({ name: `${cue} ${JSON.stringify(o)} seed ${seed}`, peak, loud, before: edge(0, at), onset: edge(at, at + ms / 4) / peak,
          tail: edge(last - 2 * ms, last + 1) / peak, mean: sum / (last - at), seconds: (last - at) / RATE });
      }
      return out;
    }, hearGain);
    for (const r of renders) {
      const dB = v => 20 * Math.log10(v);
      assert.ok(dB(r.loud) > -50, `${r.name}: heard (loudest 50 ms at ${dB(r.loud).toFixed(1)} dBFS)`);
      assert.ok(dB(r.loud) < -30, `${r.name}: soft, under the room (loudest 50 ms at ${dB(r.loud).toFixed(1)} dBFS)`);
      assert.ok(r.peak < .5, `${r.name}: far from clipping (peak ${r.peak.toFixed(3)})`);
      assert.equal(r.before, 0, `${r.name}: silent before it starts`);
      assert.ok(r.onset < .1, `${r.name}: fades in, no click at the start (${(r.onset * 100).toFixed(1)}% of its peak in the first 0.25 ms)`);
      assert.ok(r.tail < .1, `${r.name}: fades out, no click at the end (${(r.tail * 100).toFixed(1)}% of its peak in the last 2 ms)`);
      assert.ok(Math.abs(r.mean) < r.peak * .01, `${r.name}: no DC offset`);
      assert.ok(r.seconds < 1.4, `${r.name}: over in ${r.seconds.toFixed(2)} s`);
    }
  } finally { await browser.close(); }
});
