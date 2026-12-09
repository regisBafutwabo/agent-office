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

test('a worker sits on each seat as high as an agent, and fits a swivel chair between the backrest and the table', async ({ page, office }) => {
  const cwd = '/tmp/e2e-worker-seat';
  await office.hook({ hook_event_name: 'SessionStart', session_id: 'ws', cwd });
  await open(page, office);
  await office.hook({ hook_event_name: 'PreToolUse', session_id: 'ws', agent_id: 'w1', agent_type: 'general-purpose', cwd, tool_name: 'Read', tool_input: { file_path: `${cwd}/a.js` } });
  await expect.poll(() => page.evaluate(() => agents.some(x => x.kind === 'sub'))).toBe(true);
  // Sits an agent on a seat in a pose for `secs` (with a coffee, and one fidget over and over), calling `each` now and
  // then once the body has settled.
  await page.evaluate(() => {
    window.agentOffice.held = true;
    window.sitDown = (a, sp, pose, secs = 4, each = () => {}, { cup = false, fidget = null } = {}) => {
      a.path = []; a.arrive = null; a.dest = null; a.spot = sp; a.g.position.set(sp.x, a.g.position.y, sp.z); a.pose = pose; a.fidgetIn = 99;
      a.coffeeUntil = cup ? performance.now() + 60_000 : 0; a.keysSpot = a.restSpot = a.cupSpot = null;   // worked out again for this body
      for (let i = 0; i < secs / .05; i++) {
        if (!fidget) a.fidget = null; else if (!a.fidget) { a.fidget = fidget; a.fidgetT = 0; }
        updateAgent(a, .05, .05); if (i * .05 > 1 && i % 5 === 0) { a.g.updateMatrixWorld(true); sp.chair?.updateMatrixWorld(); each(); }   // once settled in the seat
      }
      a.animT = 0; updateAgent(a, 0, 0); a.g.updateMatrixWorld(true);   // at rest between two breaths, so two bodies compare
    };
    // The furthest `f` gets over a body's visible surface inside `box` (in the frame that `toFrame` maps the world into).
    // Each triangle is clipped to the box, so a face that crosses a thin box between two vertices still counts.
    window.reach = (a, toFrame, box, f, skip = new Set()) => {
      const clip = (poly, ax, lim, keepAbove) => poly.flatMap((p, i) => { const q = poly[(i + 1) % poly.length], pin = keepAbove ? p[ax] >= lim : p[ax] <= lim, qin = keepAbove ? q[ax] >= lim : q[ax] <= lim;
        return [...(pin ? [p] : []), ...(pin !== qin ? [p.clone().lerp(q, (lim - p[ax]) / (q[ax] - p[ax]))] : [])]; });
      let best = -Infinity; const m = new THREE.Matrix4();
      a.pivot.traverse(o => {
        if (!o.isMesh || skip.has(o)) return; for (let p = o; p !== a.pivot; p = p.parent) if (!p.visible) return;
        m.multiplyMatrices(toFrame, o.matrixWorld);
        const pos = o.geometry.attributes.position, idx = o.geometry.index, n = idx ? idx.count : pos.count;
        const P = Array.from({ length: pos.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m));
        for (let t = 0; t < n; t += 3) {
          let poly = [0, 1, 2].map(k => P[idx ? idx.getX(t + k) : t + k]);
          if (Math.max(...poly.map(f)) <= best) continue;
          for (const [ax, [lo, hi]] of Object.entries(box)) { if (lo != null) poly = clip(poly, ax, lo, true); if (hi != null) poly = clip(poly, ax, hi, false); }
          for (const p of poly) best = Math.max(best, f(p));
        }
      });
      return best;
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
  // Every pose a worker takes in a swivel chair, at a desk and at the meeting table, for every build (the build follows
  // the parent's): how far back it gets inside the backrest's outline, and how far toward the table it gets below the
  // table's top. Thinking turns the chair from side to side and tips the head back, so it runs a whole swivel. The legs
  // are left out of the table check: they go under it, as anyone's do.
  const r = await page.evaluate(() => {
    const sub = agents.find(x => x.kind === 'sub'), main = sub.parent, S = sub.floor.SPOTS, out = [];
    const POSES = [['type', 4, { fidget: 'look' }], ['think', 13], ['think', 13, { fidget: 'stretch' }], ['think', 13, { cup: true }], ['think', 13, { cup: true, fidget: 'sip' }],
      ['raise'], ['frazzled'], ['idle', 4, { fidget: 'sip' }], ['idle', 4, { cup: true, fidget: 'sip' }], ['read']];
    for (const body of ['round', 'tall', 'compact']) {
      sub.look.body = body; buildRig(sub);
      const legs = new Set(); sub.hips.forEach(h => h.traverse(o => legs.add(o)));
      for (const sp of [S.desk[0], S.meeting[1]]) for (const [pose, secs = 4, opts] of POSES) {
        const seat = new THREE.Object3D(); seat.position.set(sp.x, 0, sp.z); seat.rotation.y = yawOf(sp.face); seat.updateMatrix();
        const toSeat = new THREE.Matrix4().multiplyMatrices(sp.chair.parent.matrixWorld, seat.matrix).invert();   // +z: toward the table
        let back = -Infinity, front = -Infinity;
        sitDown(sub, sp, pose, secs, () => {
          back = Math.max(back, reach(sub, sp.chair.matrixWorld.clone().invert(), { x: [-.24, .24], y: [.545, 1.095] }, p => -p.z));
          front = Math.max(front, reach(sub, toSeat, { y: [null, sp.table.y] }, p => p.z, legs));
        }, opts);
        out.push({ what: `a ${body} worker at ${sp.type === 'desk' ? 'a desk' : 'the meeting table'} (${[pose, opts?.cup && 'with a coffee', opts?.fidget].filter(Boolean).join(', ')})`, back, front, edge: sp.table.d });
      }
    }
    const sp = S.desk[0]; sitDown(main, sp, 'think');
    return { out, backrest: CHAIR_BACK, agentShift: main.pivot.position.z, chair: [sp.chair.position.x - sp.x, sp.chair.position.z - sp.z] };
  });
  for (const x of r.out) {
    expect(x.back, `${x.what} stays in front of the backrest`).toBeLessThan(r.backrest);
    expect(x.front, `${x.what} stays behind the table's edge below its top`).toBeLessThanOrEqual(x.edge);
  }
  expect(r.agentShift, 'an agent still sits in the middle of the chair').toBe(0);
  for (const d of r.chair) expect(d, 'an agent pulls the chair back to its place').toBeCloseTo(0, 6);
});
