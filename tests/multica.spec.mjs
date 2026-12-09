import { test, expect, open, row } from './office.mjs';

// Multica runs each task in its own folder: <root>/<workspace>-<id>/<issue>-<id>/workdir, with Claude Code's own hooks.
const ROOT = '/tmp/multica_workspaces_e2e';
const PROMPT = 'You are running as a local coding agent for a Multica workspace.\n\nYour assigned issue ID is: 01a2';

test('Multica tasks of one workspace share its floor, named after the agent and the issue', async ({ page, office }) => {
  await open(page, office);
  const task = (sid, folder, agent) => [
    [{ hook_event_name: 'SessionStart', session_id: sid, cwd: `${ROOT}/shop-0123456789ab/${folder}/workdir` }, agent],
    [{ hook_event_name: 'UserPromptSubmit', session_id: sid, cwd: `${ROOT}/shop-0123456789ab/${folder}/workdir`, prompt: PROMPT }, agent],
  ];
  const sent = [...task('m1', 'che-200-67e3209151d1', 'Reviewer'), ...task('m2', 'task-08bf8150ee8e', 'Builder'), ...task('m3', 'che-7-aaaaaaaaaaaa', '')];
  for (const [payload, agent] of sent) await office.hook(payload, { 'X-Agent-Office-Entrypoint': 'sdk-cli', 'X-Agent-Office-App': 'ai.multica.desktop', 'X-Agent-Office-Multica-Agent': agent });

  await expect(row(page, 'Reviewer · CHE-200')).toBeVisible();
  await expect(row(page, 'Builder')).toBeVisible();          // an older task folder names no issue
  await expect(row(page, 'CHE-7')).toBeVisible();            // a hook too old to name the agent
  await expect(row(page, 'Reviewer · CHE-200').locator('.entry')).toHaveText('Multica');
  const floors = await page.evaluate(() => [...new Set(agents.filter(a => a.kind === 'main' && a.live).map(a => a.floor.name))]);
  expect(floors).toEqual(['shop']);
  await expect(page.locator('#roster .nm-t')).toHaveText(['Reviewer · CHE-200', 'Builder', 'CHE-7'], { useInnerText: true });
  // Multica's system prompt is not words a person typed: no bubble, roster line or feed entry shows it.
  await expect(row(page, 'Reviewer · CHE-200').locator('.act')).toContainText('New task');
  // The name tag's bubble draws a.activity on a canvas; the roster and the feed are page text.
  const shown = await page.evaluate(() => [...agents.map(a => a.activity), document.querySelector('#feed').textContent, document.body.innerText].join('\n'));
  expect(shown).not.toContain('You are running as');
});
