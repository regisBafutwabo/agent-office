import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, open } from './office.mjs';

// The Fix Bench reads GitHub through a fake GitHub CLI (tests/fixtures/gh) that knows made-up pull requests on acme/shop.
const save = (office, body) => fetch(`${office.url}/api/fixes/config`, { method: 'PUT', headers: { Authorization: `Bearer ${office.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const saved = async office => (await (await fetch(`${office.url}/api/fixes`, { headers: { Authorization: `Bearer ${office.key}` } })).json()).filter;
// What the fake gh was asked, one line a call.
const ghCalls = office => { try { return fs.readFileSync(path.join(office.root, 'gh', 'calls'), 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
// An agent at work in a checkout whose origin is acme/shop on GitHub.
async function shopCheckout(office) {
  const shop = path.join(office.root, 'shop'); fs.mkdirSync(shop);
  execFileSync('git', ['init', '-q'], { cwd: shop }); execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:acme/shop.git'], { cwd: shop });
  await office.hook({ hook_event_name: 'SessionStart', session_id: 'fix-shop', cwd: shop });
}
// The colour of the board's check dot for open pull request `row` (0 is the newest), where drawFixBoard puts it.
const dot = (page, row) => page.evaluate(r => [...fixBoard.c.getContext('2d').getImageData(316, 76 + 64 + r * 62 - 10, 1, 1).data.slice(0, 3)], row);
// Click the board in the 3D office, as a person does: face it from the room, then click where it is on screen.
async function clickBoard(page) {
  await expect.poll(() => page.evaluate(() => !flight && viewMode === 'floor')).toBe(true);
  // Put the camera there at once, not with its glide: a slow test machine draws too few frames for the glide to end in time.
  const drawn = await page.evaluate(() => {
    goal.target.set(.6, 0, -3.4); goal.radius = 7; goal.theta = 0; goal.phi = 1.1;
    cam.target.copy(goal.target); cam.radius = 7; cam.theta = 0; cam.phi = 1.1;
    return window.agentOffice.frames;
  });
  await expect.poll(() => page.evaluate(() => window.agentOffice.frames)).toBeGreaterThan(drawn);   // a frame drawn from there, so the camera's matrices match
  await expect.poll(() => page.evaluate(() => Math.abs(cam.radius - 7) < .05 && Math.abs(cam.phi - 1.1) < .01 && Math.abs(cam.theta) < .01)).toBe(true);
  const at = await page.evaluate(() => {
    const v = fixBoard.mesh.getWorldPosition(new THREE.Vector3()).project(camera), r = canvas.getBoundingClientRect();
    return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height };
  });
  await page.mouse.click(at.x, at.y);
  await expect(page.locator('#fixes')).toBeVisible();
}
// An agent at work, so the office shows the floor and not the "no agent sessions yet" card.
const someone = office => office.hook({ hook_event_name: 'SessionStart', session_id: 'fix-1', cwd: '/tmp/e2e-fix-shop' });

test('the board shows the open pull requests and how their checks went', async ({ page, office }) => {
  expect((await save(office, { repo: 'acme/shop' })).status).toBe(200);
  await open(page, office);
  await expect.poll(() => dot(page, 1)).toEqual([0xFF, 0x7B, 0x72]);               // #411: a check failed
  expect(await dot(page, 0)).toEqual([0x52, 0xC9, 0x6F]);                         // #412: the checks passed
  expect(await dot(page, 2)).toEqual([0xF2, 0xA2, 0x2C]);                         // #409: the checks are running
});

test('Customize points the bench at a repository, and its card links to each pull request', async ({ page, office }) => {
  await someone(office);
  await open(page, office);
  await clickBoard(page);
  await expect(page.locator('#fixes-note')).toHaveText('Pick a repository in Customize to see the pull requests a bot opens there.');
  await page.locator('#fixes-setup').click();                                      // "Choose a repository"
  await expect(page.locator('#fixes')).toBeHidden();
  await expect(page.locator('#fix-repo')).toBeFocused();

  await page.locator('#fix-repo').fill('acme/shop; rm -rf /');
  await page.locator('#fix-save').click();
  await expect(page.locator('#fix-error')).toHaveText(/^Type the repository as owner\/name/);
  await page.locator('#fix-repo').fill('acme/shop');
  await page.locator('#fix-save').click();
  await expect(page.locator('#toasts')).toContainText('The Fix Bench now shows acme/shop.');
  await expect(page.locator('#fix-error')).toBeHidden();
  await expect(page.locator('#fix-off')).toBeVisible();

  await clickBoard(page);
  const card = page.locator('#fixes');
  await expect(page.locator('#fixes-sub')).toHaveText('acme/shop · pull requests by app/cursor');
  await expect(page.locator('#fixes-note')).toBeHidden();
  const links = card.locator('.fix-list a');
  await expect(links).toHaveCount(7);                                              // 5 open, 2 merged
  await expect(links.first()).toHaveAttribute('href', 'https://github.com/acme/shop/pull/412');
  await expect(links.first()).toHaveAttribute('target', '_blank');
  await expect(links.first()).toHaveAttribute('rel', 'noopener');
  await expect(links.nth(1)).toContainText('#411 · A check failed');
  await expect(links.nth(1).locator('.fix-dot')).toHaveAttribute('data-checks', 'fail');
  await expect(links.nth(3)).toContainText('No checks · Draft');
  await expect(links.nth(4).locator('.fix-t')).toHaveText(/…$/);                   // a long title is cut short
  await expect(card.locator('h3').nth(1)).toHaveText('Merged in the last 7 days · 2');
  await expect(links.nth(5)).toHaveAttribute('href', 'https://github.com/acme/shop/pull/404');   // the latest merge first
  await page.locator('#fixes-done').click();
  await expect(card).toBeHidden();

  await page.reload();                                                             // the office keeps the setting, not this browser
  await expect(page.locator('body')).toHaveClass(/live/);
  await page.locator('[data-tab="custom"]').click();
  await expect(page.locator('#fix-repo')).toHaveValue('acme/shop');
  await page.locator('#fix-off').click();
  await expect(page.locator('#toasts')).toContainText('The Fix Bench is off.');
  await expect(page.locator('#fix-repo')).toHaveValue('');
  await expect(page.locator('#fix-off')).toBeHidden();
});

test('the bench can show the pull requests that need your review instead of a bot\'s', async ({ page, office }) => {
  await someone(office);
  expect((await save(office, { repo: 'acme/shop' })).status).toBe(200);
  await open(page, office);
  await page.locator('[data-tab="custom"]').click();
  await expect(page.locator('#fix-author')).toBeVisible();
  await page.getByLabel('Pull requests that need my review').check();               // saved at once
  await expect(page.locator('#fix-author')).toBeHidden();                          // no author to choose
  await expect(page.locator('#toasts')).toContainText('The Fix Bench now shows acme/shop.');
  await expect.poll(() => saved(office)).toEqual({ kind: 'review' });

  await clickBoard(page);
  await expect(page.locator('#fixes-sub')).toHaveText('acme/shop · waiting for your review');
  await expect(page.locator('#fixes h3')).toHaveText(['Waiting for your review · 2']);   // a merged pull request waits for no one
  await expect(page.locator('#fixes .fix-list a').first()).toHaveAttribute('href', 'https://github.com/acme/shop/pull/415');
  await page.locator('#fixes-done').click();

  await page.reload();
  await expect(page.locator('body')).toHaveClass(/live/);
  await page.locator('[data-tab="custom"]').click();
  await expect(page.getByLabel('Pull requests that need my review')).toBeChecked();
  await expect(page.locator('#fix-author')).toBeHidden();
});

test('Customize lists the repositories to pick from, the office\'s first; picking one turns the board on', async ({ page, office }) => {
  await shopCheckout(office);
  await open(page, office);
  await page.locator('[data-tab="custom"]').click();
  const repos = page.locator('#fix-repos'), names = repos.locator('[data-pick] span');
  await expect(repos).toBeHidden();
  expect(ghCalls(office).filter(c => c.startsWith('api user/repos'))).toEqual([]);   // GitHub isn't asked until you choose

  await page.locator('#fix-repo').click();
  await expect(repos.locator('.fix-pick-h')).toHaveText(['In this office', 'On GitHub']);
  await expect(names).toHaveText(['acme/shop', 'acme/api', 'octo-org/infra', 'acme/docs']);   // GitHub's ACME/Shop is the office's acme/shop
  await page.locator('#fix-repo').fill('ACME/');
  await expect(names).toHaveText(['acme/shop', 'acme/api', 'acme/docs']);
  await page.locator('#fix-repo').fill('nothing-like-it');
  await expect(repos).toContainText('No repository in the list matches. Type it as owner/name, then click Save.');
  await page.locator('#fix-repo').press('Escape');
  await expect(repos).toBeHidden();
  await page.locator('#fix-repo').fill('');
  await repos.getByRole('button', { name: 'acme/shop' }).click();
  await expect(page.locator('#toasts')).toContainText('The Fix Bench now shows acme/shop.');
  await expect(repos).toBeHidden();
  await expect(page.locator('#fix-repo')).toHaveValue('acme/shop');
  await expect.poll(() => dot(page, 1)).toEqual([0xFF, 0x7B, 0x72]);               // the board is on: #411's check failed

  // Who opens pull requests on acme/shop, the most first; Cursor's cloud agents, the default, are marked.
  await page.locator('#fix-author').click();
  const authors = page.locator('#fix-authors');
  await expect(authors.locator('[data-pick] span')).toHaveText(['app/cursor', 'octocat', 'app/dependabot', 'hubot']);
  await expect(authors.locator('[aria-current="true"]')).toHaveAttribute('data-pick', 'app/cursor');
  await expect(authors.locator('[data-pick="app/cursor"] small')).toHaveText('Bot · 4 pull requests');
  await expect(authors.locator('[data-pick="hubot"] small')).toHaveText('1 pull request');
  await page.locator('#fix-author').press('ArrowDown');                           // by keyboard: into the list, down one, Enter
  await expect(authors.locator('[data-pick="app/cursor"]')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(() => saved(office)).toEqual({ kind: 'author', author: 'octocat' });
  await expect(authors).toBeHidden();
  await expect(page.locator('#fix-author')).toBeFocused();
  await expect(page.locator('#fix-author')).toHaveValue('octocat');
});

test('without GitHub CLI signed in, the lists say so, and a name can still be typed', async ({ page, office }) => {
  await shopCheckout(office);
  office.gh('signed-out');
  await open(page, office);
  await page.locator('[data-tab="custom"]').click();
  await page.locator('#fix-repo').click();
  const repos = page.locator('#fix-repos');
  await expect(repos.locator('[role="status"]')).toHaveText('GitHub CLI (gh) is not signed in, so GitHub’s list is missing. Run gh auth login in a terminal. You can still type a repository as owner/name.');
  await expect(repos.locator('[data-pick] span')).toHaveText(['acme/shop']);     // the office's checkouts still come
  await page.locator('#fix-repo').fill('acme/api');
  await page.locator('#fix-save').click();
  await expect(page.locator('#toasts')).toContainText('The Fix Bench now shows acme/api.');

  await page.locator('#fix-author').click();
  await expect(page.locator('#fix-authors [role="status"]')).toHaveText('GitHub CLI (gh) is not signed in, so GitHub’s list is missing. Run gh auth login in a terminal. You can still type an author, such as app/cursor.');
  await page.locator('#fix-author').fill('octocat');
  await page.locator('#fix-author').press('Enter');
  await expect.poll(() => saved(office)).toEqual({ kind: 'author', author: 'octocat' });
});

test('when GitHub can\'t answer, the card says why and what to do', async ({ page, office }) => {
  await someone(office);
  office.gh('signed-out');
  expect((await save(office, { repo: 'acme/shop' })).status).toBe(200);
  await open(page, office);
  await clickBoard(page);
  await expect(page.locator('#fixes-note')).toHaveText('GitHub CLI (gh) is not signed in. Run gh auth login in a terminal. The board tries again within a minute.');
  await expect(page.locator('#fixes-note')).toHaveClass(/bad/);
  await expect(page.locator('#fixes-setup')).toHaveText('Change repository');
  await expect(page.locator('#fixes .fix-list')).toHaveCount(0);
  await page.locator('#fixes-done').click();

  office.gh('no-repo');
  expect((await save(office, { repo: 'acme/gone' })).status).toBe(200);
  await page.evaluate(() => loadFixes());
  await clickBoard(page);
  await expect(page.locator('#fixes-sub')).toHaveText('acme/gone · pull requests by app/cursor');
  await expect(page.locator('#fixes-note')).toHaveText('GitHub can’t find this repository, or your account can’t see it. Check its name in Customize.');
});

test('the demo\'s bench shows made-up pull requests that go nowhere', async ({ page, office }) => {
  await page.goto(`${office.url}/?demo`);
  // Demo agents walk about and could be under the pointer, so open the card the way a click on the board does.
  await page.evaluate(() => openFixes());
  await expect(page.locator('#fixes-note')).toHaveText('Made-up pull requests for the demo.');
  await expect(page.locator('#fixes .fix-row')).toHaveCount(7);
  await expect(page.locator('#fixes a')).toHaveCount(0);
  await expect(page.locator('#fixes-setup')).toBeHidden();
});
