/* ---------- pull requests: the one on GitHub for the branch each agent pushed, and its checks ---------- */
// The office server reads each live agent's branch from git. Only while "Show each agent's pull request" is on does it
// ask GitHub about those branches, through gh (bridge/prs.js). It sends { on, prs, sessions, reason }: prs maps
// "owner/name#branch" to that branch's pull request, sessions maps a session to its branch, and reason says why the
// last question to GitHub failed.
let prView = { on: false, prs: {}, sessions: {}, reason: null };
const PR_CHECKS = { pass: 'Checks passing', fail: 'Checks failing', running: 'Checks running', none: 'No checks yet' };
const PR_REVIEW = { approved: 'Approved', changes: 'Changes requested', waiting: 'Waiting for review' };
const PR_PROBLEM = {
  'no-gh': 'Install GitHub CLI (gh) to see pull requests here.',
  'signed-out': 'GitHub CLI is not signed in. Run <code>gh auth login</code> in a terminal.',
  failed: 'GitHub did not answer. Showing the last reading.',
};
const prKeyOf = a => { const m = mainOf(a); return m.live && m.sessionId && prView.sessions[m.sessionId] || null; };
const prOf = a => { const k = prView.on && prKeyOf(a); return k && prView.prs[k] || null; };
function prWords(p) {
  if (p.state !== 'open') return [p.state === 'merged' ? 'Merged' : 'Closed'];
  return [p.draft && 'Draft', PR_CHECKS[p.checks], !p.draft && PR_REVIEW[p.review]].filter(Boolean);
}
const prTone = p => p.state === 'merged' ? 'think' : p.state === 'closed' ? 'idle' : { fail: 'err', running: 'wait', pass: 'done' }[p.checks] || 'idle';
// A red dot next to the agent's name in the list, so a red branch shows without opening its card.
const prFlag = a => { const p = a.kind === 'main' && prOf(a); return p && p.state === 'open' && p.checks === 'fail' ? `<i class="pr-fail" title="Checks failing on #${p.number}"></i>` : ''; };

const prEl = $('#d-pr');
function renderPr(a) {
  const p = prOf(a), offer = !p && !prView.on && LOCAL_PAGE && prKeyOf(a);
  let html = '';
  if (p) {
    const link = /^https:\/\/github\.com\//.test(p.url || '') ? `<a class="pr-link" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer" title="Open #${p.number} on GitHub" aria-label="Open #${p.number} on GitHub">${OPEN_ICON}</a>` : '';
    const words = prWords(p).join(' · ') + (p.stale ? ` · last read ${hm(p.at)}` : '');
    html = `<i class="pr-dot" style="--c:var(--s-${prTone(p)})"></i><span class="pr-text"><span title="${esc(p.title)}"><b>#${p.number}</b> ${esc(p.title)}</span><small>${esc(words)}</small></span>${link}`;
  } else if (offer) html = `<span class="pr-text"><small>See this branch's pull request here</small></span><button class="btn sm" data-pr-on>Turn on</button>`;
  prEl.hidden = !html;
  if (html !== prEl._html) { prEl.innerHTML = html; prEl._html = html; }   // a still row keeps a click that lands mid-render
}
prEl.addEventListener('click', e => { if (e.target.closest('[data-pr-on]')) setPrsOn(true); });

function renderPrProblem() {
  const el = $('#prs-problem'), text = prView.on && PR_PROBLEM[prView.reason];
  el.hidden = !text; el.innerHTML = text || ''; $('#prs-about').hidden = !!text;
}
// The switch is this computer's to turn: the office ignores it from a phone, so a phone's page doesn't show it.
$('#prs-opt').hidden = !LOCAL_PAGE;
function setPrsOn(on) {
  uiPrefs.prs = on; saveUi(); $('#opt-prs').checked = on;
  if (live.ws && live.ws.readyState === 1) live.ws.send(JSON.stringify({ type: 'prs', on }));
}
$('#opt-prs').onchange = e => setPrsOn(e.target.checked);

// replay: the snapshot of a new connection, so what changed meanwhile is shown but not announced.
function onPrs(msg, replay) {
  if (!msg || typeof msg !== 'object') return;
  const was = prView;
  prView = { on: !!msg.on, prs: msg.prs || {}, sessions: msg.sessions || {}, reason: msg.reason || null };
  $('#opt-prs').checked = prView.on; renderPrProblem();
  rosterEl._html = null; uiDirty = true; detailDirty = true;
  if (replay) return;
  // Only a page on this computer turns it on or off; a new office starts off. Every open page takes on that choice,
  // so one that connects later doesn't turn back on what you turned off somewhere else.
  if (was.on !== prView.on && uiPrefs.prs !== prView.on) { uiPrefs.prs = prView.on; saveUi(); }
  if (!prView.on) return;
  const told = new Set();                     // agents that share a branch share its news: tell it once
  for (const m of agents) {
    const key = m.kind === 'main' && !m.gone && prKeyOf(m), p = key && prView.prs[key], old = key && was.prs[key];
    if (!p || !old || old.number !== p.number || told.has(key)) continue;   // the first reading of a branch is not news
    if (p.state === 'open' && p.checks === 'fail' && old.checks !== 'fail') {
      told.add(key); toast({ title: `Checks failed · #${p.number}`, detail: m.name }, 'Find', () => select(m, true), m, 'waiting');
    } else if (p.state === 'merged' && old.state === 'open') {
      told.add(key); emit(m, 'Merged', `#${p.number} merged on GitHub`, p.at);
      if (!m.merged) { m.merged = true; celebrate(m); chime('merged', m); changeDesk(m, d => remember(d, 'merge', p.at)); }
    }
  }
}
