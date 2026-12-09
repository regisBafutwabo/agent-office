import { test, expect, open } from './office.mjs';

const cwd = '/tmp/e2e-hear';
const edit = (office, file, id = 'h1') => office.hook({ hook_event_name: 'PreToolUse', session_id: id, cwd, tool_name: 'Edit', tool_input: { file_path: `${cwd}/${file}`, old_string: 'a', new_string: 'b' } });

// Notes every sound the office plays (each cue in foley.js, with its options and the bus it goes to) and every Web
// Audio source it starts.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.started = 0;
    for (const N of [AudioBufferSourceNode, OscillatorNode]) { const start = N.prototype.start; N.prototype.start = function (...a) { started++; return start.apply(this, a); }; }
    addEventListener('DOMContentLoaded', () => {
      window.heard = [];
      for (const [k, f] of Object.entries(FOLEY)) if (k !== 'typingSchedule') FOLEY[k] = (ctx, dest, t, o) => { heard.push({ cue: k, dest, ...o, rng: undefined }); return f(ctx, dest, t, o); };
    });
  });
});
// Runs the office for `seconds` and returns what it played meanwhile.
const listen = (page, seconds) => page.evaluate(async s => { heard.length = 0; const n = started; await agentOffice.advance(s);
  return { cues: heard.map(h => h.cue), steps: heard.filter(h => h.cue === 'footstep').map(({ dest, ...h }) => h), sources: started - n }; }, seconds);
const settle = page => page.evaluate(async () => { for (let i = 0; i < 80 && agents.some(a => a.path.length); i++) await agentOffice.advance(.25); });
const count = (cues, cue) => cues.filter(c => c === cue).length;
// The office running in real time for a moment, so the agents keep making sound and each bus's level and filter settle.
const levelsAfter = (page, seconds, id) => page.evaluate(async ([s, id]) => {
  agentOffice.held = false; await new Promise(r => setTimeout(r, s * 1000)); agentOffice.held = true;
  const b = listening.find(x => x.a.id === id); return b && { state: b.state, gain: b.gain.gain.value, hz: b.lp.frequency.value };
}, [seconds, id]);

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
  await page.evaluate(() => { agentOffice.held = true; const a = agents.find(x => x.kind === 'main'); a.pref = 'desk'; goToFloor(a.floor.i); });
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
  expect(await levelsAfter(page, .8, id)).toMatchObject({ state: 'focused', gain: expect.closeTo(1, 2), hz: expect.closeTo(16000, -2) });

  // Letting go sends it to the background: it keeps typing, faint and muffled, like someone across the room.
  await page.getByRole('button', { name: 'Close agent details' }).click();
  const closed = await listen(page, 2);
  expect(count(closed.cues, 'keyStroke')).toBeGreaterThan(0);
  const bg = await levelsAfter(page, 1.5, id);
  expect(bg.state).toBe('background');
  expect(bg.gain).toBeCloseTo(.15, 1);
  expect(Math.abs(bg.hz - 700)).toBeLessThan(40);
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

  expect(await selectWithAClick(page, 1)).toBe(b);
  expect(await states()).toEqual({ [b]: 'focused', [c]: 'background' });
  expect(await levelsAfter(page, .8, b)).toMatchObject({ gain: expect.closeTo(1, 2), hz: expect.closeTo(16000, -2) });
});

test('a tab in the background is quiet, and picks up again when you come back', async ({ page, office }) => {
  await onABreak(page, office);
  await edit(office, 'cart.js');
  await selectWithAClick(page);
  await expect.poll(async () => count((await listen(page, 1)).cues, 'keyStroke')).toBeGreaterThan(0);
  const away = hidden => page.evaluate(h => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);
  await away(true);
  expect((await listen(page, 2)).cues).toEqual([]);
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

// Rendered offline, the way hear.js mixes them with the camera close. Each must be heard, end soon, and stay under the chime.
test('every sound is short, can be heard, and is quieter than the chime', async ({ page, office }) => {
  await open(page, office);
  const levels = await page.evaluate(async () => {
    const RATE = 48000, cues = { keyStroke: [{ kind: 'key' }, { kind: 'space' }, { kind: 'enter' }, { kind: 'backspace' }],
      footstep: [{ pace: 'walk', surface: 'wood' }, { pace: 'run', surface: 'wood' }, { pace: 'walk', surface: 'carpet' }],
      skid: [{}], pageTurn: [{}], cupSetDown: [{}] };
    const loudest = (d, from = 0, to = d.length) => { let m = 0; for (let i = from; i + 2400 <= to; i += 600) { let e = 0; for (let j = i; j < i + 2400; j++) e += d[j] * d[j]; m = Math.max(m, Math.sqrt(e / 2400)); } return m; };
    const render = async play => { const ctx = new OfflineAudioContext(1, 2 * RATE, RATE); play(ctx); return (await ctx.startRendering()).getChannelData(0); };
    const chime = loudest(await render(ctx => { const o = ctx.createOscillator(), v = ctx.createGain(); o.frequency.value = 309;
      v.gain.setValueAtTime(0, .1); v.gain.linearRampToValueAtTime(.2, .115); v.gain.exponentialRampToValueAtTime(.001, 1.25); o.connect(v).connect(ctx.destination); o.start(.1); o.stop(1.3); }));
    const out = [];
    for (const [cue, variants] of Object.entries(cues)) for (const o of variants) {
      const d = await render(ctx => { const bus = ctx.createGain(); bus.gain.value = HEAR_GAIN; bus.connect(ctx.destination); FOLEY[cue](ctx, bus, .1, { gain: 1, ...o }); });
      out.push({ cue: `${cue} ${JSON.stringify(o)}`, under: 20 * Math.log10(chime / loudest(d)), after: loudest(d, RATE) });
    }
    return out;
  });
  for (const l of levels) {
    expect(l.under, `${l.cue}: dB under the chime`).toBeGreaterThan(6);
    expect(l.under, `${l.cue}: dB under the chime`).toBeLessThan(40);
    expect(l.after, `${l.cue}: still sounding after 0.9 s`).toBeLessThan(1e-4);
  }
});
