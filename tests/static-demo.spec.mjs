import { test, expect } from '@playwright/test';
import { withStaticSite } from './static-site.mjs';

test('static GitHub Pages demo works under a /agent-office/ subpath without server APIs', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('agent-office:ui', JSON.stringify({ guideDone: true, city: 'generic' }));
  });
  const errors = [];
  const badResponses = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => { if (r.status() >= 400) badResponses.push(`${r.status()} ${r.url()}`); });

  await withStaticSite(async baseUrl => {
    await page.goto(`${baseUrl}demo/?demo`);
    await expect(page.locator('#roster .agent-row').first()).toBeVisible();
    await expect(page.locator('#mode-line')).toHaveText('Demo · simulated agents');
    await expect(page.locator('#mode-switch')).toHaveText('Run with your agents ↗');

    // Switching to San Francisco loads cities/sf.json relative to /agent-office/demo/.
    await page.getByRole('tab', { name: 'Customize' }).click();
    await expect(page.locator('#pack-setting')).toBeHidden();
    await page.locator('#cities [data-city="sf"]').click();
    await expect(page.locator('#cities [data-city="sf"]')).toHaveAttribute('aria-pressed', 'true');

    // /demo/ without ?demo also starts straight in demo mode.
    await page.goto(`${baseUrl}demo/`);
    await expect(page.locator('#roster .agent-row').first()).toBeVisible();
  });

  expect(errors, 'uncaught page errors').toEqual([]);
  expect(badResponses, 'failed network requests').toEqual([]);
});
