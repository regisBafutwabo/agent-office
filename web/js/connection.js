function connectLive() {
  document.body.classList.add('live'); setSpeed(1); setModeLine();
  let ws;
  try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws', officeAuth.protocols()); }
  catch (_) { startDemo(); return; }
  // No answer in 2.5 s: show the demo. The wait is ten turns of 250 ms, not one timer: a page busy building the 3D
  // office (a phone, or a computer that draws in software) can be away for seconds while the office's answer waits in
  // line, and a single timer would fire first and close a connection the office had already accepted.
  let turns = 0, fallback = 0;
  const nextTurn = () => { fallback = setTimeout(() => { if (live.everConnected) return; if (++turns < 10) { nextTurn(); return; }
    try { ws.close(); } catch (_) {} explainLocked(); startDemo(); }, 250); };
  nextTurn();
  live.ws = ws;
  ws.onopen = () => { live.connected = live.everConnected = true; live.openedAt = Date.now(); clearTimeout(fallback); setModeLine(); sendPresence(); loadSetup();
    if (musicOn) ws.send(JSON.stringify({ type: 'music', on: true }));
    if (uiPrefs.code === false) ws.send(JSON.stringify({ type: 'code', show: false }));
    if (readUi().prs === true) ws.send(JSON.stringify({ type: 'prs', on: true })); };   // read now: another tab may have turned it off
  ws.onmessage = m => { let msg; try { msg = JSON.parse(m.data); } catch (_) { return; }
    if (msg.type === 'snapshot') onSnapshot(msg); else if (msg.type === 'event') onLiveEvent(msg.event, false);
    else if (msg.type === 'focus-result') toast(msg.message);
    else if (msg.type === 'code') setCodeOn(!!msg.show);
    else if (msg.type === 'prs') onPrs(msg, false);
    else if (msg.type === 'music') music = musicOn && msg.music || null;
    else if (msg.type === 'setup') loadSetup();
    else if (msg.type === 'rescanned') rescanned();
    else if (msg.type === 'approval') onApproval(msg.approval, true); else if (msg.type === 'approval-resolved') onApprovalResolved(msg); else if (msg.type === 'hooks-outdated') onOutdatedHooks(msg.hooks);
    else if (msg.type === 'pairing-paused') onPairingPaused(msg.who); };
  ws.onclose = () => {
    clearTimeout(fallback);
    if (!live.everConnected) { explainLocked(); startDemo(); return; }
    // Each new connection starts with a fresh snapshot, so nothing missed meanwhile stays missing: the office closes a
    // page that fell too far behind (4000) for that. Each try waits twice as long as the last, up to 30 s, so an office
    // that is down, or a device that keeps falling behind, isn't asked again and again; a connection that stayed up
    // for a while starts over at 2 s.
    if (Date.now() - (live.openedAt || 0) > 30_000) live.retryMs = 0;
    live.retryMs = Math.min(30_000, (live.retryMs || 1000) * 2);
    live.connected = false; onDisconnect(); setModeLine(); updateMusicBtn(); setTimeout(connectLive, live.retryMs);
  };
}

// A server that answers but refuses this browser's key: say how to open the office with it. Another device, which
// came through a tunnel, types the code that Connect a device shows on the computer instead (devices.js).
function explainLocked() {
  if (live.lockedSaid) return; live.lockedSaid = true;
  officeAuth.fetch('/api/auth').then(r => { if (r.status !== 401) return;
    if (!LOCAL_PAGE) askForCode();
    else toast('This office needs its key. Open it from the Agent Office menu (Open in browser), or press Enter in the terminal where the office runs and open the new link. Showing the demo meanwhile.'); }).catch(() => {});
}
