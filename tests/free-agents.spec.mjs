import { test, expect, open, row } from './office.mjs';

// Each agent has its own body, name tag and face screen on the GPU. When agents leave, these must be freed,
// or an office that runs all day with many subagents uses more and more memory.
test('agents that leave free their GPU memory, and the agents that stay still draw', async ({ page, office }) => {
  test.setTimeout(90_000);
  const warnings = [];
  page.on('console', m => { if (/WebGL|GL_|dispos/i.test(m.text())) warnings.push(m.text()); });
  const cwd = '/tmp/e2e-free';
  await office.hook({ hook_event_name: 'SessionStart', session_id: 'boss', cwd });
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'boss', cwd, prompt: 'Split the work' });
  await open(page, office);
  await expect(row(page, 'Split the work')).toBeVisible();

  // Brings n workers in, draws them (with their pictures for the list), then lets them all go.
  const round = n => page.evaluate(n => {
    const boss = live.byId.get('boss'), subs = [];
    for (let i = 0; i < n; i++) subs.push(liveSub(boss, `w${Math.random()}`, 'general-purpose', true, `Worker ${i}`));
    renderer.render(scene, camera); subs.forEach(s => faceShot(s));
    for (const s of subs) { s.gone = s.leaving = true; if (s.home.by === s.id) s.home.by = null; boss.subs.delete(s.agentId); removeAgent(s); }
    renderer.render(scene, camera);
    const { geometries, textures } = renderer.info.memory;
    return { geometries, textures, agents: agents.length };
  }, n);

  // Count any free of what all agents share: the furniture and the other agents still use it.
  await page.evaluate(() => { window.sharedFreed = 0; [JOINT, ...Object.values(mats)].forEach(m => m.addEventListener('dispose', () => window.sharedFreed++)); });
  await round(2);   // the first workers make what all of them share (the picture renderer, materials' programs)
  const before = await round(0);
  const after = await round(20);
  expect(after.agents).toBe(before.agents);
  expect(after.geometries - before.geometries, 'geometries left behind').toBeLessThanOrEqual(2);
  expect(after.textures - before.textures, 'textures left behind').toBeLessThanOrEqual(1);

  // The boss shares its joint and cup materials with the workers that left: they must still draw.
  const glError = await page.evaluate(() => { renderer.render(scene, camera); return renderer.getContext().getError(); });
  expect(glError).toBe(0);
  expect(await page.evaluate(() => window.sharedFreed), 'shared materials freed').toBe(0);
  expect(warnings).toEqual([]);
});
