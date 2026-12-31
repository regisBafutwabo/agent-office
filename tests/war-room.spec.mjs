import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, open } from './office.mjs';

test.use({ reducedMotion: 'reduce' });

// A repo where every file has a change, and hooks from agents that work in it.
function shop(office, files) {
  const cwd = path.join(office.root, 'shop'); fs.mkdirSync(cwd);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd });
  git('init', '-q', '-b', 'main');
  for (const f of files) fs.writeFileSync(path.join(cwd, f), 'one\n');
  git('add', '.'); git('commit', '-qm', 'one');
  for (const f of files) fs.appendFileSync(path.join(cwd, f), `two in ${f}\n`);
  const hook = (session_id, hook_event_name, extra) => office.hook({ session_id, hook_event_name, cwd, ...extra });
  return {
    start: async (id, prompt) => { await hook(id, 'SessionStart'); await hook(id, 'UserPromptSubmit', { prompt }); },
    edit: (id, f, extra) => hook(id, 'PostToolUse', { tool_name: 'Edit', tool_input: { file_path: path.join(cwd, f), old_string: '', new_string: `two in ${f}` }, ...extra }),
    hook,
  };
}
// Fly to the large screen and wait until the camera is still.
async function readBoard(page) {
  await page.evaluate(() => zoomTo(term));
  await expect.poll(() => page.evaluate(() => viewMode === 'screen' && Math.abs(cam.radius - goal.radius) < .01 && cam.target.distanceTo(goal.target) < .01)).toBe(true);
}
// What the large screen lists: the agents, or one agent's files.
const team = page => page.evaluate(() => teamRows(boardHolders(), agents).map(r => [r.name, r.count]));
const files = page => page.evaluate(() => { if (!boardPick) return null; const v = agentView(boardPick, Date.now()); return { name: v.name, files: v.files.map(f => [f.path, f.others]), rest: v.rest.map(f => f.path) }; });
// A real click on the n-th thing you can click on the large screen, found where the camera draws it.
async function clickBoard(page, n) {
  const at = await page.evaluate(n => {
    drawScreens(true);
    const h = term.hits[n], g = term.mesh.geometry.parameters, r = canvas.getBoundingClientRect(), left = Math.min(h.x1, h.x0 + 400);
    const p = term.mesh.localToWorld(new THREE.Vector3(((h.x0 + left) / 2 / term.c.width - .5) * g.width, (.5 - (h.y0 + h.y1) / 2 / term.c.height) * g.height, 0)).project(camera);
    return { x: r.left + (p.x + 1) / 2 * r.width, y: r.top + (1 - p.y) / 2 * r.height };
  }, n);
  await page.mouse.click(at.x, at.y);
}

test('click an agent in the war room to see the files it touched, then a file to see its changes', async ({ page, office }) => {
  const s = shop(office, ['cart.js', 'price.js', 'login.js', 'theme.js']);
  await s.start('a', 'Round the cart total'); await s.start('b', 'Fix the login page');
  await s.edit('a', 'cart.js'); await s.edit('a', 'price.js'); await s.edit('b', 'price.js'); await s.edit('b', 'login.js');
  await open(page, office);
  await readBoard(page);
  expect(await team(page)).toEqual([['Round the cart total', 2], ['Fix the login page', 2]]);
  await expect.poll(() => page.evaluate(() => agents.every(a => a.portrait && a.portrait.naturalWidth > 0))).toBe(true);   // each with its picture

  await clickBoard(page, 0);
  await expect.poll(() => files(page)).toEqual({ name: 'Round the cart total', files: [['price.js', ['Fix the login page']], ['cart.js', []]], rest: ['theme.js'] });
  await clickBoard(page, 3);                                   // after "All agents", "All changes" and price.js: cart.js
  const review = page.locator('#review');
  await expect(review).toBeVisible();
  await expect(review.locator('#rv-title')).toHaveText('Round the cart total');
  await expect(review.locator('.rv-files .path')).toHaveText([/price\.js/, /cart\.js/]);
  await expect(review.locator('#rv-diff')).toContainText('two in cart.js');

  // Its files are reviewed; the others are not.
  await review.getByRole('button', { name: 'Mark reviewed' }).click();
  await review.getByRole('button', { name: 'Show all changes in this folder' }).click();
  await expect(review.locator('.rv-files .path')).toHaveCount(4);
  await expect(review.locator('.rv-files button.seen')).toHaveCount(2);

  await page.keyboard.press('Escape');
  await expect(review).toBeHidden();
  await page.keyboard.press('Escape');                         // back to all agents, still at the screen
  await expect.poll(() => files(page)).toBe(null);
  expect(await page.evaluate(() => viewMode)).toBe('screen');
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => viewMode)).toBe('floor');
});

test('after a reload the war room still knows who touched what, with older edits and subagents that left', async ({ page, office }) => {
  const s = shop(office, ['cart.js', 'price.js']), x1 = { agent_id: 'x1', agent_type: 'Explore' };
  await s.start('a', 'Round the cart total');
  await s.edit('a', 'cart.js');
  await s.hook('a', 'SubagentStart', x1); await s.edit('a', 'price.js', x1); await s.hook('a', 'SubagentStop', x1);
  // More news than the office keeps in its feed.
  for (let i = 0; i < 210; i++) await s.hook('a', 'PreToolUse', { tool_name: 'Read', tool_input: { file_path: `/tmp/${i}` } });
  await open(page, office);
  await page.reload();
  await expect(page.locator('body')).toHaveClass(/live/);
  await expect.poll(() => team(page)).toEqual([['Round the cart total', 2]]);
  await readBoard(page);
  await clickBoard(page, 0);
  await expect.poll(() => files(page)).toEqual({ name: 'Round the cart total', files: [['price.js', []], ['cart.js', []]], rest: [] });
});

test('a list longer than the large screen scrolls to its end', async ({ page, office }) => {
  const names = Array.from({ length: 20 }, (_, i) => `file-${String(i).padStart(2, '0')}.js`), s = shop(office, names);
  await s.start('a', 'Rename everything');
  for (const f of names) await s.edit('a', f);
  await open(page, office);
  await readBoard(page);
  await clickBoard(page, 0);
  await expect.poll(async () => (await files(page))?.files.length).toBe(20);
  const radius = await page.evaluate(() => goal.radius);
  await page.mouse.wheel(0, 5000);
  await expect.poll(() => page.evaluate(() => boardScroll > 0 && boardScroll === term.over)).toBe(true);
  expect(await page.evaluate(() => goal.radius)).toBe(radius);   // the wheel moves the list, not the camera
  const last = await page.evaluate(() => term.hits.length - 1);
  await clickBoard(page, last);
  await expect(page.locator('#rv-diff')).toContainText('two in file-00.js');
});
