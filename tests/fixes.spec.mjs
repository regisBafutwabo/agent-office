import { test, expect, open } from './office.mjs';

// The Fix Bench reads GitHub through a fake GitHub CLI (tests/fixtures/gh) that knows made-up pull requests on acme/shop.
const save = (office, body) => fetch(`${office.url}/api/fixes/config`, { method: 'PUT', headers: { Authorization: `Bearer ${office.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
// The colour of the board's check dot for open pull request `row` (0 is the newest), where drawFixBoard puts it.
const dot = (page, row) => page.evaluate(r => [...fixBoard.c.getContext('2d').getImageData(316, 76 + 64 + r * 62 - 10, 1, 1).data.slice(0, 3)], row);

test('the board shows the open pull requests and how their checks went', async ({ page, office }) => {
  expect((await save(office, { repo: 'acme/shop' })).status).toBe(200);
  await open(page, office);
  await expect.poll(() => dot(page, 1)).toEqual([0xFF, 0x7B, 0x72]);               // #411: a check failed
  expect(await dot(page, 0)).toEqual([0x52, 0xC9, 0x6F]);                         // #412: the checks passed
  expect(await dot(page, 2)).toEqual([0xF2, 0xA2, 0x2C]);                         // #409: the checks are running
});
