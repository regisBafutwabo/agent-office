import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, open, row } from './office.mjs';

test.use({ reducedMotion: 'reduce' });

// Two agents in one repo with three changed files; the first one edited two of them.
async function shop(office) {
  const cwd = path.join(office.root, 'shop'); fs.mkdirSync(cwd);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd }), names = ['cart.js', 'price.js', 'login.js'];
  git('init', '-q', '-b', 'main');
  for (const f of names) fs.writeFileSync(path.join(cwd, f), 'one\n');
  git('add', '.'); git('commit', '-qm', 'one');
  for (const f of names) fs.appendFileSync(path.join(cwd, f), 'two\n');
  await start(office, 'a', cwd, 'Round the cart total'); await start(office, 'b', cwd, 'Write the docs');
  for (const f of ['cart.js', 'price.js']) await office.hook({ hook_event_name: 'PostToolUse', session_id: 'a', cwd, tool_name: 'Edit', tool_input: { file_path: path.join(cwd, f), old_string: '', new_string: 'two' } });
}
async function start(office, session_id, cwd, prompt) {
  await office.hook({ hook_event_name: 'SessionStart', session_id, cwd });
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id, cwd, prompt });
}
const onBoard = page => page.evaluate(() => ({ view: viewMode, plan: view === 'plan', agent: boardPick && boardPick.name, floor: curFloor.name }));

test('the card stays small: only what this agent did, with the chat, activity and memory folded', async ({ page, office }) => {
  await shop(office);
  await open(page, office);
  await row(page, 'Round the cart total').click();
  const card = page.locator('#detail'), chat = page.locator('#d-chat'), log = page.locator('#d-log');
  await expect(page.locator('#d-chg')).toContainText('Touched 2 files');
  await expect(page.locator('#d-chg')).toContainText('price.js');
  await expect(card.getByRole('button', { name: 'Review 3 files' })).toBeVisible();
  await expect(chat).toBeHidden(); await expect(log).toBeHidden(); await expect(page.locator('#d-memory')).toBeHidden();
  const folded = (await card.boundingBox()).height;

  // One section is open at a time, and the same button folds it again.
  await page.locator('#d-tab-chat').click();
  await expect(chat).toContainText('Round the cart total');
  await expect(page.locator('#d-tab-chat')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#d-chat-note')).toHaveText(/^Reply to it in /);
  await page.locator('#d-tab-activity').click();
  await expect(log).toBeVisible(); await expect(chat).toBeHidden(); await expect(page.locator('#d-chat-note')).toBeHidden();
  await page.locator('#d-tab-activity').click();
  await expect(log).toBeHidden();
  expect((await card.boundingBox()).height).toBe(folded);

  // An agent that touched nothing gets no line about files.
  await row(page, 'Write the docs').click();
  await expect(page.locator('#d-name')).toHaveText('Write the docs');
  await expect(page.locator('#d-chg')).toBeHidden();
});

test('See what it touched opens the agent on the war room screen, from the plan and from another floor', async ({ page, office }) => {
  await shop(office);
  await start(office, 'c', '/tmp/e2e-agent-card-other', 'Sort the invoices');
  await open(page, office);
  const see = page.getByRole('button', { name: 'See what it touched' });

  await page.locator('#view-plan').click();
  await row(page, 'Round the cart total').click();
  await see.click();
  await expect.poll(() => onBoard(page)).toEqual({ view: 'screen', plan: false, agent: 'Round the cart total', floor: 'shop' });
  await expect(page.locator('#detail')).toBeHidden();            // it would cover the screen

  // With the card still open, step to another floor's view through the whole building, then ask from there.
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
  await row(page, 'Round the cart total').click();
  await page.locator('#lift .lift-btn[data-floor="building"]').click();
  await page.evaluate(() => { curFloor = agents.find(a => a.name === 'Sort the invoices').floor; });
  await see.click();
  await expect.poll(() => onBoard(page)).toEqual({ view: 'screen', plan: false, agent: 'Round the cart total', floor: 'shop' });
});

test('memory shows on the card only when it is nearly full', async ({ page, office }) => {
  await shop(office);
  await open(page, office);
  await row(page, 'Round the cart total').click();
  const memory = page.locator('#d-ctx'), line = page.locator('#d-progress');
  const fill = used => page.evaluate(used => { selected.context = { used, max: 200000 }; renderDetail(); }, used);
  await fill(60000);
  await expect(memory).toBeHidden(); await expect(line).toBeHidden();
  await page.locator('#d-tab-memory').click();
  await expect(memory).toContainText('30%');
  await page.locator('#d-tab-memory').click();
  await fill(180000);
  await expect(memory).toBeHidden(); await expect(line).toHaveText('Memory 90% full');
});
