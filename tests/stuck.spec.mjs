import { test, expect, open, row } from './office.mjs';

const cwd = '/tmp/e2e-stuck';
const fail = office => office.hook({ hook_event_name: 'PostToolUseFailure', session_id: 's1', cwd, tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'exit 1' });
// Watches the agent for 1.5 s. Sweat drops come one at a time, with a moment between two now and then, so look for one
// over the whole time rather than at its end.
const look = page => page.evaluate(async () => {
  const a = agents.find(x => x.kind === 'main');
  let drops = false;
  for (let t = 0; t < 1.5; t += .05) { await agentOffice.advance(.05); drops ||= fx.some(p => p.m.geometry === FX_GEO.drop); }
  return { pose: a.pose, back: a.rig.position.z, standing: Math.abs(a.pelvisY - LEG) < .02, drops, bubble: a.bubKind };
});

test('an agent going in circles grabs its head, then paces and sweats, and calms down once the call works', async ({ page, office }) => {
  await office.hook({ hook_event_name: 'SessionStart', session_id: 's1', cwd });
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd, prompt: 'Fix the build' });
  await open(page, office);
  await expect.poll(() => page.evaluate(() => agents.some(x => x.kind === 'main'))).toBe(true);
  await page.evaluate(async () => {
    agentOffice.held = true;
    const a = agents.find(x => x.kind === 'main'); goToFloor(a.floor.i);
    for (let i = 0; i < 60 && a.path.length; i++) await agentOffice.advance(.25);
  });

  for (let i = 0; i < 3; i++) await fail(office);
  await expect.poll(() => page.evaluate(() => agents.find(x => x.kind === 'main').pose)).toBe('frazzled');
  const frazzled = await look(page);
  expect(frazzled).toMatchObject({ pose: 'frazzled', drops: true });
  expect(frazzled.back).toBeCloseTo(0, 2);                       // still at its seat

  for (let i = 0; i < 2; i++) await fail(office);
  await expect.poll(() => page.evaluate(() => agents.find(x => x.kind === 'main').pose)).toBe('pace');
  const pacing = await look(page);
  expect(pacing).toMatchObject({ pose: 'pace', standing: true, drops: true });
  expect(pacing.back).toBeLessThan(-.5);                          // up and behind the chair
  await expect(row(page, 'Fix the build')).toContainText('Going in circles');   // the panel says it plainly

  await office.hook({ hook_event_name: 'PostToolUse', session_id: 's1', cwd, tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: {} });
  await expect.poll(() => page.evaluate(() => agents.find(x => x.kind === 'main').pose)).not.toMatch(/pace|frazzled/);
  const calm = await page.evaluate(async () => { const a = agents.find(x => x.kind === 'main'); await agentOffice.advance(3); return { back: a.rig.position.z, turn: a.rig.rotation.y }; });
  expect(calm.back).toBeCloseTo(0, 5); expect(calm.turn).toBeCloseTo(0, 5);   // back in its seat
});

test('an agent failing most calls, each a different way, is flagged, and its card tells how the turn goes', async ({ page, office }) => {
  await office.hook({ hook_event_name: 'SessionStart', session_id: 's1', cwd });
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd, prompt: 'Fix the parser' });
  await open(page, office);
  await expect.poll(() => page.evaluate(() => agents.some(x => x.kind === 'main'))).toBe(true);
  const ok = command => office.hook({ hook_event_name: 'PostToolUse', session_id: 's1', cwd, tool_name: 'Bash', tool_input: { command }, tool_response: {} });
  const bad = command => office.hook({ hook_event_name: 'PostToolUseFailure', session_id: 's1', cwd, tool_name: 'Bash', tool_input: { command }, error: 'exit 1' });

  await office.hook({ hook_event_name: 'PostToolUse', session_id: 's1', cwd, tool_name: 'Edit', tool_input: { file_path: `${cwd}/parse.js` }, tool_response: {} });
  for (let i = 0; i < 5; i++) await bad(`npm test -- case${i}`);   // never the same call twice: not going in circles
  await ok('git status');
  await expect.poll(() => page.evaluate(() => agents.find(x => x.kind === 'main').tries?.length)).toBe(7);   // the Edit counts too
  expect(await page.evaluate(() => agents.find(x => x.kind === 'main').stuck)).toBeFalsy();
  await bad('npm test -- case5');                                    // 6 of the last 8 failed
  await expect(row(page, 'Fix the parser')).toContainText('Most calls failing');
  expect(await page.evaluate(() => agents.find(x => x.kind === 'main').stuck)).toMatchObject({ rate: true, n: 6, of: 8 });

  // The card: shown once the turn has gone on a while.
  await page.evaluate(() => { const a = agents.find(x => x.kind === 'main'); a.turnAt -= 5.5 * 60000; a.lastEdit.at -= 3.5 * 60000; select(a); renderDetail(); });
  await expect(page.locator('#d-progress')).toHaveText('Working 5m · last edit 3m ago · 6 of last 8 calls failed');
  await expect(page.locator('#d-alert')).toContainText('6 of its last 8 calls failed');

  for (let i = 0; i < 4; i++) await ok(`npm test -- fix${i}`);      // most calls work again: 6 of 10 still, then 5 of 10
  await expect.poll(() => page.evaluate(() => agents.find(x => x.kind === 'main').stuck)).toBeFalsy();
  await office.hook({ hook_event_name: 'Stop', session_id: 's1', cwd });
  await expect.poll(() => page.evaluate(() => { renderDetail(); return document.querySelector('#d-progress').hidden; })).toBe(true);
});
