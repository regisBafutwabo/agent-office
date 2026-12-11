import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, open, row } from './office.mjs';

// The office reads branches and pull requests every 200 ms here instead of every 5 s.
test.use({ prMs: 200 });

// A checkout in the test's home folder on fix/coupon, pushed to github.com/acme/shop: the branch a pull request is for.
function pushedBranch(office) {
  const repo = path.join(office.root, 'home', 'code', 'shop'); fs.mkdirSync(repo, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  git('init', '-q', '-b', 'fix/coupon'); git('commit', '-q', '--allow-empty', '-m', 'Keep the cart total');
  git('remote', 'add', 'origin', 'https://github.com/acme/shop.git');
  git('update-ref', 'refs/remotes/origin/fix/coupon', 'HEAD'); git('branch', '-q', '-u', 'origin/fix/coupon');
  return repo;
}
// A pull request as gh pr list --json gives it.
const pr = (checks, review = '') => ({ number: 412, title: 'Keep the cart total when a coupon expires', url: 'https://github.com/acme/shop/pull/412', state: 'OPEN', isDraft: false,
  reviewDecision: review, headRefOid: '', updatedAt: '2026-12-01T10:00:00Z',
  statusCheckRollup: [{ __typename: 'CheckRun', status: checks === 'running' ? 'IN_PROGRESS' : 'COMPLETED', conclusion: checks === 'fail' ? 'FAILURE' : checks === 'pass' ? 'SUCCESS' : '' }] });
const turnedOn = page => page.addInitScript(() => localStorage.setItem('agent-office:ui', JSON.stringify({ guideDone: true, city: 'generic', prs: true })));
const card = page => page.locator('#d-pr');
async function start(page, office, repo) {
  await office.hook({ hook_event_name: 'SessionStart', session_id: 'p1', cwd: repo });
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'p1', cwd: repo, prompt: 'Fix the coupon bug' });
  await open(page, office);
  await expect.poll(() => page.evaluate(() => agents.some(x => x.kind === 'main'))).toBe(true);
  await page.evaluate(() => select(agents.find(x => x.kind === 'main'), true));
}
// The agent pushes: the office reads its branch and its pull request again about 5 s later.
const push = (office, repo) => office.hook({ hook_event_name: 'PostToolUse', session_id: 'p1', cwd: repo, tool_name: 'Bash', tool_input: { command: 'git push' }, tool_response: {} });

test('the card offers to show the pull request, then shows it with a link to GitHub', async ({ page, office }) => {
  const repo = pushedBranch(office); office.gh.answer({ 'fix/coupon': [pr('pass', 'APPROVED')] });
  await start(page, office, repo);
  await expect(card(page)).toContainText("See this branch's pull request here");
  expect(office.gh.calls(), 'nothing asks GitHub while it is off').toEqual([]);
  await card(page).getByRole('button', { name: 'Turn on' }).click();
  await expect(card(page)).toContainText('#412 Keep the cart total when a coupon expires');
  await expect(card(page)).toContainText('Checks passing · Approved');
  const link = card(page).getByRole('link', { name: 'Open #412 on GitHub' });
  await expect(link).toHaveAttribute('href', 'https://github.com/acme/shop/pull/412');
  await expect(link).toHaveAttribute('target', '_blank');
  expect(office.gh.calls()).toEqual(['pr list --repo=acme/shop --head=fix/coupon --state=all --limit=5 --json=number,title,url,state,isDraft,reviewDecision,statusCheckRollup,headRefOid,updatedAt']);
  await page.getByRole('tab', { name: 'Customize' }).click();
  await expect(page.locator('#opt-prs')).toBeChecked();             // the card's button turned on the same switch
});

test('checks that turn red bring a toast and a red dot in the list', async ({ page, office }) => {
  const repo = pushedBranch(office); office.gh.answer({ 'fix/coupon': [pr('running', 'REVIEW_REQUIRED')] });
  await turnedOn(page);
  await start(page, office, repo);
  await expect(card(page)).toContainText('Checks running · Waiting for review');
  await expect(page.locator('.toast', { hasText: 'Checks failed' })).toHaveCount(0);
  office.gh.answer({ 'fix/coupon': [pr('fail', 'CHANGES_REQUESTED')] });
  await push(office, repo);
  const toast = page.locator('.toast', { hasText: 'Checks failed · #412' });
  await expect(toast).toBeVisible({ timeout: 15_000 });
  await expect(card(page)).toContainText('Checks failing · Changes requested');
  const name = await page.evaluate(() => agents.find(x => x.kind === 'main').name);
  await expect(row(page, name).locator('.pr-fail')).toHaveAttribute('title', 'Checks failing on #412');
  await page.locator('#d-close').click();
  await toast.getByRole('button', { name: 'Find' }).click();
  await expect(page.locator('#detail')).toBeVisible();
  await expect(card(page)).toContainText('#412');
});

test('turning the switch off takes the row away and stops asking GitHub', async ({ page, office }) => {
  const repo = pushedBranch(office); office.gh.answer({ 'fix/coupon': [pr('pass')] });
  await turnedOn(page);
  await start(page, office, repo);
  await expect(card(page)).toContainText('#412');
  await page.getByRole('tab', { name: 'Customize' }).click();
  await page.getByLabel("Show each agent's pull request and checks").uncheck();
  await expect(card(page)).toContainText("See this branch's pull request here");
  await expect(card(page)).not.toContainText('#412');
  const asked = office.gh.calls().length;
  await push(office, repo);                                          // on, this would ask again 5 s later
  await page.waitForTimeout(6500);
  expect(office.gh.calls()).toHaveLength(asked);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('agent-office:ui')).prs)).toBe(false);
});

test('turning it off on one page turns it off for good on the other pages too', async ({ page, office, browser }) => {
  const repo = pushedBranch(office); office.gh.answer({ 'fix/coupon': [pr('pass')] });
  await turnedOn(page);
  await start(page, office, repo);
  await expect(card(page)).toContainText('#412');
  const other = await browser.newContext(), elsewhere = await other.newPage();   // another browser: its own saved settings
  await elsewhere.addInitScript(() => { if (!localStorage.getItem('agent-office:ui')) localStorage.setItem('agent-office:ui', JSON.stringify({ guideDone: true, city: 'generic', prs: true })); });
  await open(elsewhere, office);
  await page.getByRole('tab', { name: 'Customize' }).click();
  await page.getByLabel("Show each agent's pull request and checks").uncheck();
  await expect.poll(() => elsewhere.evaluate(() => JSON.parse(localStorage.getItem('agent-office:ui')).prs)).toBe(false);
  await elsewhere.reload();                                          // it used to turn it back on as it connected
  await expect(elsewhere.locator('body')).toHaveClass(/live/);
  await page.waitForTimeout(1000);
  await expect(page.locator('#opt-prs')).not.toBeChecked();
  expect(await page.evaluate(() => prView.on)).toBe(false);
  await other.close();
});

test('Customize says what to do when GitHub CLI is not signed in', async ({ page, office }) => {
  const repo = pushedBranch(office); office.gh.mode('signed-out');
  await turnedOn(page);
  await start(page, office, repo);
  await page.getByRole('tab', { name: 'Customize' }).click();
  await expect(page.locator('#prs-problem')).toHaveText('GitHub CLI is not signed in. Run gh auth login in a terminal.');
  await expect(card(page)).toBeHidden();                            // nothing to show yet, and no error on the card
  office.gh.mode('ok'); office.gh.answer({ 'fix/coupon': [pr('pass')] });
  await push(office, repo);
  await expect(card(page)).toContainText('#412', { timeout: 15_000 });
  await expect(page.locator('#prs-problem')).toBeHidden();
});
