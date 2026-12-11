import { test, expect, open } from './office.mjs';

const cwd = '/tmp/e2e-hear';
const edit = (office, file, id = 'h1') => office.hook({ hook_event_name: 'PreToolUse', session_id: id, cwd, tool_name: 'Edit', tool_input: { file_path: `${cwd}/${file}`, old_string: 'a', new_string: 'b' } });

// Notes every sound the office plays (each cue in foley.js, with its options, the bus it goes to and how soon it's
// due), every Web Audio source it starts, every linear fade (with the audio time it was set at), and every connection
// between audio nodes. A fade's length counts from the time it was set: on a slow machine the audio clock runs on for
// seconds before a test can read it. keepLive(node) lets a test read the node's levels as they are now: Chromium
// updates an AudioParam's value only while a sound flows through its node, so between two sounds it reads what the
// level was at the last one. A silent source keeps one flowing.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.started = 0;
    window.wires = []; const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (to, ...a) { wires.push([this, to]); return connect.call(this, to, ...a); };
    for (const N of [AudioBufferSourceNode, OscillatorNode]) { const start = N.prototype.start; N.prototype.start = function (...a) { started++; return start.apply(this, a); }; }
    window.keepLive = node => { if (node.live) return; const p = node.live = actx.createConstantSource(); p.offset.value = 0; p.connect(node); p.start(); };
    // How soon a sound is due, from the audio time the office last read. Chromium's audio clock can move on by a whole
    // audio callback (5 to 40 ms) between the office reading it and a second read here, in one go of the page.
    const clock = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'currentTime');
    Object.defineProperty(BaseAudioContext.prototype, 'currentTime', { configurable: true, get() { return this.readAt = clock.get.call(this); } });
    window.dueIn = (ctx, t) => t - (ctx.readAt ?? ctx.currentTime);
    window.ramps = []; const ramp = AudioParam.prototype.linearRampToValueAtTime;
    AudioParam.prototype.linearRampToValueAtTime = function (v, t) { ramps.push({ param: this, v, t, at: actx?.currentTime }); return ramp.call(this, v, t); };
    addEventListener('DOMContentLoaded', () => {
      window.heard = [];
      for (const [k, f] of Object.entries(FOLEY)) if (typeof f === 'function' && k !== 'typingSchedule') FOLEY[k] = (ctx, dest, t, o) => { heard.push({ cue: k, dest, in: dueIn(ctx, t), ...o, rng: undefined }); return f(ctx, dest, t, o); };
    });
  });
});
// Runs the office for `seconds` and returns what it played meanwhile.
const listen = (page, seconds) => page.evaluate(async s => { heard.length = 0; const n = started; await agentOffice.advance(s);
  return { cues: heard.map(h => h.cue), steps: heard.filter(h => h.cue === 'footstep').map(({ dest, ...h }) => h), sources: started - n }; }, seconds);
const settle = page => page.evaluate(async () => { for (let i = 0; i < 80 && agents.some(a => a.path.length); i++) await agentOffice.advance(.25); });
const count = (cues, cue) => cues.filter(c => c === cue).length;
// An agent's bus as it sounds now: how loud, and where its filter cuts the highs. Poll it to wait for a fade to settle.
const levels = (page, id) => page.evaluate(id => { const b = listening.find(x => x.a.id === id);
  if (!b) return null; keepLive(b.gain); return { state: b.state, gain: b.gain.gain.value, hz: b.lp.frequency.value }; }, id);

async function selectWithAClick(page, row = 0) {
  await page.evaluate(() => agentOffice.advance(.3));               // draws the agent list, which waits on the office clock
  await page.locator('#roster .agent-row').nth(row).click();       // a click is what lets a browser play sound
  await expect.poll(() => page.evaluate(() => [selected?.kind, actx?.state])).toEqual(['main', 'running']);
  return page.evaluate(() => { agentOffice.advance(.05); return selected.id; });
}
async function onABreak(page, office) {
  await office.hook({ hook_event_name: 'SessionStart', session_id: 'h1', cwd });
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'h1', cwd, prompt: 'Warm up' });
  await office.hook({ hook_event_name: 'Stop', session_id: 'h1', cwd });
  await open(page, office);
  await expect.poll(() => page.evaluate(() => agents.some(x => x.kind === 'main'))).toBe(true);
  // Kept on its break: 45 s of real time after the Stop it would go for a walk, and on a slow machine a test runs that long.
  await page.evaluate(() => { agentOffice.held = true; const a = agents.find(x => x.kind === 'main'); a.pref = 'desk'; a.nextRoam = Infinity; goToFloor(a.floor.i); });
  await settle(page);
}

test('the selected agent is heard walking, sprinting back and typing, and keeps working faintly once you close its card', async ({ page, office }) => {
  await onABreak(page, office);
  const id = await selectWithAClick(page);

  await page.evaluate(() => { const a = agents.find(x => x.kind === 'main');
    place(a, freeSpots(['beanbag', 'pouf'], a.floor).sort((p, q) => Math.hypot(q.x - a.home.x, q.z - a.home.z) - Math.hypot(p.x - a.home.x, p.z - a.home.z))[0], true); });
  const walk = await listen(page, 1.4);
  expect(walk.cues.every(c => c === 'footstep')).toBe(true);
  expect(walk.steps.length).toBeGreaterThanOrEqual(3);              // the legs swing at STRIDE.walk: a step every 0.35 s
  expect(walk.steps.length).toBeLessThanOrEqual(5);
  expect(walk.steps.every(s => s.pace === 'walk')).toBe(true);
  expect(walk.steps.every((s, i) => i === 0 || s.foot !== walk.steps[i - 1].foot)).toBe(true);
  await settle(page);
  expect((await listen(page, 1)).cues).toEqual([]);                 // on a beanbag: nothing to hear

  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'h1', cwd, prompt: 'Back to work' });
  await expect.poll(() => page.evaluate(() => !!agents.find(x => x.kind === 'main').sprint)).toBe(true);
  const sprint = await page.evaluate(async () => { const a = agents.find(x => x.kind === 'main'); heard.length = 0; let t = 0;
    for (let i = 0; i < 400 && a.path.length; i++) { await agentOffice.advance(.02); if (a.sprint && !a.sprint.hold && !a.sprint.skid) t += .02; }
    return { steps: heard.filter(h => h.cue === 'footstep').map(h => h.pace), skids: heard.filter(h => h.cue === 'skid').length, running: t }; });
  expect(sprint.steps.length).toBeGreaterThanOrEqual(3);
  expect(sprint.steps.every(p => p === 'run')).toBe(true);
  expect(sprint.steps.length / sprint.running).toBeGreaterThan(walk.steps.length / 1.4);   // quicker steps than a walk
  expect(sprint.skids).toBe(1);

  await edit(office, 'cart.js');
  await expect.poll(() => page.evaluate(() => { const a = agents.find(x => x.kind === 'main'); return animationPose(a, a.path.length > 0); })).toBe('type');
  const typing = await listen(page, 3);
  expect(count(typing.cues, 'keyStroke')).toBeGreaterThanOrEqual(6);
  expect(count(typing.cues, 'footstep')).toBe(0);
  expect(typing.sources).toBeGreaterThan(0);                        // real Web Audio sources, not just calls
  await expect.poll(() => levels(page, id)).toMatchObject({ state: 'focused', gain: expect.closeTo(1, 2), hz: expect.closeTo(16000, -2) });

  // Letting go sends it to the background: it keeps typing, faint and muffled, like someone across the room.
  await page.getByRole('button', { name: 'Close agent details' }).click();
  const closed = await listen(page, 2);
  expect(count(closed.cues, 'keyStroke')).toBeGreaterThan(0);
  await expect.poll(() => levels(page, id)).toMatchObject({ state: 'background', gain: expect.closeTo(.15, 2), hz: expect.closeTo(700, -1) });
});

test('steps go soft on a rug, a coffee is heard set down, and pages turn in the library', async ({ page, office }) => {
  await onABreak(page, office);
  await selectWithAClick(page);
  const ground = await page.evaluate(() => { const at = (x, z, onRoof) => { const g = new THREE.Object3D(); g.position.set(x, 0, z); return groundUnder({ g, onRoof }); };
    const a = agents.find(x => x.kind === 'main'); return [at(9.3, 5.3), at(-6.7, 7.1), at(a.home.x, a.home.z), at(9.3, 5.3, true)]; });
  expect(ground).toEqual(['carpet', 'carpet', 'wood', 'wood']);   // the lounge rug, the game corner rug, a desk, the roof

  const walk = await page.evaluate(async () => { const a = agents.find(x => x.kind === 'main');
    place(a, freeSpots(['sofa'], a.floor).find(p => p.x > 12), true);   // across the lounge rug to the far sofa
    heard.length = 0; for (let i = 0; i < 300 && a.path.length; i++) await agentOffice.advance(.1);
    return heard.filter(h => h.cue === 'footstep').map(h => h.surface); });
  expect(walk[0]).toBe('wood');
  expect(walk.slice(-4)).toEqual(['carpet', 'carpet', 'carpet', 'carpet']);

  expect(await page.evaluate(() => { const a = agents.find(x => x.kind === 'main'); a.coffeeUntil = performance.now() + 6e5; return !!a.coffee; }), 'h1 carries a takeaway cup, not a mug').toBe(true);
  await edit(office, 'cart.js');
  const sofa = await page.evaluate(async () => { const a = agents.find(x => x.kind === 'main'); heard.length = 0;
    for (let i = 0; i < 200 && !(a.cupDown.visible && heard.some(h => h.cue === 'keyStroke')); i++) await agentOffice.advance(.1);
    await agentOffice.advance(1); return heard.map(h => h.cue); });
  expect(count(sofa, 'cupSetDown')).toBe(1);                       // on the sofa's cushion, once, as it opens a laptop: not every frame
  expect(sofa.indexOf('cupSetDown')).toBeLessThan(sofa.indexOf('keyStroke'));

  await page.evaluate(() => { agents.find(x => x.kind === 'main').arrivedAt = -1e9; });   // on the sofa long enough to move on
  for (const f of ['a.js', 'b.js', 'c.js']) await office.hook({ hook_event_name: 'PreToolUse', session_id: 'h1', cwd, tool_name: 'Read', tool_input: { file_path: `${cwd}/${f}` } });
  await expect.poll(() => page.evaluate(() => agents.find(x => x.kind === 'main').streak)).toBe(3);   // a third read in a row sends it to the library
  expect(await page.evaluate(async () => { const a = agents.find(x => x.kind === 'main'), pose = () => animationPose(a, a.path.length > 0);
    for (let i = 0; i < 200 && pose() !== 'read'; i++) await agentOffice.advance(.1); return pose(); })).toBe('read');
  const library = await listen(page, 12);
  expect(count(library.cues, 'pageTurn')).toBeGreaterThanOrEqual(2);   // one as it opens the book, then one every 5 to 9 seconds
  expect(count(library.cues, 'pageTurn')).toBeLessThanOrEqual(3);
  expect(count(library.cues, 'keyStroke')).toBe(0);
});

test('the games are heard: the hoop machine shot by shot, and the arcade with its buttons and tune', async ({ page, office }) => {
  await onABreak(page, office);
  await selectWithAClick(page);
  const playAt = type => page.evaluate(async type => { const a = agents.find(x => x.kind === 'main'); place(a, freeSpots([type], a.floor)[0], true);
    for (let i = 0; i < 300 && a.path.length; i++) await agentOffice.advance(.1); return animationPose(a, false); }, type);
  const inRealTime = ms => page.evaluate(async ms => { heard.length = 0; agentOffice.held = false; await new Promise(r => setTimeout(r, ms)); agentOffice.held = true; return heard.map(h => h.cue); }, ms);

  expect(await playAt('hoops')).toBe('shoot');
  // Each sound at its point in the machine's shot cycle, which the ball and the arms follow.
  const cycle = await page.evaluate(() => { const a = agents.find(x => x.kind === 'main'), h = hoops.find(h => h.player === a);
    return HEARD.shoot(a, a.animT - HOOP_PERIOD, a.animT, {}).filter(c => c[1] !== 'scoreBleep')
      .map(([t, cue]) => [cue, +(((t - a.animT + h.t) / HOOP_PERIOD % 1 + 1) % 1).toFixed(3)]).sort((p, q) => p[1] - q[1]); });
  expect(cycle).toEqual([['ballRelease', .38], ['hoopShot', .68], ['chuteBounce', .8]]);
  const score = () => page.evaluate(() => curFloor.hoopScores[hoops.findIndex(h => h.player === agents.find(x => x.kind === 'main'))]);
  const before = await score();
  const shots = await page.evaluate(async () => { heard.length = 0; await agentOffice.advance(HOOP_PERIOD * 4); return heard.map(h => h.cue === 'hoopShot' ? h.result : h.cue); });
  const made = count(shots, 'swish'), missed = count(shots, 'rim') + count(shots, 'board');
  expect(made + missed).toBeGreaterThanOrEqual(3);
  expect(made + missed).toBeLessThanOrEqual(5);
  expect(made).toBe(await score() - before);                        // a swish for each basket the scoreboard counts
  expect(count(shots, 'scoreBleep')).toBe(made);
  expect(Math.abs(count(shots, 'ballRelease') - (made + missed))).toBeLessThanOrEqual(1);
  expect(Math.abs(count(shots, 'chuteBounce') - (made + missed))).toBeLessThanOrEqual(1);

  expect(await playAt('arcade')).toBe('arcade');
  const buttons = await listen(page, 2);
  expect(count(buttons.cues, 'arcadeButton')).toBeGreaterThanOrEqual(7);   // the hand comes down every π/13 s: 8 in 2 s
  expect(count(buttons.cues, 'arcadeButton')).toBeLessThanOrEqual(9);
  await page.evaluate(() => { listening[0].tune.coin = 0; });       // the next note brings a coin
  const tune = await inRealTime(1000);
  expect(count(tune, 'chiptune')).toBeGreaterThanOrEqual(3);        // the tune keeps real time: about 4 steps a second
  expect(count(tune, 'coinBlip')).toBe(1);

  // Walking off, the tune fades out over 0.8 s and stops.
  const fade = await page.evaluate(async () => { const a = agents.find(x => x.kind === 'main'), v = listening[0].tune.v.gain;
    place(a, a.home, true); ramps.length = 0; await agentOffice.advance(.05);
    const r = ramps.find(r => r.param === v && r.v === 0); return { tune: listening[0].tune, in: r && r.t - r.at }; });
  expect(fade.tune).toBeNull();
  expect(fade.in).toBeCloseTo(.8, 1);
  expect(count(await inRealTime(800), 'chiptune')).toBe(0);
});

test('the agent you had before stays in the background, one at a time, and comes back when you pick it again', async ({ page, office }) => {
  for (const id of ['h1', 'h2', 'h3']) {
    await office.hook({ hook_event_name: 'SessionStart', session_id: id, cwd });
    await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: id, cwd, prompt: `Task ${id}` });
    await edit(office, `${id}.js`, id);
  }
  await open(page, office);
  await expect.poll(() => page.evaluate(() => agents.filter(x => x.kind === 'main').length)).toBe(3);
  await page.evaluate(() => { agentOffice.held = true; goToFloor(agents[0].floor.i); });
  await settle(page);
  const states = () => page.evaluate(() => Object.fromEntries(listening.map(s => [s.a.id, s.state])));

  const a = await selectWithAClick(page, 0), b = await selectWithAClick(page, 1);
  expect(await states()).toEqual({ [a]: 'background', [b]: 'focused' });
  await page.evaluate(id => { window.busA = listening.find(s => s.a.id === id).gain; }, a);
  const c = await selectWithAClick(page, 2);
  expect(await states()).toEqual({ [b]: 'background', [c]: 'focused' });   // the first one is off
  const into = await page.evaluate(async () => { heard.length = 0; await agentOffice.advance(3); const buses = new Map(listening.map(s => [s.gain, s.a.id]));
    return { first: heard.filter(h => h.dest === busA).length, byAgent: heard.reduce((n, h) => (n[buses.get(h.dest)] = (n[buses.get(h.dest)] || 0) + 1, n), {}) }; });
  expect(into.first).toBe(0);
  expect(into.byAgent[b]).toBeGreaterThan(0);                       // the background one keeps working
  expect(into.byAgent[c]).toBeGreaterThan(0);

  await levels(page, b);                                            // so its levels stay current while it comes forward
  expect(await selectWithAClick(page, 1)).toBe(b);
  expect(await states()).toEqual({ [b]: 'focused', [c]: 'background' });
  // It comes forward from where it was, and never drops out on the way: no quieter or more muffled than in the background.
  const way = await page.evaluate(async id => { const s = listening.find(x => x.a.id === id), out = [], until = performance.now() + 5000;
    do { out.push({ gain: s.gain.gain.value, hz: s.lp.frequency.value }); await new Promise(r => setTimeout(r, 10)); }
    while (performance.now() < until && !(out.at(-1).gain > .995 && out.at(-1).hz > 15900));
    return { quietest: Math.min(...out.map(l => l.gain)), lowest: Math.min(...out.map(l => l.hz)), last: out.at(-1) }; }, b);
  expect(way.quietest).toBeGreaterThan(.149);
  expect(way.lowest).toBeGreaterThan(699);
  expect(way.last).toMatchObject({ gain: expect.closeTo(1, 2), hz: expect.closeTo(16000, -2) });
});

test('a tab in the background is quiet, and picks up again when you come back', async ({ page, office }) => {
  await onABreak(page, office);
  await edit(office, 'cart.js');
  await selectWithAClick(page);
  await expect.poll(async () => count((await listen(page, 1)).cues, 'keyStroke')).toBeGreaterThan(0);
  const away = hidden => page.evaluate(h => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);
  await away(true);
  expect(await listen(page, 2)).toMatchObject({ cues: [], sources: 0 });
  await away(false);
  expect(count((await listen(page, 3)).cues, 'keyStroke')).toBeGreaterThan(0);
});

test('“Hear the selected agent at work” turns the sounds off on its own, and stays off after a reload', async ({ page, office }) => {
  await onABreak(page, office);
  await edit(office, 'cart.js');
  await selectWithAClick(page);
  await expect.poll(async () => count((await listen(page, 1)).cues, 'keyStroke')).toBeGreaterThan(0);

  await page.getByRole('tab', { name: 'Customize' }).click();
  await page.getByLabel('Hear the selected agent at work').uncheck();
  expect((await listen(page, 2)).cues).toEqual([]);
  await expect(page.getByLabel('Chime when an agent finishes or needs you')).toBeChecked();

  await page.reload();
  await expect.poll(() => page.evaluate(() => agents.some(x => x.kind === 'main'))).toBe(true);
  await page.evaluate(() => { agentOffice.held = true; });
  await page.getByRole('tab', { name: 'Customize' }).click();
  await expect(page.getByLabel('Hear the selected agent at work')).not.toBeChecked();
  await expect(page.getByLabel('Chime when an agent finishes or needs you')).toBeChecked();
  await page.getByRole('tab', { name: 'Agents' }).click();
  await selectWithAClick(page);
  expect((await listen(page, 2)).cues).toEqual([]);
});

// Rendered offline, the way hear.js mixes them with the camera close. Each must be heard, end when it should, and stay under the chime.
test('every sound is short, can be heard, and is quieter than the chime', async ({ page, office }) => {
  await open(page, office);
  const levels = await page.evaluate(async () => {
    const RATE = 48000, cues = { keyStroke: [{ kind: 'key' }, { kind: 'space' }, { kind: 'enter' }, { kind: 'backspace' }],
      footstep: [{ pace: 'walk', surface: 'wood' }, { pace: 'run', surface: 'wood' }, { pace: 'walk', surface: 'carpet' }],
      skid: [{}], pageTurn: [{}], cupSetDown: [{}], ballRelease: [{}], hoopShot: [{ result: 'swish' }, { result: 'rim' }, { result: 'board' }],
      chuteBounce: [{}], scoreBleep: [{}], arcadeButton: [{}], chiptune: [{ step: 0 }, { step: 1 }], coinBlip: [{}],
      doorOpen: [{}], doorClose: [{}], coffeeMachine: [{}], cupPickUp: [{}],
      cushionSit: [{ seat: 'sofa' }, { seat: 'beanbag' }, { seat: 'pouf' }, { seat: 'armchair' }],
      cushionRise: [{ seat: 'sofa' }, { seat: 'beanbag' }, { seat: 'pouf' }, { seat: 'armchair' }],
      throatClear: [{}], knuckleTap: [{}], sigh: [{}], cheer: [{}, { big: true }], sip: [{}] };
    const lasts = { coffeeMachine: 4.8, sigh: 1.3, cheer: 1 };     // the machine runs while the cup fills, a sigh ends on a thump; the rest are short
    const loudest = (d, from = 0, to = d.length) => { let m = 0; for (let i = from; i + 2400 <= to; i += 600) { let e = 0; for (let j = i; j < i + 2400; j++) e += d[j] * d[j]; m = Math.max(m, Math.sqrt(e / 2400)); } return m; };
    const render = async play => { const ctx = new OfflineAudioContext(1, 6 * RATE, RATE); play(ctx); return (await ctx.startRendering()).getChannelData(0); };
    const chime = loudest(await render(ctx => { const o = ctx.createOscillator(), v = ctx.createGain(); o.frequency.value = 309;
      v.gain.setValueAtTime(0, .1); v.gain.linearRampToValueAtTime(.2, .115); v.gain.exponentialRampToValueAtTime(.001, 1.25); o.connect(v).connect(ctx.destination); o.start(.1); o.stop(1.3); }));
    const out = [];
    for (const [cue, variants] of Object.entries(cues)) for (const o of variants) {
      const d = await render(ctx => { const bus = ctx.createGain(); bus.gain.value = HEAR_GAIN; bus.connect(ctx.destination); FOLEY[cue](ctx, bus, .1, { gain: 1, ...o }); });
      out.push({ cue: `${cue} ${JSON.stringify(o)}`, under: 20 * Math.log10(chime / loudest(d)), after: loudest(d, RATE * (.2 + (lasts[cue] ?? .8))), lasts: lasts[cue] ?? .8 });
    }
    return out;
  });
  for (const l of levels) {
    expect(l.under, `${l.cue}: dB under the chime`).toBeGreaterThan(6);
    expect(l.under, `${l.cue}: dB under the chime`).toBeLessThan(40);
    expect(l.after, `${l.cue}: still sounding ${l.lasts + .1} s after it began`).toBeLessThan(1e-4);
  }
});

// The agent's own small sounds (a throat cleared, knocks, a sigh, a cheer, a sip), rendered offline as the office mixes
// them with the camera close. Each must be heard, stay soft, and start and end at silence, so none clicks.
test('the waiting, stuck, cheering and sipping sounds are soft, and start and end without a click', async ({ page, office }) => {
  await open(page, office);
  const renders = await page.evaluate(async () => {
    const RATE = 48000, AT = .1, out = [];
    const cues = [['throatClear', {}], ['knuckleTap', {}], ['sigh', {}], ['cheer', {}], ['cheer', { big: true }], ['sip', {}]];
    for (const [cue, o] of cues) for (const seed of [1, 2, 3]) {
      let s = seed; const rng = () => (s = (Math.imul(1664525, s) + 1013904223) >>> 0) / 4294967296;
      const ctx = new OfflineAudioContext(1, 3 * RATE, RATE), bus = ctx.createGain();
      bus.gain.value = HEAR_GAIN; bus.connect(ctx.destination);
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
  });
  const dB = v => 20 * Math.log10(v);
  for (const r of renders) {
    expect(dB(r.loud), `${r.name}: heard (loudest 50 ms at ${dB(r.loud).toFixed(1)} dBFS)`).toBeGreaterThan(-50);
    expect(dB(r.loud), `${r.name}: soft, under the room (loudest 50 ms at ${dB(r.loud).toFixed(1)} dBFS)`).toBeLessThan(-30);
    expect(r.peak, `${r.name}: far from clipping (peak ${r.peak.toFixed(3)})`).toBeLessThan(.5);
    expect(r.before, `${r.name}: silent before it starts`).toBe(0);
    expect(r.onset, `${r.name}: fades in, no click at the start (${(r.onset * 100).toFixed(1)}% of its peak in the first 0.25 ms)`).toBeLessThan(.1);
    expect(r.tail, `${r.name}: fades out, no click at the end (${(r.tail * 100).toFixed(1)}% of its peak in the last 2 ms)`).toBeLessThan(.1);
    expect(Math.abs(r.mean), `${r.name}: no DC offset`).toBeLessThan(r.peak * .01);
    expect(r.seconds, `${r.name}: over in ${r.seconds.toFixed(2)} s`).toBeLessThan(1.4);
  }
});

// What feeds the speakers directly, and soundOut's level now. Poll it to wait for a fade to finish.
const speakers = page => page.evaluate(() => { keepLive(soundOut);
  return { onlyThroughMute: wires.filter(([, to]) => to === actx.destination).every(([from]) => from === soundOut), level: soundOut.gain.value }; });

test('the speaker button fades out every sound, chimes too, and stays muted after a reload', async ({ page, office }) => {
  await onABreak(page, office);
  await edit(office, 'cart.js');
  await selectWithAClick(page);
  await expect.poll(async () => count((await listen(page, 1)).cues, 'keyStroke')).toBeGreaterThan(0);
  const chimes = () => page.evaluate(() => { const n = wires.filter(([, to]) => to === soundOut).length; chime('needs', agents.find(x => x.kind === 'main'), true);
    return wires.filter(([, to]) => to === soundOut).length - n; });
  expect(await chimes(), 'a chime plays through the same output').toBe(2);

  const mute = page.getByRole('button', { name: 'Mute sounds' });
  await expect(mute).toHaveAttribute('aria-pressed', 'false');
  await page.evaluate(() => { ramps.length = 0; });
  await mute.click();
  await expect(mute).toHaveAttribute('aria-pressed', 'true');
  await expect(mute).toHaveAttribute('title', /Turn sounds back on/);
  const fade = await page.evaluate(() => { const r = ramps.find(r => r.param === soundOut.gain); return r && { v: r.v, in: r.t - r.at }; });
  expect(fade.v).toBe(0);
  expect(fade.in).toBeCloseTo(.15, 1);                              // a short fade, not a cut
  await chimes();
  await expect.poll(() => speakers(page)).toEqual({ onlyThroughMute: true, level: 0 });
  await page.getByRole('tab', { name: 'Customize' }).click();
  await expect(page.getByLabel('Chime when an agent finishes or needs you')).toBeChecked();   // muting doesn't change which sounds you chose
  await expect(page.getByLabel('Hear the selected agent at work')).toBeChecked();

  await page.reload();
  await expect.poll(() => page.evaluate(() => agents.some(x => x.kind === 'main'))).toBe(true);
  await expect(mute).toHaveAttribute('aria-pressed', 'true');
  await selectWithAClick(page);
  await expect.poll(async () => (await speakers(page)).level).toBe(0);
  await page.keyboard.press('m');                                   // M turns them back on
  await expect(mute).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => speakers(page)).toEqual({ onlyThroughMute: true, level: 1 });
});

test('the speaker button fits a phone’s top bar, and stays at hand in wall mode', async ({ page, office }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await office.hook({ hook_event_name: 'SessionStart', session_id: 'h1', cwd });
  await open(page, office);
  const mute = page.getByRole('button', { name: 'Mute sounds' });
  // Every button in the top bar shows in full and none covers another, the rooftop's music button too.
  const fits = () => page.evaluate(() => { const r = [...document.querySelector('.topbar').children].filter(c => c.offsetParent && !c.classList.contains('spacer')).map(c => c.getBoundingClientRect());
    return r.every((b, i) => b.left >= 0 && b.right <= innerWidth && (i === 0 || b.left >= r[i - 1].right)); });
  await page.evaluate(() => { $('#music-btn').hidden = false; });
  expect(await fits()).toBe(true);
  await page.evaluate(() => { $('#music-btn').hidden = true; });
  await mute.click();
  await expect(mute).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'Wall' }).click();
  await expect(page.getByRole('button', { name: 'Exit wall mode' })).toBeVisible();
  await expect(mute).toBeVisible();
  expect(await fits()).toBe(true);
  await mute.click();
  await expect(mute).toHaveAttribute('aria-pressed', 'false');
});

// What each button to try in Customize plays, as cue (and variant) → how many, in its few seconds.
const TRIES = {
  Typing: n => { expect(Object.keys(n)).toEqual(['keyStroke']); expect(n.keyStroke).toBeGreaterThanOrEqual(8); },
  Walking: n => { expect(Object.keys(n)).toEqual(['footstep walk wood']); expect(n['footstep walk wood']).toBeGreaterThanOrEqual(6); },
  'On a rug': n => expect(Object.keys(n)).toEqual(['footstep walk carpet']),
  Running: n => { expect(n).toMatchObject({ skid: 1 }); expect(n['footstep run wood']).toBeGreaterThanOrEqual(6); },
  'Page turn': n => expect(n).toEqual({ pageTurn: 2 }),
  Cup: n => expect(n).toEqual({ cupSetDown: 1 }),
  Door: n => expect(n).toEqual({ doorOpen: 1, doorClose: 1 }),
  Coffee: n => expect(n).toEqual({ coffeeMachine: 1, cupPickUp: 1 }),
  Sofa: n => expect(n).toEqual({ 'cushionSit sofa': 1, 'cushionRise sofa': 1 }),
  Beanbag: n => expect(n).toEqual({ 'cushionSit beanbag': 1, 'cushionRise beanbag': 1 }),
  Basketball: n => expect(n).toEqual({ ballRelease: 2, 'hoopShot swish': 1, scoreBleep: 1, 'hoopShot rim': 1, chuteBounce: 2 }),
  Arcade: n => { expect(n).toMatchObject({ coinBlip: 1 }); expect(n.arcadeButton).toBeGreaterThanOrEqual(7); expect(n.chiptune).toBeGreaterThanOrEqual(9); },
  Waiting: n => expect(n).toEqual({ throatClear: 1, knuckleTap: 1 }),
  Stuck: n => expect(n).toEqual({ sigh: 1 }),
  Cheer: n => expect(n).toEqual({ cheer: 2 }),
  Sip: n => expect(n).toEqual({ sip: 1 }),
  Chime: n => expect(n).toEqual({}),
};
const tally = list => list.reduce((n, k) => (n[k] = (n[k] || 0) + 1, n), {});
// Opens Customize and plays the buttons in `names` one after the other. Each is heard on its own bus, as loud as a
// selected agent, and the one before it fades out. `after` is played first, not checked, so the first one fades it out.
async function tryEach(page, office, names, after) {
  await office.hook({ hook_event_name: 'SessionStart', session_id: 'h1', cwd });
  await open(page, office);
  await page.getByRole('tab', { name: 'Customize' }).click();
  await page.locator('#tab-custom summary', { hasText: 'Try the sounds' }).click();
  const sounds = page.getByRole('group', { name: 'Try the sounds' });
  if (after) await sounds.getByRole('button', { name: after, exact: true }).click();
  for (const [i, name] of names.entries()) {
    await page.evaluate(() => { heard.length = 0; ramps.length = 0; window.before = { bus: soundTrial, started }; });
    await sounds.getByRole('button', { name, exact: true }).click();
    const got = await page.evaluate(() => ({
      cues: heard.map(h => [h.cue, h.pace, h.surface, h.result, h.seat].filter(Boolean).join(' ')), onItsBus: heard.every(h => h.dest === soundTrial),
      level: soundTrial.gain.value, focused: HEAR_GAIN, sources: started - before.started,
      fade: before.bus && ramps.filter(r => r.param === before.bus.gain && r.v === 0).map(r => r.t - r.at)[0] }));
    TRIES[name](tally(got.cues));
    expect(got.onItsBus, `${name}: on its own bus`).toBe(true);
    expect(got.level, `${name}: as loud as a selected agent, or a chime`).toBeCloseTo(name === 'Chime' ? 1 : got.focused, 5);
    expect(got.sources, `${name}: real Web Audio sources`).toBeGreaterThan(0);
    if (name === 'Chime') expect(got.sources, 'the two notes that knock, then the one that hums').toBe(3);
    if (i > 0 || after) { expect(got.fade, `${name}: the one before fades out`).toBeGreaterThan(.1); expect(got.fade).toBeLessThanOrEqual(.21); }
  }
  return sounds;
}

// Two tests, not one: on CI a click takes 6 to 8 s, and all the buttons in one test ran past its 3 minutes.
test('Customize plays each sound of the office to try, one at a time', async ({ page, office }) => {
  await tryEach(page, office, ['Typing', 'Walking', 'On a rug', 'Running', 'Page turn', 'Cup', 'Door', 'Coffee', 'Sofa', 'Beanbag', 'Basketball', 'Arcade']);
});

test('Customize plays the waiting, stuck, cheering and sipping sounds and the chime to try, and none while the speaker button mutes them', async ({ page, office }) => {
  const sounds = await tryEach(page, office, ['Waiting', 'Stuck', 'Cheer', 'Sip', 'Chime'], 'Arcade');
  await expect(page.locator('#try-muted')).toBeHidden();
  await page.getByRole('button', { name: 'Mute sounds' }).click();
  await expect(page.getByText('Sounds are muted.')).toBeVisible();
  await expect.poll(() => speakers(page)).toEqual({ onlyThroughMute: true, level: 0 });
  const tried = () => page.evaluate(() => ({ cues: heard.length, sources: started - before.started }));
  await page.evaluate(() => { heard.length = 0; window.before = { started }; });
  await sounds.getByRole('button', { name: 'Typing', exact: true }).click();
  await sounds.getByRole('button', { name: 'Chime', exact: true }).click();
  expect(await tried()).toEqual({ cues: 0, sources: 0 });
  await page.getByRole('button', { name: 'Mute sounds' }).click();   // pressed again: sounds back on
  await expect(page.locator('#try-muted')).toBeHidden();
  await sounds.getByRole('button', { name: 'Typing', exact: true }).click();
  expect((await tried()).sources).toBeGreaterThan(0);
  await expect.poll(() => speakers(page)).toEqual({ onlyThroughMute: true, level: 1 });
});

// Muted, the office plays nothing at all rather than playing it silently: no agent's sounds, no chimes, and after a
// few seconds the audio itself stops running. Turned back on, it picks up from now, each agent as near as it should be.
test('muted, nothing is played and the audio stops; turned back on, it picks up from now, each agent where it was', async ({ page, office }) => {
  for (const id of ['h1', 'h2']) {
    await office.hook({ hook_event_name: 'SessionStart', session_id: id, cwd });
    await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: id, cwd, prompt: `Task ${id}` });
    await edit(office, `${id}.js`, id);
  }
  await open(page, office);
  await expect.poll(() => page.evaluate(() => agents.filter(x => x.kind === 'main').length)).toBe(2);
  await page.evaluate(() => { agentOffice.held = true; goToFloor(agents[0].floor.i); });
  await settle(page);
  const a = await selectWithAClick(page, 0), b = await selectWithAClick(page, 1);
  await expect.poll(async () => count((await listen(page, 1)).cues, 'keyStroke')).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Mute sounds' }).click();
  expect(await listen(page, 4)).toMatchObject({ cues: [], sources: 0 });
  const chimed = await page.evaluate(() => { const n = started; chime('needs', agents.find(x => x.kind === 'main')); chime('done', agents.find(x => x.kind === 'main'), true); return started - n; });
  expect(chimed, 'no chimes, a preview neither').toBe(0);
  await expect.poll(() => page.evaluate(() => actx.state), { timeout: 12000 }).toBe('suspended');
  // In real time too, with the office running on its own frames, nothing starts.
  expect(await page.evaluate(async () => { const n = started; agentOffice.held = false; await new Promise(r => setTimeout(r, 2000)); agentOffice.held = true; return started - n; })).toBe(0);

  // Picked while muted: the change is made, so it's in place when the sounds come back.
  await page.locator('#roster .agent-row').nth(0).click();
  await expect.poll(() => page.evaluate(() => selected?.id)).toBe(a);
  expect(await listen(page, 6)).toMatchObject({ cues: [], sources: 0 });   // a long while typing, muted
  expect(await page.evaluate(() => Object.fromEntries(listening.map(s => [s.a.id, s.state])))).toEqual({ [a]: 'focused', [b]: 'background' });

  await page.getByRole('button', { name: 'Mute sounds' }).click();   // pressed again: sounds back on
  await expect.poll(() => page.evaluate(() => actx.state)).toBe('running');
  const first = await listen(page, .1);
  expect(count(first.cues, 'keyStroke'), 'no keys saved up from while it was muted').toBeLessThanOrEqual(4);
  const back = await listen(page, 3);
  expect(count(back.cues, 'keyStroke')).toBeGreaterThan(6);
  expect(back.sources).toBeGreaterThan(0);
  await expect.poll(() => levels(page, a)).toMatchObject({ state: 'focused', gain: expect.closeTo(1, 2), hz: expect.closeTo(16000, -2) });
  await expect.poll(() => levels(page, b)).toMatchObject({ state: 'background', gain: expect.closeTo(.15, 2), hz: expect.closeTo(700, -1) });
  await expect.poll(() => speakers(page)).toEqual({ onlyThroughMute: true, level: 1 });
});

// The lift doors' cues as they're called: where the doors are (0 shut, 1 open), how loud and how open the filter of what
// they play through is, how soon they're due, and whether that goes on through the listened agent's own bus.
const watchDoors = page => page.evaluate(() => {
  window.doors = [];
  for (const k of ['doorOpen', 'doorClose']) {
    const f = FOLEY[k];
    FOLEY[k] = (ctx, dest, t, o) => { const lp = wires.findLast(([from]) => from === dest)?.[1], bus = listening.find(s => s.a.kind === 'main');
      doors.push({ cue: k, lift: lift.open, gain: dest.gain.value, hz: lp?.frequency.value, in: dueIn(ctx, t), throughBus: wires.some(([from, to]) => from === lp && to === bus?.near), dest });
      return f(ctx, dest, t, o); };
  }
});
// Where a bus's fade has got to on the audio clock, which the doors copy. Tests run the office faster than that clock,
// so wait for a fade to finish there before an agent reaches the doors.
const settled = (page, gain) => expect.poll(() => page.evaluate(() => hearLevel(listening[0], actx.currentTime).gain)).toBeCloseTo(gain, 2);
// Runs the office until `done` (an expression of the agent `a`) is true, and says whether it got there. It runs in one
// go, so the page takes no messages meanwhile: after a hook, wait for it to land first (landed).
const until = (page, done) => page.evaluate(async done => { const a = agents.find(x => x.kind === 'main'), ok = new Function('a', 'return ' + done);
  for (let i = 0; i < 600 && !ok(a); i++) await agentOffice.advance(.1); return ok(a); }, done);
// Waits for a hook the test sent to reach the office, seen as `done` (an expression of the agent `a`) coming true.
const landed = (page, done) => expect.poll(() => page.evaluate(done => new Function('a', 'return ' + done)(agents.find(x => x.kind === 'main')), done)).toBe(true);
// Sends the agent somewhere, and keeps it there: on a break it would drift to another spot after 45 s of real time, and
// on a slow machine a test runs that long.
const goTo = (page, where) => page.evaluate(where => { const a = agents.find(x => x.kind === 'main'); heard.length = 0; a.nextRoam = Infinity;
  place(a, where === 'home' ? a.home : where === 'lift' ? DOOR : freeSpots([where], a.floor)[0], true); }, where);

test('the lift doors are heard opening and shutting as the agent you follow leaves through them, in time with them', async ({ page, office }) => {
  await onABreak(page, office);
  await selectWithAClick(page);
  await settled(page, 1);
  await watchDoors(page);
  await office.hook({ hook_event_name: 'SessionEnd', session_id: 'h1', cwd });
  await landed(page, 'a.exiting');
  expect(await until(page, '!agents.includes(a)')).toBe(true);
  await page.evaluate(() => agentOffice.advance(.5));
  const d = await page.evaluate(() => doors.map(({ dest, ...x }) => ({ ...x, fades: ramps.some(r => r.param === dest.gain) })));
  expect(d.map(x => x.cue)).toEqual(['doorOpen', 'doorClose']);
  expect(d[0].lift, 'opens as the doors start to move').toBeLessThan(.05);
  expect(d[1].lift, 'shuts as they start back').toBeGreaterThan(.95);
  for (const x of d) {
    expect(x).toMatchObject({ gain: expect.closeTo(1, 2), hz: expect.closeTo(16000, -2), in: expect.closeTo(.05, 2), throughBus: true });
    expect(x.fades, `${x.cue}: not faded out with the agent that left`).toBe(false);
  }
  expect(await page.evaluate(() => listening.length), 'the agent itself is no longer heard').toBe(0);
});

test('at the coffee bar the machine runs while the hands wait, then the cup comes out, and later goes down by the keys', async ({ page, office }) => {
  await onABreak(page, office);
  await selectWithAClick(page);
  await goTo(page, 'coffee');
  expect(await until(page, '!a.path.length')).toBe(true);
  expect(await page.evaluate(() => ({ cues: heard.filter(h => !/footstep|door/.test(h.cue)).map(h => h.cue), cup: agents.find(x => x.kind === 'main').coffee.visible })))
    .toEqual({ cues: ['coffeeMachine'], cup: false });
  // The cup comes out as it's picked up, about 5 s later: both go by the clock on the wall, as the machine's sound does.
  const out = await page.evaluate(async () => { const a = agents.find(x => x.kind === 'main'), t0 = performance.now(); let early = false;
    while (performance.now() - t0 < 9000 && !heard.some(h => h.cue === 'cupPickUp')) { early ||= a.coffee.visible; await agentOffice.advance(.05); await new Promise(r => setTimeout(r, 20)); }
    return { early, picked: heard.some(h => h.cue === 'cupPickUp'), cup: a.coffee.visible, after: (performance.now() - t0) / 1000 }; });
  expect(out).toMatchObject({ early: false, picked: true, cup: true });
  expect(out.after).toBeGreaterThan(3.5);

  await page.evaluate(() => { agents.find(x => x.kind === 'main').arrivedAt = -1e9; });   // at the bar long enough to move on
  await edit(office, 'cart.js');                                   // back to work: it carries the cup and puts it down to type
  await landed(page, 'a.busy');
  expect(await until(page, 'a.cupDown.visible')).toBe(true);
  await page.evaluate(() => agentOffice.advance(.1));
  const visit = await page.evaluate(() => heard.map(h => h.cue).filter(c => ['coffeeMachine', 'cupPickUp', 'cupSetDown'].includes(c)));
  expect(visit).toEqual(['coffeeMachine', 'cupPickUp', 'cupSetDown']);

  // Called away before the cup is out: the machine fades behind it, and there's no cup to pick up.
  await page.evaluate(() => { agents.find(x => x.kind === 'main').arrivedAt = -1e9; });
  await goTo(page, 'coffee');
  expect(await until(page, '!a.path.length && a.brewing')).toBe(true);
  const left = await page.evaluate(async () => { const a = agents.find(x => x.kind === 'main'), brew = listening[0].brew; ramps.length = 0;
    place(a, a.home, true); await agentOffice.advance(.1);
    const r = ramps.find(r => r.param === brew.gain && r.v === 0); return { cues: heard.map(h => h.cue).filter(c => !/footstep|door/.test(c)), fade: r && r.t - r.at }; });
  expect(left.cues).toEqual(['coffeeMachine']);
  expect(left.fade).toBeGreaterThan(.2);
  expect(left.fade).toBeLessThanOrEqual(.31);
});

test('sitting down on a soft seat is heard as the body settles, and standing up as it goes', async ({ page, office }) => {
  await onABreak(page, office);
  await selectWithAClick(page);
  const visits = [];
  for (const seat of ['sofa', 'armchair', 'pouf', 'beanbag']) {
    await goTo(page, seat);
    expect(await until(page, '!a.path.length')).toBe(true);
    await page.evaluate(() => agentOffice.advance(.3));
    visits.push(await page.evaluate(() => heard.filter(h => h.cue.startsWith('cushion') || h.cue === 'footstep')
      .map(h => h.cue === 'footstep' ? 'step' : [h.cue, h.seat, h.in.toFixed(2)].join(' ')).filter((c, i, all) => c !== 'step' || all[i - 1] !== 'step')));   // a run of steps as one
  }
  expect(visits).toEqual([
    ['step', 'cushionSit sofa 0.15'],                              // as the body sinks into it: HEAR_LEAD and 0.1 s
    ['cushionRise sofa 0.05', 'step', 'cushionSit armchair 0.15'], // up as it starts to walk, before the first step
    ['cushionRise armchair 0.05', 'step', 'cushionSit pouf 0.15'],
    ['cushionRise pouf 0.05', 'step', 'cushionSit beanbag 0.15'],
  ]);
  // Heard again while it sits, it doesn't sit down twice.
  await page.getByRole('tab', { name: 'Customize' }).click();
  await page.getByLabel('Hear the selected agent at work').uncheck();
  await page.getByLabel('Hear the selected agent at work').check();
  await expect.poll(() => page.evaluate(() => listening.length)).toBe(1);
  expect((await listen(page, 1)).cues).toEqual([]);
});

test('the doors, the coffee machine and the seats are faint for the agent in the background, and silent with its sounds off', async ({ page, office }) => {
  await onABreak(page, office);
  const id = await selectWithAClick(page);
  await page.getByRole('button', { name: 'Close agent details' }).click();
  await page.evaluate(() => agentOffice.advance(.1));
  await expect.poll(() => levels(page, id)).toMatchObject({ state: 'background', gain: expect.closeTo(.15, 2), hz: expect.closeTo(700, -1) });
  await settled(page, .15);
  await watchDoors(page);
  const onItsBus = () => page.evaluate(() => heard.filter(h => !/footstep|door/.test(h.cue)).map(h => [h.cue, h.dest === listening[0].gain || h.dest === listening[0].brew]));
  await goTo(page, 'lift');
  expect(await until(page, '!a.path.length')).toBe(true);
  await goTo(page, 'sofa');
  expect(await until(page, '!a.path.length')).toBe(true);
  await page.evaluate(() => agentOffice.advance(.3));
  expect(await onItsBus()).toEqual([['cushionSit', true]]);
  await goTo(page, 'coffee');
  expect(await until(page, '!a.path.length')).toBe(true);
  expect(await onItsBus()).toEqual([['cushionRise', true], ['coffeeMachine', true]]);
  const background = { gain: expect.closeTo(.15, 2), hz: expect.closeTo(700, -1), throughBus: true };
  expect(await page.evaluate(() => doors.map(({ cue, gain, hz, throughBus }) => ({ cue, gain, hz, throughBus }))))
    .toEqual([{ cue: 'doorOpen', ...background }, { cue: 'doorClose', ...background }]);

  await page.getByRole('tab', { name: 'Customize' }).click();
  await page.getByLabel('Hear the selected agent at work').uncheck();
  for (const to of ['lift', 'sofa', 'coffee']) {
    await goTo(page, to);
    expect(await until(page, '!a.path.length')).toBe(true);
    await page.evaluate(() => agentOffice.advance(.3));
    expect(await page.evaluate(() => heard.map(h => h.cue)), `${to}, with its sounds off`).toEqual([]);
  }
  expect(await page.evaluate(() => doors.length)).toBe(2);
});

test('the sounds to try fit a phone’s panel, every button in full', async ({ page, office }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await office.hook({ hook_event_name: 'SessionStart', session_id: 'h1', cwd });
  await open(page, office);
  await page.getByRole('tab', { name: 'Customize' }).click();
  await page.locator('#tab-custom summary', { hasText: 'Try the sounds' }).click();
  const sounds = page.getByRole('group', { name: 'Try the sounds' });
  await sounds.scrollIntoViewIfNeeded();
  const fit = await sounds.evaluate(g => { const box = g.getBoundingClientRect(), r = [...g.querySelectorAll('button')].map(b => b.getBoundingClientRect());
    return { n: r.length, inside: r.every(b => b.left >= box.left && b.right <= box.right && b.right <= innerWidth),
      apart: r.every((b, i) => r.every((c, j) => i === j || b.right <= c.left || c.right <= b.left || b.bottom <= c.top || c.bottom <= b.top)) }; });
  expect(fit).toEqual({ n: 17, inside: true, apart: true });
});

// The agent's own sounds, each as an [office seconds since the start, cue] list: what it played while the office ran
// `seconds` (on the agent's clock, so the times show the gaps between them).
const attention = (page, seconds) => page.evaluate(async seconds => { const a = agents.find(x => x.kind === 'main'), t0 = a.animT, out = [];
  heard.length = 0;
  for (let t = 0; t < seconds; t += .25) { await agentOffice.advance(.25); for (const h of heard.splice(0)) out.push([+(a.animT - t0).toFixed(2), h.cue, h]); }
  return out.filter(([, cue]) => ['throatClear', 'knuckleTap', 'sigh', 'cheer', 'sip'].includes(cue)).map(([t, cue, h]) => ({ t, cue, big: h.big, in: h.in, onBus: h.dest === listening[0]?.gain })); }, seconds);
const gaps = list => list.slice(1).map((x, i) => x.t - list[i].t);

test('an agent asking for permission clears its throat, then knocks now and then; a stuck one sighs; a winner cheers', async ({ page, office }) => {
  await onABreak(page, office);
  await selectWithAClick(page);
  await edit(office, 'cart.js');
  await expect.poll(() => page.evaluate(() => { const a = agents.find(x => x.kind === 'main'); return animationPose(a, a.path.length > 0); })).toBe('type');

  await office.hook({ hook_event_name: 'Notification', session_id: 'h1', cwd, notification_type: 'permission_prompt', message: 'Run tests' });
  await expect.poll(() => page.evaluate(() => animationPose(agents.find(x => x.kind === 'main'), false))).toBe('raise');
  const asking = await attention(page, 20);
  expect(asking[0]).toMatchObject({ t: expect.closeTo(.25, 1), cue: 'throatClear', onBus: true });   // as the hand goes up
  expect(asking.slice(1).every(x => x.cue === 'knuckleTap')).toBe(true);
  expect(asking.length).toBeGreaterThanOrEqual(3);                  // then a knock every 6 to 9 seconds
  expect(asking.length).toBeLessThanOrEqual(4);
  for (const g of gaps(asking)) { expect(g).toBeGreaterThanOrEqual(5.9); expect(g).toBeLessThanOrEqual(9.1); }

  await edit(office, 'cart.js');                                   // answered: back to work, and quiet
  await expect.poll(() => page.evaluate(() => animationPose(agents.find(x => x.kind === 'main'), false))).toBe('type');
  expect(await attention(page, 6)).toEqual([]);

  await page.evaluate(() => setStuck(agents.find(x => x.kind === 'main'), { key: 'npm test', n: STUCK_AFTER, label: 'npm test' }));
  expect(await page.evaluate(() => animationPose(agents.find(x => x.kind === 'main'), false))).toBe('frazzled');
  const stuck = await attention(page, 20);
  expect(stuck.every(x => x.cue === 'sigh')).toBe(true);
  expect(stuck.length).toBeGreaterThanOrEqual(3);                  // at once, then every 5 to 8 seconds
  expect(stuck.length).toBeLessThanOrEqual(4);
  for (const g of gaps(stuck)) { expect(g).toBeGreaterThanOrEqual(4.9); expect(g).toBeLessThanOrEqual(8.1); }

  // Unstuck: the cheer follows the sighs at once. A merge is a big cheer; a test that passes after a few tries is a small one. Each cheers once, however long it jumps.
  await page.evaluate(() => { const a = agents.find(x => x.kind === 'main'); setStuck(a, null); celebrate(a); });
  const merged = await attention(page, 3);
  expect(merged).toEqual([expect.objectContaining({ cue: 'cheer', big: true })]);
  await page.evaluate(() => { agents.find(x => x.kind === 'main').cheerUntil = 0; });
  await attention(page, 6);
  await page.evaluate(() => { agents.find(x => x.kind === 'main').cheerUntil = performance.now() + 2200; });
  expect(await attention(page, 1)).toEqual([expect.objectContaining({ cue: 'cheer', big: false })]);
});

test('a sip from a cup is heard as it reaches the lips, an empty hand is not, and none of these sounds nags', async ({ page, office }) => {
  await onABreak(page, office);
  await selectWithAClick(page);
  // Holding a takeaway coffee (or its own mug), it sips: heard when the cup reaches its face.
  await page.evaluate(() => { const a = agents.find(x => x.kind === 'main'); a.coffeeUntil = performance.now() + 6e5; a.pose = 'idle'; a.fidgetIn = 99; });
  await page.evaluate(() => agentOffice.advance(.3));
  await page.evaluate(() => { const a = agents.find(x => x.kind === 'main'); a.fidget = 'sip'; a.fidgetT = 0; });
  const sip = await attention(page, 1.5);
  expect(sip).toEqual([expect.objectContaining({ cue: 'sip', onBus: true })]);
  expect(sip[0].in).toBeCloseTo(.05 + .75, 1);                      // HEAR_LEAD, and the cup on its way up

  // Sipping every 3 s, it is heard at most once in 5 s. On its own it picks a sip or a look at random, every 2.5 to 6 s,
  // so 30 s of that now and then held only one sip far enough from the others to be heard.
  const often = await page.evaluate(async () => { const a = agents.find(x => x.kind === 'main'), t0 = a.animT, out = [];
    heard.length = 0;
    for (let i = 0; i < 120; i++) {
      if (i % 12 === 0) { a.fidget = 'sip'; a.fidgetT = 0; a.fidgetIn = 99; }
      await agentOffice.advance(.25);
      for (const h of heard.splice(0)) if (h.cue === 'sip') out.push({ t: +(a.animT - t0).toFixed(2), cue: h.cue });
    }
    return out; });
  expect(often.length).toBeGreaterThanOrEqual(2);
  expect(often.length).toBeLessThanOrEqual(6);
  for (const g of gaps(often)) expect(g).toBeGreaterThanOrEqual(5);

  // With nothing in its hand, the hand comes up empty, and there's nothing to hear.
  await page.evaluate(() => { const a = agents.find(x => x.kind === 'main'); a.coffeeUntil = 0; a.hasMug = false; a.fidgetIn = 99; });
  await attention(page, 6);
  await page.evaluate(() => { const a = agents.find(x => x.kind === 'main'); a.fidget = 'sip'; a.fidgetT = 0; });
  expect(await attention(page, 1.5)).toEqual([]);

  // Asked, answered and asked again within a few seconds: the throat is cleared once. A sigh may still follow it.
  const flip = async (p, s) => { await page.evaluate(p => { agents.find(x => x.kind === 'main').pose = p; }, p); return attention(page, s); };
  const flips = [...await flip('raise', 1), ...await flip('idle', 1), ...await flip('raise', 1), ...await flip('frazzled', 1)];
  expect(flips.map(x => x.cue)).toEqual(['throatClear', 'sigh']);
});

test('the waiting, stuck and cheering sounds are faint in the background, off with its sounds off, and muted with the speaker button', async ({ page, office }) => {
  await onABreak(page, office);
  const id = await selectWithAClick(page);
  await page.getByRole('button', { name: 'Close agent details' }).click();
  await page.evaluate(() => agentOffice.advance(.1));
  await expect.poll(() => levels(page, id)).toMatchObject({ state: 'background', gain: expect.closeTo(.15, 2), hz: expect.closeTo(700, -1) });
  const pose = p => page.evaluate(p => { const a = agents.find(x => x.kind === 'main'); a.pose = p; if (p === 'cheer') a.cheerUntil = performance.now() + 5000; else a.cheerUntil = 0; }, p);
  const all = [];
  for (const p of ['raise', 'frazzled', 'cheer']) { await pose(p); all.push(...await attention(page, 6)); }
  // A sigh comes every 5–8 s, so the 6 s window may hold two: compare each kind once.
  expect(all.every(x => x.onBus)).toBe(true);   // on its own bus, which is in the background
  expect(all.map(x => x.cue).filter((c, i, cs) => c !== cs[i - 1])).toEqual(['throatClear', 'sigh', 'cheer']);

  await page.getByRole('tab', { name: 'Customize' }).click();
  await page.getByLabel('Hear the selected agent at work').uncheck();
  for (const p of ['idle', 'raise', 'idle', 'frazzled', 'idle', 'cheer']) { await pose(p); expect(await attention(page, 6), `${p}, with its sounds off`).toEqual([]); }
  await page.getByLabel('Hear the selected agent at work').check();

  // The speaker button: the sounds still go through soundOut, which is silent. Its level is read at the end, after the
  // audio rests (7 s muted) and its clock stops, so keep it live from now: its fade to silence is read as it happens.
  await page.evaluate(() => keepLive(soundOut));
  await page.getByRole('button', { name: 'Mute sounds' }).click();
  await pose('idle'); await attention(page, 6);
  await pose('raise');
  await page.getByRole('tab', { name: 'Agents' }).click();
  // Muted, the audio rests after 7 s and a click doesn't start it again, so wait for the agent to be picked, not for
  // the audio: a slow machine gets this far after more than 7 s.
  await page.evaluate(() => agentOffice.advance(.3));
  await page.locator('#roster .agent-row').first().click();
  await expect.poll(() => page.evaluate(() => selected?.kind)).toBe('main');
  await page.evaluate(() => agentOffice.advance(.3));
  await expect.poll(() => speakers(page)).toEqual({ onlyThroughMute: true, level: 0 });
});

// Safari lets audio start only from a tap or click that ends, and can leave it paused ('interrupted') after a call or
// the lock screen. Any later tap or click must start it again, with a silent one-sample sound that opens WebKit's output.
test('a click wakes paused audio, as Safari needs', async ({ page, office }) => {
  await open(page, office);
  await page.mouse.click(5, 5);
  await expect.poll(() => page.evaluate(() => actx?.state)).toBe('running');
  await page.evaluate(() => actx.suspend());
  await expect.poll(() => page.evaluate(() => actx.state)).toBe('suspended');
  const before = await page.evaluate(() => started);
  await page.evaluate(() => document.body.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  await expect.poll(() => page.evaluate(() => actx.state)).toBe('running');
  expect(await page.evaluate(() => started)).toBeGreaterThan(before);   // the silent unlock sound
  // Muted, a click leaves the audio at rest.
  await page.keyboard.press('m');
  await page.evaluate(() => actx.suspend());
  await page.evaluate(() => document.body.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => actx.state)).toBe('suspended');
});
