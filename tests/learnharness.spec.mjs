import { test, expect, open } from './office.mjs';

test('LearnHarness has its own label and reports when a turn finishes', async ({ page, office }) => {
  const headers = { 'X-Agent-Office-Agent': 'learnharness', 'X-Agent-Office-App': 'com.learnharness.LearnHarness', 'X-Agent-Office-Entrypoint': 'desktop' };
  const session = { session_id: 'chat_one', cwd: '/tmp/LearnHarness' };
  await office.hook({ ...session, hook_event_name: 'UserPromptSubmit' }, headers);
  await open(page, office);
  const row = page.locator('#roster .agent-row').first();
  await expect(row).toBeVisible();
  await expect.poll(() => page.evaluate(() => agents.find(a => a.sessionId === 'learnharness:chat_one')?.state)).toBe('thinking');
  await expect(row.locator('.entry')).toHaveText('LearnHarness');
  await office.hook({ ...session, hook_event_name: 'Stop' }, headers);
  await expect.poll(() => page.evaluate(() => agents.find(a => a.sessionId === 'learnharness:chat_one')?.state)).toBe('done');
});
