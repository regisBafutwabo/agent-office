/* ---------- fix bench: the pull requests a bot such as Cursor's cloud agents opened on one GitHub repository, or the ones waiting for your review ---------- */
// The office server reads them with GitHub CLI and shares one reading a minute (bridge/fixes.js). The page asks while
// it is on screen. The board outside the war room shows the counts and the newest ones; a click opens the list, with links.
const FIX_POLL_MS = 60_000, FIX_ROWS = 6;
const FIX_TONE = { pass: '#52C96F', fail: '#FF7B72', running: '#F2A22C', none: '#7D8F98' };
const FIX_CHECKS = { pass: 'Checks passed', fail: 'A check failed', running: 'Checks are running', none: 'No checks' };
// Why the office server has no list, in words for a person: what happened and what to do next.
const FIX_SAY = {
  off: 'Pick a repository in Customize to see the pull requests a bot opens there.',
  'no-gh': 'The office reads GitHub with GitHub CLI (gh). Install it on this computer and sign in with gh auth login.',
  'signed-out': 'GitHub CLI (gh) is not signed in. Run gh auth login in a terminal. The board tries again within a minute.',
  'no-repo': 'GitHub can’t find this repository, or your account can’t see it. Check its name in Customize.',
  timeout: 'GitHub took too long to answer. The board tries again within a minute.',
  failed: 'The office couldn’t read the pull requests from GitHub. The board tries again within a minute.',
};
const fixesEl = $('#fixes'), fixForm = $('#fix-setting');
// fixAsk counts requests: only the answer to the newest one counts, so a reading from before a save can't come back.
let fixState = null, fixAsk = 0, fixReadAt = 0, fixSig = '';
// The demo's bench: made-up pull requests, with times that stay recent.
const fixDemo = () => {
  const at = ago => new Date(Date.now() - ago * 60_000).toISOString();
  const open = [['fix: keep the cart total when a coupon expires mid-checkout', 'pass', 12], ['fix: stop the search box from losing focus on every keystroke', 'fail', 40],
    ['fix: retry the image upload once when the signed URL has expired', 'running', 95], ['fix: show the right currency symbol for Swiss francs', 'none', 300]]
    .map(([title, checks, m], i) => ({ number: 412 - i, title, url: '', branch: 'cursor/demo', draft: checks === 'none', checks, updatedAt: at(m) }));
  const merged = [['fix: keep the filter chips when you go back to the list', 900], ['fix: round the discount before tax, not after', 3000], ['fix: close the menu when you tap outside it', 7000]]
    .map(([title, m], i) => ({ number: 404 - i, title, url: '', mergedAt: at(m) }));
  return { ok: true, demo: true, repo: 'acme/shop', filter: { kind: 'author', author: 'app/cursor' }, stale: false, at: Date.now(), openCount: open.length, open, mergedCount: merged.length, merged };
};
const fixesShown = () => MODE === 'live' ? fixState : fixDemo();
// Which pull requests, in a few words. A review view has no merged list: a merged pull request waits for no one.
const fixReview = f => f.filter.kind === 'review';
const fixWhat = f => fixReview(f) ? 'waiting for your review' : `pull requests by ${f.filter.author}`;
const fixWhen = iso => { const m = Math.max(0, (Date.now() - Date.parse(iso)) / 60_000 | 0); return m < 60 ? `${m} min ago` : m < 1440 ? `${m / 60 | 0} h ago` : `${m / 1440 | 0} d ago`; };

async function loadFixes() {
  if (MODE !== 'live') return;
  const ask = ++fixAsk; let got = null;
  try { const r = await officeAuth.fetch('/api/fixes'); if (r.ok) got = await r.json(); } catch (_) {}
  if (ask !== fixAsk || !got) return;
  fixState = got; fixReadAt = Date.now(); fillFixForm(); if (fixesEl.open) renderFixes();
}
setInterval(() => { if (!document.hidden) loadFixes(); }, FIX_POLL_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - fixReadAt > FIX_POLL_MS) loadFixes(); });
loadFixes();

/* the board: drawn from drawScreens (changes.js), only when what it shows has changed */
function fixWrap(x, s, max) {
  const lines = []; let line = '';
  for (const w of s.split(' ')) { const t = line ? line + ' ' + w : w; if (line && x.measureText(t).width > max) { lines.push(line); line = w; } else line = t; }
  return line ? [...lines, line] : lines;
}
function drawFixBoard(force) {
  const f = fixesShown(), sig = JSON.stringify(!f ? null : !f.ok ? [f.repo, f.reason]
    : [f.repo, f.filter, f.openCount, f.mergedCount, f.stale, hm(f.at), f.open.slice(0, FIX_ROWS).map(p => [p.number, p.title, p.checks, p.draft])]);
  if (!force && sig === fixSig) return; fixSig = sig;
  const x = fixBoard.x, W = 1024, H = 576, HEAD = 76;
  x.textAlign = 'left'; x.fillStyle = '#0A1115'; x.fillRect(0, 0, W, H); x.fillStyle = '#131E24'; x.fillRect(0, 0, W, HEAD);
  x.fillStyle = '#DDE7EB'; x.font = `600 30px ${SANS}`; x.fillText('F I X   B E N C H', 32, 50);
  if (f && f.repo) { x.textAlign = 'right'; x.fillStyle = '#7D8F98'; x.font = `500 26px ${MONO}`; x.fillText(fitText(x, f.repo, 560), W - 32, 50); x.textAlign = 'left'; }
  if (!f || !f.ok) {
    x.textAlign = 'center'; x.fillStyle = '#DDE7EB'; x.font = `500 36px ${SANS}`;
    const lines = fixWrap(x, f ? FIX_SAY[f.reason] || FIX_SAY.failed : 'Reading GitHub…', W - 160), top = HEAD + (H - HEAD) / 2 - (lines.length - 1) * 24;
    lines.forEach((l, i) => x.fillText(l, W / 2, top + i * 48 + 12));
    x.textAlign = 'left'; fixBoard.t.needsUpdate = true; return;
  }
  // The counts on the left, the newest open pull requests on the right.
  x.fillStyle = '#F2F5F6'; x.font = '700 96px "Bricolage Grotesque", sans-serif'; x.fillText(String(f.openCount), 32, HEAD + 120);
  x.fillStyle = '#7D8F98'; x.font = `500 26px ${SANS}`;
  if (fixReview(f)) { x.fillText('waiting for', 36, HEAD + 156); x.fillText('your review', 36, HEAD + 188); }
  else {
    x.fillText('open', 36, HEAD + 156);
    x.fillStyle = '#A194FF'; x.font = '700 64px "Bricolage Grotesque", sans-serif'; x.fillText(String(f.mergedCount), 32, HEAD + 272);
    x.fillStyle = '#7D8F98'; x.font = `500 26px ${SANS}`; x.fillText('merged this week', 36, HEAD + 306);
  }
  x.fillStyle = '#1D2A31'; x.fillRect(272, HEAD + 28, 2, H - HEAD - 100);
  const rows = f.open.slice(0, FIX_ROWS);
  if (!rows.length) { x.fillStyle = '#7D8F98'; x.font = `500 30px ${SANS}`; x.fillText(fitText(x, fixReview(f) ? 'Nothing waits for your review' : `No open pull requests from ${f.filter.author}`, 680), 304, HEAD + 70); }
  rows.forEach((p, i) => {
    const y = HEAD + 64 + i * 62;
    x.fillStyle = FIX_TONE[p.checks] || FIX_TONE.none; x.beginPath(); x.arc(316, y - 10, 11, 0, 7); x.fill();
    x.fillStyle = '#7D8F98'; x.font = `500 26px ${MONO}`; const num = `#${p.number}`; x.fillText(num, 340, y);
    const tx = 340 + x.measureText(num).width + 16; x.fillStyle = p.draft ? '#9AA9B0' : '#F2F5F6'; x.font = `500 28px ${SANS}`;
    x.fillText(fitText(x, (p.draft ? 'Draft · ' : '') + p.title.replace(/^fix(\([^)]*\))?:\s*/i, ''), W - 32 - tx), tx, y);
  });
  const more = f.openCount - rows.length;
  x.font = `500 24px ${SANS}`; x.fillStyle = f.stale ? '#F2A22C' : '#7D8F98';
  x.fillText(f.stale ? `Couldn’t update · showing the list from ${hm(f.at)}` : `${more > 0 ? `${more} more · ` : ''}Read at ${hm(f.at)} · Click for the list`, 32, H - 26);
  fixBoard.t.needsUpdate = true;
}

/* the card: every pull request on the board, as links to GitHub */
function fixRow(p, demo, dot, sub) {
  const href = !demo && /^https:\/\//.test(p.url) ? p.url : '';
  const inner = `<i class="fix-dot" data-checks="${dot}"></i><span class="fix-t">${esc(p.title)}</span><small>${esc(sub)}</small>`;
  return `<li>${href ? `<a href="${esc(href)}" target="_blank" rel="noopener" title="${esc(p.branch || p.title)}">${inner}</a>` : `<span class="fix-row">${inner}</span>`}</li>`;
}
function renderFixes() {
  const f = fixesShown(), note = $('#fixes-note');
  $('#fixes-sub').textContent = !f ? 'Reading GitHub…' : f.repo ? `${f.repo} · ${fixWhat(f)}` : 'No repository yet';
  note.textContent = !f ? '' : f.demo ? 'Made-up pull requests for the demo.' : !f.ok ? FIX_SAY[f.reason] || FIX_SAY.failed
    : f.stale ? `${FIX_SAY[f.reason] || FIX_SAY.failed} This list is from ${hm(f.at)}.` : '';
  note.hidden = !note.textContent; note.classList.toggle('bad', !!f && !f.demo && (!f.ok || f.stale) && f.reason !== 'off');
  $('#fixes-setup').hidden = !LOCAL_PAGE || MODE !== 'live' || !!(f && f.env);
  $('#fixes-setup').textContent = f && f.repo ? 'Change repository' : 'Choose a repository';
  if (!f || !f.ok) { $('#fixes-body').innerHTML = ''; return; }
  const open = f.open.map(p => fixRow(p, f.demo, p.checks, `#${p.number} · ${FIX_CHECKS[p.checks]}${p.draft ? ' · Draft' : ''} · updated ${fixWhen(p.updatedAt)}`));
  const shown = (n, all) => n < all ? ` · newest ${n} of ${all}` : '';
  const list = (head, all, items, none) => `<h3>${head} · ${all}${shown(items.length, all)}</h3>${items.length ? `<ul class="fix-list">${items.join('')}</ul>` : `<p>${esc(none)}</p>`}`;
  $('#fixes-body').innerHTML = fixReview(f) ? list('Waiting for your review', f.openCount, open, 'Nothing waits for your review.')
    : list('Open', f.openCount, open, `No open pull requests from ${f.filter.author}.`)
      + list('Merged in the last 7 days', f.mergedCount, f.merged.map(p => fixRow(p, f.demo, 'merged', `#${p.number} · merged ${fixWhen(p.mergedAt)}`)), 'None this week.');
}
function openFixes() { renderFixes(); if (!fixesEl.open) { fixesEl.showModal(); $('#fixes-done').focus(); } if (Date.now() - fixReadAt > 5000) loadFixes(); }
$('#fixes-close').onclick = $('#fixes-done').onclick = () => fixesEl.close();
$('#fixes-setup').onclick = () => {
  fixesEl.close();
  const tab = $('#panel .tabs [data-tab="custom"]'); if (tab.getAttribute('aria-selected') !== 'true') tab.click();
  $('#fix-repo').scrollIntoView({ block: 'center' }); $('#fix-repo').focus();
};

/* Customize: which repository and which pull requests, on this computer only (a device through the tunnel can't move it) */
$('#fix-title').hidden = fixForm.hidden = !LOCAL_PAGE;
const fixKind = () => fixForm.elements['fix-kind'].value;
const fixFilter = (author = $('#fix-author').value) => fixKind() === 'review' ? { kind: 'review' } : { kind: 'author', author };
const showFixKind = () => { $('#fix-author-field').hidden = fixKind() === 'review'; };
// Picking saves at once, as soon as there is a repository to save.
const saveFixPick = (repo, author) => { if (repo.trim()) saveFixes({ repo, filter: fixFilter(author) }); };
fixForm.elements['fix-kind'].forEach(r => r.onchange = () => { showFixKind(); saveFixPick($('#fix-repo').value); });
function fillFixForm(force) {
  const f = fixState; if (!f || (!force && fixForm.contains(document.activeElement))) return;
  $('#fix-repo').value = f.repo || ''; fixForm.elements['fix-kind'].value = f.repo ? f.filter.kind : 'author';
  $('#fix-author').value = f.repo && !fixReview(f) && f.filter.author !== 'app/cursor' ? f.filter.author : '';
  $('#fix-repo').disabled = $('#fix-author').disabled = $('#fix-show').disabled = $('#fix-save').disabled = !!f.env;
  $('#fix-off').hidden = !f.repo || !!f.env; showFixKind();
  const n = $('#fix-note'); n.hidden = !f.env; n.textContent = f.env ? 'AGENT_OFFICE_FIX_REPO sets this repository when the office server starts. Change it there.' : '';
}
async function saveFixes(body) {
  let r = null; try { r = await officeAuth.fetch('/api/fixes/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); } catch (_) {}
  const err = $('#fix-error'); err.hidden = !!(r && r.ok);
  if (r && r.ok) {
    const saved = await r.json();
    toast(saved.repo ? `The Fix Bench now shows ${saved.repo}.` : 'The Fix Bench is off.');
    fixState = null; fixReadAt = 0; await loadFixes(); fillFixForm(true); return;
  }
  err.textContent = r && r.status === 400 ? 'Type the repository as owner/name, such as acme/shop. The author is a GitHub user, or app/ and the name of a GitHub app, such as app/cursor.'
    : r && r.status === 409 ? 'AGENT_OFFICE_FIX_REPO sets this repository when the office server starts. Change it there.'
    : 'Couldn’t save. Check that the office server is running, then try again.';
}
fixForm.onsubmit = e => { e.preventDefault(); saveFixes({ repo: $('#fix-repo').value, filter: fixFilter() }); };
$('#fix-off').onclick = () => saveFixes({ repo: '' });

/* The lists under the Repository and Author fields, so no one has to type a name. The office server reads them only
   when a field opens its list, so GitHub is asked for your repositories only while you choose one. */
const FIX_PICK_WHY = {
  'no-gh': 'GitHub CLI (gh) isn’t on this computer, so GitHub’s list is missing.',
  'signed-out': 'GitHub CLI (gh) is not signed in, so GitHub’s list is missing. Run gh auth login in a terminal.',
  'no-repo': 'GitHub can’t find this repository, or your account can’t see it.',
  timeout: 'GitHub took too long to answer.',
  failed: 'GitHub didn’t answer.',
};
const fixPickNote = text => text ? `<p class="note" role="status">${esc(text)}</p>` : '';
const fixOpt = (value, sub, current) => `<li><button type="button" class="fix-opt" tabindex="-1" data-pick="${esc(value)}"${current ? ' aria-current="true"' : ''}><span>${esc(value)}</span>${sub ? `<small>${esc(sub)}</small>` : ''}</button></li>`;
const fixGroup = (title, opts) => opts.length ? `<p class="fix-pick-h">${esc(title)}</p><ul aria-label="${esc(title)}">${opts.join('')}</ul>` : '';

// A field with a list under it: opening the field reads the list, typing filters it, a click or Enter on an entry
// picks it, and Escape or leaving the field closes it. A name that isn't listed can still be typed and saved.
function fixPicker(input, box, { url, entries, pick }) {
  const wrap = input.closest('.fix-field'); let got = null, ask = 0, query = '';   // query: what was typed since it opened
  const opts = () => [...box.querySelectorAll('[data-pick]')];
  const render = () => {
    box.innerHTML = entries(got, query.trim().toLowerCase());
    const first = opts()[0]; if (first) first.tabIndex = 0;                    // one Tab stop into the list, then arrows
  };
  const close = () => { box.hidden = true; };
  async function load() {
    const n = ++ask, at = url(); got = null; render();
    if (!at) { got = { none: true }; render(); return; }
    let r = null; try { r = await officeAuth.fetch(at); } catch (_) {}
    let body = null; try { body = r && r.ok ? await r.json() : null; } catch (_) {}
    if (n === ask) { got = body || { error: r ? r.status : 0 }; render(); }
  }
  input.addEventListener('focus', () => { if (box.hidden) { query = ''; box.hidden = false; load(); } });
  input.addEventListener('input', () => { query = input.value; box.hidden = false; render(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' && opts().length) { opts()[0].focus(); e.preventDefault(); }
    else if (e.key === 'Escape' && !box.hidden) { close(); e.stopPropagation(); }
  });
  box.addEventListener('keydown', e => {
    e.stopPropagation();                                                       // the office's own keys (ui.js) skip fields, not their lists
    const all = opts(), i = all.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { const to = all[i + (e.key === 'ArrowDown' ? 1 : -1)]; (to || (e.key === 'ArrowUp' ? input : all[i])).focus(); e.preventDefault(); }
    else if (e.key === 'Escape') { input.focus(); close(); }
  });
  box.addEventListener('mousedown', e => e.preventDefault());                   // the field keeps the focus, so the list stays open for the click
  box.addEventListener('click', e => {
    const b = e.target.closest('[data-pick]'); if (!b) return;
    input.value = b.dataset.pick; input.focus(); close(); pick(b.dataset.pick);   // focus first: a closed list reopens on focus
  });
  wrap.addEventListener('focusout', e => { if (!wrap.contains(e.relatedTarget)) close(); });
}

fixPicker($('#fix-repo'), $('#fix-repos'), {
  url: () => '/api/fixes/repos',
  entries(got, q) {
    if (!got) return fixPickNote('Looking for your repositories…');
    if (got.error !== undefined) return fixPickNote('Couldn’t read the list. Type the repository as owner/name.');
    const hits = got.repos.filter(r => r.repo.toLowerCase().includes(q)), current = fixState && fixState.repo;
    const group = (from, title) => fixGroup(title, hits.filter(r => r.from === from).map(r => fixOpt(r.repo, '', r.repo === current)));
    const say = got.reason ? `${FIX_PICK_WHY[got.reason] || FIX_PICK_WHY.failed} You can still type a repository as owner/name.`
      : !got.repos.length ? 'No repositories found. Type one as owner/name.' : !hits.length ? 'No repository in the list matches. Type it as owner/name, then click Save.' : '';
    return fixPickNote(say) + group('office', 'In this office') + group('github', 'On GitHub');
  },
  pick: repo => saveFixPick(repo),
});
fixPicker($('#fix-author'), $('#fix-authors'), {
  url: () => { const repo = $('#fix-repo').value.trim(); return repo && `/api/fixes/authors?repo=${encodeURIComponent(repo)}`; },
  entries(got, q) {
    if (!got) return fixPickNote('Looking for who opens pull requests here…');
    if (got.none) return fixPickNote('Choose a repository first.');
    if (got.error !== undefined) return fixPickNote(got.error === 400 ? 'Type the repository as owner/name first.' : 'Couldn’t read the list. Type an author, such as app/cursor.');
    const hits = got.authors.filter(a => a.author.toLowerCase().includes(q));
    // The saved author is marked; before one is saved, Cursor's cloud agents, the default.
    const current = fixState && fixState.repo === got.repo && !fixReview(fixState) ? fixState.filter.author : 'app/cursor';
    const say = got.reason ? `${FIX_PICK_WHY[got.reason] || FIX_PICK_WHY.failed} You can still type an author, such as app/cursor.`
      : !got.authors.length ? 'No pull requests here yet. Type an author, such as app/cursor.' : !hits.length ? 'No author in the list matches. Type it, then click Save.' : '';
    return fixPickNote(say) + fixGroup('Who opens pull requests here', hits.map(a =>
      fixOpt(a.author, `${a.bot ? 'Bot · ' : ''}${a.count} pull request${a.count === 1 ? '' : 's'}`, a.author === current)));
  },
  pick: author => saveFixPick($('#fix-repo').value, author),
});
