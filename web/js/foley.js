/* ---------- foley: the sounds an agent makes at work ---------- */
// Each sound is made on the spot with Web Audio (shaped noise and short tones), so there are no sound files.
// Every cue is (ctx, dest, t, opts): it plays into dest at time t on ctx's clock (a past t plays now). opts.gain
// scales it (1 is its usual level in the office) and opts.rng (0 to 1) varies it a little each time, so no two keys
// or steps sound quite the same. This file only makes the sounds. hear.js decides which ones play and when, so it can
// be swapped on its own. The keyboard, steps, page and cup were designed in a sound lab and picked by ear; the games
// corner's sounds were not.
const FOLEY = (() => {
  /* the keyboard: a cushioned board, soft at both ends of each stroke */
  // Each stroke plays three grains: the key touching down, bottoming out, and coming back up. Times in ms, bands in Hz;
  // modes are the board's resonances as [Hz, level, decay ms].
  const KEY_PARTS = {
    contact: { rise: 2.3, decay: 3.4, length: 13, band: [430, 2400], noise: .72 },
    bottom: { rise: 3.2, decay: 7.4, length: 32, band: [270, 1750], noise: .32, modes: [[285, .39, 12], [505, .21, 7.5], [925, .07, 4]] },
    release: { rise: 2.5, decay: 4.4, length: 17, band: [360, 2150], noise: .66 },
  };
  const KEY_TONE = { brightness: 2300, contact: .37, release: .23 }, GRAINS = 16;
  const KEYS = {
    key: { pitch: 1, brightness: 1, level: 1, down: 0, hold: 0 },
    space: { pitch: .74, brightness: .8, level: 1.09, down: .003, hold: .013 },
    enter: { pitch: .87, brightness: .93, level: 1.06, down: .002, hold: .009 },
    backspace: { pitch: .95, brightness: .97, level: .89, down: 0, hold: -.009 },
  };
  const raisedCosine = x => .5 - .5 * Math.cos(Math.PI * Math.min(1, x));
  // A two-pole Butterworth filter, run by hand over each grain while it is made.
  function butterworth(rate, freq, high) {
    const w = 2 * Math.PI * Math.min(freq, rate * .45) / rate, cos = Math.cos(w), alpha = Math.sin(w) / Math.SQRT2, a0 = 1 + alpha;
    const a1 = -2 * cos / a0, a2 = (1 - alpha) / a0, b0 = (high ? 1 + cos : 1 - cos) / (2 * a0), b1 = (high ? -2 : 2) * b0;
    let z1 = 0, z2 = 0;
    return x => { const y = b0 * x + z1; z1 = b1 * x - a1 * y + z2; z2 = b0 * x - a2 * y; return y; };
  }
  function makeGrains(ctx, shape, random) {
    const rate = ctx.sampleRate, length = Math.ceil(shape.length * rate / 1000);
    const stride = length + Math.ceil(.005 * rate);                 // silence between grains lets each one's filter settle
    const buffer = ctx.createBuffer(1, stride * GRAINS, rate), out = buffer.getChannelData(0), env = new Float32Array(length);
    let envSum = 0;
    for (let i = 0; i < length; i++) {
      const ms = i * 1000 / rate, left = (length - 1 - i) * 1000 / rate;
      env[i] = raisedCosine(ms / shape.rise) * Math.exp(-Math.max(0, ms - shape.rise) / shape.decay) * raisedCosine(left / (shape.length * .28));
      envSum += env[i];
    }
    for (let g = 0; g < GRAINS; g++) {
      const from = g * stride, high = butterworth(rate, shape.band[0], true), low = butterworth(rate, shape.band[1], false);
      const modes = (shape.modes ?? []).map(([f, level, decay]) => ({ w: 2 * Math.PI * f * (.96 + .08 * random()) / rate, phase: (random() - .5) * Math.PI, level, decay: decay * rate / 1000 }));
      const noise = () => low(high(2 * random() - 1));
      let sum = 0;
      for (let i = 0; i < stride - length; i++) noise();
      for (let i = 0; i < length; i++) {
        let v = shape.noise * noise();
        for (const m of modes) v += m.level * Math.exp(-i / m.decay) * Math.sin(i * m.w + m.phase);
        out[from + i] = v * env[i]; sum += out[from + i];
      }
      const bias = sum / envSum;                                    // takes out the pulse's DC without a step at either end
      for (let i = 0; i < length; i++) out[from + i] -= bias * env[i];
    }
    return { buffer, duration: stride / rate };
  }
  // The grains are made once per audio context, from their own fixed random numbers.
  const banks = new WeakMap();
  function bankFor(ctx) {
    let bank = banks.get(ctx);
    if (!bank) {
      let s = 0x2545f491; const random = () => (s = (Math.imul(1664525, s) + 1013904223) >>> 0) / 4294967296;
      bank = { contact: makeGrains(ctx, KEY_PARTS.contact, random), bottom: makeGrains(ctx, KEY_PARTS.bottom, random), release: makeGrains(ctx, KEY_PARTS.release, random) };
      banks.set(ctx, bank);
    }
    return bank;
  }
  function playGrain(ctx, dest, bank, at, pitch, level, rng, done) {
    const src = ctx.createBufferSource(), v = ctx.createGain();
    src.buffer = bank.buffer; src.playbackRate.value = pitch; v.gain.value = level;
    src.connect(v); v.connect(dest);
    src.onended = () => { src.onended = null; src.disconnect(); v.disconnect(); src.buffer = null; done(); };
    src.start(at, Math.floor(rng() * GRAINS) * bank.duration, bank.duration);
  }
  function keyStroke(ctx, dest, t, { kind = 'key', gain = 1, rng = Math.random } = {}) {
    const level = Math.min(1, Math.max(0, gain)) * .36;
    if (!level) return;
    const k = KEYS[kind] || KEYS.key, bank = bankFor(ctx), t0 = Math.max(t, ctx.currentTime);
    const pitch = k.pitch * (.91 + .18 * rng()), strength = level * k.level * (.75 + .43 * rng());
    const bottomAt = t0 + .006 + .008 * rng() + k.down, releaseAt = bottomAt + .036 + .038 * rng() + k.hold;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass'; filter.frequency.value = Math.min(KEY_TONE.brightness * k.brightness * (.78 + .44 * rng()), ctx.sampleRate * .45);
    filter.Q.value = -3; filter.connect(dest);
    let left = 3; const done = () => { if (--left === 0) filter.disconnect(); };
    playGrain(ctx, filter, bank.contact, t0, pitch * (1.03 + .12 * rng()), strength * KEY_TONE.contact * (.81 + .35 * rng()), rng, done);
    playGrain(ctx, filter, bank.bottom, bottomAt, pitch, strength, rng, done);
    playGrain(ctx, filter, bank.release, releaseAt, pitch * (.97 + .2 * rng()), strength * KEY_TONE.release * (.74 + .37 * rng()), rng, done);
  }
  // Typing as a person does it: words in bursts at a pace that changes now and then, a pause between bursts and at the
  // end of a line, and now and then a typo taken back with backspace. Each stroke's dt is its time in seconds from the
  // start, and every stroke comes before `seconds` is up.
  const WORD_LENGTHS = [2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 10];
  function typingSchedule(rng = Math.random, seconds = 4) {
    if (!Number.isFinite(seconds) || seconds <= 0) return [];
    const out = [];
    let dt = .08 + .09 * rng(), pace = .105 + .046 * rng(), burst = 2 + Math.floor(5 * rng()), line = 7 + Math.floor(10 * rng());
    const keyGap = () => pace * (.55 + .45 * rng() + .55 * rng());
    const add = (kind, gap) => { if (dt < seconds) out.push({ dt, kind }); dt += gap; };
    while (dt < seconds) {
      const length = WORD_LENGTHS[Math.floor(rng() * WORD_LENGTHS.length)];
      for (let i = 0; i < length; i++) add('key', keyGap());
      if (rng() < .095) {
        const n = rng() < .7 ? 1 : 2 + Math.floor(2 * rng());
        for (let i = 0; i < n; i++) add('key', i === n - 1 ? .15 + .13 * rng() : keyGap());
        for (let i = 0; i < n; i++) add('backspace', i === n - 1 ? .095 + .075 * rng() : .055 + .045 * rng());
        for (let i = 0; i < n; i++) add('key', keyGap());
      }
      line--; burst--;
      if (line === 0) { add('enter', .52 + .42 * rng()); line = 7 + Math.floor(10 * rng()); burst = 0; }
      else add('space', burst === 0 ? .39 + .56 * rng() : .11 + .1 * rng());
      if (burst === 0) { burst = 2 + Math.floor(5 * rng()); pace = .105 + .046 * rng(); }
    }
    return out;
  }

  /* steps, pages and the rest: shaped noise and short tones */
  // Two seconds of noise per audio context, from fixed random numbers; each sound starts at a different point in it.
  const noises = new WeakMap();
  function noiseBuffer(ctx) {
    let b = noises.get(ctx);
    if (!b) {
      b = ctx.createBuffer(1, 2 * ctx.sampleRate, ctx.sampleRate);
      const d = b.getChannelData(0); let s = 0x51a8c431;
      for (let i = 0; i < d.length; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; d[i] = s / 0x80000000 - 1; }
      noises.set(ctx, b);
    }
    return b;
  }
  // Up from silence, down to 2.5% and then to silence, so no layer starts or ends with a click.
  function envelope(ctx, dest, t, rise, dur, peak) {
    const v = ctx.createGain(), g = v.gain, end = t + dur;
    g.value = 0; g.setValueAtTime(0, t); g.linearRampToValueAtTime(peak, t + rise);
    g.exponentialRampToValueAtTime(peak * .025, end - .009); g.linearRampToValueAtTime(0, end);
    v.connect(dest);
    return v;
  }
  // Filtered noise. `to` sweeps the filter over the sound; `cut` rolls off the highs above it.
  function noise(ctx, dest, t, { dur, rise, peak, type, freq, to, q, cut, rng }) {
    const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), v = envelope(ctx, dest, t, rise, dur, peak);
    src.buffer = noiseBuffer(ctx); f.type = type; f.frequency.value = freq; f.Q.value = q;
    if (to) { f.frequency.setValueAtTime(freq, t); f.frequency.exponentialRampToValueAtTime(to, t + dur); }
    src.connect(f);
    const roll = cut ? ctx.createBiquadFilter() : null;
    if (roll) { roll.type = 'lowpass'; roll.frequency.value = cut; roll.Q.value = -3; f.connect(roll); roll.connect(v); } else f.connect(v);
    src.addEventListener('ended', () => { src.disconnect(); f.disconnect(); roll?.disconnect(); v.disconnect(); }, { once: true });
    src.start(t, rng() * (src.buffer.duration - dur)); src.stop(t + dur);
  }
  // A short tone that falls in pitch: a body or a board ringing after a hit. `cut` rolls off its highs, for the
  // arcade's square waves.
  function tone(ctx, dest, t, { dur, peak, freq, to = freq * .83, rise = .006, type = 'sine', cut }) {
    const o = ctx.createOscillator(), v = envelope(ctx, dest, t, rise, dur, peak);
    o.type = type; o.frequency.setValueAtTime(freq, t); o.frequency.exponentialRampToValueAtTime(to, t + dur);
    const roll = cut ? ctx.createBiquadFilter() : null;
    if (roll) { roll.type = 'lowpass'; roll.frequency.value = cut; roll.Q.value = .5; o.connect(roll).connect(v); } else o.connect(v);
    o.addEventListener('ended', () => { o.disconnect(); roll?.disconnect(); v.disconnect(); }, { once: true });
    o.start(t); o.stop(t + dur);
  }
  // A heel strike (low noise and the body's weight) and then the toe rolling down, while the heel still rings.
  // Carpet is quieter, duller and shorter; concrete is brighter. Left and right feet differ a little, as people's do.
  const GROUND = {
    wood: { body: 137, weight: .44, heel: 620, toe: 1340, tail: .093, level: 1 },
    carpet: { body: 92, weight: .35, heel: 300, toe: 720, tail: .071, level: .6 },
    concrete: { body: 170, weight: .34, heel: 980, toe: 2050, tail: .08, level: .96 },
  };
  function footstep(ctx, dest, t, { foot = 'L', pace = 'walk', surface = 'wood', gain = 1, rng = Math.random } = {}) {
    if (gain <= 0) return;
    t = Math.max(t, ctx.currentTime);
    const g = GROUND[surface] || GROUND.wood, run = pace === 'run', left = foot === 'L', soft = surface === 'carpet';
    const force = gain * g.level * (run ? 1.2 : 1) * (left ? 1.025 : .975) * (.86 + rng() * .28);
    const pitch = (left ? .965 : 1.035) * (.9 + rng() * .2), roll = (run ? .03 : .045) + rng() * .014, dur = g.tail * (run ? .85 : 1) * (.92 + rng() * .16);
    noise(ctx, dest, t, { dur, rise: soft ? .011 : .006, peak: force * .7, type: 'lowpass', freq: g.heel * pitch, q: .8, rng });
    tone(ctx, dest, t, { dur, peak: force * g.weight, freq: g.body * pitch * (run ? 1.06 : 1) });
    noise(ctx, dest, t + roll, { dur: dur * .92, rise: soft ? .013 : .009, peak: force * (.32 + rng() * .12), type: 'lowpass', freq: g.toe * pitch * (run ? 1.08 : 1), q: .9, rng });
  }
  // The page flexes, then brushes the stack under it.
  function pageTurn(ctx, dest, t, { gain = 1, rng = Math.random } = {}) {
    if (gain <= 0) return;
    t = Math.max(t, ctx.currentTime);
    const force = gain * (.87 + rng() * .26), tint = .83 + rng() * .34, settle = .077 + rng() * .029;
    noise(ctx, dest, t, { dur: .182, rise: .028, peak: force * .46, type: 'bandpass', freq: 1750 * tint, q: .87, cut: 3100 * tint, rng });
    noise(ctx, dest, t + settle, { dur: .122, rise: .012, peak: force * .3, type: 'bandpass', freq: 1220 * tint, q: .9, cut: 2400 * tint, rng });
  }
  // A takeaway cup put down: a dull paper tap, a short table tone, then the lid settling.
  function cupSetDown(ctx, dest, t, { gain = 1, rng = Math.random } = {}) {
    if (gain <= 0) return;
    t = Math.max(t, ctx.currentTime);
    const force = gain * (.86 + rng() * .28), tint = .9 + rng() * .2;
    noise(ctx, dest, t, { dur: .055, rise: .004, peak: force * .72, type: 'lowpass', freq: 2100 * tint, q: .67, rng });
    tone(ctx, dest, t, { dur: .048, peak: force * .28, freq: 410 * tint });
    noise(ctx, dest, t + .017 + rng() * .012, { dur: .038, rise: .005, peak: force * .22, type: 'bandpass', freq: 1390 * tint, q: 1.25, rng });
  }
  // Sliding into the chair after a sprint: soles scraping the floor, and a squeak of rubber that wobbles.
  function skid(ctx, dest, t, { gain = 1, rng = Math.random } = {}) {
    if (gain <= 0) return;
    t = Math.max(t, ctx.currentTime);
    const force = gain * (.9 + rng() * .2);
    noise(ctx, dest, t, { dur: .4, rise: .02, peak: force * .2, type: 'bandpass', freq: 2400, to: 800, q: 1.4, rng });
    const o = ctx.createOscillator(), wob = ctx.createOscillator(), depth = ctx.createGain(), f = ctx.createBiquadFilter(), v = envelope(ctx, dest, t, .03, .32, force * .05);
    o.type = 'triangle'; o.frequency.setValueAtTime(1650 * (.94 + rng() * .12), t); o.frequency.exponentialRampToValueAtTime(1150, t + .3);
    wob.frequency.value = 28; depth.gain.value = 45; wob.connect(depth).connect(o.frequency);
    f.type = 'bandpass'; f.frequency.value = 1500; f.Q.value = 4; o.connect(f).connect(v);
    o.addEventListener('ended', () => [o, wob, depth, f, v].forEach(n => n.disconnect()), { once: true });
    o.start(t); wob.start(t); o.stop(t + .32); wob.stop(t + .32);
  }

  /* the games corner */
  // The ball leaving the hands: fingertips brushing off the leather.
  function ballRelease(ctx, dest, t, { gain = 1, rng = Math.random } = {}) {
    if (gain <= 0) return;
    t = Math.max(t, ctx.currentTime);
    const force = gain * (.85 + rng() * .3), tint = .9 + rng() * .2;
    noise(ctx, dest, t, { dur: .09, rise: .025, peak: force * .5, type: 'bandpass', freq: 900 * tint, to: 1700 * tint, q: .9, rng });
  }
  // The ball at the hoop: a swish through the net, a clang off the rim (a thud, then the steel ringing), or a dull
  // thud on the backboard.
  function hoopShot(ctx, dest, t, { result = 'swish', gain = 1, rng = Math.random } = {}) {
    if (gain <= 0) return;
    t = Math.max(t, ctx.currentTime);
    const force = gain * (.9 + rng() * .2), tint = .96 + rng() * .08;
    if (result === 'swish') {
      noise(ctx, dest, t, { dur: .3, rise: .05, peak: force * .7, type: 'bandpass', freq: 2600 * tint, to: 5200 * tint, q: .6, rng });
      noise(ctx, dest, t + .05, { dur: .18, rise: .02, peak: force * .19, type: 'highpass', freq: 5000, q: .7, rng });
      return;
    }
    if (result === 'board') {
      tone(ctx, dest, t, { dur: .16, peak: force * .44, freq: 118 * tint, to: 92 * tint, rise: .003 });
      noise(ctx, dest, t, { dur: .07, rise: .003, peak: force * .36, type: 'lowpass', freq: 900 * tint, q: .7, rng });
      tone(ctx, dest, t, { dur: .25, peak: force * .06, freq: 240 * tint, to: 230 * tint, rise: .004 });
      return;
    }
    noise(ctx, dest, t, { dur: .04, rise: .002, peak: force * .5, type: 'lowpass', freq: 1500 * tint, q: .7, rng });
    for (const [f, p, d] of [[520, .3, .45], [1240, .16, .3], [2210, .08, .2], [3150, .04, .12]])
      tone(ctx, dest, t, { dur: d, peak: force * p, freq: f * tint, to: f * tint * .995, rise: .002 });
  }
  // The ball dropping onto the return chute with a hollow bounce, then rolling down it.
  function chuteBounce(ctx, dest, t, { gain = 1, rng = Math.random } = {}) {
    if (gain <= 0) return;
    t = Math.max(t, ctx.currentTime);
    const force = gain * (.85 + rng() * .3), tint = .92 + rng() * .16;
    tone(ctx, dest, t, { dur: .13, peak: force * .5, freq: 170 * tint, to: 120 * tint, rise: .003 });
    noise(ctx, dest, t, { dur: .05, rise: .003, peak: force * .4, type: 'lowpass', freq: 700 * tint, q: .7, rng });
    noise(ctx, dest, t + .06, { dur: .34, rise: .08, peak: force * .12, type: 'lowpass', freq: 260, q: .7, rng });
  }
  // The scoreboard counting a basket: a short bleep, two notes up.
  function scoreBleep(ctx, dest, t, { gain = 1 } = {}) {
    if (gain <= 0) return;
    t = Math.max(t, ctx.currentTime);
    tone(ctx, dest, t, { dur: .06, peak: gain * .3, freq: 1318.5, to: 1318.5, rise: .003, type: 'square', cut: 4000 });
    tone(ctx, dest, t + .065, { dur: .1, peak: gain * .3, freq: 1760, to: 1760, rise: .003, type: 'square', cut: 4000 });
  }
  // An arcade button: the microswitch under it, and the plastic it sits in.
  function arcadeButton(ctx, dest, t, { gain = 1, rng = Math.random } = {}) {
    if (gain <= 0) return;
    t = Math.max(t, ctx.currentTime);
    const force = gain * (.75 + rng() * .5), tint = .9 + rng() * .2;
    noise(ctx, dest, t, { dur: .022, rise: .001, peak: force * .5, type: 'bandpass', freq: 2600 * tint, q: 2.5, rng });
    tone(ctx, dest, t, { dur: .03, peak: force * .12, freq: 750, to: 520, rise: .002 });
  }
  // The arcade machine's tune: a loop of four bars (A minor, F, C, G) at 132 beats a minute, as eighth notes. Each call
  // plays step `step` of it: a triangle bass that jumps octaves, and a square lead on the beats. Both are rolled off
  // above 1.8 kHz, so it stays a soft bed under the buttons.
  const TUNE = { step: 60 / 132 / 2, bass: [45, 41, 48, 43], lead: [[76, 72, 69, 72], [77, 72, 69, 72], [76, 72, 67, 72], [74, 71, 67, 71]] };
  const midi = n => 440 * 2 ** ((n - 69) / 12);
  function chiptune(ctx, dest, t, { step = 0, gain = 1 } = {}) {
    if (gain <= 0) return;
    t = Math.max(t, ctx.currentTime);
    const i = step % 32, bar = i >> 3, bass = midi(TUNE.bass[bar] + 12 * (i % 2)), S = TUNE.step;
    tone(ctx, dest, t, { dur: S * .9, peak: gain * .5, freq: bass, to: bass, rise: .004, type: 'triangle', cut: 1800 });
    if (i % 2) return;
    const lead = midi(TUNE.lead[bar][i >> 1 & 3]);
    tone(ctx, dest, t, { dur: S * 1.6, peak: gain * .12, freq: lead, to: lead, rise: .004, type: 'square', cut: 1800 });
  }
  // A coin, now and then, in the game: two quick notes up.
  function coinBlip(ctx, dest, t, { gain = 1 } = {}) {
    if (gain <= 0) return;
    t = Math.max(t, ctx.currentTime);
    tone(ctx, dest, t, { dur: .07, peak: gain * .3, freq: 987.8, to: 987.8, rise: .003, type: 'square', cut: 3000 });
    tone(ctx, dest, t + .07, { dur: .3, peak: gain * .3, freq: 1318.5, to: 1318.5, rise: .003, type: 'square', cut: 3000 });
  }

  // How loud each sound is next to the others, so a gain of 1 is its usual level in the office.
  const LEVEL = { keyStroke: 1, footstep: .3, pageTurn: .75, cupSetDown: .4, skid: 1,
    ballRelease: .5, hoopShot: .3, chuteBounce: .22, scoreBleep: .16, arcadeButton: .8, chiptune: .06, coinBlip: .11 };
  const leveled = (cue, f) => (ctx, dest, t, o = {}) => f(ctx, dest, t, { ...o, gain: (o.gain ?? 1) * LEVEL[cue] });
  const cues = { keyStroke, footstep, pageTurn, cupSetDown, skid, ballRelease, hoopShot, chuteBounce, scoreBleep, arcadeButton, chiptune, coinBlip };
  return { typingSchedule, TUNE_STEP: TUNE.step, ...Object.fromEntries(Object.entries(cues).map(([k, f]) => [k, leveled(k, f)])) };
})();
