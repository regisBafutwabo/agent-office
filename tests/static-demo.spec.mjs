import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPages } from '../scripts/build-pages.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

// Serve the static GitHub Pages build under /agent-office/ to verify subpath assets, cities, and demo mode.
async function withStaticSite(fn) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-office-static-'));
  buildPages(out);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (!url.pathname.startsWith('/agent-office/')) { res.writeHead(404); res.end(); return; }
    const rel = url.pathname.slice('/agent-office/'.length) || 'index.html';
    const file = path.resolve(out, rel);
    if (!file.startsWith(out + path.sep) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await fn(`http://127.0.0.1:${port}/agent-office/`);
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(out, { recursive: true, force: true });
  }
}

test('static GitHub Pages demo works under a /agent-office/ subpath without server APIs', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('agent-office:ui', JSON.stringify({ guideDone: true, city: 'generic' }));
  });
  const errors = [];
  const badResponses = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => { if (r.status() >= 400) badResponses.push(`${r.status()} ${r.url()}`); });

  await withStaticSite(async baseUrl => {
    await page.goto(`${baseUrl}?demo`);
    await expect(page.locator('#roster .agent-row').first()).toBeVisible();
    await expect(page.locator('#mode-line')).toHaveText('Demo · simulated agents');
    await expect(page.locator('#mode-switch')).toHaveText('Run with your agents ↗');

    // Switching to San Francisco loads cities/sf.json relative to /agent-office/.
    await page.getByRole('tab', { name: 'Customize' }).click();
    await expect(page.locator('#pack-setting')).toBeHidden();
    await page.locator('#cities [data-city="sf"]').click();
    await expect(page.locator('#cities [data-city="sf"]')).toHaveAttribute('aria-pressed', 'true');

    // Visiting the root without ?demo also launches straight into demo mode.
    await page.goto(baseUrl);
    await expect(page.locator('#roster .agent-row').first()).toBeVisible();
  });

  expect(errors, 'uncaught page errors').toEqual([]);
  expect(badResponses, 'failed network requests').toEqual([]);
});
