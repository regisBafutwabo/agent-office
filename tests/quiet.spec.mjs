import { test, expect, open, row } from './office.mjs';

// The bridge checks every 0.2 s, and an agent at work goes quiet after 1.5 s without news.
test.use({ scanMs: 200, quietMs: 1500 });
const cwd = '/tmp/e2e-quiet';
const terminal = { 'X-Agent-Office-App': 'com.apple.Terminal' };
const dev = { tool_name: 'Bash', tool_input: { command: 'npm run dev' } };
const startDev = async (office, id, title) => {
  await office.hook({ hook_event_name: 'SessionStart', session_id: id, cwd }, terminal);
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: id, cwd, prompt: title }, terminal);
  await office.hook({ hook_event_name: 'PreToolUse', session_id: id, cwd, ...dev }, terminal);
};
const alert = (page, name) => page.locator('#toasts .toast', { hasText: `${name} has gone quiet` });

test('an agent that goes quiet mid-command gets a heads-up, a note on its card, a still pose and one alert, until its next news', async ({ page, office }) => {
  await open(page, office);
  await startDev(office, 'q1', 'Start the dev server');

  const headsup = page.locator('#headsup .headsup-row', { hasText: 'Start the dev server' });
  await expect(headsup).toContainText('No news for 1 min · last started npm run dev');
  await expect(row(page, 'Start the dev server')).toContainText('Gone quiet');
  await expect(alert(page, 'Start the dev server')).toHaveCount(1);
  await page.waitForTimeout(1000);                                            // more checks find it still quiet
  await expect(alert(page, 'Start the dev server')).toHaveCount(1);           // one alert a spell

  await headsup.getByRole('button', { name: 'Show' }).click();
  await expect(page.locator('#d-alert')).toContainText('Gone quiet: no news for 1 min. It may be waiting for something in its own window, or it has stopped. Open it to check.');
  await expect(page.locator('#d-open')).toHaveText('Open in Terminal');
  expect(await page.evaluate(async () => { agentOffice.held = true; await agentOffice.advance(1); return agents.find(x => x.kind === 'main').pose; })).toBe('frozen');

  // Its next news clears it all. Read the page as soon as that lands: 1.5 s later it would go quiet again.
  const cleared = page.evaluate(async () => {
    const a = agents.find(x => x.kind === 'main');
    while (a.quiet) await new Promise(r => setTimeout(r, 10));
    renderUI(); renderDetail(); await agentOffice.advance(.5);
    return { headsup: !$('#headsup').hidden, row: $('#roster .agent-row').textContent.includes('Gone quiet'), card: $('#d-alert').textContent, pose: a.pose };
  });
  await office.hook({ hook_event_name: 'PostToolUse', session_id: 'q1', cwd, ...dev, tool_response: {} }, terminal);
  expect(await cleared).toEqual({ headsup: false, row: false, card: '', pose: 'think' });
});

test('a subagent that goes quiet is flagged while its main agent waits for it', async ({ page, office }) => {
  await open(page, office);
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'q2', cwd, prompt: 'Wire the app' });
  await office.hook({ hook_event_name: 'PreToolUse', session_id: 'q2', cwd, tool_name: 'Agent', tool_input: { subagent_type: 'general-purpose', description: 'Wire the frontend' } });
  await office.hook({ hook_event_name: 'SubagentStart', session_id: 'q2', cwd, agent_id: 'x1', agent_type: 'general-purpose' });
  await office.hook({ hook_event_name: 'PreToolUse', session_id: 'q2', cwd, agent_id: 'x1', agent_type: 'general-purpose', tool_name: 'Read', tool_input: { file_path: `${cwd}/app.js` } });
  await expect(page.locator('#headsup .headsup-row', { hasText: 'Wire the frontend' })).toContainText('last started Read app.js');
  await expect(page.locator('#headsup .headsup-row')).toHaveCount(1);         // not the main agent: its subagent keeps its own clock
});

test('with the alert turned off in Customize, a quiet agent still gets its heads-up but no alert', async ({ page, office }) => {
  await open(page, office);
  await page.getByRole('tab', { name: 'Customize' }).click();
  await page.getByLabel('Tell me when a working agent goes quiet').uncheck();
  await startDev(office, 'q3', 'Watch the tests');
  await expect(page.locator('#headsup .headsup-row', { hasText: 'Watch the tests' })).toContainText('No news for 1 min');
  await expect(alert(page, 'Watch the tests')).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel('Tell me when a working agent goes quiet')).not.toBeChecked();   // kept in this browser
});
