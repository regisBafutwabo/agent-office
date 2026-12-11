import { test, expect, open, row } from './office.mjs';

const cwd = '/tmp/e2e-approvals';
const codex = { 'X-Agent-Office-Agent': 'codex' };
const ask = (office, command) => office.permission({ hook_event_name: 'PermissionRequest', session_id: 'c1', turn_id: 't1', cwd, tool_name: 'Bash', tool_input: { command } }, codex);

test('a Codex permission request can be allowed in the office, or handed back to Codex', async ({ page, office }) => {
  await office.hook({ hook_event_name: 'SessionStart', session_id: 'c1', cwd }, codex);
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: 'c1', cwd, prompt: 'Clean the build' }, codex);
  await open(page, office);
  await row(page, 'Clean the build').click();

  const allowed = ask(office, 'rm -rf build');
  const card = page.locator('#d-perm');
  await expect(card).toBeVisible();
  await expect(page.locator('#d-perm-cmd')).toHaveText('Bash rm -rf build');
  await expect(page.locator('#d-defer')).toHaveText('Answer in Codex');
  await expect(page.locator('#d-perm-timer')).toContainText('Codex asks you itself in');
  await page.locator('#d-allow').click();
  const answer = await allowed;
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
  await expect(card).toBeHidden();

  const handedBack = ask(office, 'git push');
  await expect(page.locator('#d-perm-cmd')).toHaveText('Bash git push');
  await page.locator('#d-defer').click();
  expect((await handedBack).status).toBe(204);                    // nothing printed: Codex shows its own prompt
  await expect(page.locator('#d-activity')).toHaveText('Waiting for an answer in Codex');
  await expect(page.locator('#d-note')).toHaveText('Answer this in Codex.');
});
