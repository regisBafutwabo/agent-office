/* ---------- changes: what a checkout holds that you haven't reviewed, and the last edit each agent reported ---------- */
// The file list is git's, per checkout, so agents sharing one folder share one list. Which agent touched a file comes from its hooks.
const CHG_POLL_MS = 20000;                      // how stale the open card's file list may get with no news from the agent
const EDIT_FRESH_MS = 60000;                    // an edit reported this recently gets a ring in the review list
const chg = new Map();                          // session → { data, at, busy }
const mainOf = a => a.parent || a;
const hm = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const fileName = p => p.slice(p.lastIndexOf('/') + 1);
let codeOn = true;                              // the office server's "Show code" setting; off means no changed lines anywhere
const reviewedOf = root => { try { return JSON.parse(localStorage.getItem('agent-office:reviewed:' + root)) || { sigs: {} }; } catch (_) { return { sigs: {} }; } };
const unreviewed = c => { const seen = reviewedOf(c.root).sigs; return c.files.filter(f => seen[f.path] !== f.sig); };
// Hooks name files relative to the session's folder; git names them relative to the checkout.
const inCheckout = (c, file) => file.startsWith('/') ? (file.startsWith(c.root + '/') ? file.slice(c.root.length + 1) : file) : (c.prefix || '') + file;
// The agent whose session holds an agent's edits: itself, its main agent, or the agent another tool handed the task to,
// which works in a session (and maybe a folder) of its own.
function holderOf(a) {
  if (a.holder || a.kind !== 'sub' || a.delegatedSession) return a.holder || a;
  const boss = a.parent.subs && a.parent.subs.get(String(a.agentId).split('/')[0]);   // "session:<id>/<agent>": a handed-over agent's own subagent
  return boss && boss.delegatedSession ? boss : a.parent;
}
const sessionOf = h => h.delegatedSession || h.sessionId;
// An agent's id within that session, as the hooks give it; '' is the session's own agent.
const idIn = (h, a) => a === h ? '' : a.agentId == null ? String(a.id) : h.delegatedSession ? a.agentId.slice(h.agentId.length + 1) : a.agentId;
// The agent with that id. One that has left the office is only a name and a color.
function workerIn(h, id, label) {
  if (!id) return h;
  const team = h.delegatedSession ? h.parent.subs : h.subs, a = team && team.get(h.delegatedSession ? `${h.agentId}/${id}` : id);
  return a || { kind: 'sub', agentId: h.delegatedSession ? `${h.agentId}/${id}` : id, holder: h, name: label || 'Subagent', color: mix(h.color, '#ffffff', .35), gone: true };
}
// Who edited what in one session: agent and file → { id, file, at, who }. An agent keeps every file it touched, also
// when a teammate edits the same one later.
function touch(h, id, who, file, at) {
  const all = h.touched || (h.touched = new Map()), k = `${id}\n${file}`, was = all.get(k);
  all.set(k, { id, file, who, at: Math.max(at, was ? was.at : 0) });
}
function restoreTouched(h, list) { h.touched = new Map(); for (const t of list || []) touch(h, t.agentId || '', workerIn(h, t.agentId, t.agent), t.file, t.at); }
const touchesOf = h => [...(h.touched || new Map()).values()];
// Every reported edit to the files of one checkout, by all the agents that work in it: path → touches, newest first.
function creditsIn(c, holders) {
  const by = new Map();
  for (const h of holders) {
    const own = changesOf(h); if (!own || !own.ok || own.root !== c.root) continue;
    for (const t of touchesOf(h)) { const p = inCheckout(own, t.file); by.set(p, [...(by.get(p) || []), { ...t, h }].sort((a, b) => b.at - a.at)); }
  }
  return by;
}
// What one agent touched, newest first. A subagent that has left has no row on the board any more, so its files show
// under the agent it worked for. `open` is the file's entry in the checkout's changes, or null once it holds none.
function agentFiles(h, id, c, credits) {
  const mine = t => t.id === id || (!id && workerIn(h, t.id).gone), files = new Map();
  for (const t of touchesOf(h).filter(mine).sort((a, b) => b.at - a.at)) {
    const path = c && c.ok ? inCheckout(c, t.file) : t.file; if (files.has(path)) continue;
    const others = new Map(); for (const o of credits.get(path) || []) if (!(o.h === h && mine(o))) others.set(o.who.name, o.who);
    files.set(path, { path, at: t.at, by: t.id === id ? null : t.who.name, others: [...others.values()], open: c && c.ok ? c.files.find(f => f.path === path) || null : null });
  }
  return [...files.values()];
}
// Changed files no agent reported: edited by a shell command, by you, or before the office was open.
const uncredited = (c, credits) => c && c.ok ? c.files.filter(f => !credits.has(f.path)) : [];
const holders = () => agents.filter(a => !a.gone && (a.kind === 'main' || a.delegatedSession));
function noteWork(who, e) {
  const m = holderOf(who), id = idIn(m, who), at = e.at || Date.now();
  m.chgStale = true;
  const work = m.work || (m.work = new Map()), own = work.get(id) || {}; work.set(id, own);   // each agent's last command and last edit
  if (e.tool === 'Bash') m.lastRun = own.run = { cmd: e.summary, failed: !!e.failed, at };
  if (!EDIT_TOOLS.has(e.tool) || e.failed || !e.summary) return;
  for (const file of e.files || [e.summary]) touch(m, id, who, file, at);
  m.lastEdit = own.edit = { file: e.summary, at, who, edit: e.edit || null };
  if (selected && holderOf(selected) === m) detailDirty = true;
  changesSoon(m);
}
const DEMO_EDITS = [
  { del: ['  return items;'], add: ['  if (!items.length) return [];', '  return items.sort(byDueDate);'] },
  { del: ['const TIMEOUT = 3000;'], add: ['const TIMEOUT = Number(process.env.TIMEOUT_MS) || 3000;'] },
  { del: [], add: ['export function isOverdue(task, now = Date.now()) {', '  return !task.done && task.due < now;', '}'] },
  { del: ['    throw new Error("failed");'], add: ['    throw new HttpError(404, `No such list: ${id}`);'] },
];
function demoChanges(m) {
  const files = [...new Map(touchesOf(m).sort((a, b) => a.at - b.at).map(t => [t.file, t]))].map(([file, t]) => { const h = hashStr(file); return { path: file, status: h % 5 ? 'modified' : 'added', add: 3 + h % 40, del: h % 5 ? h % 9 : 0, sig: String(t.at) }; });
  return { ok: true, root: 'demo:' + m.project.key, branch: 'feat/' + m.project.key, base: 'main', prefix: '', files, shared: [], at: Date.now() };
}
const changesOf = m => !m.live ? demoChanges(m) : (chg.get(sessionOf(m)) || {}).data || null;
async function loadChanges(m, force) {
  if (!m.live || !sessionOf(m) || !(m.cwd || m.delegatedSession)) return;
  const st = chg.get(sessionOf(m)) || {}; chg.set(sessionOf(m), st);
  if (st.busy || (!force && Date.now() - (st.at || 0) < CHG_POLL_MS)) return;
  st.busy = true; if (reviewing === m) renderReview();
  try { st.data = await (await officeAuth.fetch('/api/changes?session=' + encodeURIComponent(sessionOf(m)))).json(); } catch (_) { st.data = { ok: false, error: 'The office server did not answer' }; }
  st.busy = false; st.at = Date.now(); m.chgStale = false;
  if (selected && holderOf(selected) === m) detailDirty = true;
  if (reviewing === m) renderReview();
}
let chgTimer = 0;
function changesSoon(m) {                        // an edit or a command just finished: read the checkout again, once things settle
  if (reviewing === m && !m.live) renderReview();
  if (!m.live || !(reviewing === m || (selected && holderOf(selected) === m))) return;
  clearTimeout(chgTimer); chgTimer = setTimeout(() => loadChanges(m, true), 1200);
}
const boardHolders = () => holders().filter(a => a.floor === curFloor);
setInterval(() => {                              // the open card or review, and any agent on this floor's board that has worked since its last reading
  if (document.hidden) return;
  const m = reviewing || (selected && holderOf(selected)); if (m) loadChanges(m);
  for (const b of boardHolders()) if (b !== m && b.chgStale !== false) loadChanges(b);
}, 5000);
let boardReadAt = 0;
function refreshBoard(all) {                     // you may have committed, stashed or edited by hand while no agent was reporting
  if (Date.now() - boardReadAt < 2000) return; boardReadAt = Date.now();
  const ms = new Set(boardHolders()); if (all) { if (selected) ms.add(holderOf(selected)); if (reviewing) ms.add(reviewing); }
  for (const m of ms) loadChanges(m, true);
}
addEventListener('focus', () => refreshBoard(true));
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshBoard(true); });
const codeLines = (del, add) => del.map(l => `<span class="ln del">${esc(l) || ' '}</span>`).join('') + add.map(l => `<span class="ln add">${esc(l) || ' '}</span>`).join('');
function renderGlance(a) {
  const m = holderOf(a), el = $('#d-chg'), c = changesOf(m), le = m.lastEdit, has = c && c.ok && c.files.length > 0;
  if (m.live && !c) loadChanges(m);
  el.hidden = !le && !has; if (el.hidden) return;
  el.style.setProperty('--c', le ? le.who.color : m.color);
  const todo = has ? unreviewed(c) : [], seenAt = has && reviewedOf(c.root).at;
  $('#chg-n').textContent = has ? todo.length : '';
  $('#chg-what').textContent = has ? (todo.length ? `file${todo.length === 1 ? '' : 's'} to review` : 'files to review: all caught up') : !c ? 'Reading the checkout…' : c.ok ? 'Nothing changed in this checkout' : c.error;
  $('#chg-since').textContent = !has ? '' : (seenAt ? `Since your review at ${hm(seenAt)}` : c.base ? `Since ${c.base}` : 'Not committed yet') + ` · ${c.files.length} changed in all`;
  $('#chg-open').hidden = !has;
  $('#chg-edit').hidden = !le;
  if (le) {
    const ed = codeOn && le.edit, by = le.who !== a ? ` · ${le.who.name}` : '';
    $('#chg-edit-head').innerHTML = `Latest reported edit · ${hm(le.at)}${esc(by)} · <b title="${esc(le.file)}">${esc(fileName(le.file))}</b>`;
    const code = $('#chg-edit-code'); code.hidden = !ed || !(ed.del.length + ed.add.length);
    code.innerHTML = code.hidden ? '' : codeLines(ed.del, ed.add) + (ed.more ? `<span class="ln hunk">${ed.more} more line${ed.more === 1 ? '' : 's'}</span>` : '');
  }
  const warn = $('#chg-warn'), n = has ? c.shared.length : 0; warn.hidden = !n;
  if (n) warn.textContent = `⚠ ${n} other agent${n === 1 ? ' shares' : 's share'} this checkout, so the list may include their work.`;
}
// The review window: the checkout's files on the left, one file's changes on the right. Nothing in the right pane moves while you read.
const review = $('#review');
let reviewing = null, rvDiff = null;             // rvDiff: { path, sig, text, truncated, error }
let rvWho = null, rvOnly = null;                 // the agent you came for, and the same agent while the list holds only its files
function openReview(a, only, path) {
  reviewing = holderOf(a); rvDiff = null; rvWho = only ? a : null; rvOnly = rvWho;
  renderReview(); if (!review.open) review.showModal(); loadChanges(reviewing, true);
  if (path) showDiff(path);
}
review.addEventListener('close', () => { reviewing = rvDiff = rvOnly = rvWho = null; });
$('#rv-only').onclick = () => { rvOnly = rvOnly ? null : rvWho; renderReview(); };
// The files the list shows: the whole checkout's, or only those the agent you came for touched.
function reviewFiles(c, credits) {
  if (!rvOnly) return c.files;
  return agentFiles(reviewing, idIn(reviewing, rvOnly), c, credits).map(f => f.open).filter(Boolean);
}
$('#rv-close').onclick = () => review.close();
$('#chg-open').onclick = () => selected && openReview(selected);
function renderReview() {
  const m = reviewing; if (!m) return;
  const c = changesOf(m), ok = c && c.ok;
  $('#rv-title').textContent = rvOnly ? rvOnly.name : `Changes in ${m.project.key}`;
  const only = $('#rv-only'); only.hidden = !rvWho; if (rvWho) only.textContent = rvOnly ? 'Show all changes in this folder' : 'Show only this agent’s files';
  $('#rv-sub').textContent = !c ? 'Reading the checkout…' : !ok ? c.error : `${rvOnly ? 'Files this agent touched · ' : ''}${c.branch || 'detached'} · ${c.base ? `since ${c.base}` : 'not committed yet'} · read at ${hm(c.at)}`;
  const warn = $('#rv-warn'), n = ok ? c.shared.length : 0; warn.hidden = !n;
  if (n) warn.textContent = `⚠ ${n} other agent${n === 1 ? ' shares' : 's share'} this checkout. Git can't tell whose change is whose; the names show which agents reported an edit to a file.`;
  const seen = ok ? reviewedOf(c.root).sigs : {}, now = Date.now(), credits = ok ? creditsIn(c, holders()) : new Map(), files = ok ? reviewFiles(c, credits) : [];
  $('#rv-files').innerHTML = !ok ? '' : files.map(f => { const ts = credits.get(f.path) || [], t = ts[0], also = [...new Set(ts.map(x => x.who.name))].filter(n => n !== t.who.name), fresh = t && now - t.at < EDIT_FRESH_MS;
    const note = f.status === 'modified' ? '' : f.status[0].toUpperCase() + f.status.slice(1);
    const who = t ? `<i class="dot${fresh ? ' now' : ''}" style="--c:${t.who.color}"></i>${esc(t.who.name)} · ${fresh ? 'edit just reported' : `edit reported ${hm(t.at)}`}${also.length ? ` · also ${esc(also.join(', '))}` : ''}` : '';
    return `<li><button class="${seen[f.path] === f.sig ? 'seen' : ''}${rvDiff && rvDiff.path === f.path ? ' sel' : ''}" data-path="${esc(f.path)}"><span class="path" title="${esc(f.path)}">&lrm;${esc(f.path)}</span>`
      + `<span class="num">${f.add == null ? 'binary' : `<b>+${f.add}</b> <i>−${f.del}</i>`}</span>${note || who ? `<small>${[note, who].filter(Boolean).join(' · ')}</small>` : ''}</button></li>`; }).join('')
    || `<li><p style="margin:10px;color:var(--muted)">${rvOnly ? 'None of the files it touched has changes now.' : 'Nothing has changed in this checkout.'}</p></li>`;
  const pane = $('#rv-diff'), cur = rvDiff && ok && c.files.find(f => f.path === rvDiff.path);
  if (!rvDiff) pane.innerHTML = `<p>${codeOn ? 'Select a file to see its changes. They stay still while you read.' : 'Code is hidden. Turn on “Show code” in Customize to read changes here.'}</p>`;
  else if (rvDiff.loading) pane.innerHTML = '<p>Reading…</p>';
  else if (rvDiff.error) pane.innerHTML = `<p>${esc(rvDiff.error)}</p>`;
  else pane.innerHTML = (cur && cur.sig !== rvDiff.sig ? '<div class="stale">This file changed since you opened it.<button class="btn sm" id="rv-reload">Show the new version</button></div>' : '')
    + `<div class="code">${rvDiff.text.split('\n').filter(l => !/^(diff --git |index |--- |\+\+\+ |new file mode|deleted file mode)/.test(l)).map(l => `<span class="ln ${l.startsWith('@@') ? 'hunk' : l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : ''}">${esc(/^[+ -]/.test(l) ? l.slice(1) : l) || ' '}</span>`).join('')}</div>`
    + (rvDiff.truncated ? '<p>This diff is long. The rest is in your editor.</p>' : '');
  const run = m.lastRun, runEl = $('#rv-run');
  runEl.innerHTML = run ? `<span class="${run.failed ? 'bad' : 'ok'}">${run.failed ? '✗ Last command failed' : '✓ Last command passed'}</span> · ${hm(run.at)} · one command, not a verdict on the checkout<b title="${esc(run.cmd)}">${esc(run.cmd)}</b>` : '';
  const chat = $('#rv-chat'); chat.hidden = !(m.live && hostName(m)); if (!chat.hidden) chat.textContent = openLabel(m);
  $('#rv-mark').disabled = !files.some(f => seen[f.path] !== f.sig);
  const rf = $('#rv-refresh'); rf.hidden = !m.live; rf.disabled = !!(chg.get(sessionOf(m)) || {}).busy;
}
async function showDiff(path) {
  const m = reviewing, c = m && changesOf(m), f = c && c.ok && c.files.find(x => x.path === path); if (!f || !codeOn) return;
  rvDiff = { path, sig: f.sig, loading: true }; renderReview();
  let d;
  if (!m.live) { const e = DEMO_EDITS[hashStr(path) % DEMO_EDITS.length]; d = { ok: true, text: `@@ -${10 + hashStr(path) % 80},6 +${10 + hashStr(path) % 80},7 @@\n   // demo: invented lines\n${e.del.map(l => '-' + l).join('\n')}${e.del.length ? '\n' : ''}${e.add.map(l => '+' + l).join('\n')}` }; }
  else try { d = await (await officeAuth.fetch(`/api/changes/diff?session=${encodeURIComponent(sessionOf(m))}&path=${encodeURIComponent(path)}`)).json(); } catch (_) { d = { ok: false, error: 'The office server did not answer' }; }
  if (reviewing !== m || !rvDiff || rvDiff.path !== path) return;
  rvDiff = d.ok ? { path, sig: f.sig, text: d.text, truncated: d.truncated } : { path, sig: f.sig, error: d.error };
  renderReview(); $('#rv-diff').scrollTop = 0;
}
$('#rv-files').addEventListener('click', e => { const b = e.target.closest('[data-path]'); if (b) showDiff(b.dataset.path); });
$('#rv-diff').addEventListener('click', e => { if (e.target.id === 'rv-reload' && rvDiff) showDiff(rvDiff.path); });
$('#rv-chat').onclick = () => reviewing && openHost(reviewing);
$('#rv-refresh').onclick = () => reviewing && loadChanges(reviewing, true);
$('#rv-mark').onclick = () => {                 // these versions are seen; a later edit to any of them brings it back
  const c = reviewing && changesOf(reviewing); if (!c || !c.ok) return;
  const files = reviewFiles(c, creditsIn(c, holders())), was = rvOnly ? reviewedOf(c.root).sigs : {};   // one agent's files: the rest stay as they were
  try { localStorage.setItem('agent-office:reviewed:' + c.root, JSON.stringify({ at: Date.now(), sigs: { ...was, ...Object.fromEntries(files.map(f => [f.path, f.sig])) } })); } catch (_) {}
  renderReview(); detailDirty = screensDirty = true; toast(`Marked ${files.length} file${files.length === 1 ? '' : 's'} as reviewed`);
};
function setCodeOn(v) { codeOn = v; $('#opt-code').checked = v; detailDirty = true; if (!v) { rvDiff = null; for (const a of agents) { if (a.lastEdit) a.lastEdit.edit = null; for (const w of (a.work || new Map()).values()) if (w.edit) w.edit.edit = null; } } if (reviewing) renderReview(); }
$('#opt-code').onchange = e => { uiPrefs.code = e.target.checked; saveUi(); setCodeOn(e.target.checked); if (live.ws && live.ws.readyState === 1) live.ws.send(JSON.stringify({ type: 'code', show: e.target.checked })); };

/* ---------- war room screens: the floor's agents and what each one touched, and the latest reported edit ---------- */
const EDIT_ROWS = 8;
const SCREEN = { bg: '#0A1115', bar: '#131E24', line: '#1D2A31', ink: '#F2F5F6', ink2: '#DDE7EB', muted: '#7D8F98', add: '#6FD69A', del: '#FF7B72', todo: '#F2A22C' };
const BOARD = { W: 2048, H: 768, HEAD: 84, busy: 128, idle: 68, sub: 58, file: 56, section: 70 };
const MONO = '"IBM Plex Mono", monospace', SANS = '"IBM Plex Sans", sans-serif', DISPLAY = '"Bricolage Grotesque", sans-serif';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
let boardPick = null, boardScroll = 0;           // up close: the agent whose files the large screen lists (null: all agents), and how far down it is
function pickOnBoard(a) { boardPick = a; boardScroll = 0; screensDirty = true; if (a) loadChanges(holderOf(a), true); }
// Moves the large screen's list. False when it all fits, so the wheel still zooms.
function scrollBoard(px) {
  if (viewMode !== 'screen' || zoom.on !== term || !term.over) return false;
  boardScroll = clamp(boardScroll + px, 0, term.over); screensDirty = true; return true;
}
// Who needs you first, then who is at work, then the rest, each followed by its subagents.
const boardRank = a => a.state === 'waiting' ? 0 : a.state === 'thinking' || a.state === 'working' ? 1 : 2;
function teamRows(hs, all) {
  const row = (a, h) => { const files = agentFiles(h, idIn(h, a), null, new Map());
    return { a, sub: a !== h || !!h.delegatedSession, busy: boardRank(a) < 2, name: a.name, color: a.color, state: a.state, activity: activityText(a), count: files.length, at: files.length ? files[0].at : 0 }; };
  const under = a => all.filter(x => x.parent === a && !x.gone).map(x => row(x, holderOf(x)));
  return hs.filter(h => h.kind === 'main').map((h, i) => ({ h, i, rank: Math.min(boardRank(h), ...all.filter(x => x.parent === h && !x.gone).map(boardRank)) }))
    .sort((p, q) => p.rank - q.rank || p.i - q.i).flatMap(({ h }) => [row(h, h), ...under(h)]);
}
const teamRowH = r => r.sub ? BOARD.sub : r.busy ? BOARD.busy : BOARD.idle;
// Long paths lose their start, not the file name.
function fitTail(x, s, max) { if (x.measureText(s).width <= max) return s; while (s.length > 1 && x.measureText('…' + s).width > max) s = s.slice(1); return '…' + s; }
const put = (x, s, X, Y, font, color, align = 'left') => { x.font = font; x.fillStyle = color; x.textAlign = align; x.fillText(s, X, Y); x.textAlign = 'left'; return x.measureText(s).width; };
const spotDot = (x, X, Y, R, color) => { x.fillStyle = color; x.beginPath(); x.arc(X, Y, R, 0, 7); x.fill(); };
// An agent's picture, as in the side list: its face on its color, with its tool's badge. A picture that is still loading
// shows as a dot, and the screens draw again once it is there. An agent that has left keeps its last picture.
function drawPortrait(x, a, X, Y, S, bg) {
  const url = faceShot(a, a.state === 'waiting' ? 'waiting' : 'done'), all = a.portraits || (a.portraits = new Map());   // picture URL → its image
  if (url && !all.has(url)) { const img = new Image(); all.set(url, img); img.onload = () => { screensDirty = true; }; img.src = url; }
  const img = all.get(url); if (img && img.complete && img.naturalWidth) a.portrait = img;
  if (!a.portrait) { spotDot(x, X + S / 2, Y + S / 2, S * .3, a.color); return; }
  x.save(); rrect(x, X, Y, S, S, S * .24); x.clip(); x.fillStyle = mix(a.color, bg, .6); x.fillRect(X, Y, S, S); x.drawImage(a.portrait, X, Y, S, S); x.restore();
  if (!mainOf(a).live) return;
  const B = Math.round(S * .42), bx = X + S - B * .72, by = Y + S - B * .72, icon = agentIcon(a);
  x.fillStyle = bg; rrect(x, bx - 3, by - 3, B + 6, B + 6, B * .3); x.fill();
  if (icon) { x.save(); rrect(x, bx, by, B, B, B * .26); x.clip(); x.drawImage(icon, bx, by, B, B); x.restore(); }
  else { x.fillStyle = SCREEN.ink2; rrect(x, bx, by, B, B, B * .26); x.fill(); put(x, TOOL_LETTER[toolOf(a)] || '?', bx + B / 2, by + B * .74, `700 ${Math.round(B * .66)}px ${DISPLAY}`, bg, 'center'); }
}
// The rows of a list under `top`, scrolled and cut to the screen: [height, draw(y), act]. Remembers what a click on each one does.
function drawBoardList(x, top, rows) {
  const { W, H } = BOARD, all = rows.reduce((n, r) => n + r[0], 0);
  term.over = Math.max(0, all - (H - top)); boardScroll = clamp(boardScroll, 0, term.over);
  x.save(); x.beginPath(); x.rect(0, top, W, H - top); x.clip();
  let y = top - boardScroll;
  for (const [h, draw, act] of rows) {
    if (y + h > top && y < H) { draw(y); if (act) term.hits.push({ x0: 0, x1: W, y0: Math.max(y, top), y1: Math.min(y + h, H), act }); }
    y += h;
  }
  x.restore();
  if (term.over) { const k = (H - top) / all, len = (H - top) * k - 12; x.fillStyle = '#33444D'; rrect(x, W - 16, top + 6 + boardScroll * k, 8, len, 4); x.fill(); }
}
function drawTeam(rows, floorName, zoomed) {
  const x = term.x, { W, H, HEAD } = BOARD;
  put(x, 'T E A M', 40, 54, `600 34px ${SANS}`, SCREEN.ink2);
  put(x, fitText(x, floorName, 700), 240, 54, `500 28px ${SANS}`, SCREEN.muted);
  if (!rows.length) put(x, 'No agents on this floor', W / 2, H / 2 + 40, `500 38px ${SANS}`, SCREEN.muted, 'center');
  drawBoardList(x, HEAD, rows.map(r => [teamRowH(r), y => {
    const S = r.sub ? 42 : r.busy ? 80 : 48, left = 40 + (r.sub ? 104 : 0) + S + 26, big = !r.sub && r.busy, base = y + (big ? 56 : r.sub ? 38 : 45);
    if (!r.sub && y > HEAD - boardScroll) { x.fillStyle = SCREEN.line; x.fillRect(40, y, W - 80, 2); }
    x.globalAlpha = r.busy ? 1 : .65;
    drawPortrait(x, r.a, left - S - 26, y + (teamRowH(r) - S) / 2, S, SCREEN.bg);
    const files = r.count ? `${plural(r.count, 'file')} touched` : 'No files touched';
    const lim = W - 72 - put(x, files, W - 40, base, `600 ${big ? 36 : 28}px ${SANS}`, r.count ? SCREEN.ink2 : SCREEN.muted, 'right');
    x.font = big ? `700 40px ${DISPLAY}` : `600 30px ${SANS}`;
    let nx = left + put(x, fitText(x, r.name, r.sub ? 480 : 760), left, base, x.font, SCREEN.ink) + 24;
    nx += put(x, STATUS[r.state].label, nx, base, `600 28px ${SANS}`, STATUS[r.state].hex) + 24;
    if (big) {
      const at = r.at ? put(x, `last edit ${hm(r.at)}`, W - 40, y + 100, `500 26px ${SANS}`, SCREEN.muted, 'right') : 0;
      x.font = `500 28px ${MONO}`; put(x, fitText(x, r.activity, W - 180 - at), left, y + 100, x.font, SCREEN.muted);
    } else if (r.activity && lim - nx > 120) { x.font = `500 26px ${r.sub ? MONO : SANS}`; put(x, fitText(x, r.activity, lim - nx), nx, base, x.font, SCREEN.muted); }
    x.globalAlpha = 1;
  }, () => pickOnBoard(r.a)]));
  const hidden = term.over && !zoomed;
  put(x, (hidden ? 'More agents below · ' : '') + (zoomed ? 'Click an agent to see what it touched · Esc to go back' : 'Click to read'), W - 40, 54, `500 28px ${SANS}`, SCREEN.muted, 'right');
}
function drawAgent(v) {
  const x = term.x, { W, HEAD } = BOARD, top = HEAD + 66, { a } = v;
  put(x, '‹ All agents', 40, 54, `600 30px ${SANS}`, SCREEN.ink2); term.hits.push({ x0: 0, x1: 250, y0: 0, y1: HEAD, act: () => pickOnBoard(null) });
  x.fillStyle = '#33444D'; x.fillRect(250, 24, 2, 36);
  const all = v.total ? `All ${plural(v.total, 'change')} in this folder ›` : '', w = all ? put(x, all, W - 40, 54, `600 28px ${SANS}`, SCREEN.ink2, 'right') : 0;
  if (all) term.hits.push({ x0: W - 60 - w, x1: W, y0: 0, y1: HEAD, act: () => openReview(a) });
  drawPortrait(x, a, 276, 12, 58, SCREEN.bar); x.font = `700 38px ${DISPLAY}`;
  const nx = 360 + put(x, fitText(x, v.name, 864), 360, 55, x.font, SCREEN.ink) + 24;
  put(x, v.left ? 'Left the office' : STATUS[v.state].label, nx, 54, `600 28px ${SANS}`, v.left ? SCREEN.muted : STATUS[v.state].hex);
  const run = v.run ? `${v.run.failed ? '✗' : '✓'} ${v.run.cmd}` : '';
  x.font = `500 26px ${MONO}`; const rw = run ? put(x, fitText(x, run, 800), W - 40, HEAD + 42, x.font, v.run.failed ? SCREEN.del : SCREEN.add, 'right') : 0;
  put(x, fitText(x, v.activity, W - 120 - rw), 40, HEAD + 42, x.font, SCREEN.muted);
  const section = text => [BOARD.section, y => { x.fillStyle = SCREEN.line; x.fillRect(40, y + 8, W - 80, 2); put(x, text, 40, y + 48, `600 28px ${SANS}`, SCREEN.muted); }];
  const counts = (f, y) => { const s = x.font = `500 28px ${MONO}`; if (f.add == null) return put(x, 'binary', W - 200, y, s, SCREEN.muted, 'right');
    const d = put(x, `−${f.del}`, W - 200, y, s, SCREEN.del, 'right'); return d + 16 + put(x, `+${f.add}`, W - 216 - d, y, s, SCREEN.add, 'right'); };
  const file = f => [BOARD.file, y => {
    const by = y + 38;
    spotDot(x, 56, by - 10, f.fresh ? 10 : 6, f.fresh ? v.color : '#33444D');
    if (f.at) put(x, hm(f.at), W - 40, by, `500 26px ${SANS}`, SCREEN.muted, 'right');
    const cw = f.open ? counts(f.open, by) : put(x, f.gone, W - 200, by, `500 26px ${SANS}`, SCREEN.muted, 'right');
    x.font = `600 26px ${SANS}`; const note = fitText(x, [f.by && `by “${f.by}”`, f.others.length && `also edited by ${f.others.map(n => `“${n}”`).join(', ')}`].filter(Boolean).join(' · '), 620);
    const nw = note ? put(x, note, W - 240 - cw, by, x.font, f.others.length ? SCREEN.todo : SCREEN.muted, 'right') : 0;
    x.font = `500 30px ${MONO}`; put(x, fitTail(x, f.path, W - 340 - cw - nw), 84, by, x.font, f.open ? SCREEN.ink2 : SCREEN.muted);
  }, f.open ? () => openReview(a, !!f.at, f.path) : null];
  drawBoardList(x, top, [
    ...(v.files.length ? v.files.map(file) : [[BOARD.section, y => put(x, v.note || 'It has not reported any edits yet', 40, y + 44, `500 32px ${SANS}`, SCREEN.muted)]]),
    ...(v.rest.length ? [section('Also changed in this folder, not sure by whom'), ...v.rest.map(file)] : [])]);
}
// What the large screen lists for one agent.
function agentView(a, now) {
  const h = holderOf(a), id = idIn(h, a), c = changesOf(h), ok = !!(c && c.ok), credits = ok ? creditsIn(c, holders()) : new Map(), own = h.work && h.work.get(id);
  if (h.live && !c) loadChanges(h);
  const lost = f => !c ? 'Reading…' : !c.ok ? '' : f.path.startsWith('/') ? 'Outside this folder' : 'No changes left';
  return { a, name: a.name, color: a.color, state: a.state, left: !!a.gone, activity: activityText(a), run: own && own.run || null, total: ok ? c.files.length : 0, note: '',
    files: agentFiles(h, id, c, credits).map(f => ({ ...f, others: f.others.map(o => o.name), fresh: now - f.at < EDIT_FRESH_MS, gone: f.open ? '' : lost(f) })),
    rest: uncredited(c, credits).map(f => ({ path: f.path, at: 0, by: null, others: [], fresh: false, gone: '', open: f })) };
}
function drawLatestEdit(le, of) {
  const x = board.x, W = 1536, H = 560;
  x.textAlign = 'left'; x.fillStyle = '#F7F8F6'; x.fillRect(0, 0, W, H);
  x.fillStyle = '#5B6A72'; x.font = `600 30px ${SANS}`; x.fillText('L A T E S T   E D I T', 44, 62);
  x.fillStyle = '#C9D1D4'; x.fillRect(44, 84, W - 88, 3);
  if (!le) { x.fillStyle = '#6A7A82'; x.font = `500 34px ${SANS}`; x.fillText(of ? fitText(x, `${of.name} has not reported any edits yet`, W - 88) : 'No edits reported on this floor yet', 44, 150); board.t.needsUpdate = true; return; }
  x.fillStyle = '#5B6A72'; x.textAlign = 'right'; x.fillText(hm(le.at), W - 44, 62); x.textAlign = 'left';
  drawPortrait(x, le.who, 44, 100, 66, '#F7F8F6');
  x.fillStyle = '#15212A'; x.font = `600 34px ${SANS}`; const who = fitText(x, le.who.name, 420); x.fillText(who, 134, 146);
  const fx = 134 + x.measureText(who).width + 24; x.font = `500 32px ${MONO}`; x.fillText(fitTail(x, le.file, W - 44 - fx), fx, 146);
  x.fillStyle = '#101A20'; rrect(x, 36, 178, W - 72, 346, 16); x.fill();
  const ed = codeOn && le.edit, all = ed ? [...ed.del.map(l => ['-', l]), ...ed.add.map(l => ['+', l])] : [];
  const cut = all.length > EDIT_ROWS || (ed && ed.more) ? EDIT_ROWS - 1 : EDIT_ROWS;
  x.font = `500 28px ${MONO}`;
  all.slice(0, cut).forEach(([sign, l], k) => { const y = 196 + k * 39;
    x.fillStyle = sign === '+' ? 'rgba(82,201,111,.16)' : 'rgba(255,123,114,.16)'; x.fillRect(36, y, W - 72, 39);
    x.fillStyle = sign === '+' ? '#8FE3AE' : '#FF9B93'; x.fillText(fitText(x, `${sign} ${l}`, W - 120), 60, y + 28); });
  const rest = all.length - Math.min(all.length, cut) + (ed ? ed.more : 0);
  x.fillStyle = '#7D8F98';
  if (!all.length) x.fillText(codeOn ? 'No changed lines were reported for this edit' : 'Code is hidden. Turn on “Show code” in Customize.', 60, 230);
  else if (rest) x.fillText(`${rest} more line${rest === 1 ? '' : 's'}`, 60, 196 + cut * 39 + 28);
  board.t.needsUpdate = true;
}
// Redrawn only when what they show has changed.
let screenSig = '';
function drawScreens(force) {
  const hs = boardHolders(), now = Date.now(), zoomed = viewMode === 'screen';
  if (!zoomed || (boardPick && boardPick.floor !== curFloor)) { boardPick = null; boardScroll = 0; }
  for (const h of hs) if (h.live && !changesOf(h)) loadChanges(h);
  const v = boardPick && agentView(boardPick, now), rows = v ? [] : teamRows(hs, agents);
  const h = boardPick && holderOf(boardPick), own = h && h.work && h.work.get(idIn(h, boardPick));
  const le = boardPick ? own && own.edit || null : hs.map(m => m.lastEdit).filter(Boolean).sort((a, b) => b.at - a.at)[0] || null;
  const sig = JSON.stringify([curFloor.name, zoomed, codeOn, v && { ...v, a: v.a.id }, rows.map(r => ({ ...r, a: r.a.id })), le && [le.at, le.file, le.who.name, le.edit]]);
  if (!force && sig === screenSig) return; screenSig = sig;
  const x = term.x; term.hits = [];
  x.fillStyle = SCREEN.bg; x.fillRect(0, 0, BOARD.W, BOARD.H); x.fillStyle = SCREEN.bar; x.fillRect(0, 0, BOARD.W, BOARD.HEAD);
  if (v) drawAgent(v); else drawTeam(rows, curFloor.name, zoomed);
  term.t.needsUpdate = true;
  drawLatestEdit(le, boardPick);
}
