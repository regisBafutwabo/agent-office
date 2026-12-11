/* ---------- coming back: what happened while you were away, and file clashes that outlast a reload ---------- */
// Both live in this browser only. The bridge keeps its last `recentMax` events, so a recap can only go back that far.
const SEEN_KEY = 'agent-office:seen', CLASHES_KEY = 'agent-office:clashes';
const AWAY_MS = 2 * 60 * 1000;                  // away at least this long: say what happened meanwhile
const RECAP_KEEP = 400;
const recapEl = $('#recap'), recapList = $('#recap-list'), bellEl = $('#recap-bell');
const recapLog = [];                            // the bridge's events, oldest first
let recentMax = 200;                            // how many events the bridge keeps (each snapshot says)
// Event times come from the bridge's clock; a phone or another computer may disagree with it.
let clockSkew = 0;
const serverNow = () => Date.now() - clockSkew;
const storedNumber = k => { try { return Number(localStorage.getItem(k)) || 0; } catch (_) { return 0; } };
// Last time someone was looking at a connected office, on the bridge's clock. 0: never, or already recapped.
let seenAt = storedNumber(SEEN_KEY), awaySince = seenAt;
// What the bell holds: the stretch you were away for, on the bridge's clock. 0: nothing missed.
let missedSince = 0, missedUntil = 0;

function keepSeen() { seenAt = serverNow(); try { localStorage.setItem(SEEN_KEY, String(seenAt)); } catch (_) {} }
const watching = () => MODE === 'live' && live.connected && live.gotSnapshot && document.visibilityState === 'visible';
setInterval(() => { if (watching()) keepSeen(); }, 15000);
document.addEventListener('visibilitychange', () => {
  if (MODE !== 'live' || !live.gotSnapshot) return;
  if (document.visibilityState === 'hidden') { if (live.connected) keepSeen(); return; }
  seenAt = Math.max(seenAt, storedNumber(SEEN_KEY));   // another tab may have shown it all already
  if (serverNow() - seenAt <= AWAY_MS) { if (live.connected) keepSeen(); return; }
  awaySince = seenAt;
  if (live.connected) recapOnSnapshot();               // otherwise the reconnect's snapshot brings what was missed
});
// The connection dropped while you watched: what happens until it's back counts as missed.
function onDisconnect() { if (MODE === 'live' && live.gotSnapshot && !awaySince) awaySince = seenAt; }

const eventId = e => `${e.at}|${e.sessionId}|${e.agentId || ''}|${e.type}|${e.tool || ''}|${e.summary || ''}`;
function logEvents(list) {
  const have = new Set(recapLog.map(eventId));
  let added = false;
  for (const e of list) if (!have.has(eventId(e))) { have.add(eventId(e)); recapLog.push(e); added = true; }
  recapLog.sort((x, y) => x.at - y.at);
  if (recapLog.length > RECAP_KEEP) recapLog.splice(0, recapLog.length - RECAP_KEEP);
  if (added && missedSince) refreshMissed();   // a prompt sent from the coding app takes its session off the list
}
// A snapshot replaces what the page knows, so it also says how much history the bridge kept and on which clock.
function onSnapshotHistory(msg) {
  if (Number.isFinite(msg.now)) clockSkew = Date.now() - msg.now;
  if (Number.isFinite(msg.recentMax)) recentMax = msg.recentMax;
  logEvents(msg.recent || []);
}

// A dry line of office gossip under some facts. The fact stays first and says what happened; the quip is only for fun.
// It is picked from the line's own key, so the same line keeps the same quip each time the list is drawn.
const QUIPS = {
  clash: ['Incident report filed: two agents, one file.', 'HR has been told. Nobody is in trouble yet.', 'Witnesses say they both reached for it at once.'],
  rough: ['The coffee machine saw everything.', 'Colleagues report quiet muttering.', 'The keyboard is said to be fine.'],
  merged: ['Left the desk tidier than they found it.', 'Somebody bring cake.'],
  team: ['Held a meeting. Nobody took minutes.', 'Delegated with confidence.'],
};
function quipFor(kind, key) { const l = QUIPS[kind]; let h = 0; for (const c of key) h = h * 31 + c.charCodeAt(0) | 0; return l[Math.abs(h) % l.length]; }

// One line per session that did something worth knowing between `since` and `until`, plus every clash that started then.
// A session that ended meanwhile is gone from the office, so its line comes from the events alone.
// A prompt you sent in the coding app, then or since, means you saw that chat there: only what came after it counts.
function recapLines(since, until = Infinity) {
  const by = new Map(), fresh = () => ({ failed: 0, subs: 0, done: false, merged: false, ended: false, quiet: null, session: null });
  for (const e of recapLog) {
    if (!(e.at > since)) continue;
    if (e.type === 'UserPromptSubmit') { const r = fresh(); r.session = e.session || by.get(e.sessionId)?.session || null; by.set(e.sessionId, r); continue; }
    if (e.at > until) continue;
    const r = by.get(e.sessionId) || by.set(e.sessionId, fresh()).get(e.sessionId);
    if (e.session) r.session = e.session;
    r.quiet = e.type === 'Quiet' ? e : null;                 // still quiet only while nothing came after
    if (e.type === 'Stop') r.done = true;
    if (e.type === 'SessionEnd') r.ended = true;
    if (e.merged) r.merged = true;
    if (e.failed) r.failed++;
    if (e.type === 'SubagentStop') r.subs++;
  }
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const lines = [];
  for (const c of clashes) if (c.since > since && c.since <= until) lines.push({ a: c.a, project: c.a.project?.key || '', rank: 0, text: `edited ${c.file} while ${c.b.name} did too`, quip: quipFor('clash', `${c.file}|${c.a.name}|${c.b.name}`) });
  for (const [id, r] of by) {
    const a = live.byId.get(id), here = a && !a.gone;
    if (!here && !r.ended) continue;
    const parts = [r.done && 'finished', r.merged && 'merged work', r.failed && plural(r.failed, 'failed command'), r.subs && plural(r.subs, 'subagent') + ' reported back', r.ended && 'closed the session',
      r.quiet && (quietCall(r.quiet) ? `went quiet during ${quietCall(r.quiet)}` : 'went quiet')].filter(Boolean);
    if (!parts.length) continue;
    const s = r.session || {};
    lines.push({ a: here ? a : null, project: here ? a.project?.key || '' : s.project || '', name: here ? a.name : s.title || s.project || 'A session', rank: r.done || r.ended ? 1 : 2, text: parts.join(' · '),
      quip: r.failed >= STUCK_AFTER ? quipFor('rough', id) : r.merged ? quipFor('merged', id) : r.subs >= 2 ? quipFor('team', id) : '' });
  }
  return lines.sort((x, y) => x.rank - y.rank);
}

function showRecap() {
  const since = missedSince, lines = recapLines(since, missedUntil);
  if (!lines.length) { clearMissed(); return; }
  const cut = recapLog.length && recapLog[0].at > since && recapLog.length >= recentMax;
  $('#recap-title').textContent = `While you were away · last here ${ago(since + clockSkew)} ago`;
  $('#recap-note').textContent = `Only the bridge's last ${recentMax} events are kept, so earlier activity isn't shown.`;
  $('#recap-note').hidden = !cut;
  recapList.innerHTML = lines.map(({ a, project, name, rank, text, quip }) => {
    const what = `<span class="need-who"><span class="need-top"><b>${esc(a ? a.name : name)}</b>${project ? `<span class="need-meta">${esc(project)}</span>` : ''}</span><span class="need-what${rank === 0 ? ' warn' : ''}" title="${esc(text)}">${rank === 0 ? '⚠ ' : ''}${esc(text)}</span>${quip ? `<span class="need-quip">${esc(quip)}</span>` : ''}</span>`;
    return a ? `<button class="need recap-row" data-id="${a.id}"><span class="av" style="--c:${a.color}">${faceImg(a)}</span>${what}</button>`
      : `<div class="need recap-row ended"><span class="av" aria-hidden="true">✓</span>${what}</div>`;
  }).join('');
  recapEl.hidden = false; bellEl.setAttribute('aria-expanded', 'true'); fitTops();
}
function hideRecap() { recapEl.hidden = true; bellEl.setAttribute('aria-expanded', 'false'); fitTops(); }
// The bell shows how many things you missed; the list opens only when you ask for it.
function refreshMissed() {
  const n = missedSince ? recapLines(missedSince, missedUntil).length : 0;
  if (!n) { clearMissed(); return; }
  $('#recap-count').textContent = n > 99 ? '99+' : String(n);
  bellEl.setAttribute('aria-label', `What you missed: ${n} ${n === 1 ? 'update' : 'updates'}`);
  bellEl.hidden = false;
  if (!recapEl.hidden) showRecap();
}
function clearMissed() { missedSince = missedUntil = 0; bellEl.hidden = true; hideRecap(); }
bellEl.onclick = () => { if (recapEl.hidden) showRecap(); else hideRecap(); };
$('#recap-close').onclick = clearMissed;
recapList.addEventListener('click', e => {
  const b = e.target.closest('[data-id]'), a = b && agents.find(x => x.id === b.dataset.id); if (!a) return;
  if (appEl.classList.contains('wall')) setWall(false);
  select(a, true);
});

// After every snapshot: a first one after being away, or a reconnect after missing events, recaps once.
function recapOnSnapshot() {
  if (awaySince && serverNow() - awaySince > AWAY_MS) {
    missedSince = missedSince ? Math.min(missedSince, awaySince) : awaySince;   // still unread from last time: keep it
    missedUntil = serverNow(); refreshMissed();
  }
  awaySince = 0;
  if (document.visibilityState === 'visible') keepSeen();
}

// Clashes by session (and subagent), so a reopened office can draw them again until they are CLASH_MS old.
const agentKey = a => a.kind === 'sub' ? `${a.parent.sessionId}/${a.agentId}` : a.sessionId;
function saveClashes() {
  const now = serverNow(), keep = clashes.filter(c => c.a.live && c.b.live && now - c.at <= CLASH_MS)
    .map(c => ({ a: agentKey(c.a), b: agentKey(c.b), file: c.file, at: c.at, since: c.since }));
  try { localStorage.setItem(CLASHES_KEY, JSON.stringify(keep)); } catch (_) {}
}
function restoreClashes() {
  let saved = []; try { saved = JSON.parse(localStorage.getItem(CLASHES_KEY)) || []; } catch (_) {}
  const find = k => { const [s, sub] = String(k).split('/'), a = live.byId.get(s); return a && (sub ? a.subs.get(sub) : a); };
  for (const c of saved) {
    const a = find(c.a), b = find(c.b);
    if (a && b && !gone(a) && !gone(b) && serverNow() - c.at <= CLASH_MS) addClash(a, b, c.file, c.at, true, c.since);
  }
}
