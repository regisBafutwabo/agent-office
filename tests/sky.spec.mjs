import { test, expect, open } from './office.mjs';

// Step the scene by hand, so each check sees an exact amount of time pass.
const run = (page, seconds) => page.evaluate(s => { window.agentOffice.held = true; for (let t = 0; t < s; t += .05) step(.05); }, seconds);

test('clouds drift, roof lights blink and the skyline has no aircraft', async ({ page, office }) => {
  await open(page, office);
  const before = await page.evaluate(() => clouds.rotation.y);
  const glow = [];
  for (let i = 0; i < 8; i++) { await run(page, .2); glow.push(await page.evaluate(() => beaconMat.color.r)); }
  expect(await page.evaluate(() => clouds.rotation.y)).toBeGreaterThan(before);
  expect(Math.max(...glow) - Math.min(...glow)).toBeGreaterThan(.3);

  for (const cityId of ['generic', 'sf']) {
    expect(await page.evaluate(c => setCity(c), cityId)).toBe(true);
    expect(await page.evaluate(() => city.children.filter(o => o.isGroup).every(o => o === skyline)), cityId).toBe(true);
  }
  expect(await page.evaluate(() => skyline.children.some(o => o.isPoints))).toBe(true);   // lights on San Francisco's tall towers
});

test('clouds get their color from the material and their shape from an opacity mask', async ({ page, office }) => {
  await open(page, office);
  const mask = await page.evaluate(() => {
    const { map, alphaMap } = clouds.material;
    const { data } = alphaMap.image;
    const levels = new Set();
    for (let i = 1; i < data.length; i += 4) levels.add(data[i]);
    return { hasColorMap: !!map, usesPixelData: alphaMap.isDataTexture, clear: levels.has(0), dense: Math.max(...levels), shades: levels.size };
  });
  expect(mask).toMatchObject({ hasColorMap: false, usesPixelData: true, clear: true });
  expect(mask.dense).toBeGreaterThan(200);
  expect(mask.shades).toBeGreaterThan(100);
});

test('with reduced motion the sky holds still', async ({ page, office }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, office);
  const before = await page.evaluate(() => clouds.rotation.y);
  await run(page, 3);
  expect(await page.evaluate(() => clouds.rotation.y)).toBe(before);
});
