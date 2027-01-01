/* MINE — procedural audio (Tier 3 Stage 1).
   Web Audio only: oscillators + one noise buffer, so there are no sample files,
   no build step and nothing to download. Everything is feature-detected — with
   no AudioContext (Node in test/smoke.js, a browser that blocks it) every entry
   point is a silent no-op and `MC.audio.ok` stays false (R1). */
window.MC = window.MC || {};
(function (MC) {
  "use strict";

  // ---- mix plan ----
  // R2: a footstep sits at 0.10 of full scale; it repeats constantly, so it has
  // to stay well under the break/place hits. MASTER is headroom for overlap.
  const MASTER = 0.6;
  // T-20 master low-pass cutoffs. Dry passes everything a browser will let a
  // BiquadFilter pass; wet keeps only the low rumble, roughly the band that
  // survives a head-underwater listen. 20 kHz is above the audible range, so the
  // dry path is audibly identical to having no filter at all.
  const MUFFLE_DRY = 20000, MUFFLE_WET = 700;
  const VOL = { step: 0.10, brk: 0.16, place: 0.14, air: 0.035,
                water: 0.05, drip: 0.05, rain: 0.05, thunder: 0.22, voice: 0.13 };
  // NF-12: how many sources may be sounding at once. A hit is a source, so a
  // bench run that fires a break every frame would otherwise stack hundreds of
  // them: not louder, just distortion on cheap hardware. Over the ceiling a hit
  // is dropped - the ambience keeps playing, which is the part you notice.
  const VOICE_MAX = 24;

  // Envelope (D1): attack 0.01s, decay to silence, release 0.05s.
  const ATTACK = 0.01, RELEASE = 0.05;

  // ---- material recipes, keyed by block name ----
  // freq  = resonance of the footstep (plan: stone 800, grass 400, sand 200)
  // q     = bandpass Q on the noise burst: hard materials ring, soft ones thud
  // decay = seconds of audible tail
  // tone  = how much of the hit is the sine body vs. the filtered noise
  const RECIPE = {
    Stone:   { freq: 800, q: 7.0, decay: 0.09, tone: 0.35 },
    Bedrock: { freq: 700, q: 8.0, decay: 0.10, tone: 0.40 },
    Brick:   { freq: 640, q: 6.5, decay: 0.09, tone: 0.35 },
    Glass:   { freq: 1600, q: 9.0, decay: 0.14, tone: 0.30 },
    Planks:  { freq: 420, q: 3.0, decay: 0.11, tone: 0.55 },
    Wood:    { freq: 380, q: 2.6, decay: 0.12, tone: 0.60 },
    Grass:   { freq: 400, q: 1.4, decay: 0.07, tone: 0.15 },
    Leaves:  { freq: 300, q: 1.1, decay: 0.06, tone: 0.10 },
    Dirt:    { freq: 300, q: 1.6, decay: 0.08, tone: 0.25 },
    Sand:    { freq: 200, q: 1.0, decay: 0.09, tone: 0.10 },
    Snow:    { freq: 240, q: 0.9, decay: 0.10, tone: 0.08 },
    Water:   { freq: 260, q: 1.2, decay: 0.16, tone: 0.20 },
    // biome blocks (Stage 4). Cactus is fibrous: a soft thud with a little more
    // of the sine body than a leaf. Spruce reads as Wood, spruce needles as
    // oak leaves — the player hears a different material, not a different species.
    Cactus:       { freq: 340, q: 1.7, decay: 0.09, tone: 0.32 },
    Spruce:       { freq: 360, q: 2.4, decay: 0.12, tone: 0.60 },
    SpruceLeaves: { freq: 290, q: 1.1, decay: 0.06, tone: 0.10 }
  };
  const FALLBACK = "Stone";

  // Block id -> recipe. Pure, so test/smoke.js can pin the mapping without an
  // AudioContext (and so a block with no entry still makes a sensible sound).
  function recipeOf(id) {
    const b = MC.BLOCKS[id];
    const name = b && b.name;
    return RECIPE[name] || RECIPE[FALLBACK];
  }

  function Audio() {
    this.ctx = null;
    this.master = null;
    this.filter = null;          // T-20: the low-pass between master and the speakers
    this.muffle = 0;             // 0 = air, 1 = underwater. Tracked with or without a context.
    this.ok = false;             // a real AudioContext is live
    this.supported = !!(window.AudioContext || window.webkitAudioContext);
    this.muted = false;
    // T-18: a 0..1 volume the player controls. 1 means MASTER, so a save from
    // before this key existed sounds exactly as it did.
    this.volume = 1;
    this.noise = null;           // one shared 2s white-noise buffer
    this.air = null;             // ambient wind voice { src, lp, gain }
    this.airLevel = 0;
    // NF-12: the other two layers of the world. Each is one looping source held
    // open for the whole session, not a voice per frame.
    this.water = null;           // { src, lp, gain }
    this.waterLevel = 0;
    this.cave = false;           // underground: schedule drips
    this.dripTimer = 0;
    this.voices = 0;             // live sources (NF-12)
    this.last = null;            // { what, name } of the last request (for tests)
    this.ambience = "meadow";     // NF-13: the biome the wind is playing
    this.stats = { ambience: "meadow", step: 0, brk: 0, place: 0, land: 0, air: 0,
                   water: 0, drip: 0, cave: 0, voices: 0, dropped: 0, max: VOICE_MAX };
  }

  // Create the context lazily: browsers refuse to start one outside a user
  // gesture, so this is called from the click that locks the pointer.
  Audio.prototype.ensure = function () {
    if (this.ok) return true;
    if (!this.supported) return false;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = this.ctx = new AC();
      const master = this.master = ctx.createGain();
      master.gain.value = this.muted ? 0 : MASTER;
      // T-20: everything goes through one low-pass before the speakers. Underwater
      // it shuts the top end off, which is what water does to sound: the rumble
      // stays, the click of a footstep does not. One node for every voice, so a
      // muffle is one parameter change rather than touching each voice.
      const lp = this.filter = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = this.cutoffHz();
      lp.Q.value = 0.7;
      master.connect(lp);
      lp.connect(ctx.destination);
      // one 2s noise buffer, looped and band-passed per hit — cheaper than an
      // oscillator per partial and it is the same source for every material
      const len = Math.floor(ctx.sampleRate * 2);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      const rnd = MC.rng(9001);
      for (let i = 0; i < len; i++) d[i] = rnd() * 2 - 1;
      this.noise = buf;
      if (ctx.state === "suspended" && ctx.resume) ctx.resume();
      this.ok = true;
      return true;
    } catch (e) { this.ok = false; return false; }
  };

  // Called on the first gesture. Resumes a context the browser parked, and
  // starts the wind bed. Returns false when audio is unavailable (R1).
  Audio.prototype.unlock = function () {
    if (!this.ensure()) return false;
    try {
      if (this.ctx.state === "suspended" && this.ctx.resume) this.ctx.resume();
      this.startAmbient();
      this.startWater();          // NF-12: silent until the player finds water
      return true;
    } catch (e) { return false; }
  };

  // The cutoff the master low-pass should be holding. Exposed because the tests
  // run without an AudioContext: the state is the thing under test, not the node.
  Audio.prototype.cutoffHz = function () {
    return this.muffle ? MUFFLE_WET : MUFFLE_DRY;
  };

  // T-20: called every frame the player crosses a water surface. Returns whether
  // the state changed, so the caller can skip the node when nothing moved.
  Audio.prototype.setUnderwater = function (on) {
    const want = on ? 1 : 0;
    if (this.muffle === want) return false;      // the common case: nothing crossed
    this.muffle = want;
    this.stats.muffle = want;
    if (this.ok && this.filter) {
      try {
        // a hard jump in cutoff sounds like a door slamming; 60 ms is fast enough
        // to feel instant when you dive and smooth enough not to click
        if (this.filter.frequency.setTargetAtTime)
          this.filter.frequency.setTargetAtTime(this.cutoffHz(), this.ctx.currentTime, 0.06);
        else this.filter.frequency.value = this.cutoffHz();
      } catch (e) { /* a parked context: the state is still right for the next sound */ }
    }
    return true;
  };

  Audio.prototype.setMuted = function (m) {
    this.muted = !!m;
    if (this.ok) { try { this.master.gain.value = this.gainValue(); } catch (e) {} }
    return this.muted;
  };

  // T-18: the volume slider. Kept separate from mute so unmuting restores the
  // level you had, not a hard 0.6.
  Audio.prototype.setVolume = function (v) {
    const n = Number(v);
    this.volume = MC.clamp(isFinite(n) ? n : 1, 0, 1);
    if (this.ok) { try { this.master.gain.value = this.gainValue(); } catch (e) {} }
    return this.volume;
  };

  // The gain the master node should hold. Exposed because the tests run without
  // an audio device: this is the number that matters, not the node's state.
  Audio.prototype.gainValue = function () {
    return this.muted ? 0 : MASTER * this.volume;
  };

  // ---- voice helpers ----
  // NF-12: a source is the only thing that costs a voice, so the ceiling is
  // counted there. `take` is called before any node is built, so a dropped hit
  // leaves nothing behind to clean up; `give` hands the slot back when the source
  // ends. Ambient beds hold a slot for the whole session on purpose.
  Audio.prototype.take = function () {
    if (this.voices >= VOICE_MAX) { this.stats.dropped++; return false; }
    this.voices++;
    this.stats.voices = this.voices;
    return true;
  };

  Audio.prototype.give = function (node) {
    if (!node) return null;
    const self = this;
    node.onended = function () {
      node.onended = null;
      self.voices = Math.max(0, self.voices - 1);
      self.stats.voices = self.voices;
    };
    return node;
  };

  // Attack/decay/release envelope per D1. `peak` is scaled by VOL at the call.
  function envelope(g, t0, peak, decay) {
    const p = Math.max(0.0005, peak);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(p, t0 + ATTACK);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + ATTACK + decay);
    g.gain.linearRampToValueAtTime(0, t0 + ATTACK + decay + RELEASE);
  }

  Audio.prototype.bus = function (freq, q, type, peak, t0, decay) {
    const ctx = this.ctx, g = ctx.createGain();
    envelope(g, t0, peak, decay);
    g.connect(this.master);
    if (!freq) return { in: g, filter: null };
    const f = ctx.createBiquadFilter();
    f.type = type || "bandpass";
    f.frequency.value = freq;
    f.Q.value = q || 1;
    f.connect(g);
    return { in: f, filter: f };
  };

  Audio.prototype.burst = function (dest, dur, rate) {
    if (!this.take()) return null;
    const ctx = this.ctx, s = ctx.createBufferSource();
    s.buffer = this.noise;
    s.loop = true;
    s.playbackRate.value = rate || 1;
    s.connect(dest);
    const t0 = ctx.currentTime;
    s.start(t0, Math.random() * 1.5, dur);
    s.stop(t0 + dur + RELEASE);
    return this.give(s);
  };

  Audio.prototype.thump = function (dest, freq, dur, type) {
    if (!this.take()) return null;
    const ctx = this.ctx, o = ctx.createOscillator();
    o.type = type || "sine";
    o.frequency.value = freq;
    o.connect(dest);
    const t0 = ctx.currentTime;
    o.start(t0);
    o.stop(t0 + dur + RELEASE);
    return this.give(o);
  };

  // ---- public sounds ----

  // NF-34: a landing is the same material as a footstep with the whole body behind
  // it. `power` is the impact speed normalised to 0..1 (12 blocks/s is 1, which is a
  // fall of about four blocks). Pure, so test/smoke.js can pin it without an
  // AudioContext: a heavy landing is lower, longer and mostly body; a light one is a
  // short scuff.
  function landShape(id, power) {
    const r = recipeOf(id);
    const p = MC.clamp(power === undefined ? 1 : power, 0, 1);
    return {
      freq: r.freq * (0.60 - 0.25 * p),   // a heavier landing is the lower thud
      q: r.q * 0.7,
      decay: 0.07 + 0.13 * p,
      tone: Math.min(0.9, r.tone + 0.35),
      gain: 0.25 + 0.75 * p
    };
  }

  Audio.prototype.playLand = function (id, power) {
    this.stats.land = (this.stats.land || 0) + 1;
    const s = landShape(id, power);
    this.last = { what: "land", name: (MC.BLOCKS[id] || {}).name || String(id),
                  power: (power === undefined ? 1 : power) };
    if (!this.ok || this.muted || this.voices >= VOICE_MAX) return false;
    try {
      const t0 = this.ctx.currentTime;
      const amp = VOL.step * s.gain * 1.6;
      const b = this.bus(s.freq, s.q, "lowpass", amp * (1 - s.tone * 0.4), t0, s.decay);
      if (!this.burst(b.in, s.decay + ATTACK, 0.7)) return false;
      this.thump(this.bus(0, 0, null, amp * s.tone, t0, s.decay).in, s.freq * 0.6, s.decay, "sine");
      return true;
    } catch (e) { return false; }
  };

  // Footstep on the material of block `id`. `v` scales the hit for sprint/jump.
  Audio.prototype.playFootstep = function (id, v) {
    this.stats.step++;
    const r = recipeOf(id);
    this.last = { what: "step", name: (MC.BLOCKS[id] || {}).name || String(id), freq: r.freq };
    if (!this.ok || this.muted || this.voices >= VOICE_MAX) return false;
    try {
      const t0 = this.ctx.currentTime;
      const amp = VOL.step * (v === undefined ? 1 : MC.clamp(v, 0.2, 1.6));
      const b = this.bus(r.freq, r.q, "bandpass", amp * (1 - r.tone * 0.5), t0, r.decay);
      if (!this.burst(b.in, r.decay + ATTACK, 1)) return false;
      if (r.tone > 0) this.thump(this.bus(0, 0, null, amp * r.tone, t0, r.decay * 0.8).in, r.freq * 0.5, r.decay * 0.8, "triangle");
      return true;
    } catch (e) { return false; }
  };

  // Break: a short high noise burst plus a falling pitch — the "crack".
  Audio.prototype.playBreak = function (id) {
    this.stats.brk++;
    const r = recipeOf(id);
    this.last = { what: "break", name: (MC.BLOCKS[id] || {}).name || String(id) };
    if (!this.ok || this.muted) return false;
    try {
      const t0 = this.ctx.currentTime, dur = 0.13;
      const b = this.bus(Math.max(600, r.freq * 1.6), 2.2, "bandpass", VOL.brk, t0, dur);
      if (!this.burst(b.in, dur, 1.4)) return false;
      const o = this.thump(this.bus(r.freq, 3, "bandpass", VOL.brk * 0.7, t0, dur).in, r.freq, dur, "square");
      if (o && o.frequency.setValueAtTime) {
        o.frequency.setValueAtTime(r.freq, t0);
        o.frequency.exponentialRampToValueAtTime(Math.max(60, r.freq * 0.35), t0 + dur);
      }
      return true;
    } catch (e) { return false; }
  };

  // Place: a low thud, no high transient — the opposite of a break.
  Audio.prototype.playPlace = function (id) {
    this.stats.place++;
    const r = recipeOf(id);
    this.last = { what: "place", name: (MC.BLOCKS[id] || {}).name || String(id) };
    if (!this.ok || this.muted) return false;
    try {
      const t0 = this.ctx.currentTime, dur = 0.11;
      const f = Math.max(90, r.freq * 0.28);
      this.thump(this.bus(0, 0, null, VOL.place, t0, dur).in, f, dur, "sine");
      const b = this.bus(f * 4, 1.2, "lowpass", VOL.place * 0.35, t0, 0.05);
      if (!this.burst(b.in, 0.05, 0.6)) return false;
      return true;
    } catch (e) { return false; }
  };

  // ---- ambient wind bed ----
  // One looping noise voice behind a lowpass; the level follows the day cycle
  // (D1: "volume based on G.time") and is set from the game loop.
  Audio.prototype.startAmbient = function () {
    this.stats.air++;
    if (!this.ok || this.air) return !!this.air;
    try {
      const ctx = this.ctx;
      const s = ctx.createBufferSource();
      s.buffer = this.noise;
      s.loop = true;
      s.playbackRate.value = 0.7;
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 320;
      lp.Q.value = 0.7;
      const g = ctx.createGain();
      g.gain.value = 0;
      s.connect(lp); lp.connect(g); g.connect(this.master);
      s.start(ctx.currentTime, 0);
      this.air = { src: s, lp: lp, gain: g };
      return true;
    } catch (e) { return false; }
  };

  // NF-13: what the wind sounds like in each biome. The bed stays one looping
  // source - the biome moves its filter and its playback rate, which is where the
  // difference actually lives: a desert is a hiss, a taiga a low rush. Four graphs
  // running at once would cost three voices for a difference you hear in one
  // filter. The ids come from MC.ambienceFor in js/world.js, which keys them off
  // the biome the terrain chose, so the change lands on the biome border.
  const AMBIENCE = {
    meadow:   { lp: 320,  rate: 0.70, q: 0.7 },
    drywind:  { lp: 900,  rate: 1.15, q: 0.5 },
    forest:   { lp: 210,  rate: 0.55, q: 1.1 },
    highwind: { lp: 1500, rate: 1.45, q: 0.4 }
  };
  MC.AMBIENCE = AMBIENCE;

  // Returns whether the ambience actually changed, so the caller can skip the
  // nodes when the player has not crossed a border - which is every tick but a
  // few. The id is kept even with no AudioContext, because that is the state the
  // tests can read.
  Audio.prototype.setAmbience = function (id) {
    const want = AMBIENCE[id] ? id : "meadow";
    if (this.ambience === want) return false;
    this.ambience = want;
    this.stats.ambience = want;
    if (!this.ok || !this.air) return true;
    try {
      const a = AMBIENCE[want], t = this.ctx.currentTime, f = this.air.lp.frequency;
      if (f.setTargetAtTime) f.setTargetAtTime(a.lp, t, 1.5); else f.value = a.lp;
      this.air.lp.Q.value = a.q;
      if (this.air.src.playbackRate) this.air.src.playbackRate.value = a.rate;
    } catch (e) { /* a parked context: the id is still right for the next sound */ }
    return true;
  };

  // level 0..1 from the caller (game.js derives it from G.time). Cheap enough to
  // call every frame: automation is only re-scheduled when the target actually
  // moved, which at day-cycle speed is a few times a second.
  Audio.prototype.setAmbient = function (level) {
    if (!this.ok || !this.air) return;
    const target = VOL.air * MC.clamp(level, 0, 1);
    if (Math.abs(target - (this.airLevel || 0)) < 0.0004) return;
    this.airLevel = target;
    try {
      const g = this.air.gain.gain, t = this.ctx.currentTime;
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(target, t + 0.5);   // never a step change
    } catch (e) {}
  };

  // ---- NF-12: the other two layers of the world ----
  // Water and cave drips. Like the wind bed these sit behind the same master
  // low-pass as every hit, so diving already muffles them; the level is the only
  // thing the game has to drive.
  Audio.prototype.startWater = function () {
    if (!this.ok || this.water) return !!this.water;
    if (!this.take()) return false;
    try {
      const ctx = this.ctx;
      const s = ctx.createBufferSource();
      s.buffer = this.noise;
      s.loop = true;
      // faster playback than the wind bed: the same noise reads as moving water
      // rather than weather
      s.playbackRate.value = 1.7;
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 900;
      lp.Q.value = 0.9;
      const g = ctx.createGain();
      g.gain.value = 0;
      s.connect(lp); lp.connect(g); g.connect(this.master);
      s.start(ctx.currentTime, 0);
      this.water = { src: s, lp: lp, gain: g };
      this.stats.water = 1;
      return true;
    } catch (e) { this.voices = Math.max(0, this.voices - 1); this.stats.voices = this.voices; return false; }
  };

  // level 0..1, same shape as setAmbient: ramped, and only re-scheduled when the
  // target actually moved.
  Audio.prototype.setWater = function (level) {
    if (!this.ok || !this.water) return;
    const target = VOL.water * MC.clamp(level, 0, 1);
    if (Math.abs(target - (this.waterLevel || 0)) < 0.0004) return;
    this.waterLevel = target;
    try {
      const g = this.water.gain.gain, t = this.ctx.currentTime;
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(target, t + 0.5);
    } catch (e) {}
  };

  // NF-39: rain is a bed, like the water bed, but brighter and wider - the same
  // noise read as weather rather than as a stream. Under a roof the band passes
  // less: not a mute, because the hiss above the room stays and the patter does not.
  Audio.prototype.startRain = function () {
    if (!this.ok || this.rain) return !!this.rain;
    if (!this.take()) return false;
    try {
      const ctx = this.ctx;
      const s = ctx.createBufferSource();
      s.buffer = this.noise;
      s.loop = true;
      s.playbackRate.value = 1.15;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 1500;
      bp.Q.value = 0.5;
      const g = ctx.createGain();
      g.gain.value = 0;
      s.connect(bp); bp.connect(g); g.connect(this.master);
      s.start(ctx.currentTime, 0);
      this.rain = { src: s, lp: bp, gain: g };
      this.stats.rain = 1;
      return true;
    } catch (e) { this.voices = Math.max(0, this.voices - 1); this.stats.voices = this.voices; return false; }
  };

  // level 0..1 and whether the player is under cover. Ramped like the other beds,
  // so a squall that walks over you arrives rather than switching on.
  Audio.prototype.setRain = function (level, covered) {
    if (!this.ok || !this.rain) return;
    const l = MC.clamp(level, 0, 1);
    const target = VOL.rain * l * (covered ? 0.25 : 1);
    if (Math.abs(target - (this.rainLevel || 0)) < 0.0004) return;
    this.rainLevel = target;
    try {
      const t = this.ctx.currentTime;
      const g = this.rain.gain.gain, f = this.rain.lp.frequency;
      g.cancelScheduledValues(t); g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(target, t + 0.8);
      const hz = covered ? 500 : 1500;
      f.cancelScheduledValues(t); f.setValueAtTime(f.value, t);
      f.linearRampToValueAtTime(hz, t + 0.8);
    } catch (e) {}
  };

  // Thunder: the flash is instant and the sound is not, and the gap between them is
  // the only reason thunder is worth having. `delay` is seconds, and it also stands
  // in for distance - a far strike is longer, lower and quieter.
  Audio.prototype.playThunder = function (delay) {
    this.stats.thunder = (this.stats.thunder || 0) + 1;
    if (!this.ok) return false;
    try {
      const d = MC.clamp(delay === undefined ? 1 : delay, 0, 6);
      const t0 = this.ctx.currentTime + d;
      const near = 1 / (1 + d * 0.55);
      const rumble = this.bus(90, 0.7, "lowpass", VOL.thunder * near, t0, 1.4 + d * 0.25);
      this.burst(rumble.in, 1.6 + d * 0.3, 0.55);
      if (d < 1.2) {                       // close enough to hear the crack
        const crack = this.bus(1400, 1.2, "bandpass", VOL.thunder * 0.5 * near, t0, 0.22);
        this.burst(crack.in, 0.3, 1.6);
      }
      return true;
    } catch (e) { return false; }
  };

  // Underground: a drip every few seconds, at a random gap so it never becomes a
  // tick you can count. One short voice per drip, so the ceiling applies to them
  // like any other hit.
  Audio.prototype.setCave = function (on) {
    const want = !!on;
    if (this.cave === want) return want;
    this.cave = want;
    this.stats.cave = want ? 1 : 0;
    if (want && !this.dripTimer) this.scheduleDrip();
    if (!want && this.dripTimer) { clearTimeout(this.dripTimer); this.dripTimer = 0; }
    return want;
  };

  Audio.prototype.scheduleDrip = function () {
    this.dripTimer = setTimeout(() => {
      this.dripTimer = 0;
      if (!this.cave) return;
      this.playDrip();
      this.scheduleDrip();
    }, 1800 + Math.random() * 6000);
  };

  Audio.prototype.playDrip = function () {
    this.stats.drip++;
    this.last = { what: "drip" };
    if (!this.ok || this.muted || this.voices >= VOICE_MAX) return false;
    try {
      const t0 = this.ctx.currentTime, dur = 0.18;
      const b = this.bus(1400, 5, "bandpass", VOL.drip, t0, dur);
      const o = this.thump(b.in, 900, dur, "sine");
      if (o && o.frequency.setValueAtTime) {
        o.frequency.setValueAtTime(900, t0);
        o.frequency.exponentialRampToValueAtTime(240, t0 + dur);
      }
      return !!o;
    } catch (e) { return false; }
  };

  // ---- species voices (NF-44) -------------------------------------------------
  //
  // A shape per species, not a recording: the same three blocks every other sound
  // in this file uses - a pitched oscillator, a filtered noise burst, an envelope -
  // are enough to tell a bleat from a moo. What differs between them is the pitch,
  // how far the pitch slides, how long it lasts, and how much of it is breath
  // instead of tone, which is what the table below is.
  const VOICES = {
    sheep:   { freq: 380,  slide: 0.72, dur: 0.42, q: 6,  tone: 0.75, breath: 0.35, vibrato: 26 },
    cow:     { freq: 150,  slide: 0.78, dur: 1.15, q: 3,  tone: 1.0,  breath: 0.22, vibrato: 9 },
    pig:     { freq: 240,  slide: 0.92, dur: 0.30, q: 9,  tone: 0.5,  breath: 0.6,  vibrato: 40 },
    chicken: { freq: 900,  slide: 1.35, dur: 0.16, q: 12, tone: 0.4,  breath: 0.5,  vibrato: 120 },
    rabbit:  { freq: 620,  slide: 1.10, dur: 0.09, q: 14, tone: 0.3,  breath: 0.4,  vibrato: 60 },
    // NF-45: water life. Both are short and low - a fish is a click through water,
    // a squid a thud - and neither carries the long vibrato a land call has.
    fish:    { freq: 300,  slide: 1.25, dur: 0.12, q: 18, tone: 0.25, breath: 0.7,  vibrato: 90 },
    squid:   { freq: 110,  slide: 0.85, dur: 0.30, q: 4,  tone: 0.9,  breath: 0.3,  vibrato: 6 }
  };
  const VOICE_RANGE = 32;   // the distance past which an animal is simply silent

  // Pure, and split out for exactly one reason: the distance falloff is a rule, and
  // a rule you cannot call without an AudioContext is a rule you cannot test.
  function voiceShape(type, dist) {
    const v = VOICES[type];
    if (!v) return null;
    const d = Math.max(0, +dist || 0);
    const gain = VOL.voice * Math.max(0, 1 - d / VOICE_RANGE);
    return { type: type, freq: v.freq, dur: v.dur, gain: gain,
             audible: gain > 0.0008, near: d < 10 };
  }

  Audio.prototype.playVoice = function (type, dist, pan) {
    if (!this.ok || this.muted) return false;
    const sh = voiceShape(type, dist);
    if (!sh || !sh.audible) return false;
    if (!this.take()) return false;
    const v = VOICES[type], ctx = this.ctx, t0 = ctx.currentTime;
    let dest = this.master;
    // Pan without assuming StereoPannerNode: two gains into a merger is the same
    // thing, and it works everywhere this project already runs.
    if (pan) {
      const p = Math.max(-1, Math.min(1, pan));
      if (ctx.createStereoPanner) {
        const sp = ctx.createStereoPanner();
        sp.pan.value = p; sp.connect(this.master); dest = sp;
      } else if (ctx.createChannelMerger) {
        const m = ctx.createChannelMerger(2), gl = ctx.createGain(), gr = ctx.createGain();
        gl.gain.value = Math.max(0, 1 + p) * 0.5; gr.gain.value = Math.max(0, 1 - p) * 0.5;
        gl.connect(m, 0, 0); gr.connect(m, 0, 1); m.connect(this.master); dest = gl;
      }
    }
    const b = this.bus(v.freq, v.q, "bandpass", sh.gain * v.tone, t0, sh.dur);
    b.in.connect(dest);
    const o = this.thump(b.in, v.freq, sh.dur, v.freq < 250 ? "sawtooth" : "square");
    if (o) {
      // The slide is the animal: a cow's lowing falls away, a hen's call jumps up.
      o.frequency.setValueAtTime(v.freq, t0);
      o.frequency.exponentialRampToValueAtTime(Math.max(40, v.freq * v.slide), t0 + sh.dur);
      // Vibrato, but only on the long calls - a 90 ms squeak has no room for it.
      if (sh.dur > 0.3 && v.vibrato) {
        const lfo = ctx.createOscillator(), lg = ctx.createGain();
        lfo.frequency.value = v.vibrato; lg.gain.value = v.freq * 0.04;
        lfo.connect(lg); lg.connect(o.frequency);
        lfo.start(t0); lfo.stop(t0 + sh.dur + RELEASE);
      }
    }
    // Breath over the tone, close up only: at twenty blocks the noise is the same
    // soft blur the distance already produces, and it costs a voice to add it.
    if (sh.near && v.breath > 0.3) this.burst(this.bus(v.freq * 2.2, 1.4, "bandpass", sh.gain * v.breath * 0.6, t0, sh.dur * 0.8).in, sh.dur * 0.8, 1.6);
    return true;
  };

  MC.audio = new Audio();
  MC.audio.VOICES = VOICES;
  MC.audio.VOICE_RANGE = VOICE_RANGE;
  MC.audio.voiceShape = voiceShape;
  MC.audio.playVoice = Audio.prototype.playVoice;
  MC.audio.recipeOf = recipeOf;
  MC.audio.landShape = landShape;
  MC.audio.RECIPE = RECIPE;
  MC.audio.VOL = VOL;
  MC.audio.ENVELOPE = { attack: ATTACK, decay: null, release: RELEASE };
  MC.audio.VOICE_MAX = VOICE_MAX;
  MC.audio.AMBIENCE = AMBIENCE;
})(window.MC);
