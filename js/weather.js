// NF-39: weather. A state machine over the world clock, plus what that state does
// to the sky, to the light, and to the air around the camera.
//
// Nothing here is stored. The whole history of the weather is a function of the
// world seed and the day number, so a world reloaded a week later has the same
// weather it would have had, and a save does not grow by a byte. It also means
// the sequence can be tested: ask for thirty days twice and compare.
//
// Loads after clock.js (it wants the season) and before game.js.
(function (MC) {
  "use strict";

  const STATES = ["clear", "cloudy", "rain", "snow", "storm", "clearing"];

  // How long a state lasts, in days. The plan asks for 0.3 - 1.5; a storm is held
  // to the short end because a long one stops being weather and becomes a level.
  const SPAN = { clear: [0.8, 1.5], cloudy: [0.5, 1.3], rain: [0.3, 1.0],
    snow: [0.3, 1.0], storm: [0.3, 0.6], clearing: [0.3, 0.5] };

  // Chance per day of leaving each state, by season. These are the knobs that make
  // winter feel wet and summer feel dry without changing anything else.
  const LEAVE = {
    clear:    [0.34, 0.24, 0.40, 0.46],
    cloudy:   [0.55, 0.62, 0.58, 0.66],
    rain:     [0.30, 0.45, 0.28, 0.12],   // -> storm
    snow:     [0.18, 0.18, 0.18, 0.14],   // -> storm
    storm:    [1, 1, 1, 1],
    clearing: [1, 1, 1, 1]
  };

  // Cloud cover per state: 0 is a clear dome, 1 is overcast. A storm is not just
  // "more rain" - the whole sky changes, which is what makes one readable.
  const CLOUD = { clear: 0.06, cloudy: 0.62, rain: 0.85, snow: 0.88,
    storm: 1.0, clearing: 0.45 };

  function hash32(a, b, c) {
    let h = (a | 0) * 374761393 + (b | 0) * 668265263 + (c | 0) * 2246822519;
    h = (h ^ (h >>> 13)) * 1274126177;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function Weather(seed) {
    this.seed = seed | 0;
    this.day = -1;              // last day folded into the chain
    this.cur = null;
    this.force = null;          // pause-menu override: a state to hold
    this.chain = [];            // the states walked, for the gate and for debug
  }

  // The state that is in effect at `day`. Walking the chain from day 0 is a dozen
  // multiplications per day and the clock never runs backwards, so this is cheap
  // and it is exactly reproducible - which a cached random walk would not be if a
  // world were loaded at day 40.
  Weather.prototype.at = function (day) {
    if (this.force) {
      // A forced state still carries the wind and cloud of the real one, so the
      // menu can put rain on without also freezing the sky in place.
      const real = this.real(day);
      const wet = this.force === "rain" || this.force === "snow" || this.force === "storm";
      return Object.assign({}, real, { state: this.force,
        cloud: CLOUD[this.force] !== undefined ? CLOUD[this.force] : real.cloud,
        // Holding "storm" from the menu means storm, so it has to be wet: the real
        // state underneath may be three days of clear.
        wet: wet ? 1 : real.wet, forced: true });
    }
    return this.real(day);
  };

  Weather.prototype.real = function (day) {
    day = day | 0;
    if (this.cur && day >= this.cur.from && day < this.cur.until) return this.cur;
    if (day < this.day) { this.day = -1; this.cur = null; this.chain.length = 0; }
    while (this.day < day) this.advance(this.day + 1);
    let c = this.cur;
    while (c && day >= c.until) { this.advance(this.day + 1); c = this.cur; }
    return this.cur;
  };

  Weather.prototype.advance = function (day) {
    const season = MC.seasonIndex(day);
    const prev = this.cur;
    let state;
    if (!prev) {
      // Day 0 has no predecessor, so it is drawn from the season's opening mix.
      state = hash32(this.seed, 0, 7) < LEAVE.clear[season] ? "cloudy" : "clear";
    } else if (prev.state === "clearing") {
      state = "clear";
    } else if (prev.state === "storm") {
      state = "clearing";
    } else if (prev.state === "clear") {
      state = hash32(this.seed, day, 1) < LEAVE.clear[season] ? "cloudy" : "clear";
    } else if (prev.state === "cloudy") {
      if (hash32(this.seed, day, 2) < LEAVE.cloudy[season]) {
        // Cold enough for the precipitation to be snow: judged on the season, not
        // on one column, because a storm that is rain on one hill and snow on the
        // next one reads as a bug. Columns still decide locally (see precip).
        state = MC.seasonTemp(0.5, 24, day) < MC.FREEZE ? "snow" : "rain";
      } else state = hash32(this.seed, day, 3) < 0.5 ? "clear" : "cloudy";
    } else {                                    // rain or snow
      state = hash32(this.seed, day, 4) < LEAVE[prev.state][season] ? "storm" : "cloudy";
    }
    const r = hash32(this.seed, day, 5);
    const span = SPAN[state];
    const dur = span[0] + (span[1] - span[0]) * r;
    const dir = hash32(this.seed, day, 6) * Math.PI * 2;
    const speed = 0.6 + 1.9 * hash32(this.seed, day, 7);
    this.cur = {
      state: state, from: day, until: day + dur, season: season,
      cloud: CLOUD[state], wind: speed, windX: Math.cos(dir) * speed,
      windZ: Math.sin(dir) * speed, wet: state === "rain" || state === "snow" ||
        state === "storm"
    };
    this.day = day;
    this.chain.push(state);
    return this.cur;
  };

  // What falls on one column, right now: 0 nothing, 1 rain, 2 snow.
  //
  // The state says whether the sky is wet at all; the column says what falls.
  // A desert column gets the cloud and nothing else - the same moisture threshold
  // NF-38 uses for snow, so "dry" means one thing in this file and not two.
  MC.precipAt = function (world, x, z, wx, day) {
    if (!wx || !wx.wet) return 0;
    const r = world.colRec(x, z);
    const m = r.bio.m === undefined ? 0.6 : r.bio.m;
    if (m < 0.42) return 0;
    return MC.frozen(r.bio.t, r.h, day, m) ? 2 : 1;
  };

  // ---- precipitation particles --------------------------------------------------
  //
  // A recycled box that follows the camera: flakes are born above and around it and
  // die when they land or fade, so the count is bounded by the fall time rather than
  // by the size of the world. The box is sampled on a coarse grid, and a column that
  // has a roof over the camera gets nothing - that is the whole of the "no rain in a
  // closed room" rule, and it is one topAt call per column per tick.
  const BOX_R = 11;             // half the side of the box, in blocks
  const BOX_TOP = 14;           // born this far above the eye
  const GRID = 5;               // roof samples across the box

  // Rain falls fast and thin; snow drifts. Both are given a terminal velocity so
  // stepParticles can integrate them without turning them into thrown debris.
  const KIND = {
    1: { r: 0.55, g: 0.68, b: 0.86, term: 9.0, life: 2.2, n: 6, drift: 0.35 },
    2: { r: 0.93, g: 0.96, b: 1.00, term: 1.3, life: 6.0, n: 4, drift: 1.1 }
  };

  // Returns how many particles were added. `rng` is injected so the gate can make
  // the field reproducible; the game passes a plain Math.random.
  MC.precipParticles = function (list, world, eye, kind, wx, dt, rng) {
    const k = KIND[kind];
    if (!k) return 0;
    const rand = rng || Math.random;
    // One roof sample per grid cell, and the camera column decides whether the box
    // is under cover at all.
    const cx = Math.floor(eye[0]), cz = Math.floor(eye[2]);
    const roof = world.topAt(cx, cz);
    if (roof > eye[1]) return 0;
    let added = 0;
    const step = (BOX_R * 2) / (GRID - 1);
    const tops = [];
    for (let i = 0; i < GRID; i++) {
      for (let j = 0; j < GRID; j++) {
        tops.push(world.topAt(Math.round(cx - BOX_R + i * step),
          Math.round(cz - BOX_R + j * step)));
      }
    }
    const n = Math.round(k.n * (0.6 + 0.4 * wx.cloud) * (wx.state === "storm" ? 1.6 : 1));
    for (let i = 0; i < n; i++) {
      const x = eye[0] + (rand() * 2 - 1) * BOX_R;
      const z = eye[2] + (rand() * 2 - 1) * BOX_R;
      // Nearest sampled column: a flake may not fall through a roof, and the grid
      // is coarse enough that "nearest" is the honest answer without a per-cell map.
      const gi = Math.min(GRID - 1, Math.max(0, Math.round((x - (cx - BOX_R)) / step)));
      const gj = Math.min(GRID - 1, Math.max(0, Math.round((z - (cz - BOX_R)) / step)));
      const top = tops[gi * GRID + gj];
      if (top >= eye[1] + 1) continue;             // covered: no flake here
      const y = eye[1] + 2 + rand() * BOX_TOP;
      const secs = k.life * (0.7 + rand() * 0.6);
      list.push({
        x: x, y: y, z: z,
        vx: wx.windX * k.drift, vy: -k.term, vz: wx.windZ * k.drift,
        life: 1, fade: 1 / secs,                // life doubles as alpha, so the
        r: k.r, g: k.g, b: k.b,                 // rate lives in fade
        term: k.term, fall: true
      });
      added++;
    }
    while (list.length > MC.particleCap) list.shift();
    return added;
  };

  // ---- what the sky and the light do --------------------------------------------
  //
  // env is the object game.js already hands the renderer; this only dims it. Cloud
  // cover takes the saturation out of the sky, a storm takes the brightness out of
  // the terrain, and the sun's glow on the horizon goes with the cover - which is
  // why a storm at noon reads as evening.
  MC.skyWeather = function (env, wx) {
    if (!wx || wx.cloud <= 0.08) return env;
    const grey = [0.46, 0.50, 0.56];
    const c = MC.clamp(wx.cloud, 0, 1);
    const mix = (dst, src, t) => {
      for (let i = 0; i < 3; i++) dst[i] = MC.lerp(dst[i], src[i], t);
    };
    mix(env.zenith, grey, c * 0.72);
    mix(env.horizon, grey, c * 0.62);
    mix(env.ground, grey, c * 0.5);
    env.glow *= 1 - c * 0.85;
    // Terrain light: a storm is roughly two hours of dusk at noon. Kept well clear
    // of zero so a cave and a storm stay different things. ENV.light is an array.
    const dim = 1 - c * (wx.state === "storm" ? 0.42 : 0.26);
    for (let i = 0; i < 3; i++) env.light[i] *= dim;
    env.cloud = c;
    return env;
  };

  MC.weatherHash = hash32;
  MC.WEATHER = { STATES, SPAN, CLOUD, BOX_R, BOX_TOP, GRID, KIND };
  MC.Weather = Weather;
})(window.MC);
