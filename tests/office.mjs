import { test as base, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../bridge/server.js', import.meta.url));
// A stand-in for the GitHub CLI comes first on the office's PATH, so a test never asks GitHub (tests/fixtures/gh).
const FAKE_GH = fileURLToPath(new URL('./fixtures', import.meta.url));
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

// A bridge of its own per test, with its own keys, so tests never see a real office or each other.
export const test = base.extend({
  scanMs: [undefined, { option: true }],   // how often the bridge looks for running chats (default 10 s)
  prMs: [undefined, { option: true }],     // how often the bridge reads branches and pull requests (default 5 s)
  quietMs: [undefined, { option: true }],  // how long an agent at work may send no news before it goes quiet (default minutes)
  office: async ({ scanMs, prMs, quietMs }, use) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-office-e2e-')), data = path.join(root, 'data'), port = await freePort();
    const ghDir = path.join(root, 'gh'); fs.mkdirSync(ghDir);
    const child = spawn(process.execPath, [SERVER], { env: { ...process.env, HOME: path.join(root, 'home'), AGENT_OFFICE_DATA: data, AGENT_OFFICE_PACKS: path.join(root, 'packs'), AGENT_OFFICE_PORT: String(port), AGENT_OFFICE_HOST: '127.0.0.1', PATH: FAKE_GH + path.delimiter + process.env.PATH, FAKE_GH_DIR: ghDir, ...(scanMs ? { AGENT_OFFICE_SCAN_MS: String(scanMs) } : {}), ...(prMs ? { AGENT_OFFICE_PR_MS: String(prMs) } : {}), ...(quietMs ? { AGENT_OFFICE_QUIET_MS: String(quietMs) } : {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = ''; child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
    await expect.poll(() => log, { timeout: 15_000 }).toContain('Waiting for');
    const key = fs.readFileSync(path.join(data, 'ui-token'), 'utf8').trim(), url = `http://127.0.0.1:${port}`;
    const hookKey = fs.readFileSync(path.join(data, 'hook-token'), 'utf8').trim().replace(/^X-Agent-Office-Token:\s*/i, '');
    // headers: what hook scripts add, such as X-Agent-Office-T3-Thread or X-Agent-Office-Agent.
    const hook = async (payload, headers = {}) => {
      const r = await fetch(url + '/hook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Office-Token': hookKey, ...headers }, body: JSON.stringify(payload) });
      expect(r.status).toBe(204);
    };
    // A permission hook waits for the office's answer: the response, once someone decides (or the office lets it go).
    const permission = (payload, headers = {}) => fetch(url + '/permission', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Office-Token': hookKey, ...headers }, body: JSON.stringify(payload) });
    // What the fake gh answers: answer({ branch: [pull requests] }), mode('signed-out'), and each call it got.
    const gh = {
      answer: prs => fs.writeFileSync(path.join(ghDir, 'prs.json'), JSON.stringify(prs)),
      mode: m => fs.writeFileSync(path.join(ghDir, 'mode'), m),
      calls: () => { try { return fs.readFileSync(path.join(ghDir, 'calls'), 'utf8').split('\n').filter(Boolean); } catch { return []; } },
    };
    await use({ url, key, hook, permission, root, gh, log: () => log });
    child.kill(); fs.rmSync(root, { recursive: true, force: true });
  },
  // Skip the welcome, the tour and the city picker; fail the test on any uncaught page error.
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => { if (!localStorage.getItem('agent-office:ui')) localStorage.setItem('agent-office:ui', JSON.stringify({ guideDone: true, city: 'generic' })); });
    await use(page);
    expect(errors, 'uncaught page errors').toEqual([]);
  },
});
export { expect };

export const open = async (page, office) => {
  await page.goto(`${office.url}/#k=${office.key}`);
  await expect(page.locator('body')).toHaveClass(/live/);
};
export const row = (page, name) => page.locator('#roster .agent-row').filter({ has: page.locator(`.nm-t[title="${name}"]`) });
