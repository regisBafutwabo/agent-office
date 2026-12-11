import { test, expect, open } from './office.mjs';

const cwd = '/tmp/e2e-customize';
test('renaming an agent in Customize keeps its face in the list', async ({ page, office }) => {
  await office.hook({ hook_event_name: 'SessionStart', session_id: 'c1', cwd });
  await open(page, office);
  await expect.poll(() => page.evaluate(() => agents.some(x => x.kind === 'main'))).toBe(true);
  await page.getByRole('tab', { name: 'Customize' }).click();
  const row = page.locator('details.cust-agent').first();
  await row.locator('summary').click();
  const face = row.locator('summary .av img.av-face');
  await expect(face).toHaveCount(1);                                  // the face is drawn a moment after the row appears
  await row.getByLabel('Name').fill('Juno');
  await expect(row.locator('.cust-name b')).toHaveText('Juno');
  await expect(face).toHaveCount(1);                                  // it used to turn into the name's first letter
  await expect(row.locator('summary .av')).not.toHaveText('J');
});

test('name tags and the floor grid stay as you left them after a reload', async ({ page, office }) => {
  await open(page, office);
  await page.getByRole('tab', { name: 'Customize' }).click();
  await page.getByLabel('Name tags').uncheck();
  await page.getByLabel('Floor grid').check();
  await page.reload();
  await page.getByRole('tab', { name: 'Customize' }).click();
  await expect(page.getByLabel('Name tags')).not.toBeChecked();
  await expect(page.getByLabel('Floor grid')).toBeChecked();
  expect(await page.evaluate(() => [showLabels, grid.visible])).toEqual([false, true]);
});

test('Customize starts with your agents, names the colors and explains its limits', async ({ page, office }) => {
  await open(page, office);
  await page.getByRole('tab', { name: 'Customize' }).click();
  await expect(page.locator('#tab-custom h3').first()).toHaveText('Agents');
  await expect(page.locator('#cust-empty')).toBeVisible();
  await office.hook({ hook_event_name: 'SessionStart', session_id: 'c2', cwd });
  await expect(page.locator('details.cust-agent')).toHaveCount(1);
  await expect(page.locator('#cust-empty')).toBeHidden();
  const row = page.locator('details.cust-agent');
  await row.locator('summary').click();
  await expect(row.getByRole('group', { name: 'Color', exact: true }).getByRole('button', { name: 'coral' })).toBeVisible();
  await expect(row.getByText('Takes effect from its next task.')).toBeVisible();
  // <details> passes content-box to its children, which pushed the inputs past the row's edge
  const [inputRight, rowRight] = await row.evaluate(d => [d.querySelector('input').getBoundingClientRect().right, d.querySelector('.cust-body').getBoundingClientRect().right]);
  expect(inputRight).toBeLessThanOrEqual(rowRight);
  await row.getByLabel('Name').fill('A'.repeat(30));
  await expect(row.getByLabel('Name')).toHaveValue('A'.repeat(18));
  await expect(row.getByText('Names can be up to 18 characters.')).toBeVisible();
});

test('your own models: the panel says where packs go, and Look again finds one added while the office is open', async ({ page, office }) => {
  const fs = await import('node:fs'), path = await import('node:path');
  await open(page, office);
  await page.getByRole('tab', { name: 'Customize' }).click();
  await page.locator('#tab-custom summary', { hasText: 'More' }).click();
  await expect(page.getByLabel('Model pack')).toBeVisible();
  await expect(page.locator('#pack-dir')).toHaveText(path.join(office.root, 'packs'));   // the folder the office really reads
  await expect(page.getByRole('button', { name: 'Open packs folder' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy path' })).toBeVisible();
  await expect(page.getByRole('link', { name: /How to make a pack/ })).toHaveAttribute('href', /features\.md#model-packs$/);
  fs.mkdirSync(path.join(office.root, 'packs', 'cozy'), { recursive: true });
  fs.writeFileSync(path.join(office.root, 'packs', 'cozy', 'pack.json'), JSON.stringify({ name: 'Cozy', license: 'CC0', slots: {} }));
  await page.getByRole('button', { name: 'Look again' }).click();
  await expect(page.locator('.toast', { hasText: 'Found Cozy' })).toBeVisible();
  await expect(page.locator('#pack-select option')).toHaveText(['Built-in', 'Cozy (CC0)']);
  await page.getByRole('button', { name: 'Look again' }).click();
  await expect(page.locator('.toast', { hasText: 'No new packs' })).toBeVisible();
});

test('Customize keeps the rarely used settings closed, and every on/off setting is a switch', async ({ page, office }) => {
  await open(page, office);
  await page.getByRole('tab', { name: 'Customize' }).click();
  const pane = page.locator('#tab-custom');
  await expect(pane.locator('h3')).toHaveText(['Agents', 'Office', 'Sounds and alerts', 'Connections and privacy']);
  await expect(page.getByRole('group', { name: 'Try the sounds' })).toBeHidden();
  await expect(page.getByLabel('Model pack')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Replay the office tour' })).toBeHidden();
  const boxes = pane.locator('input[type="checkbox"]');
  expect(await boxes.count()).toBeGreaterThan(0);
  await expect(boxes).toHaveCount(await pane.getByRole('switch').count());
  await page.getByText('Floor grid', { exact: true }).click();          // the whole row turns it on, not only the knob
  await expect(page.getByRole('switch', { name: 'Floor grid' })).toBeChecked();
  // The swatches have no words; the selected theme's name shows above them, and each swatch says its name.
  await expect(page.locator('#theme-name')).toHaveText('Auto (your time)');
  await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'Night shift' }).click();
  await expect(page.locator('#theme-name')).toHaveText('Night shift');
  await pane.locator('summary', { hasText: 'More' }).click();
  await expect(page.getByRole('button', { name: 'Replay the office tour' })).toBeVisible();
  await expect(page.getByLabel('Model pack')).toBeVisible();
});

test('Customize fits a phone without scrolling sideways, with everything open', async ({ page, office }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, office);
  await page.getByRole('tab', { name: 'Customize' }).click();
  await page.evaluate(() => document.querySelectorAll('#tab-custom details').forEach(d => d.open = true));
  expect(await page.evaluate(() => { const p = document.querySelector('#tab-custom'); return [document.documentElement.scrollWidth, p.scrollWidth - p.clientWidth]; })).toEqual([390, 0]);
});

// Another office tab saves its settings to the same storage. These tests write that save directly instead of opening a
// second office: on CI two WebGL pages share a slow software renderer, and the second one misses its connect deadline.
const saveFromOtherTab = (page, prefs) => page.evaluate(p => {
  const ui = JSON.parse(localStorage.getItem('agent-office:ui')) || {}; localStorage.setItem('agent-office:ui', JSON.stringify({ ...ui, ...p }));
}, prefs);

test('a city picked in one tab stays picked when an older tab changes another setting', async ({ page, office }) => {
  await open(page, office);                                           // the older tab, on Generic city
  await saveFromOtherTab(page, { city: 'gangnam' });                  // Seoul, picked in another tab
  await page.getByRole('tab', { name: 'Customize' }).click();
  await page.getByLabel('Name tags').uncheck();                 // this used to save the older tab's city too
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('agent-office:ui')))).toMatchObject({ city: 'gangnam', labels: false });
  await page.reload();
  await expect.poll(() => page.evaluate(() => cityKey), { timeout: 20_000 }).toBe('gangnam');
  await expect(page.locator('#city-picker')).not.toBeVisible();
  await page.getByRole('tab', { name: 'Customize' }).click();
  await expect(page.getByLabel('Name tags')).not.toBeChecked();  // and its own change is kept
});

test('picking the city a tab started with again saves it over another tab’s pick', async ({ page, office }) => {
  await open(page, office);                                           // on Generic city
  await saveFromOtherTab(page, { city: 'gangnam' });
  await page.getByRole('tab', { name: 'Customize' }).click();
  await page.locator('#cities').getByRole('button', { name: 'Generic city' }).click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('agent-office:ui')).city)).toBe('generic');
  await page.reload();
  expect(await page.evaluate(() => cityKey)).toBe('generic');
});

test('subagents show up as small yellow workers in either crew, and their parent keeps its own look', async ({ page, office }) => {
  await office.hook({ hook_event_name: 'SessionStart', session_id: 'c3', cwd });
  await open(page, office);
  await office.hook({ hook_event_name: 'PreToolUse', session_id: 'c3', agent_id: 'w1', agent_type: 'general-purpose', cwd, tool_name: 'Read', tool_input: { file_path: `${cwd}/a.js` } });
  await expect.poll(() => page.evaluate(() => agents.some(x => x.kind === 'sub'))).toBe(true);
  for (const crew of ['robots', 'pets']) {
    await page.evaluate(c => setCrew(c), crew);
    const look = await page.evaluate(() => {
      const sub = agents.find(x => x.kind === 'sub'), main = sub.parent, has = (g, test) => { let found = false; g.traverse(o => { found ||= test(o); }); return found; };
      const hex = c => new THREE.Color(c).getHexString();
      return {
        sub: { worker: sub.worker, hat: !!sub.hat, pet: !!sub.animalEyes, lens: has(sub.head, o => !!o.geometry && o.geometry.type === 'CircleGeometry' && o.material.map === sub.faceTex),
          parentColor: has(sub.hat, o => !!o.material && o.material.color && o.material.color.getHexString() === hex(main.color)) },
        main: { worker: main.worker, hat: main.hat, pet: !!main.animalEyes },
        smaller: sub.scale * sub.rig.scale.y < main.scale * main.rig.scale.y,
      };
    });
    expect(look.sub, crew).toEqual({ worker: true, hat: true, pet: false, lens: true, parentColor: true });   // the hat's badge is the parent's color
    expect(look.main, crew).toEqual({ worker: false, hat: null, pet: crew === 'pets' });
    expect(look.smaller, crew).toBe(true);
  }
  // There is no Helpers crew to pick: only Pets and Robots.
  await page.getByRole('tab', { name: 'Customize' }).click();
  await expect(page.locator('#crew-setting button')).toHaveText(['Pets', 'Robots']);
});

test('a saved Helpers crew from an earlier build opens as Robots', async ({ page, office }) => {
  await page.addInitScript(() => localStorage.setItem('agent-office:ui', JSON.stringify({ guideDone: true, city: 'generic', crew: 'helpers' })));
  await open(page, office);
  await page.getByRole('tab', { name: 'Customize' }).click();
  await expect(page.locator('#crew-setting [data-crew="robots"]')).toHaveAttribute('aria-pressed', 'true');
});
