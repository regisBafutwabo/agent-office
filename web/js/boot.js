/* ---------- demo mode: simulated agents ---------- */
function startDemo() {
  if (live.demoStarted) return; live.demoStarted = true; MODE = 'demo';
  document.body.classList.remove('live');
  PROJECTS.forEach((p, i) => { if (i === 0) Object.assign(floors[0], { key: p.key, name: p.key, placeholder: false }); else makeFloor(p.key, p.key); });
  // [project, name, desk, colour, works at]: two floors have a pair of sessions working side by side
  const LOOKS = {
    Ada: { body: 'round', face: 'classic', trim: '#15212A', accent: '#E4572E', accessories: ['headphones'] },
    Max: { body: 'compact', face: 'pixel', trim: '#F4F1EA', accent: '#FFB400', accessories: ['glasses', 'backpack'] },
    Kit: { body: 'tall', face: 'pixel', trim: '#F4F1EA', accent: '#15212A', accessories: ['cap'] },
    Nova: { body: 'compact', face: 'anime', trim: '#15212A', accent: '#B16AD9', accessories: ['beanie', 'scarf'] },
    Iris: { body: 'tall', face: 'anime', trim: '#F4F1EA', accent: '#FFB400', accessories: ['antenna', 'backpack'] },
    Reno: { body: 'round', face: 'minimal', trim: '#15212A', accent: '#F4F1EA', accessories: ['glasses', 'mug'] },
  };
  [[0, 'Ada', 0, null, 'anywhere'], [0, 'Max', 6, '#A78BFA', 'anywhere'], [1, 'Kit', 9, null, 'anywhere'],
   [2, 'Nova', 0, null, 'lounge'], [2, 'Iris', 15, '#EE6C9F', 'anywhere'], [3, 'Reno', 6, null, 'anywhere']].forEach(([pi, name, seat, color, pref]) => {
    const p = PROJECTS[pi], floor = floors[pi], home = floor.deskSeats[seat];
    const a = createAgent({ name, kind: 'main', color: color || p.color, home, project: p, pref, floor, look: { ...LOOKS[name], intern: false } });
    home.by = a.id; home.owner = a;
    a.spot = home; a.where = 'Own desk'; a.g.position.set(home.x, 0, home.z); a.yaw = a.yawT = yawOf(home.face);
    setState(a, 'idle', 'Session started');
  });
  PROJECTS.forEach((p, i) => {                                // so the demo desks already have a past
    const DAY = 864e5, now = Date.now(); let d = remember({ ...emptyDesk(), dayCount: [2, 9, 16, 31][i % 4] }, 'team', now - 20 * DAY);
    for (let k = [1, 3, 6, 0][i % 4]; k > 0; k--) d = remember(d, 'merge', now - (k * 2 + 2) * DAY);
    demoDesks.set(p.key, i % 2 ? remember(d, 'unstuck', now - 3 * DAY, 4) : d);
  });
  curFloor = floors[floors.length - 1]; yOffTarget = yOff = -curFloor.i * FLOOR_H; rebuildTower(); refreshFloorVisuals();
  buildCustomize(); setModeLine(); goBuilding();
  agents.filter(a => a.kind === 'main').forEach(mainLoop);
}

// Browsers pause animation in background tabs. When the office comes back into view,
// finish any walks that were in progress instead of replaying them slowly.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = performance.now(); return; }
  if (performance.now() - hiddenAt < 3000) return;
  for (const a of agents.slice()) {
    if (!a.path.length) continue;
    const end = a.path[a.path.length - 1]; a.g.position.x = end.x; a.g.position.z = end.y; a.path.length = 0;
    if (a.arrive) { const f = a.arrive; a.arrive = null; f(); }
  }
});
/* ---------- boot ---------- */
window.agentOffice = { agents, SPOTS, DOOR, camera, frames: 0, powerSave: POWER_SAVE };   // for debugging from the console; frames counts the frames drawn
curFloor = makeFloor('lobby', 'Your first project', true); rebuildTower();
setLiftOpen(uiPrefs.lift !== false); if (uiPrefs.panel === false) setPanelOpen(false);
showDetailTab(uiPrefs.detailTab === 'activity' ? 'activity' : 'chat');
setShowLabels(uiPrefs.labels !== false); setGridVisible(uiPrefs.grid === true);
applyScene(uiPrefs.theme in SCENES ? uiPrefs.theme : 'auto'); buildCustomize(); layout(); loadPacks();
if (Object.hasOwn(CITIES, uiPrefs.city)) setCity(uiPrefs.city);
setView('3d'); Object.assign(cam, { theta: goal.theta, phi: goal.phi, radius: goal.radius }); cam.target.copy(goal.target); applyCam();
if (MODE === 'demo' || !/^https?:$/.test(location.protocol)) startDemo(); else officeAuth.ready.then(connectLive);
syncCrewButtons();
if (!uiPrefs.guideDone && !uiPrefs.crew) openWelcome();
else if (!Object.hasOwn(CITIES, uiPrefs.city)) { tourAfterCity = !uiPrefs.guideDone || params.has('tour'); $('#city-picker').showModal(); $('#city-choices [aria-pressed="true"]')?.focus(); }
else if (!uiPrefs.guideDone || params.has('tour')) startGuide(Number.isInteger(uiPrefs.guideStep) ? uiPrefs.guideStep : 0);
// ?tour asks for the tour once; left in the address, every reload would start it again after it was skipped or finished.
if (params.has('tour')) { const q = new URLSearchParams(location.search); q.delete('tour'); history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash); }
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { agents.forEach(a => a.labelDirty = true); floorLabels.forEach(l => l.draw()); screensDirty = true; drawNeon(); floors.forEach(f => drawSign(f, true)); });

setGroupBy(groupBy());   // here, not in ui.js: uiPrefs comes from layout.js, and a timer there could fire before it loaded
let last = performance.now(), uiT = 0;
let screenT = 0;
// One step of the office: stepWorld moves time on, stepView brings the lift doors, labels, screens, camera and panels up to
// date. Power saving runs stepWorld in pieces of up to 0.05 s and stepView once per frame, as nothing sees the view in between.
function step(dt) { stepWorld(dt); stepView(dt); }
function stepWorld(dt) {
  if (Math.abs(vo.x - vo.tx) > .3 || Math.abs(vo.y - vo.ty) > .3) { const k = 1 - Math.exp(-dt * 9); vo.x += (vo.tx - vo.x) * k; vo.y += (vo.ty - vo.y) * k; applyViewOffset(); }
  if ((viewMode === 'screen') !== !!vo.zoomed) layout();            // entering or leaving a screen reframes the view
  const sdt = dt * speed; simTime += sdt; tickTimers();
  if (MODE === 'live') liveTick(dt);
  stepFlight(dt); if (!flight || flight.landing) skyDome.position.y = 0;
  yOff += (yOffTarget - yOff) * (reduced ? 1 : 1 - Math.exp(-dt * 5)); building.position.y = city.position.y = yOff;
  floorGlow();
  updateCafe(sdt); chairSitterMap = null; inFrame = true; for (const a of agents.slice()) updateAgent(a, dt, sdt); inFrame = false;
  updateHoops(dt); updateArcade(dt); updateParty(dt); updateClashes(); updateFx(dt); updateDust(sdt); updateSkyLife(dt); if (deskDirty) drawDesks();
  const atLift = agents.filter(a => a.floor === curFloor && !a.onRoof && Math.hypot(a.g.position.x - 12.6, a.g.position.z + 1.8) < 1.9);
  hearSelected(dt, sdt, atLift);                                   // the doors' sounds start as they do
}
// Each part eases by 1 - e^(-dt·k) or moves by speed·dt, so one long dt ends in the same place as several short ones.
function stepView(dt) {
  { let want = 0; for (const a of agents) if (a.floor === curFloor && !a.onRoof && Math.hypot(a.g.position.x - 12.6, a.g.position.z + 1.8) < 1.9) want = 1;
    lift.open += (want - lift.open) * (1 - Math.exp(-dt * 6));
    lift.l.position.z = -1.8 - .275 - lift.open * .5; lift.r.position.z = -1.8 + .275 + lift.open * .5;
    lift.lamp.color.set(want ? '#59CD90' : '#2A3238'); }
  screenT += dt; if (screensDirty || screenT > .5) { drawScreens(screensDirty); screensDirty = false; screenT = 0; }
  if (!renderer.xr.isPresenting) { keyPan(dt); updateCam(dt); updateShell(); layoutAgentTags(dt); }
  else vrStep();
  // An agent can walk out from under a stationary pointer.
  if (tagPointer && performance.now() - hoverT > 80) updateTagHover();
  let n = 0; for (const a of agents) if (n < 4 && (a.labelDirty || a.tagSelected !== (a === selected))) { drawLabel(a); n++; }
  uiT += dt;
  if (uiT > .15) { uiT = 0; if (uiDirty) renderUI(); if (detailDirty) renderDetail(); }
  if (selected && selected.approval) { const ap = selected.approval, tEl = $('#d-perm-timer');
    const txt = ap.live ? `${answerApp(selected)} asks you itself in ${Math.max(0, Math.ceil((ap.expiresAt - Date.now()) / 1000))}s` : `Demo auto-approves in ${Math.max(0, Math.ceil(ap.deadline - simTime))}s`;
    if (tEl.textContent !== txt) tEl.textContent = txt; }
}
let hiddenFrames = 0;
// Power saving (phones and tablets, see POWER_SAVE in core.js): at most 30 frames a second, and 5 while the office is still.
// "Still" means nobody on show walks, types, cheers, dances or plays; the camera and the view do not move; and nobody
// touched the screen for a moment. Typing hands at 5 frames a second look broken, so a working office keeps 30.
// Thinking, reading and resting only sway a little, so those can drop to 5 and save the most power. So does a raised hand
// (waiting for you, or stuck): it can stay up for hours, and the wave, the beacon and the flashing screen still read at 5.
// Pacing (an agent going in circles walks to and fro behind its seat) moves across the floor, so it keeps 30.
const BUSY_POSES = new Set(['walk', 'pace', 'type', 'cheer', 'dance', 'arcade', 'play', 'shoot']);
let frameAt = -Infinity, busyUntil = 0, shadowAt = 0, agentCount = 0;
const camWas = new THREE.Matrix4();
// The camera eases toward its goal and takes seconds to stop to the last digit, so a tiny change counts as still.
const camMoved = () => camera.matrixWorld.elements.some((v, i) => Math.abs(v - camWas.elements[i]) > 1e-4);
// Input only makes the office quick for a moment. The next frame comes within 1/30 s; it does not jump the queue, so a finger
// that moves on every screen refresh still gets 30 frames a second, not 60.
if (POWER_SAVE) for (const ev of ['pointerdown', 'pointermove', 'wheel', 'keydown', 'touchstart'])
  addEventListener(ev, () => { busyUntil = performance.now() + 1500; }, { capture: true, passive: true });
function officeStill() {
  // The night lights, the clouds, the rooftop party's lights and DJ and the rest of the scenery move all the time, so they
  // draw at 5 frames a second like everything else (an agent who dances keeps 30, by its pose).
  if (fx.some(p => !p.steady) || dust.length || Math.abs(yOffTarget - yOff) > .001) return false;
  if (Math.abs(vo.x - vo.tx) > .3 || Math.abs(vo.y - vo.ty) > .3 || camMoved()) return false;
  // An agent that comes, goes or changes what it does wakes the office too. Remembering the last state and pose on each
  // agent finds that without building a string every frame.
  let still = agents.length === agentCount; agentCount = agents.length;
  for (const a of agents) {
    if (a.seenState !== a.state || a.seenPose !== a.pose) { a.seenState = a.state; a.seenPose = a.pose; still = false; }
    if (still && a.g.visible && (a.path.length || Math.abs(a.appear - (a.leaving ? 0 : 1)) > .01 || BUSY_POSES.has(animationPose(a, false)))) still = false;
  }
  return still;
}
renderer.setAnimationLoop(() => {
  const now = performance.now();
  // A headset draws every frame it asks for: a frame left out there leaves a black or frozen picture in front of your eyes.
  if (!POWER_SAVE || renderer.xr.isPresenting) {
    const dt = Math.min(.05, (now - last) / 1000); last = now;
    if (!window.agentOffice.held) step(dt);
    if (POWER_SAVE) renderer.shadowMap.needsUpdate = true;
    if (!review.open || ++hiddenFrames % 30 === 0) { renderer.render(scene, camera); window.agentOffice.frames++; }   // the review window covers the office: a frame now and then is enough
    return;
  }
  const busy = now < busyUntil;
  if (now - frameAt < (busy ? 1000 / 30 : 1000 / 5) - 4) return;   // 4 ms of slack, so a 60 Hz screen draws every other frame, not every third
  frameAt = now;
  // A frame now covers up to 0.2 s. The agents expect short steps, so take the world in pieces of at most 0.05 s, or they
  // would walk in slow motion. A longer gap (a paused tab) is cut short, as before.
  const span = Math.min(.25, (now - last) / 1000); last = now;
  if (!window.agentOffice.held) { for (let left = span; left > 1e-4; left -= .05) stepWorld(Math.min(.05, left)); stepView(span); }
  if (!officeStill()) busyUntil = Math.max(busyUntil, now + 1500);   // stay quick a moment longer, so a walk or a camera move ends smoothly
  if (now < busyUntil || now - shadowAt > 1000) { renderer.shadowMap.needsUpdate = true; shadowAt = now; }   // still: the shadows once a second are enough
  if (!review.open || ++hiddenFrames % 30 === 0) { renderer.render(scene, camera); window.agentOffice.frames++; }
  camWas.copy(camera.matrixWorld);
});
// Advance simulation independently of the frame loop, even in a background tab.
// Set `held = true` to keep the clock still between manual steps.
window.agentOffice.advance = async seconds => {
  for (let t = 0; t < seconds; t += .05) {
    step(.05);
    for (let k = 0; k < 6; k++) await null;
  }
};
