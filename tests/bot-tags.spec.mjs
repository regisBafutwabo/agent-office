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
    const { tags, heads } = await page.evaluate(mode => {
      setView(mode); step(0); step(0);
      camera.updateMatrixWorld();
      const project = obj => {
        const p = obj.getWorldPosition(new THREE.Vector3()).project(camera);
        return { x: (p.x + 1) * vo.w / 2, y: (1 - p.y) * vo.h / 2 };
      };
      // Project the actual sprite corners, including the anchor offset used by Three.js.
      const tags = agents.filter(a => a.label.visible).map(({ label, name }) => {
        const p = project(label), scale = label.getWorldScale(new THREE.Vector3());
        const depth = -label.getWorldPosition(new THREE.Vector3()).applyMatrix4(camera.matrixWorldInverse).z;
        const px = vo.h * camera.projectionMatrix.elements[5] / (2 * depth);
        const w = scale.x * px, h = scale.y * px;
        const left = p.x - label.center.x * w, bottom = p.y + label.center.y * h;
        return { name, left, right: left + w, top: bottom - h, bottom };
      });
      return { tags, heads: agents.map(a => project(a.head)) };
    }, mode);
    expect(tags).toHaveLength(names.length);
    if (mode === 'plan') second = tags.find(t => t.name === names[1]);
    for (const [i, tag] of tags.entries()) {
      for (const other of tags.slice(i + 1)) {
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
