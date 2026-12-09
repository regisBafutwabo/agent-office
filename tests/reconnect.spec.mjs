import { test, expect, open, row } from './office.mjs';

// The office closes a page that fell too far behind with 4000 (bridge/server.js). The page connects again and starts
// from a fresh snapshot, so what it missed meanwhile shows up; a connection that drops again at once waits longer.
test('a page closed for falling behind connects again, catches up from a fresh snapshot, and waits longer each time', async ({ page, office }) => {
  await office.hook({ hook_event_name: 'SessionStart', session_id: 'before', cwd: '/tmp/before' });
  await open(page, office);
  await expect(row(page, 'before')).toBeVisible();
  await page.evaluate(() => live.ws.close(4000, 'Too far behind'));
  await expect(page.locator('#mode-line')).toHaveText('Bridge offline · reconnecting…');
  await office.hook({ hook_event_name: 'SessionStart', session_id: 'missed', cwd: '/tmp/missed' });   // sent while it was away
  await expect(page.locator('#mode-line')).toHaveText(/^Live · 2 sessions/, { timeout: 5000 });
  await expect(row(page, 'missed')).toBeVisible();
  await page.evaluate(() => live.ws.close(4000, 'Too far behind'));                                       // again, at once
  const closed = Date.now();
  await expect(page.locator('#mode-line')).toHaveText(/^Live/, { timeout: 10_000 });
  expect(Date.now() - closed).toBeGreaterThan(3500);                                                    // 4 s this time, not 2
});
