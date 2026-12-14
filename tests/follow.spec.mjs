import { test, expect, open, row } from './office.mjs';

const start = async (office, id, cwd, prompt) => {
  await office.hook({ hook_event_name: 'SessionStart', session_id: id, cwd });
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: id, cwd, prompt });
};
const where = page => page.evaluate(() => ({ view: viewMode, floor: curFloor && curFloor.key, flying: !!flight }));
// With reduced motion the camera goes straight to the agent instead of flying there. CI draws about one frame every
// 0.7 s, so the flight alone outlasts the wait; what matters here is where the camera ends up.
test.use({ reducedMotion: 'reduce' });

test('the agent card header stays in place while its activity scrolls', async ({ page, office }) => {
  await page.setViewportSize({ width: 1200, height: 520 });
  const cwd = '/tmp/e2e-agent-card';
  await start(office, 'card', cwd, 'Read the examples');
  for (let i = 0; i < 6; i++) {
    await office.hook({ hook_event_name: 'PreToolUse', session_id: 'card', cwd, tool_name: 'Read', tool_input: { file_path: `${cwd}/example-${i}.js` } });
  }
  await open(page, office);
  await row(page, 'Read the examples').click();
  await page.getByRole('tab', { name: 'Activity' }).click();
  const close = page.getByRole('button', { name: 'Close agent details' });
  const before = await close.boundingBox();
  const scroll = await page.locator('#detail .d-body').evaluate(el => {
    el.scrollTop = el.scrollHeight;
    return el.scrollTop;
  });
  expect(scroll).toBeGreaterThan(0);
  expect((await close.boundingBox()).y).toBe(before.y);
  await page.mouse.click(before.x + before.width / 2, before.y + before.height / 2);
  await expect(page.locator('#detail')).toBeHidden();
});

test('a scene click closes the agent card even when leaving a screen view', async ({ page, office }) => {
  await start(office, 'outside', '/tmp/e2e-agent-card', 'Read the board');
  await open(page, office);
  await row(page, 'Read the board').click();
  const detail = page.locator('#detail');
  await expect(detail).toBeVisible();

  // The toolbar spans the whole window. Start in the strip of scene just below it.
  const bar = await page.locator('.topbar').boundingBox();
  const y = bar.y + bar.height + 4;
  expect(await page.evaluate(y => document.elementFromPoint(8, y) === canvas, y)).toBe(true);
  await page.mouse.move(8, y);
  await page.mouse.down();
  await page.mouse.move(60, y, { steps: 5 });
  await page.mouse.up();
  await expect(detail).toBeVisible();

  await page.evaluate(() => zoomTo(board));
  await page.mouse.click(8, y);
  await expect(detail).toBeHidden();
  await expect.poll(() => where(page)).toMatchObject({ view: 'floor' });
});

test('Follow takes the camera to the agent when it is not in view', async ({ page, office }) => {
  await start(office, 'f1', '/tmp/e2e-follow-shop', 'Restyle the cart');
  await start(office, 'f2', '/tmp/e2e-follow-docs', 'Write the guide');
  await open(page, office);
  await row(page, 'Restyle the cart').click();
  await expect(page.locator('#d-name')).toHaveText('Restyle the cart');

  // Step back to the whole building with the card still open, then follow from there.
  await page.locator('#lift .lift-btn[data-floor="building"]').click();
  await expect.poll(() => where(page)).toMatchObject({ view: 'building' });
  await page.locator('#d-follow').click();
  await expect(page.locator('#d-follow')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => where(page), { timeout: 15_000 }).toEqual({ view: 'floor', floor: '/tmp/e2e-follow-shop', flying: false });
  await expect(page.locator('#d-follow')).toHaveAttribute('aria-pressed', 'true');   // still following once it's there
});

test('a followed agent that takes the lift to the roof takes the camera along', async ({ page, office }) => {
  await start(office, 'r1', '/tmp/e2e-follow-roof', 'Tidy the README');
  await office.hook({ hook_event_name: 'Stop', session_id: 'r1', cwd: '/tmp/e2e-follow-roof' });
  await open(page, office);
  await row(page, 'Tidy the README').click();
  await page.locator('#d-follow').click();
  await expect.poll(() => where(page), { timeout: 15_000 }).toMatchObject({ view: 'floor', flying: false });

  await page.evaluate(async () => {
    // Step the office's clock until the walk up and across the terrace is over: left to real frames, CI's slow
    // drawing (about one frame every 0.7 s) can stretch that walk past the test's time limit.
    const a = agents.find(x => x.kind === 'main'); let done = false; goRoof(a).then(() => { done = true; });
    for (let i = 0; i < 400 && !done; i++) await agentOffice.advance(.25);
    if (!a.onRoof) throw new Error('the agent never reached the roof');
  });
  await expect.poll(() => where(page), { timeout: 15_000 }).toMatchObject({ view: 'roof', flying: false });
  await expect(page.locator('#d-follow')).toHaveAttribute('aria-pressed', 'true');
});
