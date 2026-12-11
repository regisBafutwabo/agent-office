import { test, expect } from './office.mjs';

// CI draws in software, about one frame every 0.7 s, so it can only check the upper limits, not how fast a frame comes.
const slow = !!process.env.CI;
const openWith = async (page, office, query = '') => {
  await page.goto(`${office.url}/${query}#k=${office.key}`);
  await expect(page.locator('body')).toHaveClass(/live/);
};
// Frames drawn, and animation callbacks the browser gave, over `ms`.
const count = (page, ms) => page.evaluate(ms => new Promise(done => {
  const o = window.agentOffice, f0 = o.frames; let ticks = 0, on = true;
  const tick = () => { if (on) { ticks++; requestAnimationFrame(tick); } };
  requestAnimationFrame(tick);
  setTimeout(() => { on = false; done({ frames: o.frames - f0, ticks }); }, ms);
}), ms);
const busyAgent = async office => {
  const cwd = '/tmp/e2e-power';
  await office.hook({ hook_event_name: 'SessionStart', session_id: 'p1', cwd });
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'p1', cwd, prompt: 'Fix the cart' });
  await office.hook({ hook_event_name: 'PreToolUse', session_id: 'p1', cwd, tool_name: 'Edit', tool_input: { file_path: cwd + '/cart.js' } });
};

test('a computer draws every frame, at full quality', async ({ page, office }) => {
  await openWith(page, office);
  expect(await page.evaluate(() => [window.agentOffice.powerSave, renderer.getPixelRatio() <= 2, renderer.shadowMap.autoUpdate, renderer.shadowMap.type === THREE.PCFSoftShadowMap]))
    .toEqual([false, true, true, true]);
  const { frames, ticks } = await count(page, 1500);
  expect(frames).toBeGreaterThan(0);
  expect(Math.abs(frames - ticks)).toBeLessThanOrEqual(2);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

  test('a still office drops to a few frames a second and wakes up at a touch', async ({ page, office }) => {
    await openWith(page, office);
    expect(await page.evaluate(() => [window.agentOffice.powerSave, renderer.getPixelRatio(), renderer.shadowMap.autoUpdate]))
      .toEqual([true, 1.5, false]);
    await page.waitForTimeout(2500);                               // let the camera settle
    const sim0 = await page.evaluate(() => simTime / speed);
    const still = await count(page, 2000);
    // A frame now covers 0.2 s; it is stepped in pieces, so time in the office still keeps up with the clock.
    if (!slow) expect(await page.evaluate(() => simTime / speed) - sim0).toBeGreaterThan(1.6);
    expect(still.frames).toBeLessThanOrEqual(13);                  // about 5 a second
    if (!slow) expect(still.frames).toBeGreaterThanOrEqual(4);

    // Input draws the next frame at once, and keeps it quick for a moment.
    const woke = await page.evaluate(() => new Promise(done => {
      const o = window.agentOffice, f0 = o.frames, t0 = performance.now();
      window.dispatchEvent(new WheelEvent('wheel'));   // a wheel, not a tap: the page's own tap handlers take ~0.2 s here
      const wait = () => o.frames > f0 ? done(performance.now() - t0) : requestAnimationFrame(wait);
      requestAnimationFrame(wait);
    }));
    if (!slow) expect(woke).toBeLessThan(100);
    const awake = await count(page, 1000);
    expect(awake.frames).toBeLessThanOrEqual(32);
    if (!slow) expect(awake.frames).toBeGreaterThan(still.frames / 2 + 8);
  });

  test('a working agent keeps 30 frames a second', async ({ page, office }) => {
    await busyAgent(office);
    await openWith(page, office);
    await expect.poll(() => page.evaluate(() => window.agentOffice.agents.some(a => a.pose === 'type'))).toBe(true);
    const busy = await count(page, 2000);
    expect(busy.frames).toBeLessThanOrEqual(62);
    if (!slow) expect(busy.frames).toBeGreaterThanOrEqual(40);

  });

  test('a finger that moves on every screen refresh gets 30 frames a second, not more', async ({ page, office }) => {
    await openWith(page, office);
    await page.waitForTimeout(2500);
    const moved = await page.evaluate(ms => new Promise(done => {
      const o = window.agentOffice, f0 = o.frames; let on = true;
      const move = () => { if (!on) return; window.dispatchEvent(new PointerEvent('pointermove', { clientX: 100 + Math.random() * 50, clientY: 300 })); requestAnimationFrame(move); };
      requestAnimationFrame(move);
      setTimeout(() => { on = false; done(o.frames - f0); }, ms);
    }), 2000);
    expect(moved).toBeLessThanOrEqual(62);
    if (!slow) expect(moved).toBeGreaterThanOrEqual(40);
  });

  test('an empty building at night, with the rooftop party on show, drops to a few frames a second', async ({ page, office }) => {
    await openWith(page, office, '?time=23:00');
    await page.evaluate(() => goBuilding());
    await page.waitForTimeout(5000);                               // let the camera fly out and settle
    expect(await page.evaluate(() => [isParty(), roofGroup.visible, agents.length])).toEqual([true, true, 0]);
    const night = await count(page, 2000);
    expect(night.frames).toBeLessThanOrEqual(13);
  });

  test('a raised hand (stuck, or waiting for you) drops to a few frames a second', async ({ page, office }) => {
    await busyAgent(office);
    await openWith(page, office);
    await expect.poll(() => page.evaluate(() => window.agentOffice.agents.some(a => a.pose === 'type'))).toBe(true);
    await page.evaluate(() => setStuck(agents.find(a => a.kind === 'main'), { key: 'npm test', n: 3, label: 'npm test' }, true));
    expect(await page.evaluate(() => agents.find(a => a.kind === 'main').pose)).toMatch(/^(raise|frazzled)$/);   // a stuck agent at its desk is frazzled where that pose exists
    await page.waitForTimeout(2500);
    const stuck = await count(page, 2000);
    expect(stuck.frames).toBeLessThanOrEqual(13);
  });

  test('a VR headset gets every frame', async ({ page, office }) => {
    await openWith(page, office);
    await page.waitForTimeout(2500);
    // No headset here: say a session is on, and hold the clock so the office does not try to read controllers.
    await page.evaluate(() => { window.agentOffice.held = true; renderer.xr.isPresenting = true; });
    const vr = await count(page, 1500);
    await page.evaluate(() => { renderer.xr.isPresenting = false; window.agentOffice.held = false; });
    expect(vr.frames).toBeGreaterThan(0);
    expect(Math.abs(vr.frames - vr.ticks)).toBeLessThanOrEqual(2);
  });

  test('?power=full turns power saving off', async ({ page, office }) => {
    await openWith(page, office, '?power=full');
    expect(await page.evaluate(() => [window.agentOffice.powerSave, renderer.shadowMap.autoUpdate])).toEqual([false, true]);
  });
});

test('?power=save turns power saving on, for a TV', async ({ page, office }) => {
  await openWith(page, office, '?power=save');
  expect(await page.evaluate(() => window.agentOffice.powerSave)).toBe(true);
});
