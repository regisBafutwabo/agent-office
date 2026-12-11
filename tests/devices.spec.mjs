import { test, expect, open, row } from './office.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tunnel } from './tunnel.mjs';

// Another device opens the office through a stand-in for a Cloudflare Tunnel (tunnel.mjs): https, with the tunnel's
// own address in Host and Origin. It has no key until it types the code this computer shows, or opens its link.
// Each one is closed at the end of its test: a 3D office left drawing slows the next test's page. For the same reason
// this computer's page closes once the device no longer needs it: CI draws in software, and two offices at once
// take about twice as long.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
async function device(browser, size) {
  const errors = [], context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: size }), p = await context.newPage();
  p.on('pageerror', e => errors.push(e.message));
  await p.addInitScript(() => localStorage.setItem('agent-office:ui', JSON.stringify({ guideDone: true, city: 'generic' })));
  return { page: p, errors, close: () => context.close() };
}

test('a phone types the code this computer shows and sees the office live through the tunnel', async ({ page, office, browser }) => {
  const t = await tunnel(Number(new URL(office.url).port), office.root), devices = [];
  try {
    await office.hook({ hook_event_name: 'SessionStart', session_id: 'far-away', cwd: '/tmp/listly' });
    await open(page, office);
    await page.locator('[data-tab="custom"]').click();
    await page.locator('#pair-open').click();
    await expect(page.locator('#pair-ask')).toBeVisible();                      // no public address yet: it asks for one
    await page.locator('#pair-address').fill(t.url.replace('https:', 'http:'));
    await page.locator('#pair-save').click();
    await expect(page.locator('#pair-address-error')).toHaveText(/starting with https:\/\//);
    await page.locator('#pair-address').fill(t.url);
    await page.locator('#pair-save').click();
    const code = page.locator('#pair-code');
    await expect(code).toHaveText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    await expect(page.locator('#pair-timer')).toHaveText(/^Works once in the next [45]:\d\d$/);
    await expect(page.locator('#pair-host')).toHaveText(new URL(t.url).host);
    const typed = await code.textContent();
    await expect(page.locator('#pair-link')).toHaveText(`${t.url}/#code=${typed.replace('-', '')}`);
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    const qr = await page.locator('#pair-qr').evaluate(svg => {                // what a phone camera needs to read it
      const box = svg.viewBox.baseVal, ink = svg.querySelector('path').getBBox();
      return { size: svg.getBoundingClientRect().width, quiet: Math.min(ink.x, ink.y, box.width - ink.x - ink.width, box.height - ink.y - ink.height),
        paper: getComputedStyle(svg).backgroundColor, ink: getComputedStyle(svg.querySelector('path')).fill };
    });
    expect(qr).toEqual({ size: expect.any(Number), quiet: 4, paper: 'rgb(255, 255, 255)', ink: 'rgb(0, 0, 0)' });   // dark on light, in the dark theme too
    expect(qr.size).toBeGreaterThanOrEqual(120);
    await page.close();

    const phone = await device(browser, { width: 390, height: 844 }); devices.push(phone);
    await phone.page.goto(t.url + '/');
    await expect(phone.page.locator('#signin')).toBeVisible();                  // no key here: it asks for the code
    expect(await phone.page.evaluate(() => fetch('/api/app-icon/com.anthropic.claudefordesktop.png').then(r => r.status))).toBe(401);
    // App icons go through the tunnel with the key. This machine may not have the app: then a stand-in picture shows.
    const icons = [];
    await phone.page.route('**/api/app-icon/**', async route => {
      const headers = await route.request().allHeaders(), r = await route.fetch({ headers });
      icons.push({ status: r.status(), key: headers.authorization === `Bearer ${office.key}` });
      await route.fulfill(r.status() === 404 ? { status: 200, contentType: 'image/png', body: Buffer.from(PNG, 'base64') } : { response: r });
    });
    await phone.page.locator('#signin-code').fill('ZZZZ-ZZZZ');
    await phone.page.locator('#signin-go').click();
    await expect(phone.page.locator('#signin-error')).toBeVisible();
    await phone.page.locator('#signin-code').fill(typed.toLowerCase().replace('-', ' '));
    await phone.page.locator('#signin-go').click();
    await expect(phone.page.locator('#mode-line')).toHaveText(/^Live · 1 session/);
    await expect(row(phone.page, 'listly')).toBeVisible();
    await expect(row(phone.page, 'listly').locator('img.av-app')).toHaveAttribute('src', /^blob:/);
    expect(icons.length).toBeGreaterThan(0);
    for (const i of icons) { expect(i.key).toBe(true); expect([200, 404]).toContain(i.status); }
    await expect(phone.page.locator('#signin')).toBeHidden();
    await phone.page.locator('[data-tab="custom"]').click();
    await expect(phone.page.locator('#devices')).toBeHidden();                  // a device that came through the tunnel can't let in more
    await phone.page.reload();                                                  // it keeps the key: no code the next time
    await expect(phone.page.locator('#mode-line')).toHaveText(/^Live · 1 session/);
    expect(phone.errors).toEqual([]);
  } finally { await Promise.all(devices.map(d => d.close())); t.close(); }
});

test('the link from Connect a device opens the office on another device, once', async ({ page, office, browser }) => {
  const t = await tunnel(Number(new URL(office.url).port), office.root), devices = [];
  try {
    await open(page, office);
    const saved = await page.evaluate(url => officeAuth.fetch('/api/public-url', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) }).then(r => r.status), t.url);
    expect(saved).toBe(200);
    await page.locator('[data-tab="custom"]').click();
    await page.locator('#pair-open').click();
    await expect(page.locator('#pair-show')).toBeVisible();                      // the address is set: straight to a code
    const first = await page.locator('#pair-code').textContent(), qr = () => page.locator('#pair-qr path').getAttribute('d'), firstQr = await qr();
    await page.locator('#pair-new').click();
    await expect(page.locator('#pair-code')).not.toHaveText(first);
    expect(await qr()).not.toBe(firstQr);                                         // the QR code follows the new link
    const link = await page.locator('#pair-link').textContent();
    await page.locator('#pair-done').click();
    await expect(page.locator('#pair')).toBeHidden();
    await page.close();

    const tablet = await device(browser, { width: 1024, height: 768 }); devices.push(tablet);
    await tablet.page.goto(link);
    await expect(tablet.page.locator('#mode-line')).toHaveText(/^Live/);
    expect(new URL(tablet.page.url()).hash).toBe('');                           // the code leaves the address at once
    const tv = await device(browser, { width: 1920, height: 1080 }); devices.push(tv);
    await tv.page.goto(link);                                                    // used already: this one types a code instead
    await expect(tv.page.locator('#signin')).toBeVisible();
    expect([...tablet.errors, ...tv.errors]).toEqual([]);
  } finally { await Promise.all(devices.map(d => d.close())); t.close(); }
});

test('after 5 wrong codes, the device says to wait a minute, and this computer says that device must wait', async ({ page, office, browser }) => {
  const t = await tunnel(Number(new URL(office.url).port), office.root), devices = [];
  try {
    await open(page, office);
    expect(await page.evaluate(url => officeAuth.fetch('/api/public-url', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) }).then(r => r.status), t.url)).toBe(200);
    const right = await page.evaluate(() => officeAuth.fetch('/api/pair', { method: 'POST' }).then(r => r.json()).then(r => r.code));
    const phone = await device(browser, { width: 390, height: 844 }); devices.push(phone);
    await phone.page.goto(t.url + '/');
    await expect(phone.page.locator('#signin')).toBeVisible();
    for (let i = 0; i < 4; i++) {                                               // someone guessing, without the page
      expect(await phone.page.evaluate(() => fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"code":"ZZZZ-ZZZZ"}' }).then(r => r.status))).toBe(401);
    }
    await phone.page.locator('#signin-code').fill('ZZZZ-ZZZY');
    await phone.page.locator('#signin-go').click();
    await expect(phone.page.locator('#signin-error')).toHaveText(/^That code didn’t work\./);
    await expect(page.locator('#toasts')).toContainText('A device must wait a minute');
    await phone.page.locator('#signin-code').fill(right);                       // even the right code waits now
    await phone.page.locator('#signin-go').click();
    await expect(phone.page.locator('#signin-error')).toHaveText('Too many wrong codes. Wait a minute and try again.');
    await expect(phone.page.locator('#signin-go')).toBeEnabled();
    expect(phone.errors).toEqual([]);
  } finally { await Promise.all(devices.map(d => d.close())); t.close(); }
});

// Saved to the home screen, the office gets its own icon and name. The phone fetches them without the key or a cookie,
// and the saved office starts with storage of its own (iOS), so it asks for a code again instead of breaking.
test('a phone can save the office to its home screen, with its icon and name, before it has the key', async ({ page, office, browser }) => {
  const t = await tunnel(Number(new URL(office.url).port), office.root), devices = [];
  try {
    await open(page, office);
    expect(await page.evaluate(url => officeAuth.fetch('/api/public-url', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) }).then(r => r.status), t.url)).toBe(200);
    const phone = await device(browser, { width: 390, height: 844 }); devices.push(phone);
    await phone.page.goto(t.url + '/');
    await expect(phone.page.locator('#signin')).toBeVisible();
    const saved = await phone.page.evaluate(async () => {
      const load = async href => { const r = await fetch(href, { credentials: 'omit' }); return { ok: r.ok, type: r.headers.get('content-type'), r }; };
      const touch = document.querySelector('link[rel="apple-touch-icon"]'), link = document.querySelector('link[rel="manifest"]');
      const icon = await load(touch.href), manifest = await load(link.href), json = await manifest.r.json();
      const icons = await Promise.all(json.icons.map(async i => { const r = await load(new URL(i.src, link.href)); return { purpose: i.purpose, ok: r.ok, type: r.type }; }));
      const img = new Image(); img.src = touch.href; await img.decode();
      return { icon: { ok: icon.ok, type: icon.type, size: [img.naturalWidth, img.naturalHeight] }, manifest: { ok: manifest.ok, type: manifest.type },
        name: json.name, display: json.display, start: new URL(json.start_url, link.href).href, icons,
        title: document.querySelector('meta[name="apple-mobile-web-app-title"]').content, capable: document.querySelector('meta[name="apple-mobile-web-app-capable"]').content };
    });
    expect(saved).toEqual({ icon: { ok: true, type: 'image/png', size: [180, 180] }, manifest: { ok: true, type: 'application/manifest+json' },
      name: 'Agent Office', display: 'standalone', start: t.url + '/', title: 'Agent Office', capable: 'yes',
      icons: [{ purpose: 'any', ok: true, type: 'image/png' }, { purpose: 'any', ok: true, type: 'image/png' }, { purpose: 'maskable', ok: true, type: 'image/png' }] });
    expect(phone.errors).toEqual([]);
  } finally { await Promise.all(devices.map(d => d.close())); t.close(); }
});

// A pack's .gltf with its buffer and texture in files of their own: a triangle, its corners and a 1×1 picture.
function texturedPack(root) {
  const dir = path.join(root, 'packs', 'kit'); fs.mkdirSync(dir, { recursive: true });
  const bin = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1]).buffer);
  fs.writeFileSync(path.join(dir, 'plant.bin'), bin); fs.writeFileSync(path.join(dir, 'leaf.png'), Buffer.from(PNG, 'base64'));
  fs.writeFileSync(path.join(dir, 'plant.gltf'), JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }], textures: [{ source: 0 }], images: [{ uri: 'leaf.png' }],
    buffers: [{ uri: 'plant.bin', byteLength: bin.length }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 24 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }, { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' }],
  }));
  fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify({ name: 'Kit', slots: { plantBig: { model: 'plant.gltf' } } }));
}
// The pack's model stands in the office, with its picture on it.
const packShown = p => p.evaluate(() => { let pic = false; const m = SLOTS.find(s => s.name === 'plantBig').model; m?.traverse(o => { if (o.material?.map?.image) pic = true; }); return !!m && pic; });

test('a pack\'s model, buffer and picture load here and, with the key, through the tunnel', async ({ page, office, browser }) => {
  texturedPack(office.root);
  const t = await tunnel(Number(new URL(office.url).port), office.root), devices = [];
  try {
    await open(page, office);
    await page.locator('[data-tab="custom"]').click();
    await page.locator('#tab-custom summary', { hasText: 'More' }).click();
    await page.locator('#pack-select').selectOption('kit');
    await expect.poll(() => packShown(page)).toBe(true);
    expect(await page.evaluate(url => officeAuth.fetch('/api/public-url', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) }).then(r => r.status), t.url)).toBe(200);
    const link = await page.evaluate(() => officeAuth.fetch('/api/pair', { method: 'POST' }).then(r => r.json()).then(r => r.link));
    await page.close();

    const phone = await device(browser, { width: 390, height: 844 }); devices.push(phone);
    await phone.page.goto(t.url + '/');
    for (const f of ['plant.gltf', 'plant.bin', 'leaf.png'])                   // the internet can't read your packs
      expect(await phone.page.evaluate(f => fetch(`/packs/kit/${f}`).then(r => r.status), f)).toBe(401);
    await phone.page.goto(link);
    await expect(phone.page.locator('#mode-line')).toHaveText(/^Live/);
    await phone.page.locator('[data-tab="custom"]').click();
    await phone.page.locator('#tab-custom summary', { hasText: 'More' }).click();
    await phone.page.locator('#pack-select').selectOption('kit');
    await expect.poll(() => packShown(phone.page)).toBe(true);
    await expect(phone.page.locator('#toasts')).not.toContainText('could not be used');
    expect(phone.errors).toEqual([]);
  } finally { await Promise.all(devices.map(d => d.close())); t.close(); }
});

test('Connect a device asks for one code at a time, drops late answers, and stops its countdown when closed', async ({ page, office }) => {
  const asked = [];
  await page.route('**/api/pair', async route => {
    const n = asked.push(Date.now());
    await new Promise(r => setTimeout(r, 400));
    await route.fulfill({ json: { code: `CODE-000${n}`, link: `https://office.example.com/#code=CODE000${n}`, address: 'https://office.example.com', expiresIn: n === 1 ? 2 : 300 } });
  });
  await open(page, office);
  await page.locator('[data-tab="custom"]').click();
  await page.evaluate(() => { newPairCode(); newPairCode(); });                 // a double click
  await expect(page.locator('#pair-code')).toHaveText('CODE-0001');
  expect(asked.length).toBe(1);
  await page.locator('#pair-new').click();                                       // a new code, then close before it comes
  await page.locator('#pair-done').click();
  await page.waitForTimeout(800);
  await expect(page.locator('#pair')).toBeHidden();                              // the late answer doesn't open it again
  expect(asked.length).toBe(2);
  const left = await page.locator('#pair-timer').textContent();
  await page.waitForTimeout(2500);                                               // the first code's 2 s have run out
  expect(await page.locator('#pair-timer').textContent()).toBe(left);           // no countdown runs behind the closed dialog
  await page.locator('#pair-open').click();
  await expect(page.locator('#pair-code')).toHaveText('CODE-0003');
  await expect(page.locator('#pair-timer')).toHaveText(/^Works once in the next 4:5\d$/);
  await page.waitForTimeout(1500);
  await expect(page.locator('#pair-timer')).toHaveText(/^Works once in the next 4:5\d$/);   // still counting down
});

test('Connect a device is only on the computer that runs the office, live', async ({ page, office }) => {
  await open(page, office);
  await page.locator('[data-tab="custom"]').click();
  await expect(page.locator('#pair-open')).toBeVisible();
  await page.goto(`${office.url}/?demo`);
  await page.locator('[data-tab="custom"]').click();
  await expect(page.locator('#pair-open')).toBeHidden();
});
