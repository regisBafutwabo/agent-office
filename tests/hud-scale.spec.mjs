import { test, expect, open, row } from './office.mjs';

test('the Agents rail shows the current project in either grouping', async ({ page, office }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const project of ['e2e-alpha', 'e2e-beta']) {
    await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: project, cwd: `/tmp/${project}`, prompt: `Work on ${project}` });
  }
  await open(page, office);
  const viewing = page.locator('#roster-location');
  const current = page.locator('#roster [aria-current="location"]');
  const floors = page.locator('#lift-list');
  await page.locator('#roster').getByRole('button', { name: /^e2e-beta / }).click();
  await expect(viewing).toHaveText('e2e-beta');
  await expect(current).toContainText('e2e-beta');

  await page.getByRole('button', { name: 'By tool' }).click();
  await floors.getByRole('button', { name: /Floor \d+, e2e-alpha/ }).click();
  await expect(viewing).toHaveText('e2e-alpha');

  await page.getByRole('button', { name: 'By project' }).click();
  await expect(current).toContainText('e2e-alpha');
  await floors.getByRole('button', { name: /^Rooftop (terrace|party)/ }).click();
  await expect(viewing).toHaveText('Rooftop');
  await expect(current).toHaveCount(0);
  await floors.getByRole('button', { name: 'Whole building' }).click();
  await expect(viewing).toHaveText('Whole building');
});

test('2D HUD overlays stay scannable with 11 agents across 4 repos', async ({ page, office }) => {
  const repos = ['/tmp/e2e-alpha', '/tmp/e2e-beta', '/tmp/e2e-gamma', '/tmp/e2e-delta'];
  for (let i = 0; i < 11; i++) {
    const id = `s${i + 1}`, cwd = repos[i % repos.length];
    await office.hook({ hook_event_name: 'SessionStart', session_id: id, cwd });
    await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: id, cwd, prompt: `Task ${i + 1}` });
  }
  await open(page, office);
  await expect(page.locator('#roster .agent-row')).toHaveCount(11);
  await expect(page.locator('#stats')).toContainText('11 sessions');
  await expect(page.locator('#stats')).toContainText('4 repos');

  // One agent waiting, two clashing on one file, and one going in circles.
  await office.hook({ hook_event_name: 'Notification', session_id: 's1', cwd: repos[0], notification_type: 'permission_prompt', message: 'Run tests' });
  await office.hook({ hook_event_name: 'PreToolUse', session_id: 's2', cwd: repos[1], tool_name: 'Edit', tool_input: { file_path: `${repos[1]}/cart.js` } });
  await office.hook({ hook_event_name: 'PreToolUse', session_id: 's6', cwd: repos[1], tool_name: 'Edit', tool_input: { file_path: `${repos[1]}/cart.js` } });
  for (let k = 0; k < 3; k++) {
    await office.hook({ hook_event_name: 'PostToolUseFailure', session_id: 's3', cwd: repos[2], tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'exit 1' });
  }

  await expect(page.locator('#needs')).toBeVisible();
  await expect(page.locator('#needs')).toContainText('Task 1');
  await expect(page.locator('#headsup')).toBeVisible();
  await expect(page.locator('#headsup-title')).toHaveText('2 heads-ups');
  await expect(page.locator('#headsup')).toContainText('cart.js');
  await expect(page.locator('#headsup')).toContainText('Task 3');
  await expect(page.locator('#stats')).toContainText('2 heads-ups');

  // Attention filter narrows 11 agents down to just the 4 needing attention, then restores all 11.
  const attn = page.locator('#roster-attention');
  await expect(attn).toBeVisible();
  await expect(page.locator('#attn-count')).toHaveText('4');
  await attn.click();
  await expect(page.locator('#roster .agent-row')).toHaveCount(4);
  await expect(row(page, 'Task 1')).toBeVisible();
  await expect(row(page, 'Task 3')).toBeVisible();
  await attn.click();
  await expect(page.locator('#roster .agent-row')).toHaveCount(11);

  // Clicking Show on a heads-up selects that agent.
  await page.locator('#headsup .headsup-row', { hasText: 'Task 3' }).getByRole('button', { name: 'Show' }).click();
  await expect(page.locator('#detail')).toBeVisible();
  await expect(page.locator('#d-name')).toHaveText('Task 3');
});

test('the toolbar and dock leave room for the office, including on narrow phones', async ({ page, office }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await office.hook({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: '/tmp/dashboard', prompt: 'Check the release' });
  await open(page, office);
  await expect(row(page, 'Check the release')).toBeVisible();
  const bar = page.locator('.topbar'), rail = page.locator('#panel');
  const top = await bar.boundingBox(), side = await rail.boundingBox();
  expect(top.x).toBe(0);
  expect(top.width).toBe(page.viewportSize().width);
  expect(side.y).toBe(top.y + top.height);
  expect(side.x + side.width).toBe(top.width);
  expect(side.y + side.height).toBe(page.viewportSize().height);
  expect(await page.evaluate(() => vo.tx)).toBeCloseTo(side.width / 2);
  await expect(page.locator('#mode-line')).toHaveText('Live · 1 floor', { useInnerText: true });
  await expect(page.locator('#stats')).toContainText('1 session');
  for (const width of [1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    if (width === 1024) await expect(page.locator('#mode-line')).toHaveText('Live · 1 session on 1 floor', { useInnerText: true });
    // Include the optional rooftop and catch-up controls at the same time.
    const fits = await bar.evaluate(el => {
      el.querySelector('#music-btn').hidden = el.querySelector('#recap-bell').hidden = false;
      const rects = [...el.querySelectorAll('button')].filter(b => b.offsetWidth).map(b => b.getBoundingClientRect());
      return rects.every((r, i) => r.left >= 0 && r.right <= innerWidth && (!i || r.left >= rects[i - 1].right));
    });
    expect(fits, 'toolbar at ' + width).toBe(true);
    if (width > 760) continue;
    await expect(page.getByRole('button', { name: 'Whole building' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Rooftop (party|terrace)/ })).toBeVisible();
    expect(await page.locator('#lift-list').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});
