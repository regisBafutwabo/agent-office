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

// A slow phone, or a computer that draws in software, can be busy building the 3D office for longer than the page
// waits for an answer. The office's answer then waits in line behind that work, and the page must not give up on it.
test('a page too busy to listen for a few seconds as it connects still goes live', async ({ page, office }) => {
  await page.addInitScript(() => {
    const WS = WebSocket; let first = true;
    window.WebSocket = class extends WS {
      constructor(...a) {                                                       // as it starts to connect: 6 s of 2 s frames
        super(...a); if (!first) return; first = false;
        const end = performance.now() + 6000, frame = () => { const t = performance.now() + 2000; while (performance.now() < t); if (t < end) requestAnimationFrame(frame); };
        requestAnimationFrame(frame);
      }
    };
  });
  await open(page, office);
  await expect(page.locator('#mode-line')).toHaveText(/^Live · 0 sessions/);
});
