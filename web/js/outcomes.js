/* ---------- outcomes: what a command's result looks like, and what a desk remembers ---------- */
// "Finished responding" isn't "it worked", so reactions key off a command passing or failing, never off Stop.
const RUN_LONG_MS = 20000;                      // a passing command that took this long delivers a parcel
const RUN_GEAR_MS = 6000;                       // a command still running after this long gets a turning gear
const CHEER_GAP_MS = 20000;                     // small comebacks cheer at most this often, so a retry loop doesn't become a party
function outcomeOf(e, failsBefore, ranMs) {
  if (e.tool !== 'Bash') return null;
  if (e.failed) return { kind: 'soot' };
  if (failsBefore >= STUCK_AFTER) return { kind: 'unstuck', fails: failsBefore };
  if (failsBefore > 0) return { kind: 'comeback', fails: failsBefore };
  return ranMs >= RUN_LONG_MS ? { kind: 'parcel' } : null;
}
// A command in a few words for a reaction bubble: "cd api && CI=1 uv run pytest -x" → "uv run pytest".
const RUNNERS = /^(npx|bunx|uv|pnpm|yarn|bun|poetry|bundle|cargo|go|make|npm)$/;
function cmdShort(s) {
  const part = String(s || '').split(/&&|\|\||;|\|/).map(p => p.trim()).find(p => p && !/^(cd|export|source|set)\b/.test(p)) || '';
  const w = part.replace(/^(\w+=\S*\s+)+/, '').split(/\s+/).filter(x => x && !x.startsWith('-')).map((x, i) => i ? x : x.split('/').pop());
  const out = w.slice(0, RUNNERS.test(w[0]) ? 3 : 2).join(' ');
  return out.length > 24 ? out.slice(0, 23) + '…' : out;
}
const fmtDur = ms => { const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };
// A desk's memory holds counts and dated captions only: no prompts, commands or file names.
const MOMENTS_MAX = 40;
const PLANT_DAYS = [1, 3, 7, 14, 30];           // days worked here before the desk plant grows a size
const plantStage = days => PLANT_DAYS.filter(n => days >= n).length;
const dayOf = at => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const emptyDesk = () => ({ dayCount: 0, lastDay: '', merges: 0, unstuck: 0, team: false, moments: [] });
// Both return the same object when nothing changed, so a second open page or a replayed event can't count twice.
function remember(desk, kind, at, n) {
  const id = `${kind}:${at}`;
  if (desk.moments.some(m => m.id === id) || (kind === 'team' && desk.team)) return desk;
  return { ...desk, moments: [{ id, kind, at, n }, ...desk.moments].slice(0, MOMENTS_MAX),
    merges: desk.merges + (kind === 'merge'), unstuck: desk.unstuck + (kind === 'unstuck'), team: desk.team || kind === 'team' };
}
function workedOn(desk, at) {
  const day = dayOf(at); if (desk.lastDay >= day) return desk;
  const d = { ...desk, lastDay: day, dayCount: desk.dayCount + 1 };
  return plantStage(d.dayCount) > plantStage(desk.dayCount) ? remember(d, 'grew', at, d.dayCount) : d;
}
const momentText = m => m.kind === 'merge' ? 'Work got merged' : m.kind === 'unstuck' ? `Got unstuck after ${m.n} failed tries`
  : m.kind === 'team' ? 'First subagent team' : m.n === 1 ? 'Moved in: a sprout on the desk' : `The desk plant grew after ${m.n} days here`;
const deskKey = cwd => 'agent-office:desk:' + cwd;
const demoDesks = new Map();                    // demo projects keep theirs in memory only
function deskOf(a) {
  a = a.parent || a;
  if (!a.live) return demoDesks.get(a.project.key) || emptyDesk();
  try { return { ...emptyDesk(), ...(a.cwd && JSON.parse(localStorage.getItem(deskKey(a.cwd)))) }; } catch (_) { return emptyDesk(); }
}
function changeDesk(a, change) {
  a = a.parent || a; const was = deskOf(a), d = change(was); if (d === was) return;
  if (!a.live) demoDesks.set(a.project.key, d); else if (a.cwd) { try { localStorage.setItem(deskKey(a.cwd), JSON.stringify(d)); } catch (_) {} }
  deskDirty = true; detailDirty = true;
}
addEventListener('storage', e => { if (e.key && e.key.startsWith('agent-office:desk:')) { deskDirty = true; detailDirty = true; } });
const TROPHY = M('#E9B83A', { roughness: .35, metalness: .2 });
function drawDesks() {
  deskDirty = false; if (!curFloor) return;
  curFloor.deskSeats.forEach((s, i) => {
    const g = deskShelves[i], d = s.owner && !s.owner.gone ? deskOf(s.owner) : null, stage = d ? plantStage(d.dayCount) : 0;
    const sig = d ? `${stage}|${d.merges}|${d.unstuck}` : '';
    if (sig === g.userData.sig) return; g.userData.sig = sig;
    g.traverse(o => { if (o.geometry) o.geometry.dispose(); }); g.clear();
    if (!d) return;
    // Left of the screen, between the keyboard and the monitor. Drawn larger than life so they read from across the floor.
    const z = s.face[1] * .62, cups = Math.min(d.merges, 4);
    const stand = x => { const h = new THREE.Group(); h.position.set(x, .77, z); h.scale.setScalar(1.7); g.add(h); return h; };
    if (stage) {
      const h = stand(-.96); cyl(.05, .038, .07, mats.pot2, 0, .035, 0, h, 12);
      for (let k = 0; k < stage; k++) part(new THREE.IcosahedronGeometry(.034 + stage * .005, 0), k % 2 ? mats.leaf2 : mats.leaf, h, Math.sin(k * 2.4) * .028, .1 + k * .042, Math.cos(k * 2.4) * .028);
    }
    for (let i = 0; i < cups; i++) {                                // a cup per merge; from the fifth on, the first one is the big one
      const h = stand(-.79 + i * .13); if (!i && d.merges > 4) h.scale.setScalar(2.5);
      cyl(.03, .03, .012, TROPHY, 0, .006, 0, h, 12); cyl(.008, .008, .04, TROPHY, 0, .032, 0, h, 6); cyl(.032, .015, .05, TROPHY, 0, .077, 0, h, 12);
    }
    if (d.unstuck) part(new THREE.TorusKnotGeometry(.022, .007, 48, 6), mats.steel, stand(-.79 + cups * .13), 0, .04, 0);   // the knot it untangled
  });
}
// Short-lived bits in the air: confetti, soot, sparks, and a parcel that lands on the desk.
const fx = [];
const FX_GEO = { conf: new THREE.PlaneGeometry(.1, .06), soot: new THREE.SphereGeometry(.05, 8, 6), spark: new THREE.SphereGeometry(.016, 6, 4), parcel: new THREE.BoxGeometry(.26, .2, .22), gear: new THREE.TorusGeometry(.06, .02, 5, 9), drop: new THREE.SphereGeometry(.03, 8, 6).scale(1, 1.5, 1) };
const FX_MAT = { conf: ['#FFD166', '#EF476F', '#06D6A0', '#4CC9F0', '#F2F5F6'].map(c => new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide })),
  soot: M('#34393C'), drop: new THREE.MeshBasicMaterial({ color: '#7CC7FF' }), spark: new THREE.MeshBasicMaterial({ color: '#6FD69A' }), parcel: M('#C39A6B') };
const inView = a => a.floor === curFloor && !a.onRoof && onFloor() && a.g.visible && !document.hidden;
function burst(a, kind) {
  if (!inView(a)) return;
  const p = a.g.position, f = !a.path.length && a.spot && a.spot.face || [0, 0];   // over the desk it faces, or over itself mid-walk
  const add = (geo, mat, y, v, life, o, side = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(p.x + f[0] * .6 + Math.abs(f[1]) * side, y, p.z + f[1] * .6 + Math.abs(f[0]) * side); scene.add(m); fx.push(Object.assign({ m, v: new THREE.Vector3(...v), life, age: 0 }, o)); };
  if (kind === 'soot') for (let k = 0; k < 7; k++) add(FX_GEO.soot, FX_MAT.soot, 1.2, [rand(-.12, .12), rand(.25, .5), rand(-.12, .12)], rand(1.1, 1.7), { grow: 1.6 });
  else if (kind === 'parcel') {
    add(FX_GEO.parcel, FX_MAT.parcel, .9, [0, 1.9, 0], 7, { g: 6, rest: .9 }, .62);   // beside the keyboard, where you can see it past the agent
    for (let k = 0; k < 8; k++) add(FX_GEO.spark, FX_MAT.spark, 1, [rand(-.5, .5), rand(.6, 1.3), rand(-.5, .5)], .9, { g: 2.5 });
  } else for (let k = 0, n = kind === 'big' ? 48 : 22; k < n; k++) add(FX_GEO.conf, pick(FX_MAT.conf), 1.6, [rand(-1.3, 1.3), rand(2.2, 3.8), rand(-1.3, 1.3)], rand(1.8, 2.8), { g: 4.5, spin: rand(4, 10), drag: 1.2 });
}
// A stuck agent sweats: drops flung off its head, faster once it is pacing.
const _head = new THREE.Vector3();
function sweat(a) {
  a.head.getWorldPosition(_head);
  const m = new THREE.Mesh(FX_GEO.drop, FX_MAT.drop); m.position.copy(_head); m.position.y += .1; scene.add(m);
  fx.push({ m, v: new THREE.Vector3(rand(-.7, .7), rand(.9, 1.4), rand(-.7, .7)), life: .8, age: 0, g: 5, steady: true });   // steady: it drips for as long as the agent is stuck, so it doesn't keep a saving office quick
}
function updateFx(dt) {
  for (let i = fx.length - 1; i >= 0; i--) {
    const p = fx[i]; p.age += dt;
    if (p.age >= p.life) { scene.remove(p.m); fx.splice(i, 1); continue; }
    if (p.g) p.v.y -= p.g * dt;
    if (p.drag) p.v.multiplyScalar(1 - dt * p.drag);
    p.m.position.addScaledVector(p.v, dt);
    if (p.rest != null && p.m.position.y < p.rest) { p.m.position.y = p.rest; p.v.y = p.v.y < -.6 ? -p.v.y * .35 : 0; }
    if (p.spin) { p.m.rotation.x += p.spin * dt; p.m.rotation.z += p.spin * .7 * dt; }
    const k = p.age / p.life;
    p.m.scale.setScalar((p.grow ? 1 + k * p.grow : 1) * Math.min(1, (1 - k) / .2));   // shrinks away over its last fifth
  }
  const now = Date.now();
  for (const a of agents) {
    const on = !!a.run && now - a.run.at > RUN_GEAR_MS && a.state !== 'waiting';
    if (on && !a.gear) a.gear = part(FX_GEO.gear, mats.brass, a.g, .36, 1.02, .1, false);
    if (a.gear) { a.gear.visible = on; if (on) { a.gear.rotation.z += dt * 3; a.gear.position.y = 1.02 + Math.sin(now / 45) * .006; } }
    if (on && (!a.bubKind || a.bubKind === 'run')) {
      const secs = Math.floor((now - a.run.at) / 1000);
      if (a.bubKind !== 'run' || secs !== a.bubSecs) { a.bubSecs = secs; say(a, 'run', '', fmtDur(secs * 1000)); }
    } else if (!on && a.bubKind === 'run') a.bubKind = null;
    const hushed = !on && !!a.quiet && a.busy;
    if (hushed && !a.bubKind) say(a, 'quiet'); else if (!hushed && a.bubKind === 'quiet') a.bubKind = null;
    const panic = reduced ? 0 : panicOf(a);
    if (panic && inView(a) && (a.sweatIn = (a.sweatIn || 0) - dt) <= 0) { a.sweatIn = panic > 1 ? rand(.25, .4) : rand(.6, .9); sweat(a); }
    updateBubble(a, dt);
  }
}
function react(who, o, at, command, ms) {
  if (!o) return;
  const now = performance.now(), cmd = cmdShort(command), tries = n => `${n} failed ${n > 1 ? 'tries' : 'try'}`;
  if (o.kind === 'soot') { if (now - (who.sootAt || -1e9) > 3000) { who.sootAt = now; burst(who, 'soot'); const n = who.stuck ? who.stuck.n : 0;
    say(who, 'fail', `${cmd || 'Command'}${n ? ` · try ${n}` : ''}`); } return; }
  if (o.kind === 'parcel') { emit(who, 'Passed', `${cmd || 'Command'} passed after ${fmtDur(ms)}`, at); burst(who, 'parcel'); say(who, 'pass', `${cmd ? cmd + ' · ' : ''}${fmtDur(ms)}`); return; }
  const big = o.kind === 'unstuck';
  if (big) { emit(who, 'Unstuck', `Worked after ${o.fails} failed tries`, at); changeDesk(who, d => remember(d, 'unstuck', at, o.fails)); }
  else { emit(who, 'Passed', `${cmd || 'Command'} passed after ${tries(o.fails)}`, at); if (now - (who.cheeredAt || -1e9) < CHEER_GAP_MS) return; }
  who.cheeredAt = now; who.cheerUntil = now + (big ? 4500 : 2200); burst(who, big ? 'big' : 'small');
  say(who, big ? 'finally' : 'yes', big ? `After ${tries(o.fails)}` : cmd);
}

/* ---------- command results and short messages above the agents ---------- */
const BUB = {
  pass:    { text: 'Passed', life: 3 },
  fail:    { text: 'Failed', life: 2.6 },
  yes:     { text: 'Passed', life: 2.4 },
  finally: { text: 'Resolved', life: 4.5 },
  run:     { life: Infinity },
  quiet:   { text: 'No activity', life: Infinity },
  heard:   { text: 'On my way', life: 1.1 },
  chat:    { life: 2.2, scale: .6, y: 1.3 },
};
function drawBubble(a, kind, tag, text) {
  const x = a.B.x, failed = kind === 'fail', timer = kind === 'run';
  const result = failed || kind === 'pass' || kind === 'yes' || kind === 'finally';
  const icon = result || timer, titleY = tag ? 89 : 128;
  x.clearRect(0, 0, 512, 256);
  // A dark surface keeps the same contrast over the sky, the desks and night scenes.
  x.fillStyle = '#142238'; rrect(x, 8, tag ? 20 : 54, 496, tag ? 216 : 148, 22); x.fill();
  x.strokeStyle = '#64748B'; x.lineWidth = 4; x.stroke();
  x.font = '600 68px "IBM Plex Sans", sans-serif'; x.textBaseline = 'middle';
  const title = fitText(x, text || BUB[kind].text, icon ? 342 : 450);
  const left = (512 - x.measureText(title).width - (icon ? 92 : 0)) / 2;
  if (icon) {
    x.save(); x.translate(left + 35, titleY);
    x.strokeStyle = failed ? '#FF9994' : timer ? (a.bubSecs >= 30 ? '#FFCB78' : '#92C5FF') : '#6EE1AF';
    x.lineWidth = 8; x.lineCap = 'round'; x.lineJoin = 'round';
    x.beginPath(); x.arc(0, 0, 31, 0, 2 * Math.PI); x.stroke();
    x.beginPath();
    if (failed) { x.moveTo(-10, -10); x.lineTo(10, 10); x.moveTo(10, -10); x.lineTo(-10, 10); }
    else if (timer) { x.moveTo(0, -16); x.lineTo(0, 0); x.lineTo(12, 7); }
    else { x.moveTo(-14, 0); x.lineTo(-4, 10); x.lineTo(14, -10); }
    x.stroke(); x.restore();
  }
  x.fillStyle = '#F8FAFF'; x.textAlign = 'left'; x.fillText(title, left + (icon ? 92 : 0), titleY);
  if (tag) {
    x.font = '500 46px "IBM Plex Sans", sans-serif'; x.fillStyle = '#BDCADF'; x.textAlign = 'center';
    x.fillText(fitText(x, tag, 448), 256, 172);
  }
  a.B.t.needsUpdate = true;
}
// Bubbles ride in the agent's group, so unlike bursts they can show on the terrace too, whenever the roof is shown.
const bubView = a => a.onRoof ? roofGroup.visible && a.g.visible && !document.hidden : inView(a);
function say(a, kind, tag, text) {
  if (!bubView(a)) return;
  if (!a.bub || a.bub.parent !== a.g) {
    a.B = a.B || canvasTex(512, 256);
    a.bub = new THREE.Sprite(new THREE.SpriteMaterial({ map: a.B.t, depthTest: false, transparent: true })); a.bub.renderOrder = 11; a.g.add(a.bub);
  }
  if (a.bubKind !== kind) a.bubAge = 0;
  a.bubKind = kind; drawBubble(a, kind, tag, text);
}
function updateBubble(a, dt) {
  if (!a.bub) return;
  const B = a.bubKind && BUB[a.bubKind];
  if (B && (a.bubAge += dt) >= B.life) a.bubKind = null;
  a.bub.visible = !!a.bubKind && bubView(a);
  if (!a.bub.visible) return;
  const k = B.scale || 1;
  a.bub.scale.set(2.9 * k, 1.45 * k, 1);
  a.bub.position.y = a.topY + (B.y || 1.6);
  const fade = reduced ? 1 : Math.min(1, a.bubAge / .12, (B.life - a.bubAge) / .35);
  a.bub.material.opacity = fade;
}
