/* ---------- hearing the selected agent at work ---------- */
// The agent you've selected sounds like what it's doing: keys while it types, steps while it walks. When you let go of
// it or pick another, it stays in the background, faint and muffled, like someone working across the room.
// foley.js makes the sounds.
const hearOn = () => uiPrefs.hear !== false;
const HEAR_GAIN = .6;                                              // with the camera close; the chimes stay louder
const HEAR_FAR = .35;                                              // a far camera, or an agent off screen, still sounds at this share
const HEAR_LEAD = .05;                                             // each sound plays this late: the longest frame, so none is due in the past
// Its own random numbers, so listening never changes what the demo agents do next (the trailer seeds Math.random).
let hearSeed = Date.now() % 2147483647 || 1;
const hearRand = () => { hearSeed ^= hearSeed << 13; hearSeed ^= hearSeed >>> 17; hearSeed ^= hearSeed << 5; return (hearSeed >>> 0) / 4294967296; };

// The moments in (t0, t1] when a limb swinging as sin(w·t) is at the end of its swing, as you see it: arms and legs
// ease toward their pose (LIMB_EASE), which shows each end a little later. On sin = +1 the left leg is back, so the
// right foot is the one landing. A limb that bobs as |sin(w·t)| moves at twice the rate, so it lags as for lagW = 2w.
function swingEnds(t0, t1, w, lagW = w) {
  const lag = Math.atan(lagW * speed / LIMB_EASE) / lagW, out = [];
  for (let k = Math.ceil(w * (t0 - lag) / Math.PI - .5); ; k++) {
    const t = (Math.PI / 2 + k * Math.PI) / w + lag;
    if (t > t1) return out;
    if (t > t0) out.push([t, k % 2 ? 'L' : 'R']);
  }
}
// The moments in (t0, t1] when a cycle of `period` seconds is a share u of the way through.
const cycleAt = (t0, t1, period, u) => {
  const out = [];
  for (let k = Math.floor(t0 / period - u); (k + u) * period <= t1; k++) if ((k + u) * period > t0) out.push((k + u) * period);
  return out;
};
// One shot of the hoop machine, as shares of its cycle (updateHoops), which the arms follow: the ball leaves the hands
// at .38, reaches the hoop at .68 (in, or off the rim or the board), and drops onto the chute at .8.
const shotCues = result => [[.38, 'ballRelease', {}], [.68, 'hoopShot', { result }], ...(result === 'swish' ? [[.72, 'scoreBleep', {}]] : []), [.8, 'chuteBounce', {}]];
// What each pose sounds like. A voice gets the stretch (t0, t1] of the agent's animation clock (a.animT) that this frame
// moved through, and a memory m that lasts as long as the pose, and returns the sounds due in that stretch as
// [time on that clock, cue in FOLEY, options]. Poses with no voice are quiet: thinking, idling, dancing, pacing.
// ('play' has arm moves in motion.js, but no spot leads to it.)
const HEAR_BIG_CHEER = 3000;                                       // a cheer with more ms than this left is a big one (a merge, or unstuck)
const HEARD = {
  type(a, t0, t1, m) {
    m.keys ||= []; m.until ??= t0;
    while (m.until < t1) { for (const s of FOLEY.typingSchedule(hearRand, 6)) m.keys.push([m.until + s.dt, 'keyStroke', { kind: s.kind }]); m.until += 6; }
    const due = []; while (m.keys.length && m.keys[0][0] <= t1) due.push(m.keys.shift());
    return due;
  },
  read(a, t0, t1, m) {                                             // a page as it opens the book, then one now and then
    m.next ??= t0 + .6;                                            // after any cup it sets down first
    if (m.next > t1) return [];
    const t = m.next; m.next = Math.max(m.next, t0) + 5 + 4 * hearRand();
    return [[t, 'pageTurn', {}]];
  },
  walk(a, t0, t1, m) {
    const S = a.sprint, skidding = !!S?.skid, due = skidding && !m.skid ? [[t1, 'skid', {}]] : [];
    m.skid = skidding;
    if (S && (S.hold > 0 || skidding)) return due;                 // crouched to go, or sliding: the feet stay put
    const pace = S ? 'run' : 'walk';
    return due.concat(swingEnds(t0, t1, STRIDE[pace]).map(([t, foot]) => [t, 'footstep', { foot, pace, surface: groundUnder(a) }]));
  },
  pace: (a, t0, t1) => swingEnds(t0, t1, STRIDE.walk)              // softer as it slows to turn
    .map(([t, foot]) => [t, 'footstep', { foot, pace: 'walk', surface: groundUnder(a), gain: Math.abs(Math.cos(t * PACE_RATE)) }]).filter(c => c[2].gain > .25),
  shoot(a, t0, t1) {
    const h = hoops.find(h => h.player === a);
    if (!h) return [];
    const off = h.t - t1;
    return shotCues(h.make ? 'swish' : h.side > 0 ? 'rim' : 'board')
      .flatMap(([u, cue, opts]) => cycleAt(t0 + off, t1 + off, HOOP_PERIOD, u).map(t => [t - off, cue, opts]));
  },
  // A button each time the hand comes down on it. The machine's tune plays under it (hearTune).
  arcade: (a, t0, t1) => swingEnds(t0, t1, ARCADE_TAP, 2 * ARCADE_TAP).map(([t]) => [t, 'arcadeButton', {}]),
  // Waiting for permission: it clears its throat as its hand goes up, then knocks on the desk every 6 to 9 seconds.
  raise(a, t0, t1, m) {
    m.next ??= t1;
    if (m.next > t1) return [];
    const t = m.next, cue = m.asked ? 'knuckleTap' : 'throatClear';
    m.asked = true; m.next = Math.max(m.next, t0) + 6 + 3 * hearRand();
    return [[t, cue, {}]];
  },
  frazzled(a, t0, t1, m) {                                         // the same call failed again: a sigh every 5 to 8 seconds
    m.next ??= t1;
    if (m.next > t1) return [];
    const t = m.next; m.next = Math.max(m.next, t0) + 5 + 3 * hearRand();
    return [[t, 'sigh', {}]];
  },
  cheer(a, t0, t1, m) {                                            // once, as it jumps
    if (m.done) return [];
    m.done = true;
    return [[t1, 'cheer', { big: a.cheerUntil - performance.now() > HEAR_BIG_CHEER }]];
  },
};
// Each sound that asks for attention comes at most once in HEAR_NAG seconds of the agent's clock, even when its pose
// comes and goes in between (asked, answered, asked again), so one left in the background never nags. Different
// ones may follow each other: a cheer right after a sigh is the point.
const HEAR_NAG = 5;
const NAGGING = new Set(['throatClear', 'knuckleTap', 'sigh', 'cheer', 'sip']);
function nags(s, t, cue) {
  if (!NAGGING.has(cue)) return false;
  if (t - (s.nagAt[cue] ?? -Infinity) < HEAR_NAG) return true;
  s.nagAt[cue] = t;
  return false;
}
// What an agent does now and then, heard as it changes: what to watch (from the agent and its pose), and the sounds a
// change from `was` to `is` makes, as [seconds from now, cue, options]. A bus starts from what its agent is doing when
// you pick it, so it never replays something already done.
const SOFT_SEATS = ['sofa', 'beanbag', 'pouf', 'armchair'];
const HEAR_SETTLE = .1;                                            // the body sinks into a seat over about this long (pelvisY in motion.js)
const HEAR_SIP = .75;                                              // a sip reaches the lips about this far into its 1.7 s (a.fidget in motion.js)
const MOMENTS = {
  cup: { of: a => !!a.cupDown?.visible, cues: (was, is) => is ? [[0, 'cupSetDown', {}]] : [] },   // a takeaway coffee set down, to free the hands
  seat: { of: (a, pose) => !a.path.length && pose !== 'pace' && SOFT_SEATS.includes(a.spot?.type) ? a.spot.type : null,
    cues: (was, is) => [...was ? [[0, 'cushionRise', { seat: was }]] : [], ...is ? [[HEAR_SETTLE, 'cushionSit', { seat: is }]] : []] },
  // A sip from the cup in its hand or its own mug. (With neither, the hand comes up empty, and nothing is heard.)
  sip: { of: a => a.fidget === 'sip' && (a.hasMug || !!a.coffee?.visible), cues: (was, is) => is ? [[HEAR_SIP / speed, 'sip', {}]] : [] },
};
const momentsOf = (a, pose) => Object.fromEntries(Object.entries(MOMENTS).map(([k, M]) => [k, M.of(a, pose)]));
// The coffee machine while the agent waits at the bar (motion.js keeps its hands free meanwhile), then the cup lifted
// as it comes out. The machine plays on its own gain inside the agent's bus: an agent called away before the cup is out
// leaves the machine fading behind it, and picks up no cup.
function hearBrew(s, now, hear) {
  const a = s.a, brewing = !!a.brewing;
  if (brewing === s.brewing) return;
  s.brewing = brewing;
  if (brewing) {
    if (!hear) return;
    const v = s.brew = actx.createGain(); v.connect(s.gain);
    FOLEY.coffeeMachine(actx, v, now + HEAR_LEAD, { gain: 1, rng: hearRand });
    setTimeout(() => v.disconnect(), BREW_MS + 1000);
    return;
  }
  const v = s.brew; s.brew = null;
  if (!a.path.length && a.spot?.type === 'coffee') { if (hear) FOLEY.cupPickUp(actx, s.gain, now + HEAR_LEAD, { gain: 1, rng: hearRand }); }
  else if (v) { holdParam(v.gain, now); v.gain.linearRampToValueAtTime(0, now + .3); }
}
// The lift doors slide open when someone comes close and shut once nobody is near (boot.js moves them), and they're
// heard when an agent you're listening to is one of the people at them. An agent that leaves the office goes as the
// doors shut behind it, and its bus fades out, so the doors play through a copy of that bus held where it was.
let hearLift = { floor: null, by: [] };
function hearDoors(atLift, now) {
  const was = hearLift; hearLift = { floor: curFloor, by: atLift };
  if (was.floor !== curFloor || !was.by.length === !atLift.length || !hearOn() || !playsNow()) return;
  const open = atLift.length > 0, by = open ? atLift : was.by;
  const s = listening.find(s => s.state === 'focused' && by.includes(s.a)) || listening.find(s => by.includes(s.a));
  if (!s) return;
  const { gain, hz } = hearLevel(s, now), v = actx.createGain(), lp = actx.createBiquadFilter();
  v.gain.value = gain; lp.type = 'lowpass'; lp.Q.value = .5; lp.frequency.value = hz; v.connect(lp).connect(s.near);
  FOLEY[open ? 'doorOpen' : 'doorClose'](actx, v, now + HEAR_LEAD, { gain: 1, rng: hearRand });
  setTimeout(() => { v.disconnect(); lp.disconnect(); }, 1000);   // the bus it borrows stays up 1.5 s after it goes off
}
// The floors and the roof deck are planks, but the rugs muffle steps. Rugs never move, so their outlines are read off
// the scene once.
let hearRugs = null;
function groundUnder(a) {
  if (a.onRoof) return 'wood';
  hearRugs ||= scene.children.filter(o => o.isMesh && (o.material === mats.rug || o.material === mats.rug2)).map(o => new THREE.Box3().setFromObject(o));
  const p = worldPos(a);
  return hearRugs.some(b => p.x >= b.min.x && p.x <= b.max.x && p.z >= b.min.z && p.z <= b.max.z) ? 'carpet' : 'wood';
}

// Where an agent's sound can be. Focused comes forward on exponential ramps. Background and off recede on curves that
// slow as they arrive, the highs going first, as a sound does across a room. Times in seconds.
const HEAR_STATES = {
  focused: { gain: 1, hz: 16000, ramp: .3 },
  background: { gain: .15, hz: 700, gainTau: .6 / 2.5, hzTau: .6 / 3 },
  off: { gain: 1e-4, hz: 700, gainTau: .6 / 2.5, hzTau: .6 / 3, dropAfter: 1.5 },
};
const HEAR_HIDDEN = .2;                                            // every sound fades this fast while the tab is away, and back
// The agent you've selected is focused, and the one you had before it stays in the background. Each one's sound runs
// through its own bus: gain → lowpass → near (camera distance) → pan → master (the tab) → speakers.
const listening = [];                                              // [{ a, state, gain, lp, near, pan, pose, m, mixIn, move }]
let hearMaster = null;
const audible = () => !document.hidden || renderer.xr.isPresenting;
const playsNow = () => audible() && !soundMuted();                // away or muted, the voices run but play nothing
// Stops whatever a param was doing and holds it where it is now, so the next move starts there and never jumps.
// (Canceling alone would drop a ramp still under way and snap back to where it began.)
function holdParam(p, now) {
  if (p.cancelAndHoldAtTime) { p.cancelAndHoldAtTime(now); return; }
  const v = p.value; p.cancelScheduledValues(now); p.setValueAtTime(v, now);
}
// How loud a bus is and how far its filter is open at `now`, partway through the last move steer gave it.
function hearLevel(s, now) {
  const { at, from, to } = s.move, S = HEAR_STATES[to], dt = now - at;
  if (S.ramp) { const u = Math.min(1, dt / S.ramp); return { gain: from.gain * (S.gain / from.gain) ** u, hz: from.hz * (S.hz / from.hz) ** u }; }
  return { gain: S.gain + (from.gain - S.gain) * Math.exp(-dt / S.gainTau), hz: S.hz + (from.hz - S.hz) * Math.exp(-dt / S.hzTau) };
}
// Each move starts from where the last one has got to, worked out here rather than held: Chrome's cancelAndHoldAtTime
// holds 0 or a wrong level when it cuts into these curves, and a param's value stops updating while nothing sounds
// through the bus. Either way an agent you pick again would drop out of hearing for a moment.
function steer(s, state) {
  const S = HEAR_STATES[state], now = actx.currentTime, g = s.gain.gain, f = s.lp.frequency, from = hearLevel(s, now);
  s.state = state; s.move = { at: now, from, to: state };
  g.cancelScheduledValues(now); g.setValueAtTime(from.gain, now); f.cancelScheduledValues(now); f.setValueAtTime(from.hz, now);
  if (S.ramp) { g.exponentialRampToValueAtTime(S.gain, now + S.ramp); f.exponentialRampToValueAtTime(S.hz, now + S.ramp); }
  else { g.setTargetAtTime(S.gain, now, S.gainTau); f.setTargetAtTime(S.hz, now, S.hzTau); }
  if (state !== 'off') return;
  if (s.tune) fadeTune(s, now);
  listening.splice(listening.indexOf(s), 1);
  setTimeout(() => [s.gain, s.lp, s.near, s.pan].forEach(n => n?.disconnect()), S.dropAfter * 1000);
}
// The arcade machine's tune, while the agent plays: a quiet loop on its own gain, inside the agent's bus, so it
// recedes with the agent too. It keeps real time whatever the office's speed, and fades out over HEAR_TUNE_FADE when
// the agent stops playing. A coin drops into the game now and then.
const HEAR_TUNE_FADE = .8;
function hearTune(s, now, playing) {
  if (!playing) { if (s.tune) fadeTune(s, now); return; }
  if (!s.tune) {
    const v = actx.createGain(); v.gain.setValueAtTime(0, now); v.gain.linearRampToValueAtTime(1, now + .5); v.connect(s.gain);
    s.tune = { v, step: 0, next: now + HEAR_LEAD, coin: now + 3 + 6 * hearRand() };
  }
  const T = s.tune;
  T.next = Math.max(T.next, now + HEAR_LEAD);                       // after a stall, skip ahead rather than play the missed notes at once
  for (; T.next < now + .25; T.next += FOLEY.TUNE_STEP) {
    FOLEY.chiptune(actx, T.v, T.next, { step: T.step++, gain: 1, rng: hearRand });
    if (T.next >= T.coin) { FOLEY.coinBlip(actx, T.v, T.next, { gain: 1, rng: hearRand }); T.coin = T.next + 6 + 8 * hearRand(); }
  }
}
function fadeTune(s, now) {
  const v = s.tune.v; s.tune = null;
  holdParam(v.gain, now); v.gain.linearRampToValueAtTime(0, now + HEAR_TUNE_FADE);
  setTimeout(() => v.disconnect(), (HEAR_TUNE_FADE + .2) * 1000);
}
function hearOut() {
  if (!hearMaster) { hearMaster = actx.createGain(); hearMaster.connect(soundOut); }
  return hearMaster;
}
function listenTo(a) {
  hearOut();
  const now = actx.currentTime, gain = actx.createGain(), lp = actx.createBiquadFilter(), near = actx.createGain(), pan = actx.createStereoPanner ? actx.createStereoPanner() : null;
  lp.type = 'lowpass'; lp.Q.value = .5;
  gain.gain.setValueAtTime(HEAR_STATES.background.gain, now); lp.frequency.setValueAtTime(HEAR_STATES.background.hz, now);   // it comes into focus from across the room
  gain.connect(lp).connect(near).connect(pan || hearMaster); pan?.connect(hearMaster);
  const s = { a, state: null, gain, lp, near, pan, pose: null, m: {}, mixIn: 0, nagAt: {}, seen: momentsOf(a, animationPose(a, a.path.length > 0)), tune: null,
    brewing: !!a.brewing, brew: null, move: { at: now, from: HEAR_STATES.background, to: 'background' } };
  mixHearing(s, now, true); listening.push(s);
  return s;
}
// atLift: the agents at the lift doors this frame, on the floor on show.
function hearSelected(dt, sdt, atLift) {
  // Muted, the audio is stopped on purpose (setMuted), but the voices still run below, so they hold no sounds back.
  if (!actx || actx.state !== 'running' && !soundMuted()) { hearLift = { floor: curFloor, by: atLift }; return; }
  hearDoors(atLift, actx.currentTime);                          // first: an agent that just left is still listened to
  const want = hearOn() ? selected : null, focused = listening.find(s => s.state === 'focused');
  for (const s of listening.slice()) if (!hearOn() || !agents.includes(s.a) || s.a !== want && (s.a.gone || s.a.exiting)) steer(s, 'off');
  if ((focused?.a || null) !== want) {
    for (const s of listening.slice()) if (s.state === 'background' && s.a !== want) steer(s, 'off');
    if (focused?.state === 'focused') steer(focused, 'background');
    if (want) steer(listening.find(s => s.a === want) || listenTo(want), 'focused');
  }
  // With the tab away or the sounds muted the voices still run, so nothing piles up to play all at once on the way back.
  const now = actx.currentTime, hear = playsNow();
  for (const s of listening) {
    const a = s.a, pose = animationPose(a, a.path.length > 0), seen = momentsOf(a, pose);
    if (hear && (s.mixIn -= dt) <= 0) { s.mixIn = .1; mixHearing(s, now); }
    if (pose !== s.pose) { s.pose = pose; s.m = {}; }
    const due = HEARD[pose] && sdt ? HEARD[pose](a, a.animT - sdt, a.animT, s.m) : [];
    const moments = Object.keys(MOMENTS).flatMap(k => seen[k] === s.seen[k] ? [] : MOMENTS[k].cues(s.seen[k], seen[k]));
    s.seen = seen;
    hearBrew(s, now, hear);
    if (!hear) continue;
    for (const [d, cue, opts] of moments) if (!nags(s, a.animT + d * speed, cue)) FOLEY[cue](actx, s.gain, now + HEAR_LEAD + d, { gain: 1, rng: hearRand, ...opts });
    for (const [t, cue, opts] of due) if (!nags(s, t, cue)) FOLEY[cue](actx, s.gain, Math.max(now, now + HEAR_LEAD + (t - a.animT) / speed), { gain: 1, rng: hearRand, ...opts });
    hearTune(s, now, pose === 'arcade');
  }
}
// Closer is louder, and the sound leans toward the side of the screen the agent is on. An agent off screen sounds far
// away. In VR the page can't tell where you look, so it plays straight ahead.
const hearPos = new THREE.Vector3();
function mixHearing(s, now, at) {
  let near = HEAR_FAR, side = 0;
  if (renderer.xr.isPresenting) near = 1;
  else if (s.a.g.visible) {
    hearPos.copy(worldPos(s.a)); near = clamp(14 / camera.position.distanceTo(hearPos), HEAR_FAR, 1);
    side = clamp(hearPos.project(camera).x, -1, 1) * .6;
  }
  if (at) { s.near.gain.value = HEAR_GAIN * near; if (s.pan) s.pan.pan.value = side; return; }
  s.near.gain.setTargetAtTime(HEAR_GAIN * near, now, .1);
  s.pan?.pan.setTargetAtTime(side, now, .1);
}
document.addEventListener('visibilitychange', () => {
  if (!hearMaster) return;
  const g = hearMaster.gain, now = actx.currentTime;
  holdParam(g, now); g.linearRampToValueAtTime(audible() ? 1 : 0, now + HEAR_HIDDEN);
});
$('#opt-hear').checked = hearOn();
$('#opt-hear').onchange = e => { uiPrefs.hear = e.target.checked; saveUi(); if (e.target.checked) audio(); };

// Customize → Sounds plays a few seconds of each sound on its own, as loud as an agent you've selected near the camera.
// The same voices and rhythms make them as in the office, and they go out through the speaker button like the rest.
// Each gives [seconds from now, cue, options]; a 'chime' cue is a chime's notes.
const strides = (pace, surface, until) => swingEnds(0, until, STRIDE[pace]).map(([t, foot]) => [t, 'footstep', { foot, pace, surface }]);
const SOUND_TRIALS = {
  typing: () => FOLEY.typingSchedule(hearRand, 2.5).map(s => [s.dt, 'keyStroke', { kind: s.kind }]),
  walking: () => strides('walk', 'wood', 2.5),
  rug: () => strides('walk', 'carpet', 2.5),
  running: () => [...strides('run', 'wood', 1.8), [1.9, 'skid', {}]],
  page: () => [[.1, 'pageTurn', {}], [1.5, 'pageTurn', {}]],
  cup: () => [[.1, 'cupSetDown', {}]],
  door: () => [[.1, 'doorOpen', {}], [1.6, 'doorClose', {}]],
  coffee: () => [[.1, 'coffeeMachine', {}], [.1 + BREW_MS / 1000, 'cupPickUp', {}]],
  sofa: () => [[.1, 'cushionSit', { seat: 'sofa' }], [1.6, 'cushionRise', { seat: 'sofa' }]],
  beanbag: () => [[.1, 'cushionSit', { seat: 'beanbag' }], [1.6, 'cushionRise', { seat: 'beanbag' }]],
  basketball: () => ['swish', 'rim'].flatMap((result, i) => shotCues(result).map(([u, cue, o]) => [(i + u - .3) * HOOP_PERIOD, cue, o])),
  arcade: () => [...swingEnds(0, 2.5, ARCADE_TAP, 2 * ARCADE_TAP).map(([t]) => [t, 'arcadeButton', {}]),
    ...Array.from({ length: Math.ceil(2.5 / FOLEY.TUNE_STEP) }, (_, step) => [step * FOLEY.TUNE_STEP, 'chiptune', { step }]), [1.4, 'coinBlip', {}]],
  waiting: () => [[.1, 'throatClear', {}], [1.3, 'knuckleTap', {}]],
  stuck: () => [[.1, 'sigh', {}]],
  cheer: () => [[.1, 'cheer', {}], [1.6, 'cheer', { big: true }]],
  sip: () => [[.1, 'sip', {}]],
  chime: () => [[0, 'chime', { kind: 'needs' }], [1.4, 'chime', { kind: 'done' }]],
};
let soundTrial = null;                                             // the bus of the sound being tried; the next one fades it out
function trySound(name) {
  if (soundMuted() || !audio()) return;                            // the panel says sounds are muted
  const now = actx.currentTime, at = now + HEAR_LEAD, chimes = name === 'chime', old = soundTrial;
  if (old) { holdParam(old.gain, now); old.gain.linearRampToValueAtTime(0, now + .2); setTimeout(() => old.disconnect(), 400); }
  const bus = soundTrial = actx.createGain();
  bus.gain.value = chimes ? 1 : HEAR_GAIN; bus.connect(chimes ? soundOut : hearOut());
  for (const [t, cue, o] of SOUND_TRIALS[name]()) {
    if (cue === 'chime') chimeNotes(o.kind, CHIME_HZ, at + t, bus);
    else FOLEY[cue](actx, bus, at + t, { gain: 1, rng: hearRand, ...o });
  }
}
document.querySelectorAll('[data-try]').forEach(b => { b.onclick = () => trySound(b.dataset.try); });
