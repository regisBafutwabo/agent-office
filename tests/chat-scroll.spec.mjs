import { test, expect, open } from './office.mjs';

const cwd = '/tmp/e2e-chat-scroll', session_id = 'cs1';
const say = (office, prompt) => office.hook({ hook_event_name: 'UserPromptSubmit', session_id, cwd, prompt });
const long = i => `Prompt ${i}: make the highlight props stable and move the hook into the shared hooks folder, then wire it into the viewer.`;
// How far each part of the card can scroll: only the chat (or the activity log) may.
const scrollRoom = page => page.evaluate(() => Object.fromEntries(['.d-body', '#d-chat', '#d-log'].map(s => { const el = document.querySelector(s); return [s, el.scrollHeight - el.clientHeight]; })));
const fromBottom = page => page.locator('#d-chat').evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);

test('the chat is the one part of the card that scrolls, and the arrow brings you back to the latest message', async ({ page, office }) => {
  await office.hook({ hook_event_name: 'SessionStart', session_id, cwd });
  for (let i = 1; i <= 20; i++) await say(office, long(i));
  await open(page, office);
  await page.locator('#roster .agent-row').first().click();
  await page.locator('#d-tab-chat').click();
  const chat = page.locator('#d-chat'), jump = page.getByRole('button', { name: 'Jump to latest message' });
  await expect(chat.locator('li')).toHaveCount(20);

  // The chat opens at the newest message, with the buttons in view and no scroll of its own.
  await expect.poll(() => fromBottom(page)).toBeLessThan(2);
  await expect(page.locator('#d-follow')).toBeInViewport({ ratio: 1 });
  const room = await scrollRoom(page);
  expect(room['.d-body']).toBe(0);
  expect(room['#d-chat']).toBeGreaterThan(200);
  await expect(jump).toBeHidden();

  // Scrolled back by more than a message: the arrow shows. A new message keeps the reader where they are.
  await chat.evaluate(el => { el.scrollTop = 100; });
  await expect(jump).toBeVisible();
  await say(office, long(21));
  await expect(chat.locator('li')).toHaveCount(21);
  expect(await chat.evaluate(el => el.scrollTop)).toBe(100);
  await expect(jump).toHaveClass(/\bnew\b/);

  // The arrow goes to the newest message and goes away.
  await jump.click();
  await expect.poll(() => fromBottom(page)).toBeLessThan(2);
  await expect(jump).toBeHidden();

  // At the bottom, new messages pull the view along as before.
  await say(office, long(22));
  await expect(chat.locator('li')).toHaveCount(22);
  await expect.poll(() => fromBottom(page)).toBeLessThan(2);
  await expect(jump).toBeHidden();

  // The activity takes the chat's place: still one scroll area, and no arrow.
  await page.locator('#d-tab-activity').click();
  await expect(page.locator('#d-log')).toBeVisible();
  await expect(chat).toBeHidden();
  await expect(jump).toBeHidden();
  expect((await scrollRoom(page))['.d-body']).toBe(0);
  await expect(page.locator('#d-follow')).toBeInViewport({ ratio: 1 });
});
