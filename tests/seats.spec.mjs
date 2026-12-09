import { test, expect, open } from './office.mjs';

test('a full floor spills into the lounge, then into a second floor for the same project', async ({ page, office }) => {
  test.setTimeout(120_000);
  await open(page, office);
  await expect(page.locator('#stage canvas')).toBeVisible();
  const cwd = '/tmp/e2e-big';
  // Every seat a main agent can take on one floor: the desks, then the spare seats.
  const seats = await page.evaluate(() => { const f = makeFloor('probe', 'probe'); const n = f.deskSeats.length + freeSpots(SPARE_SEATS, f).length; building.remove(f.group); floors.splice(floors.indexOf(f), 1); return n; });
  expect(seats).toBeGreaterThan(23);   // more than the 16 desks, 4 hot desks and 3 café stools there were before
  for (let i = 0; i <= seats; i++) await office.hook({ hook_event_name: 'SessionStart', session_id: `big${i}`, cwd });
  await expect.poll(() => page.evaluate(() => agents.filter(a => a.kind === 'main' && a.live).length), { timeout: 60_000 }).toBe(seats + 1);

  const where = await page.evaluate(() => agents.filter(a => a.kind === 'main' && a.live).map(a => ({ floor: a.floor.name, home: `${a.floor.key}|${a.home.type}|${a.home.x},${a.home.z}` })));
  expect(new Set(where.map(w => w.home)).size, 'nobody shares a seat').toBe(where.length);
  expect(where.filter(w => w.floor === 'e2e-big')).toHaveLength(seats);
  expect(where.filter(w => w.floor === 'e2e-big · 2')).toHaveLength(1);
  await expect(page.locator('#lift-list .fl-name', { hasText: 'e2e-big · 2' })).toBeVisible();
});

test('a worker sits on each seat as high as an agent, and in front of a swivel chair\'s backrest', async ({ page, office }) => {
  const cwd = '/tmp/e2e-worker-seat';
  await office.hook({ hook_event_name: 'SessionStart', session_id: 'ws', cwd });
  await open(page, office);
  await office.hook({ hook_event_name: 'PreToolUse', session_id: 'ws', agent_id: 'w1', agent_type: 'general-purpose', cwd, tool_name: 'Read', tool_input: { file_path: `${cwd}/a.js` } });
  await expect.poll(() => page.evaluate(() => agents.some(x => x.kind === 'sub'))).toBe(true);
  // Sits an agent on a seat in a pose for `secs`, calling `each` now and then once the body has settled.
  await page.evaluate(() => {
    window.agentOffice.held = true;
    window.sitDown = (a, sp, pose, secs = 4, each = () => {}) => {
      a.path = []; a.arrive = null; a.dest = null; a.spot = sp; a.g.position.set(sp.x, a.g.position.y, sp.z); a.pose = pose; a.fidgetIn = 99;
      for (let i = 0; i < secs / .05; i++) { a.fidget = null; updateAgent(a, .05, .05); if (i * .05 > 1 && i % 5 === 0) { a.g.updateMatrixWorld(true); each(); } }   // once settled in the seat
      a.animT = 0; updateAgent(a, 0, 0); a.g.updateMatrixWorld(true);   // at rest between two breaths, so two bodies compare
    };
  });
  const heights = await page.evaluate(() => {
    const sub = agents.find(x => x.kind === 'sub'), main = sub.parent, hips = a => a.pivot.getWorldPosition(new THREE.Vector3()).y, out = {};
    for (const [type, seats] of Object.entries(sub.floor.SPOTS)) {
      const sp = seats.find(s => s.y > 0); if (!sp) continue;
      sitDown(main, sp, 'idle'); const h = hips(main); sitDown(sub, sp, 'idle');
      out[type] = +(hips(sub) - h).toFixed(3);
    }
    return out;
  });
  expect(Object.keys(heights)).toEqual(expect.arrayContaining(['desk', 'meeting', 'sofa', 'armchair', 'pouf', 'beanbag', 'stool', 'hightable', 'booth']));
  for (const [type, d] of Object.entries(heights)) expect(Math.abs(d), `a worker on a ${type} sits at an agent's height`).toBeLessThan(.005);
  // Thinking in a swivel chair turns it and tips the head back to look up: the furthest back any part of the worker gets,
  // inside the backrest's outline, over a whole swivel. Every build of worker, since the build follows the parent's.
  const r = await page.evaluate(() => {
    const sub = agents.find(x => x.kind === 'sub'), main = sub.parent, sp = sub.floor.SPOTS.desk[0], back = {}, v = new THREE.Vector3();
    for (const body of ['round', 'tall', 'compact']) {
      sub.look.body = body; buildRig(sub); back[body] = 0;
      sitDown(sub, sp, 'think', 13, () => {
        const inv = sp.chair.matrixWorld.clone().invert();
        sub.pivot.traverse(o => { if (!o.isMesh) return; for (let p = o; p !== sub.pivot; p = p.parent) if (!p.visible) return;
          const pos = o.geometry.attributes.position;
          for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).applyMatrix4(inv);
            if (Math.abs(v.x) < .24 && v.y > .55 && v.y < 1.09) back[body] = Math.max(back[body], -v.z); } });
      });
    }
    sitDown(main, sp, 'think');
    return { back, backrest: CHAIR_BACK, agentShift: main.pivot.position.z };
  });
  for (const [body, z] of Object.entries(r.back)) expect(z, `a ${body} worker stays in front of the backrest`).toBeLessThan(r.backrest);
  expect(r.agentShift, 'an agent still sits in the middle of the chair').toBe(0);
});
