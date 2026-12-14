import { test, expect, open } from './office.mjs';

test.use({ reducedMotion: 'reduce' });

test('neighboring bots keep separate name tags clear of their heads in 3D and Plan', async ({ page, office }) => {
  const names = ['Check navigation', 'Build dashboard', 'Test sign-in', 'Fix the settings dialog', 'Update icons', 'Review changes'];
  for (const [i, prompt] of names.entries()) {
    const session = { session_id: 'bot' + i, cwd: '/tmp/workspace' };
    await office.hook({ ...session, hook_event_name: 'UserPromptSubmit', prompt });
    await office.hook({ ...session, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/tmp/workspace/index.js' } });
  }
  await open(page, office);
  await expect(page.locator('#roster .agent-row')).toHaveCount(names.length);
  await page.evaluate(async () => { agentOffice.held = true; await agentOffice.advance(6); });
  let second;
  for (const mode of ['3d', 'plan']) {
    const { tags, heads, bubbles } = await page.evaluate(mode => {
      setView(mode); step(0); step(0);
      if (mode === 'plan') { for (const a of agents) say(a, 'pass', 'npm test'); step(.25); }
      camera.updateMatrixWorld();
      const project = obj => {
        const p = obj.getWorldPosition(new THREE.Vector3()).project(camera);
        return { x: (p.x + 1) * vo.w / 2, y: (1 - p.y) * vo.h / 2 };
      };
      // Project the actual sprite corners, including the anchor offset used by Three.js.
      const bounds = (label, name) => {
        const p = project(label), scale = label.getWorldScale(new THREE.Vector3());
        const depth = -label.getWorldPosition(new THREE.Vector3()).applyMatrix4(camera.matrixWorldInverse).z;
        const px = vo.h * camera.projectionMatrix.elements[5] / (2 * depth);
        const w = scale.x * px, h = scale.y * px;
        const left = p.x - label.center.x * w, bottom = p.y + label.center.y * h;
        return { name, left, right: left + w, top: bottom - h, bottom };
      };
      const tags = agents.filter(a => a.label.visible).map(a => bounds(a.label, a.name));
      const bubbles = agents.filter(a => a.bub?.visible).map(a => bounds(a.bub, a.name + ' reaction'));
      return { tags, heads: agents.map(a => project(a.head)), bubbles };
    }, mode);
    expect(tags).toHaveLength(names.length);
    if (mode === 'plan') {
      expect(bubbles).toHaveLength(names.length);
      second = tags.find(t => t.name === names[1]);
    }
    const all = [...tags, ...bubbles];
    for (const [i, tag] of all.entries()) {
      for (const other of all.slice(i + 1)) {
        expect(tag.right <= other.left || other.right <= tag.left || tag.bottom <= other.top || other.bottom <= tag.top,
          `${mode}: ${tag.name} overlaps ${other.name}`).toBe(true);
      }
      for (const p of heads) {
        expect(p.x < tag.left || p.x > tag.right || p.y < tag.top || p.y > tag.bottom, `${mode}: ${tag.name} covers a head`).toBe(true);
      }
    }
  }
  await page.mouse.click((second.left + second.right) / 2, (second.top + second.bottom) / 2);
  await expect(page.locator('#d-name')).toHaveText(names[1]);
});

test.describe('with motion enabled', () => {
  test.use({ reducedMotion: 'no-preference' });
  test('a staggered tag eases into the space a neighbor vacates', async ({ page, office }) => {
    for (const id of ['one', 'two']) {
      await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: id, cwd: '/tmp/workspace', prompt: id });
    }
    await open(page, office);
    await expect(page.locator('#roster .agent-row')).toHaveCount(2);
    const [before, moving, settled] = await page.evaluate(async () => {
      agentOffice.held = true;
      setView('plan'); await agentOffice.advance(6);
      const [one, two] = agents;
      const y = two.tagRect.top;
      // Hold the camera and poses still. Only the first agent changes position.
      one.g.position.x += 8;
      stepView(.016);
      const next = two.tagRect.top;
      for (let i = 0; i < 30; i++) stepView(.05);
      return [y, next, two.tagRect.top];
    });
    expect(moving).toBeGreaterThan(before);
    expect(moving).toBeLessThan(settled - 5);
  });
});

test('a reaction clears the Plan tag, and zoom and the name tag switch update it', async ({ page, office }) => {
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'bot', cwd: '/tmp/workspace', prompt: 'Review changes' });
  await open(page, office);
  await expect(page.locator('#roster .agent-row')).toHaveCount(1);
  const result = await page.evaluate(async () => {
    agentOffice.held = true;
    await agentOffice.advance(6);
    const [a] = agents;
    setView('plan'); step(0);
    say(a, 'pass', 'npm test'); step(.25);
    const p = a.bub.getWorldPosition(new THREE.Vector3()).applyMatrix4(camera.matrixWorldInverse);
    const height = a.bub.getWorldScale(new THREE.Vector3()).y * vo.h * camera.projectionMatrix.elements[5] / (-2 * p.z);
    const bottom = (1 - p.applyMatrix4(camera.projectionMatrix).y) * vo.h / 2 + a.bub.center.y * height;
    const plan = { compact: a.tagCompact, clear: a.bub.visible && bottom <= a.tagRect.top + .01 };
    setView('3d'); select(a, true); step(0);
    const close = a.label.visible && !a.tagCompact;
    setShowLabels(false); step(0);
    return { plan, close, hidden: !a.label.visible && !a.tagStem.visible && !a.tagRect };
  });
  expect(result).toEqual({ plan: { compact: true, clear: true }, close: true, hidden: true });
});

test('on a phone the selected pet’s tag fits between the card and its ears', async ({ page, office }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'pet', cwd: '/tmp/workspace', prompt: 'Review changes' });
  await open(page, office);
  await page.locator('#roster .agent-row').click();
  const { card, tag, ears } = await page.evaluate(async () => {
    agentOffice.held = true;
    setCrew('pets'); setAgentLook(selected, { species: 'rabbit', accessories: [] });
    await agentOffice.advance(6);
    // Measure the tips of the actual ear meshes in the same pixels as the card.
    const ears = selected.ears.map(ear => {
      const tip = ear.children[0].localToWorld(new THREE.Vector3(0, 1, 0)).project(camera);
      return (1 - tip.y) * vo.h / 2;
    });
    return { card: detail.getBoundingClientRect().bottom, tag: selected.tagRect, ears };
  });
  expect(ears).toHaveLength(2);
  expect(tag.top).toBeGreaterThanOrEqual(card);
  expect(tag.bottom).toBeLessThan(Math.min(...ears));
});

test('resizing with an open card folds the phone list temporarily and keeps the reaction visible', async ({ page, office }) => {
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'one', cwd: '/tmp/workspace', prompt: 'Run tests' });
  await open(page, office);
  await page.locator('#roster .agent-row').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('#panel')).toHaveClass(/collapsed/);
  const gap = await page.evaluate(async () => {
    agentOffice.held = true;
    await agentOffice.advance(5);
    say(selected, 'pass', 'npm test'); step(.25);
    const b = selected.bub, p = b.getWorldPosition(new THREE.Vector3()).applyMatrix4(camera.matrixWorldInverse);
    const px = vo.h * camera.projectionMatrix.elements[5] / (-2 * p.z);
    const scale = b.getWorldScale(new THREE.Vector3()).multiplyScalar(px);
    p.applyMatrix4(camera.projectionMatrix);
    const bottom = (1 - p.y) * vo.h / 2 + b.center.y * scale.y;
    const left = (1 + p.x) * vo.w / 2 - b.center.x * scale.x;
    const card = detail.getBoundingClientRect().bottom, list = panel.getBoundingClientRect().top;
    return { space: list - card, tag: !!selected.tagRect, visible: b.visible && left >= 0 && left + scale.x <= vo.w &&
      bottom - scale.y >= card && bottom <= list };
  });
  expect(gap.space).toBeGreaterThan(300);
  expect(gap.tag).toBe(true);
  expect(gap.visible).toBe(true);
  await page.getByRole('button', { name: 'Close agent details' }).click();
  await expect(page.locator('#panel')).not.toHaveClass(/collapsed/);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator('#panel-hide').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('#panel')).toHaveClass(/collapsed/);
  await expect(page.locator('#panel')).not.toHaveAttribute('inert', '');
  await page.locator('#panel-hide').click();
  await expect(page.locator('#roster .agent-row')).toBeVisible();
});

test('hover reveals the whole chat title and selecting the tag changes its border', async ({ page, office }) => {
  const prompt = 'Check the navigation on the smallest supported phone';
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'one', cwd: '/tmp/workspace', prompt });
  await open(page, office);
  await expect(page.locator('#roster .agent-row')).toHaveCount(1);
  const { x, y, border } = await page.evaluate(async () => {
    agentOffice.held = true; await agentOffice.advance(5);
    setView('plan'); step(0);
    const a = agents[0], r = a.tagRect;
    return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, border: a.L.x.getImageData(256, 10, 1, 1).data.join() };
  });
  await page.mouse.move(x, y);
  const tip = page.locator('#tag-tip');
  await expect(tip).toBeVisible();
  await expect(tip).toHaveText(prompt);
  await page.mouse.move(5, 5);
  await expect(tip).toBeHidden();
  await page.mouse.click(x, y);
  await expect(tip).toBeHidden();
  const selectedBorder = await page.evaluate(() => { step(0); return selected.L.x.getImageData(256, 10, 1, 1).data.join(); });
  expect(selectedBorder).not.toBe(border);
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => { step(0); return agents[0].L.x.getImageData(256, 10, 1, 1).data.join(); })).toBe(border);
});

test('zooming through the compact threshold grows the tag continuously', async ({ page, office }) => {
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'one', cwd: '/tmp/workspace', prompt: 'Test zoom' });
  await open(page, office);
  await expect(page.locator('#roster .agent-row')).toHaveCount(1);
  const widths = await page.evaluate(async () => {
    agentOffice.held = true; await agentOffice.advance(5);
    const a = agents[0], widths = [];
    goal.target.copy(a.g.position);
    for (let i = 350; i >= 150; i--) {
      goal.radius = i / 10; step(.05);
      widths.push(a.tagRect.right - a.tagRect.left);
    }
    return widths;
  });
  expect(widths[0]).toBeCloseTo(92);
  expect(widths.at(-1)).toBeCloseTo(168);
  expect(Math.max(...widths.slice(1).map((w, i) => Math.abs(w - widths[i])))).toBeLessThan(2);
});

test('command cards show the result, command and elapsed time without shaking', async ({ page, office }) => {
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'one', cwd: '/tmp/workspace', prompt: 'Run tests' });
  await open(page, office);
  await expect(page.locator('#roster .agent-row')).toHaveCount(1);
  const cards = await page.evaluate(async () => {
    agentOffice.held = true;
    await agentOffice.advance(6);
    const a = agents[0], lines = [];
    say(a, 'quiet');
    const x = a.B.x, draw = x.fillText.bind(x);
    x.fillText = (s, ...args) => { lines.push(s); draw(s, ...args); };
    react(a, { kind: 'soot' }, Date.now(), 'npm test', 0);
    step(.1);
    const flat = a.bub.material.rotation === 0 && a.bub.material.opacity === 1;
    react(a, { kind: 'parcel' }, Date.now(), 'npm test', 22000);
    a.run = { at: Date.now() - 35000 };
    step(3.1); step(.1);
    return { flat, lines };
  });
  expect(cards.flat).toBe(true);
  expect(cards.lines.slice(0, 4)).toEqual(['Failed', 'npm test', 'Passed', 'npm test · 22s']);
  expect(cards.lines.at(-1)).toMatch(/^3[56]s$/);
});
