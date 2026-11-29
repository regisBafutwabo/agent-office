import { test, expect } from '@playwright/test';
import { withStaticSite } from './static-site.mjs';

const RELEASES = 'https://github.com/regisBafutwabo/agent-office/releases/latest';

// Only our own files: the fonts come from Google and the test machine may be offline.
const watch = page => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => { if (r.status() >= 400 && r.url().startsWith('http://127.0.0.1')) errors.push(`${r.status()} ${r.url()}`); });
  return errors;
};

test('the landing page types a prompt, links to the download and the demo, and the demo link opens the office', async ({ page }) => {
  const errors = watch(page);
  await withStaticSite(async base => {
    await page.goto(base);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Watch every coding agent');
    // The prompt types itself into the terminal.
    await expect(page.locator('#term-body')).toContainText('Review the login changes before I merge');
    await expect(page.locator('#term-title')).toContainText('Claude Code');
    // Then the office clip plays, and the terminal prints along with it, not all at once.
    await expect.poll(() => page.locator('#hero-video').evaluate(v => v.currentTime)).toBeGreaterThan(0.5);
    await expect(page.locator('#hero-video')).toHaveJSProperty('controls', false);
    await expect(page.locator('#term-body')).toContainText('Calls a subagent');

    await expect(page.locator('#cta-download')).toHaveAttribute('href', RELEASES);
    await expect(page.locator('#end-download')).toHaveAttribute('href', RELEASES);
    await expect(page.locator('video[data-clip]')).toHaveCount(5);

    // The demo lives at /demo/.
    await page.locator('#cta-demo').click();
    await expect(page).toHaveURL(`${base}demo/`);
    await expect(page.locator('#mode-line')).toHaveText('Demo · simulated agents');
  });
  expect(errors).toEqual([]);
});

test('an old /?demo link still opens the office, now at /demo/', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('agent-office:ui', JSON.stringify({ guideDone: true, city: 'generic' })));
  const errors = watch(page);
  await withStaticSite(async base => {
    await page.goto(`${base}?demo`);
    await expect(page).toHaveURL(`${base}demo/?demo`);
    await expect(page.locator('#roster .agent-row').first()).toBeVisible();
  });
  expect(errors).toEqual([]);
});

test('with reduced motion the landing page shows the whole exchange at once and nothing plays by itself', async ({ browser }) => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const errors = watch(page);
  await withStaticSite(async base => {
    await page.goto(base);
    await expect(page.locator('#term-body')).toContainText('Looks good to merge');
    await expect(page.locator('#hero-video')).toHaveJSProperty('paused', true);
    await expect(page.locator('#hero-video')).toHaveJSProperty('controls', true);
  });
  expect(errors).toEqual([]);
  await page.close();
});
