/* MINE — game shell: boot, HUD, input, world editing, day/night. */
window.MC = window.MC || {};
(function (MC) {
  "use strict";

  const D = MC.DIMS;
  const perfNow = (typeof performance !== "undefined" && performance.now)
    ? () => performance.now() : () => Date.now();
  // NF-05: the bar is a palette now, nine blocks to a page. Digits 1-9 address the
  // page you are looking at, 0 and - turn it, the wheel walks the whole palette and
  // the page follows, Q goes back to the block you used before. A world remembers
  // its own palette in its slot record.
  const PAGE = 9;
  const DEFAULT_PALETTE = ["Grass", "Dirt", "Stone", "Planks", "Wood", "Leaves", "Sand",
    "Glass", "Brick", "Cactus", "Spruce", "Cobblestone", "MossyStone", "Gravel", "Bookshelf",
    "CoalOre", "IronOre", "Ice", "WoolWhite", "WoolRed", "WoolBlue", "WoolGreen",
    "WoolYellow", "GlowLamp", "Torch", "Ladder", "Farmland", "Wheat3", "Furnace", "Chest",
    "Bed", "Slab", "Stairs", "Fence", "Wall", "Carpet"].map(n => MC.BY_NAME[n]).filter(id => id > 0);

  const G = {
    canvas: document.getElementById("gl"),
    overlay: document.getElementById("overlay"),
    hotbarEl: document.getElementById("hotbar"),
    statsEl: document.getElementById("stats"),
    perfEl: document.getElementById("perf"),
    clockEl: document.getElementById("clock"),
    // NF-14: F3 shows the perf panel, F1 hides the HUD, F2 writes a PNG. lastShot is
    // the blob of the last one, kept so the browser gate can assert it is real.
    debug: false, hudHidden: false, shotPending: false, lastShot: null,
    // NF-15: the map is a view, not a setting - it costs nothing while closed and
    // is there the moment N is pressed.
    mapOn: false,
    dead: false,                       // NF-18: the death screen is up
    // NF-40: the player's eye. These had defaults in SETTINGS_DEFAULTS and in ENV
    // but not here, so until a settings record was read G.bright was undefined and
    // every readout of the eye (the debug panel, the settings sliders) printed
    // undefined. The renderer already treats undefined as 1, so the picture was
    // right and only the numbers were wrong - which is the worst kind of wrong.
    bright: 1, gamma: 1,
    // NF-17: the bindings, and the comfort knobs. The map is data (js/keys.js) so
    // the pause menu can list it and you can move a key without editing the game.
    // sprintMode "toggle" is for hands that cannot hold two keys at once; calm is
    // reduced motion - no camera bob, no slot pop, no toast slide.
    keys: MC.KEYS.defaults(), sprintMode: "hold",
    crosshair: "cross", crossContrast: 0.85, uiScale: 1, calm: false,
    toastEl: null,
    slot: 0,            // slot within the visible page (0..PAGE-1)
    page: 0,            // which page of the palette is on screen
    sel: 0,             // index into G.palette; page and slot follow from it
    lastPick: -1,       // the palette index used before this one (Q)
    palette: DEFAULT_PALETTE.slice(),
    // NF-36: the clock itself lives on the world (world.clock = {day, time}) so it
    // saves with the world and can be tested without a game shell. These are the
    // knobs around it, and they are settings.
    dayMinutes: MC.DAY_MINUTES,   // minutes of real time for a whole day
    timeSpeed: MC.dayMinutesToSpeed(MC.DAY_MINUTES),
    timeFrozen: false,            // pause-menu freeze
    seasonLock: -1,               // -1 = off, else the season to hold
    // NF-39: "" = the cycle runs, else a state name to hold. Held in G rather than
    // on the Weather object so a world can be swapped under it.
    forceWeather: "",
    dirty: false,       // a real edit is waiting to be written (F-16)
    fps: 0,
    running: false,
    saved: true,
    R: 8,               // render distance in chunks (D8); 3..12
    lod: true,          // NF-29: mesh the outer rings of that disc from bigger cells
    density: 1,         // fog density multiplier (D5)
    fov: 1.22,          // field of view (D5)
    // T-18: the rest of the settings panel. The defaults are what the game did
    // before these were configurable, so an old settings file - or none at all -
    // plays exactly as it used to.
    sens: 1,            // mouse look multiplier; 0.2..3
    invertY: false,     // push the mouse down -> look up
    bob: true,          // camera bob while walking
    // NF-28: the quality knobs. `quality` remembers the preset last picked; the
    // values under it are what that preset set, and each can still be nudged by
    // hand afterwards. `scale` is what the player asked for, `dynScale` is the
    // multiplier dynamic resolution is currently applying on top of it.
    quality: "high",
    msaa: 1,            // 0/1 - WebGL1 only knows on/off, fixed at context creation
    scale: 1,           // resolution scale; 0.6..1
    dynScale: 1,        // dynamic-resolution multiplier; 0.6..1
    dyn: true,          // let frame time trade resolution for smoothness
    dynToast: true,     // say so in the toast when it happens
    particleCap: 200,   // live particle cap (MC.particleCap). NOT G.particles,
                        // which is the list of live particles.
    vol: 1,             // audio volume, 0..1, 1 = the level the game shipped with
    slotName: null,     // Tier 3 Stage 2: which saved world is open (null = unsaved)
    slotBytes: 0,       // T-19: size in bytes of the open world's record
    worldBudgetMs: 8,   // world work per frame, budgeted in time not chunk counts (F-13)
    // Break progress (Stage 5): hold to break, timed in seconds against hardness
    breakTarget: null,  // { x, y, z, progress (s), hardness (s) } of the block being broken
    breakCooldown: 0,   // seconds to wait after a break before the next one starts
    // NF-09: the same hold-to-repeat idea on the other button. `placeHeld` is the
    // button, `placeCooldown` the beat between two placements.
    placeHeld: false,
    placeCooldown: 0,
    placeFace: null,    // {ax, n, plane} of the face the held press started on
    // Stage 3: particle system (max 200)
  };
  G.particles = [];  // { x, y, z, vx, vy, vz, life, r, g, b }

  // ---------- hotbar icons ----------
  function icon(blockId) {
    const b = MC.BLOCKS[blockId];
    const size = 34, c = document.createElement("canvas");
    c.width = c.height = size;
    const x = c.getContext("2d");
    const top = MC.textures.avg(b.top), side = MC.textures.avg(b.side);
    const rgb = (v, m) => "rgb(" + Math.min(255, v[0] * m) + "," + Math.min(255, v[1] * m) + "," + Math.min(255, v[2] * m) + ")";
    const cx = size / 2, w = size * 0.42, hh = size * 0.22, dh = size * 0.30;
    x.beginPath(); x.moveTo(cx, size * 0.08); x.lineTo(cx + w, size * 0.08 + hh); x.lineTo(cx, size * 0.08 + hh * 2); x.lineTo(cx - w, size * 0.08 + hh * 2); x.closePath();
    x.fillStyle = rgb(top, 1.12); x.fill();
    x.beginPath(); x.moveTo(cx - w, size * 0.08 + hh * 2); x.lineTo(cx, size * 0.08 + hh * 2 + 0); x.lineTo(cx, size * 0.08 + hh * 2 + dh); x.lineTo(cx - w, size * 0.08 + hh * 2 + dh - hh + 0); x.closePath();
    x.fillStyle = rgb(side, 0.72); x.fill();
    x.beginPath(); x.moveTo(cx + w, size * 0.08 + hh * 2); x.lineTo(cx, size * 0.08 + hh * 2); x.lineTo(cx, size * 0.08 + hh * 2 + dh); x.lineTo(cx + w, size * 0.08 + hh * 2 + dh - hh + 0); x.closePath();
    x.fillStyle = rgb(side, 0.9); x.fill();
    return c;
  }

  function buildHotbar() {
    G.hotbarEl.innerHTML = "";
    const base = G.page * PAGE;
    for (let k = 0; k < PAGE; k++) {
      const id = G.palette[base + k];
      const d = document.createElement("div");
      d.className = "slot" + (id ? "" : " empty") + (k === G.slot && id ? " active" : "");
      if (id) d.dataset.id = String(id);   // so a test can read the bar, not just look at it
      const n = document.createElement("div");
      // the label has to be the key that selects it: 1-9 address the visible page
      n.className = "num"; n.textContent = String(k + 1);
      d.appendChild(n);
      if (id) d.appendChild(icon(id));
      G.hotbarEl.appendChild(d);
    }
    refreshHotbarCounts();
    const tag = document.getElementById("pagetag");
    if (tag) tag.textContent = (G.page + 1) + "/" + pages();
  }

  function pages() { return Math.max(1, Math.ceil(G.palette.length / PAGE)); }

  // The palette says what you can put down; the pack says how much of it you have.
  // In creative the bar shows no numbers at all, because there is no number to show.
  let countEls = [];
  function refreshHotbarCounts() {
    if (!G.hotbarEl) return;
    countEls = [];
    const base = G.page * PAGE;
    [...G.hotbarEl.children].forEach((el, k) => {
      const id = G.palette[base + k];
      let c = el.querySelector(".count");
      if (!id || mode() !== "survival") { if (c) c.remove(); return; }
      if (!c) { c = document.createElement("div"); c.className = "count"; el.appendChild(c); }
      const n = inv ? inv.count(id) : 0;
      c.textContent = n > 0 ? String(n) : "0";
      el.classList.toggle("depleted", n <= 0);
      countEls.push(c);
    });
  }

  // setSlot takes an index into the whole palette, not a slot on screen: the page and
  // the slot both follow from it, and it wraps, so the wheel can walk the bar end to
  // end without the caller knowing where the pages are.
  function setSlot(i) {
    const n = G.palette.length;
    if (!n) return;
    const at = ((i % n) + n) % n;
    const wasPage = G.page;
    if (at !== G.sel) G.lastPick = G.sel;
    G.sel = at;
    G.page = Math.floor(at / PAGE);
    G.slot = at % PAGE;
    if (G.page !== wasPage) { buildHotbar(); }
    else [...G.hotbarEl.children].forEach((el, k) => el.classList.toggle("active", k === G.slot));
    const b = MC.BLOCKS[G.palette[G.sel]];
    toast((b ? b.name : "empty slot") + " \u00b7 page " + (G.page + 1) + "/" + pages());
  }

  function setPage(p) {
    const n = pages();
    const at = ((p % n) + n) % n;
    if (at === G.page) return;
    G.page = at;
    // The last page can be short; keep the highlight on a slot that exists.
    if (G.page * PAGE + G.slot >= G.palette.length) G.slot = 0;
    G.sel = G.page * PAGE + G.slot;
    buildHotbar();
    toast("page " + (G.page + 1) + " of " + n);
  }

  // The palette is per world and lives in the slot record, so a cave world can carry
  // stone and a garden world can carry wool. Anything the registry does not know is
  // dropped rather than kept, so a file from a newer build cannot put a hole in the bar.
  function setPalette(ids) {
    const clean = Array.isArray(ids) ? ids.filter(id => Number.isInteger(id) && id > 0 &&
      id < MC.BLOCKS.length).slice(0, 81) : [];
    G.palette = clean.length ? clean : DEFAULT_PALETTE.slice();
    // A new bar is a new bar: the old index pointed at a different block, so the
    // selection starts again at the front rather than wrapping somewhere odd.
    G.sel = 0;
    G.page = 0;
    G.slot = G.sel % PAGE;
    G.lastPick = -1;
    if (world && world.meta) world.meta.palette = G.palette;
    buildHotbar();
    return G.palette.length;
  }

  let toastTimer = 0;
  function toast(msg) {
    if (!G.toastEl) {
      G.toastEl = document.createElement("div");
      G.toastEl.id = "toast";
      document.body.appendChild(G.toastEl);
    }
    G.toastEl.textContent = msg;
    G.toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => G.toastEl.classList.remove("show"), 1100);
  }

  // ---------- environment ----------
  // NF-27: one environment object, written in place. It used to build about ten
  // arrays and records every frame - sky, light, warm, fogSky, the fog record and
  // two disc records each carrying its own pos/colour - and drop them all a frame
  // later. The renderer reads it inside the same call it is built in, so nothing
  // can be holding on to it. The colour tables are hoisted for the same reason:
  // `[1.0, 0.85, 0.65]` as a literal inside the function is a fresh array too.
  const FOG = { fogNear: 0, fogFar: 0, farPlane: 0 };
  const DAYC = [0.53, 0.72, 0.92], NIGHTC = [0.05, 0.07, 0.12];
  const LDAY = [1.0, 0.98, 0.94], LNIGHT = [0.34, 0.40, 0.58];
  const UWSKY = [0.10, 0.24, 0.38], UWLIGHT = [0.55, 0.72, 0.86];
  const ENV = {
    sky: [0, 0, 0], light: [0, 0, 0], fogSky: [0, 0, 0],
    // NF-37: the sky dome. Filled by MC.skyPalette; the renderer draws a gradient
    // from zenith to horizon and tints the fog to the horizon band, so distant
    // terrain dissolves into the same colour it is sitting against.
    zenith: [0, 0, 0], horizon: [0, 0, 0], ground: [0, 0, 0],
    sunDir: [0, 1, 0], sunTint: [1, 0.55, 0.30], glow: 0,
    // NF-39: cloud cover, the scroll it moves at, the wind that scrolls it, and the
    // one-frame flash of lightning. All derived per frame; none of it is stored.
    cloud: 0, cloudT: 0, windX: 0, windZ: 0, flash: 0, wx: null,
    fogNear: 0, fogFar: 0, farPlane: 0, star: 0,
    // NF-40: how much sky light reaches a surface (uDay), the floor under it
    // (uFloor), and the player's own brightness/gamma (uBright/uGamma).
    dayLight: 1, floor: 0.26667, bright: 1, gamma: 1,
    sunPos: { pos: [0, 0, 0], size: 9, color: [1.0, 0.94, 0.74], a: 0 },
    moonPos: { pos: [0, 0, 0], size: 7, color: [0.86, 0.9, 1.0], a: 0 }
  };

  function env() {
    // NF-36/NF-37: the sun comes from the calendar, not from the day fraction alone,
    // so a summer day is longer than a winter one. On the equinoxes sunElev is the
    // curve this file used to write by hand, so spring and autumn look unchanged.
    const day = calDay(), t = world.clock.time;
    const elev = MC.sunElev(day, t);
    const sun = elev * 0.5 + 0.5;                     // 0 night .. 1 noon
    for (let i = 0; i < 3; i++) {
      ENV.sky[i] = MC.lerp(NIGHTC[i], DAYC[i], sun);
      ENV.light[i] = MC.lerp(LNIGHT[i], LDAY[i], sun);
    }

    const ang = MC.sunArc(day, t) * Math.PI;   // 0 at sunrise, pi/2 at noon, pi at sunset
    const dx = Math.cos(ang) * 0.62, dy = Math.sin(ang), dz = 0.35;
    const L = Math.hypot(dx, dy, dz), R = MC.SKY_R;
    const up = dy > 0;
    const fp = MC.fogFor(G.R, sun, G.density, !!player.inWater, FOG);  // 0.875 = 7/8, passes invariant for R>=4
    // Underwater: also change sky/fog colour to match CSS #tint
    const underwater = !!player.inWater;
    // T-20: the master low-pass follows the player's ears, not the sound being
    // played. It lives in step() rather than env() so the audio state does not
    // depend on a frame being drawn. setUnderwater returns early when the state
    // has not flipped, so the steady case costs one comparison per tick.
    // Fog colour drifting with the sun (warm at dawn/dusk). This reads the
    // day/night sky, so it has to happen before the underwater swap overwrites it.
    // NF-37: the dome's palette, then the fog matches the horizon band it sits in.
    // (The old hand-mixed warm fog tint is now part of the palette itself.)
    MC.skyPalette(day, t, ENV);
    // NF-39: the weather sits on top of the season. Cloud takes the colour out of
    // the dome and some of the brightness out of the ground, and it has to happen
    // before the fog copies the horizon, so a storm fogs the same colour it rains.
    const wx = world.weather ? world.weather.at(day) : null;
    ENV.wx = wx;
    ENV.cloud = wx ? wx.cloud : 0;
    ENV.windX = wx ? wx.windX : 0;
    ENV.windZ = wx ? wx.windZ : 0;
    // The dome's cloud layer is scrolled by the wind, and the scroll is a function
    // of the clock rather than an accumulator: loading a world at day 40 has to put
    // the clouds where they would already have been.
    ENV.cloudT = (day + t) * 0.055;
    if (wx) MC.skyWeather(ENV, wx);
    // NF-40: the vertex light is scaled by the clock. The floor rides with it, so a
    // new-moon midnight is dark rather than pinned to the daytime minimum - and a
    // full moon is the difference between walking and feeling about for a torch.
    ENV.dayLight = MC.dayLight(day, t, ENV.cloud);
    ENV.floor = 0.10 + 0.16667 * ENV.dayLight;
    ENV.bright = G.bright; ENV.gamma = G.gamma;
    ENV.sunDir[0] = dx / L; ENV.sunDir[1] = dy / L; ENV.sunDir[2] = dz / L;
    for (let i = 0; i < 3; i++) {
      ENV.fogSky[i] = ENV.horizon[i];
      if (underwater) {
        ENV.sky[i] = UWSKY[i]; ENV.light[i] = UWLIGHT[i];
        ENV.fogSky[i] = UWSKY[i];
        ENV.zenith[i] = UWSKY[i] * 0.7; ENV.horizon[i] = UWSKY[i];
        ENV.ground[i] = UWSKY[i] * 0.45;
      }
    }
    if (underwater) ENV.glow = 0;
    ENV.fogNear = fp.fogNear; ENV.fogFar = fp.fogFar; ENV.farPlane = fp.farPlane;
    ENV.star = MC.clamp(1 - sun * 2.4, 0, 1) * (1 - ENV.cloud * 0.9);
    ENV.sunPos.pos[0] = dx / L * R; ENV.sunPos.pos[1] = dy / L * R; ENV.sunPos.pos[2] = dz / L * R;
    ENV.sunPos.a = up ? MC.clamp(sun * 1.6, 0, 1) : 0;
    ENV.moonPos.pos[0] = -dx / L * R; ENV.moonPos.pos[1] = -dy / L * R; ENV.moonPos.pos[2] = -dz / L * R;
    ENV.moonPos.a = up ? 0 : MC.clamp(1 - sun * 1.8, 0, 1);
    // Lightning (NF-39): one frame of sky, and the ground with it. The flash is set
    // in tick and decays there; env only spends it. The sky itself is the renderer's
    // business (the dome shader adds uFlash), so env only pushes the terrain light.
    if (ENV.flash > 0) {
      for (let i = 0; i < 3; i++)
        ENV.light[i] = MC.clamp(ENV.light[i] + ENV.flash * 0.9, 0, 1.6);
    }
    return ENV;
  }

  // ---------- boot ----------
  let world, player, renderer, gl;
  // NF-36: ?time= is read before there is a world to put it in.
  let timeQuery = null;
// NF-38: which season the atlas and the meshes are currently drawn for.
let seasonApplied = -1;

  // NF-36: the day number the calendar works from. A season lock is an offset rather
  // than a frozen counter, so the days keep counting and the moon keeps waxing while
  // the season holds.
  function calDay() {
    const c = world.clock;
    return c.day + MC.seasonOffset(c.day, G.seasonLock);
  }

  // Move the clock by a fraction of a day, carrying the day counter with it.
  function skipTime(f) {
    const c = world.clock;
    c.time += f;
    while (c.time >= 1) { c.time -= 1; c.day++; }
    while (c.time < 0 && c.day > 0) { c.time += 1; c.day--; }
    if (c.time < 0) c.time = 0;
    if (c.day < 0) c.day = 0;
  }
  // NF-27: the two matrices the renderer reads, plus the scratch the view matrix
  // is composed in. Allocating them per frame cost six Float32Array(16) every
  // 16 ms for numbers thrown away on the next frame.
  let proj = new Float32Array(16), view = new Float32Array(16);
  const M1 = new Float32Array(16), M2 = new Float32Array(16),
        M3 = new Float32Array(16), M4 = new Float32Array(16);

  // NF-10: the water queue. One instance for the game, and the world is passed in
  // per call because adoptWorld reassigns `world` under everything.
  const water = MC.Flow ? new MC.Flow({
    // NF-35: water taking a cell away or filling one can change what is holding a
    // block up, so every cell flow touches wakes the cell above it.
    onChange: (x, y, z) => wakeFallAt(x, y + 1, z)
  }) : null;
  const FLOW_EVERY = 6;         // ticks between passes: ten fluid updates a second
  let flowTick = 0;
  const WAKE_DIRS = [[0,0,0],[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];

  // NF-35: sand and gravel. Like water, one queue for the game and the world passed
  // in per call; unlike water it runs every tick, because a falling block is a body
  // and a body that is stepped twice a second looks like a stuttering block.
  const fall = MC.Fall ? new MC.Fall({
    // A collapse is part of the same undo action as the edit that caused it: the
    // stack merges edits in one chunk within a second of game time.
    onEdit: (x, y, z, from, to, fromMeta, toMeta) =>
      undo.record({ x: x, y: y, z: z, from: from, to: to, fromMeta: fromMeta | 0, toMeta: toMeta | 0 }),
    // A block that comes down on a torch or a carpet breaks into an item rather
    // than crushing what it landed on (NF-35).
    onBreak: (id, meta, x, y, z) => {
      const drop = MC.blockDrop ? MC.blockDrop(id, meta) : id;
      if (drop && entities) entities.drop(drop, 1, x + 0.5, y + 0.5, z + 0.5);
    }
  }) : null;

  // A change here can take the floor out from under a block, or put one back.
  // wake() ignores anything that is not a falling material, so the whole
  // neighbourhood is cheap to ask about.
  function wakeFallAt(x, y, z) {
    if (!fall) return;
    for (const d of WAKE_DIRS) fall.wake(world, x + d[0], y + d[1], z + d[2]);
  }

  // A change at (x,y,z) can give water somewhere to go, take away where it had,
  // or wall off a channel - so the cell and its six neighbours all get looked at.
  function wakeWaterAt(x, y, z) {
    if (!water) return;
    for (const d of WAKE_DIRS) water.schedule(x + d[0], y + d[1], z + d[2]);
  }

  // NF-03: one history for the whole game. It is created once and *cleared* rather
  // than rebuilt when a world is adopted, because the coordinates it holds belong
  // to the world that was open (see adoptWorld). `world` is passed as a getter for
  // the same reason: slot switches reassign it.
  const undo = MC.createUndoStack({
    world: () => world,
    notify: msg => toast(msg),
    // The merge window is measured in GAME time, not wall time. Two reasons, and
    // both bit the gates: headless Chrome freezes performance.now() inside one task,
    // so every edit a gate made in a chunk landed in one undo action ("undid 3
    // blocks" where the gate expected one); and a paused or lagging game should not
    // bank edits from before the pause into the same action as edits after it.
    now: () => simMs,
    onApply: item => {
      refreshMeta(); scheduleSave();
      // NF-10: an undo can put water back, or take it away, or wall a channel off.
      // Every cell the action touched (and the six around each) gets looked at.
      if (water && item && item.blocks) {
        for (const b of item.blocks) wakeWaterAt(b.x, b.y, b.z);
      }
      // NF-35: undoing a dig can put a floor back under sand, or take one away.
      if (fall && item && item.blocks) {
        for (const b of item.blocks) wakeFallAt(b.x, b.y, b.z);
      }
    }
  });

  const chunkOf = v => Math.floor(v / D.CS);   // floor: `|0` truncates towards 0

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    // Only the canvas backing store scales - the HUD is DOM, so text stays crisp and
    // only the 3D view loses pixels.
    const s = dpr * MC.clamp(G.scale * G.dynScale, 0.4, 2);
    G.canvas.width = Math.max(1, Math.floor(innerWidth * s));
    G.canvas.height = Math.max(1, Math.floor(innerHeight * s));
    G.canvas.style.width = innerWidth + "px";
    G.canvas.style.height = innerHeight + "px";
  }

  // NF-24: the eye the renderer sees, interpolated between the last two player
  // states. The simulation runs on a fixed 60 Hz tick, so a 144 Hz display would
  // otherwise watch the world jump a whole tick at a time. Only the view matrix
  // reads this - the raycast, the collision and the HUD use the real player - so
  // what is drawn can never feed back into where the player actually is.
  const camPrev = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, on: false };
  const camDrawn = [0, 0, 0];        // the eye the last draw used, for the gate
  let lastAlpha = 1;
  function camMatrices(alpha) {
    const aspect = G.canvas.width / G.canvas.height;
    const fp = MC.fogFor(G.R, MC.sunElev(calDay(), world.clock.time) * 0.5 + 0.5, G.density, !!player.inWater, FOG);
    const nearPlane = 0.08;  // raised from 0.06 to avoid wireframe z-fighting
    MC.mat.perspectiveInto(proj, G.fov, aspect, nearPlane, fp.farPlane);
    let ex, ey, ez, yaw, pitch;
    const e = player.eye;
    if (camPrev.on && alpha < 1) {
      const a = alpha < 0 ? 0 : alpha;
      ex = camPrev.x + (e[0] - camPrev.x) * a;
      ey = camPrev.y + (e[1] - camPrev.y) * a;
      ez = camPrev.z + (e[2] - camPrev.z) * a;
      yaw = camPrev.yaw + (player.yaw - camPrev.yaw) * a;
      pitch = camPrev.pitch + (player.pitch - camPrev.pitch) * a;
    } else {
      ex = e[0]; ey = e[1]; ez = e[2]; yaw = player.yaw; pitch = player.pitch;
    }
    camDrawn[0] = ex; camDrawn[1] = ey; camDrawn[2] = ez;
    lastAlpha = alpha;
    // view = Rx(-pitch) * Ry(-yaw) * T(-eye), composed in scratch. Same three
    // matrices as before, written into memory that outlives the frame.
    MC.mat.mul(MC.mat.rotYInto(M2, -yaw), MC.mat.translateInto(M3, -ex, -ey, -ez), M4);
    MC.mat.mul(MC.mat.rotXInto(M1, -pitch), M4, view);
  }

  function boot() {
    MC.textures.build();
    renderer = new MC.Renderer(G.canvas, { antialias: G.msaa !== 0 });
    gl = renderer.gl;
    renderer.tex = MC.textures.glTexture(gl);
    resize();
    if (/[?&]nomenu/.test(location.search)) {
      G.overlay.classList.add("hidden");
      G.overlay.style.display = "none";   // deterministic screenshots
      document.body.classList.add("playing");
    }
    addEventListener("resize", resize);
    const q = new URLSearchParams(location.search);
    if (q.has("slots")) MC.setSlotBackend(q.get("slots"));   // ?slots=local forces the fallback
    // ?seed= and ?new both mean "this world is disposable": nothing about it may
    // reach storage, and it must not move the pointer to the world this browser
    // was really working on. (It used to call clearSave() for ?new, which deleted
    // the legacy mirror, and flushSave() wrote the throwaway terrain into it.)
    G.ephemeral = q.has("seed") || q.has("new");
    if (q.has("time")) timeQuery = MC.clamp(parseFloat(q.get("time")) || 0, 0, 1);
    // ?bench[=seconds] arms NF-23 benchmark mode once the world is ready, with ?r=,
    // ?density= and ?fov= pinning the settings the route is measured at. The page
    // (test/perf.html) drives the route; nothing in the game runs it by itself.
    const benchSecs = q.has("bench") ? (parseFloat(q.get("bench")) || 60) : 0;
    // NF-01: terrain is built off-thread when a worker can start. ?nogen=sync
    // forces the inline path (and test/gen-parity.html / test/stream.html run
    // both, so the fallback stays a tested path rather than a fossil).
    GENQ.on = q.get("nogen") !== "sync";
    G.lod = q.get("lod") !== "0";   // NF-29: ?lod=0 is the A/B switch test/perf.html uses
    GENQ.mode = GENQ.on ? "worker" : "sync";
    loadSettings();
    buildHotbar();
    bindInput();
    bindSettings();
    bindSlots();
    bindMeta();
    bindWaypoints();
  bindCraft();
    bindVitals();
    bindComfort();
    // Tier 3 Stage 2: which world to open is now async (IndexedDB), so the rest
    // of boot runs in a continuation. G.ready stays false until the disc is
    // filled, so the loop and the harnesses cannot see a half-built world.
    launchWorld(q).then(r => {
      adoptWorld(r.world, r.slot);
      // F-03: an old single-world save found with all five seats taken. It is left
      // where it is — the player is told, and nothing is written over a named world.
      if (r.refused === "full")
        toast("an older save was found, but all " + MC.SLOT_MAX + " worlds are full \u2014 it was not imported");
      if (q.has("yaw")) player.yaw = parseFloat(q.get("yaw")) || 0;
      if (q.has("pitch")) player.pitch = MC.clamp(parseFloat(q.get("pitch")) || 0, -1.55, 1.55);
      const tp = q.has("tp") ? q.get("tp").split(",").map(parseFloat) : null;
      if (tp && isFinite(tp[0]) && isFinite(tp[1])) startAt(tp[0], tp[1]);
      else startAt(player.pos[0], player.pos[2]);   // 3x3 under the player, so they cannot fall
      fillDisc(() => {                           // ... then the rest of the disc
        G.ready = true;
        updateHud();
        refreshSlots();
        if (benchSecs) {
          G.benchSeconds = benchSecs;
          benchStart({ R: parseInt(q.get("r"), 10) || 0,
                       density: parseFloat(q.get("density")) || 0,
                       fov: parseFloat(q.get("fov")) || 0 });
        }
        rafId = requestAnimationFrame(frame);
      });
    });
  }

  // Which world to open, in precedence order:
  //   ?seed=   deterministic and ephemeral — screenshots and harnesses must not
  //            depend on what the browser happens to have saved, and no slot is
  //            touched (so nothing is written back over a real world).
  //   ?slot=   a named slot (the play harness drives the slot UI through this).
  //   pointer  the slot this browser last had open.
  //   legacy   a pre-slot save, adopted into "World 1".
  //   none     a fresh random world, attached to no slot.
  function launchWorld(q) {
    const rnd = () => new MC.World((Math.random() * 1e9) | 0, false);
    if (q.has("seed")) {
      const s = parseInt(q.get("seed"), 10);
      return Promise.resolve({ world: new MC.World(isFinite(s) ? s >>> 0 : 0, false), slot: null });
    }
    // ?new = "do not reopen anything this load". It stays ephemeral: deleting a
    // named world is the menu's job, never a URL flag's.
    if (q.has("new")) return Promise.resolve({ world: rnd(), slot: null });
    const want = q.has("slot") ? q.get("slot") : MC.getCurrentSlot();
    if (want) {
      return MC.loadWorldSlot(want).then(w => w ? { world: w, slot: want } : null).then(r =>
        r || MC.getSlots().then(list => list.length
          ? MC.loadWorldSlot(list[0].name).then(w2 => ({ world: w2, slot: list[0].name }))
          : { world: rnd(), slot: null })
      ).catch(() => ({ world: MC.loadWorld() || rnd(), slot: null }));
    }
    return MC.importLegacySlot()
      .then(r => r ? { world: r.world, slot: r.name, refused: r.refused } : { world: rnd(), slot: null })
      .catch(() => ({ world: MC.loadWorld() || rnd(), slot: null }));
  }

  // Fill the render-distance disc in small timed batches (the same budget as one
  // frame) with a progress readout. Doing it in timed tasks rather than in frame()
  // means the world is complete before the first frame is ever drawn — tests and
  // screenshots see a whole world, and the browser can paint between batches.
  function fillDisc(then) {
    const pcx = chunkOf(player.pos[0]), pcz = chunkOf(player.pos[2]);
    const ring = world.ring(pcx, pcz, G.R);
    lastRing = ring;
    const label = document.querySelector(".hint");
    let i = 0;
    (function step() {
      let k = 0;
      while (i < ring.length && k < 4) {
        const e = ring[i++];
        world.ensure(e.cx, e.cz);
        if (e.mesh && world.neighboursReady(e.cx, e.cz)) {
          const c = world.chunkAt(e.cx, e.cz);
          if (c && (c.dirty || c.lod !== lodFor(c.cx, c.cz))) renderer.upload(c, meshFor(c));
        }
        k++;
      }
      if (label) label.textContent = i < ring.length
        ? "generating… " + Math.round(i / ring.length * 100) + "%"
        : (G.slotName ? "saved in world \u201c" + G.slotName + "\u201d"
                      : "not saved \u2014 pick or create a world below");
      if (i < ring.length) return setTimeout(step, 0);
      // one last pass: chunks whose outer neighbour arrived late
      for (const e of ring) {
        if (!e.mesh) continue;
        const c = world.chunkAt(e.cx, e.cz);
        if (c && (c.dirty || c.lod !== lodFor(c.cx, c.cz)) && world.neighboursReady(e.cx, e.cz))
          renderer.upload(c, meshFor(c));
      }
      then();
    })();
  }

  // Put the player on the surface at (x,z) and make sure there is ground under
  // them: the 3x3 ring is generated and meshed synchronously, the rest of the
  // disc arrives over the following frames (boot, new world and teleport all use
  // this, so the player can never spawn over the void).
  function startAt(x, z) {
    const h = world.colHeight(Math.floor(x), Math.floor(z));   // the column the feet are in
    player.pos = [x, h + 0.05, z];
    player.eye = [x, h + 0.05 + MC.PLAYER.EYE, z];
    player.vel = [0, 0, 0];
    player.fly = false;
    const pcx = chunkOf(x), pcz = chunkOf(z);
    for (let cz = pcz - 1; cz <= pcz + 1; cz++)
      for (let cx = pcx - 1; cx <= pcx + 1; cx++) world.ensure(cx, cz);
    // only mesh what already has all 9 neighbours: meshing the 3x3 on its own
    // would bake a wall of side-faces along its border (D7)
    for (const c of world.active)
      if (c.dirty && world.neighboursReady(c.cx, c.cz))
        renderer.upload(c, meshFor(c));
  }

  // Installs a world as *the* world: the old one's buffers are already gone, the
  // drop hook is re-armed, and the player is put back on the spawn column.
  let inv = null;                 // NF-19: what the player is carrying in this world

  function adoptWorld(w, slotName) {
    const prevSeed = world && world.seed;
    world = w;
    // NF-15: one minimap per world. The world tells it which chunks arrived, so a
    // chunk that streams in marks its 256 cells dirty and the next sync repaints
    // only those.
    if (MC.Minimap)
    {
      minimap = new MC.Minimap({});
      world.onChunkLoaded = (cx, cz) => minimap.markChunk(cx, cz);
    }
    // NF-42: entities belong to the world the same way the minimap does. They are
    // restored from the slot record into `stored`, where they wait for the chunk
    // under them to be loaded - a penned animal ticking over an unloaded chunk
    // would be standing on a floor that is not there.
    if (MC.EntityManager)
    {
      entities = new MC.EntityManager(world, {
        cap: MC.ENTITY_CAPS[G.quality] || 32, herds: true,
        // NF-55: litter has its own budget, so a field of dropped cobblestone can
        // never starve the herd and a herd can never delete your stuff.
        itemCap: MC.ENTITY_ITEM_CAP,
        // The pack decides whether a drop is picked up, because the pack is the thing
        // that runs out. A "no" is a no: the item stays where it is and you can come
        // back for it. What does fit is taken, and the remainder is put back down
        // rather than lost.
        onPickup: e => {
          if (!inv) return false;
          const left = inv.add(e.item.id, e.item.n);
          if (left === e.item.n) return false;
          if (left > 0) entities.drop(e.item.id, left, e.body.pos[0], e.body.pos[1], e.body.pos[2], { pop: false });
          refreshHotbarCounts();
          scheduleSave();
          return true;
        }
      });
      entities.restore(world.meta && world.meta.entities);
      // Chunks the world generated before anything was listening still get their
      // herds; the hook only covers the ones that arrive after this.
      entities.prime();
      const onLoaded = world.onChunkLoaded;
      world.onChunkLoaded = (cx, cz) => { if (onLoaded) onLoaded(cx, cz); entities.onChunkLoad(cx, cz); };
    }
    // NF-36: a saved world brings its own time of day. ?time= still wins, because
    // the harness pages pin the sky they are measured under.
    if (timeQuery !== null) world.clock.time = timeQuery;
    // A new world means a new seed: tell the worker to drop the old one's caches
    // so a long session does not accumulate worlds it will never ask about again.
    if (GENQ.worker && prevSeed !== undefined && prevSeed !== w.seed) {
      GENQ.worker.postMessage({ t: "forget", seed: prevSeed });
    }
    world.onDrop = c => {                                  // unloading must free the VBOs
      renderer.free(c);
      if (entities) entities.onChunkUnload(c.cx, c.cz);
    };
    undo.clear();                              // NF-03: that history is not this world's
    if (water) water.clear();                  // NF-10: nor is a queue of coordinates
    if (fall) fall.clear();                    // NF-35: nor are the blocks in the air
    // NF-39: the weather is derived from the seed and the day, so adopting a world
    // rebuilds it rather than restoring it. A world loaded at day 40 gets the
    // weather it would have had, not the weather the session happened to be in.
    if (MC.Weather) { w.weather = new MC.Weather(w.seed); w.weather.force = G.forceWeather; }
    // NF-05: the bar belongs to the world, so adopting it adopts the bar. A world
    // saved before palettes existed keeps the default bar.
    setPalette(world.meta && world.meta.palette);
    G.slotName = slotName || null;
    G.dirty = false;
    G.saved = true;
    // Only a world that belongs to a slot may move the pointer. An ephemeral or
    // slot-less world used to setCurrentSlot(null) here, so the next ordinary
    // visit no longer reopened the player's real world.
    if (G.slotName) MC.setCurrentSlot(G.slotName);
    player = new MC.Player(world, world.spawn());
    // NF-33: a body in flowing water gets pushed, and the flow module is the only
    // thing that knows which way the sheet is running.
    player.current = water;
    // NF-52: the appetite belongs to the player in this world, so adopting the world
    // adopts the hunger bar. A world saved before hunger existed starts fed.
    if (player.hunger && typeof world.meta.hunger === "number")
      player.hunger.value = MC.clamp(world.meta.hunger, 0, MC.HUNGER.MAX);
    // NF-19: the pack belongs to the world, not to the session. A world saved before
    // inventories existed starts with an empty one, which is what survival means
    // before you have broken anything.
    inv = new MC.Inv();
    inv.load(MC.cleanInventory(world.meta.inventory));
    setMode(world.meta.mode, false);
    refreshMeta();
  }

  // R: a new seed. Inside a slot that means "re-roll this slot" (the slot is
  // kept, its contents are replaced) — creating slots is the menu's job.
  function newWorld() {
    if (!G.ephemeral) MC.clearSave();
    const seed = (Math.random() * 1e9) | 0;
    const keep = world && world.meta ? { name: world.meta.name, created: world.meta.created,
                                         palette: G.palette } : null;
    if (G.slotName) {
      MC.saveWorldSlot(G.slotName, new MC.World(seed, false)).then(ok => {
        if (!ok) toast("could not reset the saved world");
      });
    }
    world.clear();                             // frees every VBO through onDrop
    const w = new MC.World(seed, false);
    w.carryMeta(keep);                         // same world, new terrain: name + birthday survive
    adoptWorld(w, G.slotName);
    const s = world.spawn();
    startAt(s.x, s.z);
    G.ready = false;
    G.saved = true;
    fillDisc(() => { G.ready = true; updateHud(); refreshSlots(); });
    toast("new world");
  }

  // The only way the UI asks for a re-roll. Bare `R` used to do this with no
  // warning: one mis-key and a saved world was empty land (F-02). The confirm
  // names the world and counts what is about to be thrown away.
  function requestNewWorld() {
    const m = world && world.meta;
    const edits = world ? world.editCount : 0;
    const what = m ? '"' + m.name + '"' : "this world";
    const where = G.slotName ? " The slot stays \u2014 only the land inside it is replaced." : "";
    const msg = "Re-roll the terrain of " + what + "? " + edits + " edit" + (edits === 1 ? "" : "s") +
                " will be lost." + where;
    if (typeof confirm === "function" && !confirm(msg)) { toast("re-roll cancelled"); return false; }
    newWorld();
    return true;
  }

  // ---------- world slots (Tier 3 Stage 2, D2) ----------
  // Replaces the live world. Every buffer goes through world.onDrop, and the
  // disc is rebuilt through fillDisc, so switching slots cannot leak a VBO or
  // leave the player standing over the void.
  function adoptAndFill(w, slotName) {
    world.clear();
    adoptWorld(w, slotName);
    const s = world.spawn();
    startAt(s.x, s.z);
    G.ready = false;
    G.saved = true;
    fillDisc(() => { G.ready = true; updateHud(); refreshSlots(); });
  }

  function switchSlot(name) {
    if (!name) return Promise.resolve(false);
    if (G.slotName && name === G.slotName) return Promise.resolve(true);
    flushSave();                               // do not drop edits from the old slot
    return MC.loadWorldSlot(name).then(w => {
      if (!w) { toast("could not open " + name); refreshSlots(); return false; }
      adoptAndFill(w, name);
      toast("opened " + name);
      return true;
    }, err => { toast("could not open " + name + ": " + ((err && err.message) || err)); return false; });
  }

  // After a delete leaves nothing behind, give the player somewhere to stand
  // rather than an empty menu: a fresh world that is attached to no slot.
  function abandonSlot() {
    adoptAndFill(new MC.World((Math.random() * 1e9) | 0, false), null);
    toast("new world (not saved)");
  }

  function renderSlots(list) {
    const sel = document.getElementById("slotSelect");
    if (!sel) return;
    sel.innerHTML = "";
    for (const s of list) {
      const o = document.createElement("option");
      o.value = s.name;
      // T-19: the picker answers "which one is this, when did I last save it, and
      // what is it costing me" without opening it. A record written before these
      // fields existed says so rather than showing 0.
      o.textContent = s.name + "  \u00b7  seed " + s.seed + "  \u00b7  " + s.edits + " edits" +
        "  \u00b7  " + (s.bytes ? MC.formatBytes(s.bytes) : "size unknown") +
        "  \u00b7  saved " + (s.saved ? MC.formatWhen(s.saved) : "unknown");
      sel.appendChild(o);
    }
    if (!list.length) {
      const o = document.createElement("option");
      o.value = ""; o.textContent = "(no saved worlds)";
      sel.appendChild(o);
    }
    sel.value = G.slotName || "";
    const note = document.getElementById("slotNote");
    if (note) note.textContent = list.length + "/" + MC.SLOT_MAX + " worlds \u00b7 " + MC.slotBackend();
    const del = document.getElementById("slotDelete");
    if (del) del.disabled = !G.slotName;
    const exp = document.getElementById("slotExport");
    if (exp) exp.disabled = !G.slotName;
    // the HUD quotes the size of the open world's record
    for (const s of list) if (s.name === G.slotName) G.slotBytes = s.bytes || 0;
  }

  function refreshSlots() {
    return MC.getSlots().then(renderSlots, () => renderSlots([]));
  }

  function newSlot(seedText) {
    let name = null;
    try { name = prompt("New world name", "World " + (Math.floor(Math.random() * 9000) + 1000)); }
    catch (e) { name = ""; }              // a sandboxed prompt() throws
    if (name === null) return Promise.resolve({ ok: false, reason: "cancelled" });
    name = String(name).trim() || "World " + (Math.floor(Math.random() * 9000) + 1000);
    // T-19: the seed box next to the button. Digits are the seed; any other text
    // is hashed to one, so "hello" builds the same world every time. Passing
    // seedText directly (the tests do) skips the box.
    const box = document.getElementById("newSeed");
    const seed = MC.seedFromText(seedText === undefined ? (box ? box.value : "") : seedText);
    if (box) box.value = "";
    return MC.createWorldSlot(name, seed).then(r => {
      if (!r.ok) { toast(r.reason === "full" ? MC.SLOT_MAX + " worlds is the limit \u2014 delete one first" : r.reason); refreshSlots(); return r; }
      toast("created " + r.name + " \u00b7 seed " + seed);
      return switchSlot(r.name).then(() => r);
    });
  }

  function deleteSlot() {
    const name = G.slotName;
    if (!name) { toast("no world selected"); return Promise.resolve(false); }
    let yes = true;
    try { yes = confirm("Delete \u201c" + name + "\u201d? Its edits are gone for good."); }
    catch (e) { yes = true; }            // a sandboxed confirm() throws
    if (!yes) return Promise.resolve(false);
    return MC.deleteWorldSlot(name).then(() => {
      toast("deleted " + name);
      G.slotName = null;
      MC.getSlots().then(list => {
        if (list.length) switchSlot(list[0].name);
        else abandonSlot();
      });
      return true;
    });
  }

  // ---- NF-04: export / import ------------------------------------------------
  //
  // The world is four numbers and a list of changed cells, so the file is that and
  // nothing else (js/world.js owns the shape and the validation). What lives here
  // is the browser half: turn the record into a download, turn a picked file into
  // a slot, and say in the toast what went wrong when it did not import.
  function exportWorld() {
    const name = G.slotName;
    if (!name) { toast("no world selected"); return Promise.resolve({ ok: false, reason: "no world" }); }
    return MC.exportWorldSlot(name).then(r => {
      if (!r.ok) {
        toast(r.reason === "missing" ? "nothing saved for " + name + " yet" : r.reason);
        return r;
      }
      const url = URL.createObjectURL(new Blob([r.json], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      // "<name>.mine.json" — the .mine marks it as ours in a downloads folder full
      // of json, and the gate asserts this name rather than trusting it.
      a.download = r.name.replace(/[^\w.-]+/g, "-") + ".mine.json";
      r.file = a.download;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast("exported " + r.name + " \u00b7 " + r.edits + " edits");
      return r;
    });
  }

  // A File from the picker, or its text (the tests hand text directly). The size
  // check happens before the read: handing a 200 MB file to file.text() would
  // allocate the whole thing just to be told no.
  function importWorld(fileOrText) {
    if (fileOrText == null) return Promise.resolve({ ok: false, reason: "no file" });
    const text = typeof fileOrText === "string" ? Promise.resolve(fileOrText)
               : (fileOrText.size > MC.EXPORT_MAX)
                 ? Promise.resolve({ ok: false, reason: "too big", bytes: fileOrText.size })
                 : fileOrText.text();
    return Promise.resolve(text).then(t =>
      t && typeof t === "object" ? t : MC.importWorldSlot(t)
    ).then(r => {
      if (!r.ok) { toast(importReason(r)); refreshSlots(); return r; }
      toast("imported " + r.name + " \u00b7 " + r.edits + " edits");
      return refreshSlots().then(() => r);
    });
  }

  // The reasons come from parseWorldFile / importWorldSlot. Everything the parser
  // rejects is the same thing to a player - the file is not a world - so the
  // detail goes in brackets rather than being dressed up as a choice they made.
  function importReason(r) {
    if (r.reason === "full") return MC.SLOT_MAX + " worlds is the limit \u2014 delete one first";
    if (r.reason === "quota") return "out of storage";
    if (r.reason === "too big")
      return "that file is over " + Math.round(MC.EXPORT_MAX / 1048576) + " MB";
    if (r.reason === "not JSON" || r.reason === "not a world" || r.reason === "not text")
      return "that is not a world file";
    return "that is not a world file (" + r.reason + ")";
  }

  function bindSlots() {
    const sel = document.getElementById("slotSelect");
    if (!sel) return;                    // harnesses without a slot UI
    refreshSlots();
    sel.addEventListener("change", () => {
      if (sel.value && sel.value !== G.slotName) switchSlot(sel.value);
    });
    const nb = document.getElementById("slotNew");
    if (nb) nb.addEventListener("click", newSlot);
    const db = document.getElementById("slotDelete");
    if (db) db.addEventListener("click", deleteSlot);
    const eb = document.getElementById("slotExport");
    if (eb) eb.addEventListener("click", exportWorld);
    const ib = document.getElementById("slotImport"), fi = document.getElementById("importFile");
    if (ib && fi) {
      ib.addEventListener("click", () => fi.click());
      fi.addEventListener("change", () => {
        const f = fi.files && fi.files[0];
        fi.value = "";                 // picking the same file twice must fire again
        importWorld(f);
      });
    }
  }

  // ---------- world metadata (Tier 3 Stage 3, D3) ----------
  // The pause menu shows what this world is: its name (editable), its seed, when
  // it was created and how much of it you have changed. Everything on screen comes
  // from world.meta, which is the same object the save writes — so the menu cannot
  // drift from what a reload would give back.
  function metaSummary() {
    if (!world) return "";
    const m = world.syncMeta();
    return "seed " + m.seed + " \u00b7 created " + MC.formatWhen(m.created) +
           " \u00b7 " + m.editCount + " edits" +
           (G.slotName ? " \u00b7 " + (G.slotBytes ? MC.formatBytes(G.slotBytes) : "size unknown") + " saved"
                       : " \u00b7 not saved");
  }

  function refreshMeta() {
    const el = document.getElementById("worldName");
    if (el && document.activeElement !== el) el.value = world ? world.meta.name : "";
    const info = document.getElementById("metaInfo");
    if (info) info.textContent = metaSummary();
    const btn = document.getElementById("metaRename");
    if (btn) btn.disabled = !world;
    const rb = document.getElementById("metaReroll");
    if (rb) rb.disabled = !world;
  }

  // Renaming a slot re-keys the record; renaming an unsaved world only changes the
  // name you are looking at, and says so rather than implying it was stored.
  function renameWorld(name) {
    if (!world) return Promise.resolve({ ok: false, reason: "no world" });
    const input = document.getElementById("worldName");
    if (name === undefined && input) name = input.value;
    const clean = MC.cleanWorldName(name);
    if (!clean) { toast("a world needs a name"); refreshMeta(); return Promise.resolve({ ok: false, reason: "bad name" }); }
    if (!G.slotName) {
      world.setName(clean);
      refreshMeta();
      toast("renamed \u2014 not saved");
      return Promise.resolve({ ok: true, name: clean, renamed: true, saved: false });
    }
    const from = G.slotName;
    return MC.renameWorldSlot(from, clean).then(r => {
      if (!r.ok) {
        toast(r.reason === "exists" ? "you already have a world called " + clean : "could not rename");
        G.slotName = from;                 // the pointer never moves on a refusal
        world.setName(from);
        refreshMeta(); refreshSlots();
        return r;
      }
      G.slotName = r.name;
      world.setName(r.name);
      MC.setCurrentSlot(r.name);
      refreshMeta(); refreshSlots();
      if (r.renamed) { flushSave(); toast("renamed " + from + " \u2192 " + r.name); }
      return r;
    }, () => { toast("could not rename"); refreshMeta(); return { ok: false, reason: "storage" }; });
  }

  function bindMeta() {
    const input = document.getElementById("worldName");
    if (!input) return;                    // harnesses without a meta UI
    const commit = () => { if (input.value !== (world && world.meta.name)) renameWorld(input.value); };
    input.addEventListener("change", commit);
    input.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); input.blur(); }
      e.stopPropagation();                 // WASD must not fire while typing a name
    });
    const btn = document.getElementById("metaRename");
    if (btn) btn.addEventListener("click", () => renameWorld(input.value));
    const rb = document.getElementById("metaReroll");
    if (rb) rb.addEventListener("click", requestNewWorld);
  }

  // ---------- NF-16: waypoints ----------
  // A mark is a place plus a name, and it belongs to the world: it rides the slot
  // record and comes back on reload. The list lives in the pause menu, which is
  // also the only place a mark gets a real name - a prompt() would drop the
  // pointer lock in the middle of play, and a name typed into the world is the
  // kind of thing you want to be able to correct.
  function dropWaypoint() {
    if (!world || !player) return null;
    const p = player.pos;
    const wp = world.addWaypoint("waypoint " + (world.waypoints().length + 1),
                                 p[0], Math.floor(p[1]), p[2]);
    if (!wp) { toast(MC.WAYPOINT_MAX + " marks is the limit \u2014 clear one in the menu"); return null; }
    scheduleSave();
    refreshWaypoints();
    toast("\u25c7 " + wp.name + " at " + wp.x + ", " + wp.z);
    return wp;
  }

  // startAt puts the feet on the surface of the target column. That is the safe
  // answer, but not always the right one: a mark on a ledge, a rooftop or a
  // platform should put you there, provided the recorded spot is still somewhere
  // to stand - solid under, two cells of air above. Otherwise the height is
  // ignored rather than trusted.
  function gotoXY(x, z, y) {
    startAt(x + 0.5, z + 0.5);
    if (y > 0 && world.get(x, y - 1, z) && !world.get(x, y, z) && !world.get(x, y + 1, z)) {
      player.pos[1] = y + 0.05;
      player.eye[1] = y + 0.05 + MC.PLAYER.EYE;
    }
    streamStep();                       // the disc around the new spot, right away
    return true;
  }
  function gotoWaypoint(i) {
    if (!world) return false;
    const wp = world.waypoints()[i];
    if (!wp) return false;
    return gotoXY(wp.x, wp.z, wp.y);
  }

  // NF-18: dying. The death screen is not a pause - the world keeps ticking behind
  // it - but the player is out of it. Releasing pointer lock is what stops the
  // player entirely, because the tick only updates the player while the pointer is
  // locked; the keys are cleared so a held W does not survive into the next life.
  let deathEl = null, deathCauseEl = null, deathNoteEl = null, respawnMarkBtn = null, deathMark = null;
  function die() {
    if (G.dead) return;
    G.dead = true;
    for (const k in player.keys) player.keys[k] = false;
    G.canvasPressed = false; G.placeHeld = false; G.breakTarget = null;
    if (document.pointerLockElement) document.exitPointerLock();
    const cause = player.health.lastCause || "the world";
    if (deathCauseEl) deathCauseEl.textContent = "killed by " + cause;
    const near = world.nearestWaypoint(player.pos[0], player.pos[2]);
    deathMark = near ? near.wp : null;
    if (respawnMarkBtn) respawnMarkBtn.hidden = !deathMark;
    if (deathNoteEl) deathNoteEl.textContent = "hearts " + player.health.hp + " of " + player.health.max +
      " \u00b7 deaths " + player.health.deaths + (deathMark ? " \u00b7 \u25c7 " + deathMark.name + " is the nearest mark" : "");
    if (deathEl) deathEl.classList.remove("hidden");
    scheduleSave();
  }

  function respawnPlayer(atMark) {
    if (!G.dead) return false;
    player.health.respawn();
    G.dead = false;
    if (deathEl) deathEl.classList.add("hidden");
    const s = atMark && deathMark ? deathMark : world.spawn();
    gotoXY(Math.floor(s.x), Math.floor(s.z), Math.floor(s.y));
    toast("respawned at " + (atMark && deathMark ? deathMark.name : "spawn"));
    return true;
  }

  // A left click on an animal hits it instead of digging the block behind it. The
  // reach and the crosshair cone are the same question feeding and shearing ask
  // (targetAnimal), so a player points at a thing and the verb follows the hand.
  // ---------- NF-20: the crafting grid ----------
  // Four cells, shapeless. A cell holds a block id or nothing; clicking one cycles
  // through what is actually in the pack, because offering a recipe for something you
  // do not have is a menu full of dead ends.
  let craftGrid = [0, 0, 0, 0];

  function packItems()
  {
    const seen = [];
    if (inv) for (const s of inv.slots) if (s && seen.indexOf(s.id) < 0) seen.push(s.id);
    return seen.sort((a, b) => a - b);
  }

  function refreshCraft()
  {
    const grid = document.getElementById("craftGrid");
    if (!grid) return;
    if (grid.children.length !== MC.CRAFT.GRID)
    {
      grid.innerHTML = "";
      for (let i = 0; i < MC.CRAFT.GRID; i++)
      {
        const b = document.createElement("button");
        b.className = "cell"; b.dataset.cell = String(i);
        b.addEventListener("click", () => {
          // Blank -> first item -> ... -> last item -> blank. A blank cell is part of
          // the cycle, not a special case that traps the click.
          const items = packItems();
          if (!items.length) return;
          const at = items.indexOf(craftGrid[i]);
          const next = (at + 1) % (items.length + 1);
          craftGrid[i] = next >= items.length ? 0 : items[next];
          refreshCraft();
        });
        grid.appendChild(b);
      }
    }
    [...grid.children].forEach((b, i) =>
      { b.textContent = craftGrid[i] ? (MC.BLOCKS[craftGrid[i]] || {}).name || "?" : "\u00b7"; });
    const r = MC.craftMatch(craftGrid);
    const out = document.getElementById("craftOut");
    if (out) out.textContent = r ? (r.n + " " + ((MC.BLOCKS[r.out] || {}).name || "?")) : "\u2014";
    const go = document.getElementById("craftGo");
    if (go) go.disabled = !r;
    const note = document.getElementById("craftNote");
    if (note && !r)
    {
      const can = MC.craftable(inv || new MC.Inv());
      note.textContent = can.length
        ? "The pack can make " + can.map(x => x.n + " " + ((MC.BLOCKS[x.out] || {}).name || "?")).join(", ") + "."
        : "Nothing in the pack can be crafted right now. Break something first.";
    }
    else if (note) note.textContent = "Two by two, in any order.";
  }

  function craftNow()
  {
    const r = MC.craft(inv, craftGrid);
    if (!r.ok) { toast(r.reason); refreshCraft(); return r; }
    toast("crafted " + r.n + " " + ((MC.BLOCKS[r.out] || {}).name || "?"));
    MC.audio.playPlace(r.out);
    refreshCraft(); refreshHotbarCounts(); scheduleSave();
    return r;
  }

  function bindCraft()
  {
    const go = document.getElementById("craftGo");
    if (go) go.addEventListener("click", craftNow);
    const clear = document.getElementById("craftClear");
    if (clear) clear.addEventListener("click", () => { craftGrid = [0, 0, 0, 0]; refreshCraft(); });
    refreshCraft();
  }

  // Creative or survival. Per world, not per settings: two worlds can be run two
  // ways, and a world that was built in creative should stay buildable forever.
  function mode() { return G.mode || "creative"; }
  function setMode(m, announce) {
    G.mode = (m === "survival") ? "survival" : "creative";
    if (player)
    {
      player.creative = G.mode === "creative";
      if (!player.creative && player.fly) player.fly = false;   // survival cannot fly
    }
    if (world && world.meta) world.meta.mode = G.mode;
    if (announce !== false) toast(G.mode === "creative" ? "creative: build from nothing" : "survival: what you break you carry");
    if (typeof refreshHotbarCounts === "function") refreshHotbarCounts();
    // Adopting a world is not a player action: setMode(false) runs on load, and a
    // load must not leave the world dirty (perf.html asserts exactly that).
    if (announce !== false) scheduleSave();
    return G.mode;
  }

  const ATTACK_DAMAGE = 2;              // one heart; a sheep takes four hits
  function attackNearby() {
    const e = targetAnimal();
    if (!e) return false;
    // The wall comes first if the wall is closer. An animal behind the face you are
    // looking at does not take the blow, any more than it would take the pickaxe.
    const hit = target(), ep = e.body.pos, ey = player.eye;
    const ad = Math.sqrt((ep[0] - ey[0]) * (ep[0] - ey[0]) +
                         (ep[1] + e.body.height * 0.6 - ey[1]) * (ep[1] + e.body.height * 0.6 - ey[1]) +
                         (ep[2] - ey[2]) * (ep[2] - ey[2]));
    if (hit && hit.dist <= ad) return false;
    if (!entities.hurt(e, ATTACK_DAMAGE, player.pos)) return false;
    toast(e.dead ? (e.name || e.type) + " is gone" : "hit " + (e.name || e.type));
    return true;
  }

  function refreshWaypoints() {
    const ul = document.getElementById("waypointList");
    if (!ul || !world || !player) return;
    const list = world.waypoints();
    const note = document.getElementById("waypointNote");
    if (note) note.textContent = list.length
      ? list.length + " of " + MC.WAYPOINT_MAX + " marks"
      : "no marks yet \u2014 B drops one where you stand";
    ul.innerHTML = "";
    for (let i = 0; i < list.length; i++) {
      const wp = list[i];
      const li = document.createElement("li");
      const name = document.createElement("input");
      name.type = "text"; name.maxLength = MC.WAYPOINT_NAME_MAX; name.value = wp.name;
      name.dataset.wp = String(i);
      name.addEventListener("change", () => {
        const k = Number(name.dataset.wp);
        if (world.renameWaypoint(k, name.value)) { scheduleSave(); toast("renamed"); }
        refreshWaypoints();
      refreshCraft();
      });
      // A waypoint name is typed text; it must not become WASD the moment the
      // menu loses focus to the field.
      name.addEventListener("keydown", e => e.stopPropagation());
      const where = document.createElement("span");
      where.className = "wpwhere";
      where.textContent = wp.x + ", " + wp.y + ", " + wp.z + " \u00b7 " +
        Math.round(Math.hypot(wp.x - player.pos[0], wp.z - player.pos[2])) + " m";
      const go = document.createElement("button");
      go.type = "button"; go.className = "ghost"; go.textContent = "Go";
      go.addEventListener("click", () => { if (gotoWaypoint(i)) { toast("\u25c7 " + wp.name); refreshWaypoints(); } });
      const del = document.createElement("button");
      del.type = "button"; del.className = "ghost"; del.textContent = "\u00d7";
      del.title = "clear this mark";
      del.addEventListener("click", () => { world.removeWaypoint(i); scheduleSave(); refreshWaypoints(); });
      li.appendChild(name); li.appendChild(where); li.appendChild(go); li.appendChild(del);
      ul.appendChild(li);
    }
  }

  function bindWaypoints() {
    const ul = document.getElementById("waypointList");
    if (!ul) return;                       // harnesses without the menu UI
    const sp = document.getElementById("waypointSpawn");
    if (sp) sp.addEventListener("click", () => {
      const s = world.spawn();
      // World.spawn() returns {x,y,z}, not a triple, and gotoXY wants the cell it
      // stands in - it adds the half-cell itself.
      if (gotoXY(Math.floor(s.x), Math.floor(s.z), Math.floor(s.y))) toast("back at spawn");
      refreshWaypoints();
    });
    const add = document.getElementById("waypointAdd");
    if (add) add.addEventListener("click", () => { dropWaypoint(); refreshWaypoints(); });
  }

  // NF-18: the death screen. Two ways back up - where the world was born, or the
  // nearest mark the player pinned, which is what a bed would be if there were beds.
  function bindVitals() {
    deathEl = document.getElementById("death");
    deathCauseEl = document.getElementById("deathCause");
    deathNoteEl = document.getElementById("deathNote");
    respawnMarkBtn = document.getElementById("respawnMark");
    const b = document.getElementById("respawnSpawn");
    if (b) b.addEventListener("click", () => { respawnPlayer(false); lock(); });
    if (respawnMarkBtn) respawnMarkBtn.addEventListener("click", () => { respawnPlayer(true); lock(); });
  }

  // ---------- editing ----------
  let saveTimer = 0;
  // A slot lives in IndexedDB, which is async; the legacy single-slot key is
  // synchronous and stays a mirror. Writing both costs one extra small write and
  // means a beforeunload (which cannot await a transaction) never loses an edit.
  function flushSave() {
    // A throwaway world (?seed= / ?new) never touches storage: not the slot
    // record, and not the legacy mirror either.
    if (G.ephemeral) { G.saved = true; G.dirty = false; return true; }
    if (world && world.meta) world.meta.palette = G.palette;   // NF-05: the bar travels with the world
    // NF-52: the appetite travels with the world too, and only when it is not full -
    // a world where nobody went hungry saves the bytes it saved before hunger existed.
    if (world && world.meta && player && player.hunger) world.meta.hunger = player.hunger.clean();
    // Only write the pack when there is something in it: an empty pack costs no bytes,
    // so a world that has never been mined saves exactly what it did before.
    if (world && world.meta && inv)
    {
      const rec = inv.toRecord();
      if (rec) world.meta.inventory = rec; else delete world.meta.inventory;
      if (world.meta.mode && world.meta.mode !== "creative") world.meta.mode = world.meta.mode;
      else delete world.meta.mode;
    }
    G.saved = MC.saveWorld(world);
    if (G.saved) G.dirty = false;
    if (!G.slotName) return G.saved;
    MC.saveWorldSlot(G.slotName, world).then(ok => {
      if (!ok) { G.saved = false; G.dirty = true; toast("save failed \u2014 storage full?"); }
      else G.slotBytes = Number(ok) || 0;   // the save resolves with the record size (T-19)
    }, () => { G.saved = false; });
    return G.saved;
  }
  function scheduleSave() {
    G.saved = false;
    G.dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 1200);
  }

  function target() {
    const d = player.dirVecInto(DIR);
    return MC.raycast(world, player.eye[0], player.eye[1], player.eye[2], d[0], d[1], d[2], 6.5);
  }

  function breakBlock() {
    const h = target();
    if (!h) return;
    const id = world.get(h.x, h.y, h.z);
    if (id === MC.BY_NAME.Bedrock) { toast("bedrock"); return; }
    // NF-55: a chest's contents need somewhere to go before the box comes apart, and
    // that has to be settled before anything changes. A break that succeeds and then
    // finds no room would delete forty cobblestones, so the answer is no.
    if (id === MC.BY_NAME.Chest)
    {
      const empty = MC.chestBreak(world, h.x, h.y, h.z, inv);
      if (!empty.ok) { toast(empty.reason); return; }
      if (empty.moved) toast("chest emptied into your pack");
    }
    // A set that changes nothing - out of bounds, or already air - must not pay
    // for a sound, a burst of debris or a save (F-16).
    // The meta has to be read before the write clears it: the drop (a top slab is
    // still a slab) and the undo (a top slab comes back as a top slab) both need it.
    const idMeta = world.metaAt(h.x, h.y, h.z);
    if (!world.set(h.x, h.y, h.z, 0, 0)) return;   // meta 0: the cell has no state once it is air
    // NF-19: what came out of the world is now carried by the player. The registry
    // says what a block drops (a grass top is soil, leaves crumble); everything else
    // drops itself.
    // NF-55: what the pack cannot take lands where it came from. The pack still gets
    // first refusal, so mining feels exactly the way it did; a full pack is the case
    // that used to delete the resource, and it is now a block sitting on the ground.
    if (inv) {
      const drop = MC.blockDrop(id, idMeta);
      if (drop) {
        const left = inv.add(drop, 1);
        if (left > 0 && entities) entities.drop(drop, left, h.x + 0.5, h.y + 0.5, h.z + 0.5);
      }
    }
    undo.record({ x: h.x, y: h.y, z: h.z, from: id, to: 0, fromMeta: idMeta, toMeta: 0 });   // NF-03
    if (player.hunger) player.hunger.spend(MC.HUNGER.DIG);      // NF-52: digging costs
    // NF-10: whatever was next to the hole may now have somewhere to go.
    wakeWaterAt(h.x, h.y, h.z);
    if (id === MC.BY_NAME.Furnace)
    {
      // NF-54: a broken furnace gives back what was inside it. Losing a half-cooked
      // pane of glass to a pickaxe is a rule nobody would choose.
      const sp = MC.furnaceSpill(world, h.x, h.y, h.z);
      if (sp && inv) { if (sp.in) inv.add(sp.in, 1); if (sp.ready) inv.add(sp.ready, 1); }
    }
    wakeFallAt(h.x, h.y, h.z);                 // NF-35: and the sand above may follow
    // Stage 3: debris from the broken block. Spawned **after** the voxel is
    // cleared — the particles collide with the world, and a particle born
    // inside a solid cell could never move.
    const b = MC.BLOCKS[id];
    MC.spawnBreakParticles(G.particles, h.x, h.y, h.z, b && b.solid ? b.color : null);
    MC.audio.playBreak(id);          // Tier 3 Stage 1
    refreshMeta();                   // the menu's "N edits" stays truthful
    scheduleSave();
  }

  // Break progress (Stage 5): hold the left button and the block cracks; let go,
  // or move the aim to another block, and it starts over. Progress accumulates in
  // **seconds** against the block's hardness, so a 120 Hz display breaks no faster
  // than a 30 Hz one — the old version counted frames and broke twice as fast at
  // 120 Hz. A single click no longer breaks anything.
  const BREAK_COOLDOWN = 0.15;
  function updateBreakProgress(dt) {
    if (G.breakCooldown > 0) G.breakCooldown = Math.max(0, G.breakCooldown - dt);
    if (!G.locked || !G.canvasPressed) { G.breakTarget = null; return; }
    const h = target();
    if (!h) { G.breakTarget = null; return; }
    const hard = MC.breakTime(world.get(h.x, h.y, h.z));
    if (!isFinite(hard)) { G.breakTarget = null; return; }   // bedrock never cracks
    const t = G.breakTarget;
    if (!t || t.x !== h.x || t.y !== h.y || t.z !== h.z) {
      G.breakTarget = { x: h.x, y: h.y, z: h.z, progress: 0, hardness: hard };
      return;                                                 // retarget: progress resets
    }
    if (G.breakCooldown > 0) { t.progress = 0; return; }      // a beat between two blocks
    t.hardness = hard;
    t.progress += dt;
    if (t.progress >= hard) {
      breakBlock();
      G.breakCooldown = BREAK_COOLDOWN;
      G.breakTarget = null;
    }
  }

  // Where a placement would land for a given hit: the cell on the far side of the
  // face the crosshair is on, or null if the placement rules refuse it (already
  // solid, or inside the player). NF-09: placeBlock() and the ghost box both ask
  // this one question, so the box can never promise a cell the click will not fill.
  function placeCellFor(h, out) {
    if (!h) return null;
    const x = h.x + h.normal[0], y = h.y + h.normal[1], z = h.z + h.normal[2];
    const cur = world.get(x, y, z);
    if (cur && MC.isSolid(cur)) return null;
    const p = player.pos;
    if (x + 1 > p[0] - MC.PLAYER.HALF && x < p[0] + MC.PLAYER.HALF &&
        z + 1 > p[2] - MC.PLAYER.HALF && z < p[2] + MC.PLAYER.HALF &&
        y + 1 > p[1] && y < p[1] + MC.PLAYER.HEIGHT) return null;
    const o = out || { x: 0, y: 0, z: 0, from: 0 };   // NF-27: the draw path reuses one
    o.x = x; o.y = y; o.z = z; o.from = cur;
    return o;
  }

  // NF-54: right-clicking a furnace is using it, not building on it. The item in
  // hand decides which: fuel buys seconds, a smeltable item starts the job, and a
  // finished furnace hands its result over before it considers anything else.
  // NF-55: the chest panel. Two columns and a click: the chest's kinds on the left,
  // the pack's on the right, and a click moves a stack that way. A grid of 36 slots
  // would be truer to the record and worse to click on a touch screen.
  let chestAt = null;
  function chestEls()
  {
    return { panel: document.getElementById("chestPanel"),
             list: document.getElementById("chestList"),
             pack: document.getElementById("chestPack"),
             note: document.getElementById("chestNote") };
  }
  function chestKinds(inv)
  {
    const out = [];
    for (let i = 0; i < inv.cap; i++)
    {
      const s = inv.slots[i];
      if (!s) continue;
      const hit = out.find(o => o.id === s.id);
      if (hit) hit.n += s.n; else out.push({ id: s.id, n: s.n });
    }
    return out;
  }
  function refreshChest()
  {
    const el = chestEls();
    if (!el.list) return;
    if (!chestAt) { el.panel.classList.add("hidden"); return; }
    el.panel.classList.remove("hidden");
    const box = MC.chestInv(world, chestAt[0], chestAt[1], chestAt[2]);
    const draw = (host, inv, dir) =>
    {
      host.textContent = "";
      for (const k of chestKinds(inv))
      {
        const b = document.createElement("button");
        b.className = "kb";
        b.textContent = ((MC.BLOCKS[k.id] || {}).name || "?") + " " + k.n;
        b.addEventListener("click", () => moveChestItem(k.id, dir));
        host.appendChild(b);
      }
      if (!host.childNodes.length)
      {
        const s = document.createElement("span");
        s.textContent = "empty";
        host.appendChild(s);
      }
    };
    // The direction is read from the row's point of view: a row in the chest column
    // moves out of the chest, a row in the pack column moves into it.
    draw(el.list, box, -1);
    draw(el.pack, inv, 1);
    el.note.textContent = "click a stack to move it";
  }
  // dir 1 puts into the chest, -1 takes out. A stack at a time, because the record
  // is stacks and a partial move would leave the rest in a slot nobody can see.
  function moveChestItem(id, dir)
  {
    if (!chestAt || !inv) return false;
    const box = MC.chestInv(world, chestAt[0], chestAt[1], chestAt[2]);
    const from = dir > 0 ? inv : box, to = dir > 0 ? box : inv;
    const have = from.count(id);
    if (!have) return false;
    const want = Math.min(have, MC.STACK);
    const left = to.add(id, want);
    from.take(id, want - left);
    if (left) toast("no room");
    MC.chestSave(world, chestAt[0], chestAt[1], chestAt[2], box);
    refreshChest();
    refreshHotbarCounts();
    scheduleSave();
    return true;
  }
  function openChest(x, y, z)
  {
    chestAt = [x, y, z];
    refreshChest();
    MC.audio.playPlace(MC.BY_NAME.Chest);
    return true;
  }
  function closeChest() { chestAt = null; refreshChest(); }

  function useFurnace(x, y, z)
  {
    const cur = MC.furnaceAt(world, x, y, z);
    if (cur && cur.ready)
    {
      const out = MC.furnaceTake(world, x, y, z);
      if (!inv || inv.add(out, 1)) { MC.furnaceHoldReady(world, x, y, z, out); toast("your pack is full"); return true; }
      toast("took " + ((MC.BLOCKS[out] || {}).name || "it"));
      refreshHotbarCounts();
      scheduleSave();
      return true;
    }
    const held = G.palette[G.sel];
    if (!held) return false;
    const r = MC.smeltRecipeFor(held);
    const burn = MC.fuelSecondsFor(held);
    if (!r && !burn)
    {
      toast(cur && cur.in ? "the furnace is cooking " + ((MC.BLOCKS[cur.out] || {}).name || "?")
                          : "that will not go in the furnace");
      return false;
    }
    const got = r ? MC.furnaceLoad(world, x, y, z, held) : MC.furnaceFuel(world, x, y, z, held);
    if (!got.ok) { toast(got.reason); return false; }
    if (G.mode === "survival" && inv) inv.take(held, 1);
    toast(r ? "furnace: " + ((MC.BLOCKS[held] || {}).name || "?") + " in"
            : "furnace: +" + got.seconds + " s of heat");
    MC.audio.playPlace(held);
    scheduleSave();
    return true;
  }

  function placeBlock() {
    const t = target();
    // A container you are aiming at is a thing to use, not a surface to build on.
    if (t && world.get(t.x, t.y, t.z) === MC.BY_NAME.Chest) { openChest(t.x, t.y, t.z); return true; }
    if (t && world.get(t.x, t.y, t.z) === MC.BY_NAME.Furnace && useFurnace(t.x, t.y, t.z)) return true;
    const c = placeCellFor(t);
    if (!c) return false;
    const placed = G.palette[G.sel];
    if (!placed) return false;
    // NF-19: in survival a placement comes out of the pack, and an empty pack is an
    // answer, not a silent no. Creative builds from nothing, which is the behaviour
    // every gate before this increment was written against.
    if (G.mode === "survival" && inv && inv.count(placed) <= 0)
    { toast("out of " + (MC.BLOCKS[placed] ? MC.BLOCKS[placed].name : "that")); return false; }
    const fromMeta = world.metaAt(c.x, c.y, c.z);   // a water level, if `from` is water
    if (!world.set(c.x, c.y, c.z, placed, 0)) return false;   // a placed block starts with no meta
    if (G.mode === "survival" && inv) inv.take(placed, 1);
    undo.record({ x: c.x, y: c.y, z: c.z, from: c.from, to: placed, fromMeta: fromMeta, toMeta: 0 });  // NF-03: `from` may be water
    MC.audio.playPlace(placed);   // Tier 3 Stage 1
    // NF-34: a placement disturbs the air around it a little - the same dust helper as
    // a landing, at a fraction of the power. It is the block arriving, not coming apart,
    // so it gets no break burst.
    const pb = MC.BLOCKS[placed];
    MC.impactParticles(G.particles, c.x, c.y, c.z, pb && pb.color ? pb.color : null, 0.18);
    // NF-10: a bucket of water placed in the world starts moving on the next tick.
    if (placed === MC.BY_NAME.Water) water.schedule(c.x, c.y, c.z);
    wakeFallAt(c.x, c.y, c.z);                 // NF-35: a placed block falls if it has nothing under it
    refreshMeta();
    scheduleSave();
    return true;
  }

  // NF-09: hold the right button and the placement repeats, so you can run the
  // crosshair along a wall while strafing and lay a line instead of clicking forty
  // times. Timed in **seconds** like the break beat (the F-17/F-18 lesson): a 120 Hz
  // display places no faster than a 30 Hz one. A refused placement waits its turn
  // too, so aiming at the sky with the button held does not re-raycast every frame.
  //
  // The repeat stays on the face the press started on (spec NF-09): the same side
  // of the same plane, so a wall strafed along gets a line on its face, and a deck
  // walked backwards over gets a line on its top. Without the lock, a beat that fired
  // before the player had moved a whole cell put its ray on the block it had just
  // placed and built the next one out from it, towards the player - the line came
  // up short and grew a lump wherever the timing fell that way.
  const PLACE_COOLDOWN = 0.18;
  function faceOf(h) {
    const ax = h.normal[0] ? 0 : h.normal[1] ? 1 : 2;
    return { ax: ax, n: h.normal[ax], plane: ax === 0 ? h.x : ax === 1 ? h.y : h.z };
  }
  function onFace(h, f) {
    if (!h || !f) return false;
    const g = faceOf(h);
    return g.ax === f.ax && g.n === f.n && g.plane === f.plane;
  }
  function updatePlaceHeld(dt) {
    if (G.placeCooldown > 0) G.placeCooldown = Math.max(0, G.placeCooldown - dt);
    if (!G.locked || !G.placeHeld) return;
    if (G.placeCooldown > 0) return;
    if (onFace(target(), G.placeFace)) placeBlock();
    G.placeCooldown = PLACE_COOLDOWN;
  }

  // NF-03: one command peels off one *action*, which is often several blocks (the
  // line placed while holding right-click). The toast says how many came back, so a
  // merged burst does not look like a single block.
  function undoEdit() {
    const r = undo.undo();
    if (!r) { toast("nothing to undo"); return false; }
    repayUndone(r.cells);
    toast(r.blocks ? "undid " + r.blocks + " block" + (r.blocks === 1 ? "" : "s")
                   : "undo left nothing to put back");
    return true;
  }

  // NF-55: the item side of an undone break. An undo puts the block back into the
  // world, so the thing that came out of it has to leave the game - otherwise Ctrl+Z
  // mints cobblestone. It is taken off the ground first, because that drop is the one
  // the break put there (a full pack pays out onto the floor), and out of the pack if
  // nothing is lying at the cell: the break paid into the pack, so the pack pays back.
  // What is left is the world exactly as it was before the break - the block, and
  // nothing else.
  //
  // The case that cannot be balanced is a drop the player has already spent or that
  // already expired: the pack is fungible, so there is no item left to point at. Then
  // the block simply comes back, which is the same choice the undo of a placement
  // makes in NF-19.
  const UNDO_TAKE_DIST = 2.5;   // a drop hops about a block, and the magnet walks it
                                // toward the player, so "where the block was" is a radius
  function repayUndone(cells) {
    if (!cells || !inv || !entities) return 0;
    let back = 0;
    for (const c of cells) {
      if (c.to !== 0) continue;                    // a placement: NF-19 owns that side
      const drop = MC.blockDrop(c.from, 0);
      if (!drop) continue;
      if (entities.takeNear(drop, c.x + 0.5, c.y + 0.5, c.z + 0.5, UNDO_TAKE_DIST)) back++;
      else if (inv.take(drop, 1) === 1) back++;
    }
    if (back) { refreshHotbarCounts(); scheduleSave(); }
    return back;
  }

  // NF-55: and its mirror. A redo takes the block out of the world again, so the thing
  // that came out of it has to come back into the game - into the pack if it fits, onto
  // the ground if it does not, exactly like the break itself. Without this, undo then
  // redo quietly loses a resource you had already paid for.
  function payRedone(cells) {
    if (!cells || !inv || !entities) return 0;
    let paid = 0;
    for (const c of cells) {
      if (c.to !== 0) continue;
      const drop = MC.blockDrop(c.from, 0);
      if (!drop) continue;
      const left = inv.add(drop, 1);
      if (left === 0 || entities.drop(drop, left, c.x + 0.5, c.y + 0.5, c.z + 0.5)) paid++;
    }
    if (paid) { refreshHotbarCounts(); scheduleSave(); }
    return paid;
  }

  function redoEdit() {
    const r = undo.redo();
    if (!r) { toast("nothing to redo"); return false; }
    payRedone(r.cells);
    toast(r.blocks ? "redid " + r.blocks + " block" + (r.blocks === 1 ? "" : "s")
                   : "redo left nothing to take");
    return true;
  }

  function pickBlock() {
    const h = target();
    if (!h) return;
    const b = MC.BLOCKS[world.get(h.x, h.y, h.z)];
    if (!b || b.liquid) return;
    const i = G.palette.indexOf(world.get(h.x, h.y, h.z));
    if (i >= 0) setSlot(i); else toast(b.name + " (not in the palette)");
  }

  // ---------- input ----------
  // Browsers refuse to start an AudioContext outside a user gesture, so audio is
  // unlocked by the first click/keypress rather than in boot(). R1: if there is
  // no AudioContext at all, say so once and carry on playing silently.
  let audioTried = false;
  function unlockAudio() {
    if (audioTried) return MC.audio.ok;
    audioTried = true;
    if (!MC.audio.unlock()) toast("audio not supported");
    G.audio = MC.audio.ok;
    return MC.audio.ok;
  }

  function lock() {
    unlockAudio();
    try {
      const p = G.canvas.requestPointerLock();
      if (p && p.catch) p.catch(() => toast("click the world to play"));
    } catch (e) { toast("click the world to play"); }
  }

  function bindInput() {
    const play = document.getElementById("play");
    play.addEventListener("click", lock);
    document.addEventListener("pointerlockchange", () => {
      G.locked = document.pointerLockElement === G.canvas;
      document.body.classList.toggle("playing", G.locked);
      G.overlay.classList.toggle("hidden", G.locked);
      // NF-16: the menu is where the marks are read, so the distances in it are
      // the distances from where the player stopped.
      if (!G.locked) { refreshWaypoints(); closeChest(); }
      // The menu is not a window you keep playing through. Whatever was held when
      // the mouse was released has to be let go: a key held across a pointer-lock
      // loss never fires its keyup, and the left button held would keep digging
      // into a block behind the menu (follow-up to F-02).
      if (!G.locked) { player.releaseKeys(); G.canvasPressed = false; G.breakTarget = null; G.placeHeld = false; }
      if (!G.locked && G.dirty) flushSave();
      if (!G.locked) refreshMeta();   // the menu is about to be read: restate the facts
    });

    document.addEventListener("mousemove", e => {
      if (!G.locked) return;
      // T-18: sensitivity scales the look, and invert-Y flips the vertical axis.
      const k = 0.0022 * G.sens;
      player.yaw -= e.movementX * k;
      player.pitch = MC.clamp(player.pitch + (G.invertY ? 1 : -1) * e.movementY * k, -1.55, 1.55);
    });

    G.canvas.addEventListener("mousedown", e => {
      unlockAudio();
      if (G.dead) return;
      if (!G.locked) { lock(); return; }
      e.preventDefault();
      // NF-18: an animal between the crosshair and the wall takes the blow.
      if (e.button === 0 && attackNearby()) { G.canvasPressed = false; return; }
      G.canvasPressed = (e.button === 0);
      if (e.button === 2) {
        const h = target();
        G.placeFace = h ? faceOf(h) : null;     // the face the repeat is held to
        placeBlock(); G.placeHeld = true; G.placeCooldown = PLACE_COOLDOWN;
      }
      else if (e.button === 1) pickBlock();
    });
    G.canvas.addEventListener("mouseup", e => {
      if (e.button === 0) { G.canvasPressed = false; G.breakTarget = null; }
      if (e.button === 2) G.placeHeld = false;      // NF-09: the line ends with the button
    });
    G.canvas.addEventListener("contextmenu", e => e.preventDefault());
    document.addEventListener("wheel", e => { if (G.locked) { setSlot(G.sel + (e.deltaY > 0 ? 1 : -1)); e.preventDefault(); } }, { passive: false });

    // NF-17: the switch became a lookup. js/keys.js owns the table; what is left
    // here is the behaviour each action triggers. The order matters in one place:
    // the block bar's digits are handled before the lookup, because decision D6
    // keeps 1-9 frozen whatever the map says.
    let lastWTap = -1e9;
    const wasDown = {};
    document.addEventListener("keydown", e => {
      if (e.code === "Escape") return;
      // None of the keys below belong to the menu. While the pause menu is open —
      // or while a world name is being typed — WASD, F, T, M, the hotbar digits and
      // the re-roll must do nothing at all (F-02).
      if (!G.locked) return;
      unlockAudio();
      if (e.code.startsWith("Digit") && !e.ctrlKey && !e.altKey) {
        const n = +e.code.slice(5);
        // A short last page has slots with nothing in them; the digit that would
        // pick one does nothing rather than wrapping to the front of the bar.
        if (n >= 1 && n <= 9 && G.page * PAGE + n - 1 < G.palette.length) {
          setSlot(G.page * PAGE + n - 1);
          e.preventDefault();
          return;
        }
      }
      const act = MC.KEYS.actionOf(G.keys, MC.KEYS.chordOf(e));
      if (!act) return;
      if (MC.KEYS.kindOf(act) === "hold") {
        const kn = MC.KEYS.keyOf(act);
        const fresh = !wasDown[kn];
        wasDown[kn] = true;
        player.keys[kn] = true;
        // A held key is not a string of taps. While a key stays down the browser fires
        // keydown again every ~30 ms with `repeat` set, and NF-31's 320 ms detector
        // counted those repeats: hold Space to jump over a long enough gap and the
        // repeats read as a double tap, the player starts flying, and they are left in
        // mid-air. Only a press the browser itself calls fresh is a tap.
        //
        // Flight is a creative power here as it is on the F key - a survival world that
        // can be flown by mashing jump is not a survival world. The refusal is silent,
        // because in survival that second tap is usually just a second jump and a toast
        // per hop is noise.
        if (kn === "space" && !e.repeat && G.mode === "creative")
          player.spacePressed(performance.now());
        if (kn === "w" && fresh) {
          const now = performance.now();
          if (now - lastWTap <= MC.SPRINT_TAP_MS) player.sprintTapped = true;
          lastWTap = now;
        }
        // F-19's double-tap still belongs to forward, not to the sprint key: it is
        // the route that needs no second key at all, which is the whole point of it.
        if (act === "sprint" && fresh && G.sprintMode === "toggle") {
          player.sprintLatch = !player.sprintLatch;
          toast(player.sprintLatch ? "sprint latched" : "sprint released");
        }
        e.preventDefault();
        return;
      }
      switch (act) {
        // NF-03. Ctrl+Z / Cmd+Z is not a chord the browser keeps for itself (unlike
        // Ctrl+W, F-19), so the page can take it. Ctrl+Shift+Z is the redo.
        case "undo": undoEdit(); break;
        case "redo": redoEdit(); break;
        case "fly":
          if (G.mode !== "creative") { toast("flight is a creative power"); break; }
          player.fly = !player.fly; toast(player.fly ? "flying" : "walking"); break;
        case "timeSkip": skipTime(0.25); toast("time skipped"); break;
        case "reroll": requestNewWorld(); break;
        // Decision D9: N is the map, M stays mute.
        case "map":
          G.mapOn = !G.mapOn;
          document.body.classList.toggle("mapon", G.mapOn);
          toast(G.mapOn ? "map on" : "map off");
          break;
        // NF-16: B marks where you are standing. Named by number, because a prompt()
        // in the middle of a game is a way to lose the pointer lock, and the pause
        // menu is where a mark gets a real name.
        case "mark": dropWaypoint(); break;
        case "mute": {
          const m = MC.audio.setMuted(!MC.audio.muted);
          toast(m ? "audio muted" : "audio on");
          break;
        }
        case "feed": feedNearby(); break;
        case "eat": eatHeld(); break;
        case "mode": setMode(mode() === "creative" ? "survival" : "creative", true); break;
        case "shear": shearNearby(); break;
        case "lead": toggleLead(); break;
        case "name": nameNearby(); break;
        case "lastBlock": if (G.lastPick >= 0) setSlot(G.lastPick); break;
        case "pageNext": setPage(G.page + 1); break;
        case "pagePrev": setPage(G.page - 1); break;
        // NF-14. F1 and F3 are bound by some browsers (help, find-on-page), so each
        // of the three takes the key from the page.
        case "debug": setDebug(!G.debug); break;
        case "hideHud": setHudHidden(!G.hudHidden); break;
        case "shot": screenshot(); break;
        default: return;
      }
      e.preventDefault();
    });
    document.addEventListener("keyup", e => {
      // keyup does not reliably carry the modifiers that went down with the key, so
      // only an unmodified binding can release a hold - which is what clean()
      // guarantees for every hold action.
      const act = MC.KEYS.actionOfCode(G.keys, e.code);
      if (!act) return;
      const kn = MC.KEYS.keyOf(act);
      if (!kn) return;
      wasDown[kn] = false;
      player.keys[kn] = false;
      if (kn === "w") player.sprintTapped = false;      // sprint rides on the held key
    });
    document.addEventListener("visibilitychange", () => { if (document.hidden && G.dirty) flushSave(); });
    addEventListener("beforeunload", () => { if (G.dirty) flushSave(); });
  }

  // ---------- settings UI (D5) ----------
  // Settings live in one record under mine.settings.v1. Reading and writing go
  // through applySettings/saveSettings so boot and test/play.html round-trip the
  // same code path (T-18). Keys added after the first three are optional on disk:
  // a file with only R/density/fov still loads, and the new ones keep their
  // defaults - which are the values the game had before they were settings at all.
  const SETTINGS_DEFAULTS = {
    R: 8, density: 1, fov: 1.22, sens: 1, invertY: false, bob: true, vol: 1,
    quality: "high", msaa: 1, scale: 1, dyn: true, particles: 200,
    // NF-40: the player's own eye. Brightness lifts everything, gamma lifts the mid
    // tones; both exist for a screen that is doing a bad job of dark scenes.
    bright: 1, gamma: 1,
    // NF-36: the calendar knobs. Optional on disk like the rest - a settings file
    // from before the clock existed keeps these defaults, which are what the game
    // did then: a seven minute day, time running, seasons turning.
    dayMinutes: MC.DAY_MINUTES, timeFrozen: false, seasonLock: -1, seasonDays: 8,
    weather: "",
    // NF-17. `keys` is optional on disk like everything else: a settings file from
    // before this existed gets the full default map, not an empty one.
    keys: MC.KEYS.defaults(), sprintMode: "hold",
    crosshair: "cross", crossContrast: 0.85, uiScale: 1, calm: false
  };
  const CROSSHAIRS = ["cross", "dot", "ring"];

  // NF-28: a preset is a bundle of the knobs that actually cost frame time - distance,
  // fog/cloud density, anti-aliasing, resolution, particle cap. It sets them and
  // saves; nothing is locked, so moving a slider afterwards just moves that slider.
  // Animal caps and leaf transparency join this list when those features exist.
  const PRESETS = {
    low:    { R: 4, density: 0.5, msaa: 0, scale: 0.70, particles: 120 },
    medium: { R: 6, density: 0.75, msaa: 0, scale: 0.85, particles: 200 },
    high:   { R: 8, density: 1.0, msaa: 1, scale: 1.00, particles: 200 },
    ultra:  { R: 12, density: 1.5, msaa: 1, scale: 1.00, particles: 500 }
  };
  MC.PRESETS = PRESETS;

  function applySettings(s) {
    if (!s || typeof s !== "object") return G;
    if (s.R !== undefined) G.R = MC.clamp(s.R | 0, 3, 12);
    if (s.density !== undefined) G.density = MC.clamp(Number(s.density), 0.5, 3);
    if (s.fov !== undefined) G.fov = MC.clamp(Number(s.fov), 0.8, 1.6);
    if (s.sens !== undefined) G.sens = MC.clamp(Number(s.sens), 0.2, 3);
    if (s.invertY !== undefined) G.invertY = !!s.invertY;
    if (s.bob !== undefined) G.bob = !!s.bob;
    if (s.vol !== undefined) {
      G.vol = MC.clamp(Number(s.vol), 0, 1);
      if (MC.audio.setVolume) MC.audio.setVolume(G.vol);
    }
    if (s.quality !== undefined && PRESETS[s.quality]) G.quality = s.quality;
    // NF-42: the population cap follows the preset. Lowering it does not cull what
    // is already walking - it stops new arrivals.
    if (entities) entities.cap = MC.ENTITY_CAPS[G.quality] || entities.cap;
    if (s.msaa !== undefined) G.msaa = s.msaa ? 1 : 0;
    if (s.scale !== undefined) G.scale = MC.clamp(Number(s.scale), 0.6, 1);
    if (s.dyn !== undefined) G.dyn = !!s.dyn;
    if (s.particles !== undefined) {
      G.particleCap = MC.clamp(s.particles | 0, 40, MC.PARTICLE_MAX);
      MC.particleCap = G.particleCap;
    }
    if (s.dayMinutes !== undefined) {
      G.dayMinutes = MC.clamp(Number(s.dayMinutes) || MC.DAY_MINUTES,
        MC.CLOCK.MINUTES_MIN, MC.CLOCK.MINUTES_MAX);
      G.timeSpeed = MC.dayMinutesToSpeed(G.dayMinutes);
    }
    if (s.timeFrozen !== undefined) G.timeFrozen = !!s.timeFrozen;
    if (s.seasonLock !== undefined) G.seasonLock = MC.clamp(s.seasonLock | 0, -1, 3);
    if (s.seasonDays !== undefined) MC.setSeasonDays(s.seasonDays);
    if (s.weather !== undefined) G.forceWeather = MC.WEATHER && MC.WEATHER.STATES.indexOf(s.weather) >= 0 ? s.weather : "";
    if (s.bright !== undefined) G.bright = MC.clamp(Number(s.bright) || 1, 0.7, 1.6);
    if (s.gamma !== undefined) G.gamma = MC.clamp(Number(s.gamma) || 1, 0.6, 1.6);
    // NF-17: the map is validated by its own module, so a hand-edited settings file
    // cannot leave an action with no key or two actions on one chord.
    if (s.keys !== undefined) G.keys = MC.KEYS.clean(s.keys);
    if (s.sprintMode !== undefined) G.sprintMode = s.sprintMode === "toggle" ? "toggle" : "hold";
    if (s.crosshair !== undefined && CROSSHAIRS.indexOf(s.crosshair) >= 0) G.crosshair = s.crosshair;
    if (s.crossContrast !== undefined) G.crossContrast = MC.clamp(Number(s.crossContrast) || 0.85, 0.2, 1);
    if (s.uiScale !== undefined) G.uiScale = MC.clamp(Number(s.uiScale) || 1, 0.8, 1.6);
    if (s.calm !== undefined) G.calm = !!s.calm;
    applyComfort();
    if (G.canvas) resize();
    return G;
  }

  function setQuality(name) {
    const p = PRESETS[name];
    if (!p) return G;
    G.quality = name;
    applySettings(p);
    saveSettings();
    return G;
  }

  function loadSettings() {
    try { applySettings(JSON.parse(localStorage.getItem("mine.settings.v1"))); } catch (e) {}
    if (MC.audio.setVolume) MC.audio.setVolume(G.vol);
    return G;
  }

  function saveSettings() {
    try {
      localStorage.setItem("mine.settings.v1", JSON.stringify({
        R: G.R, density: G.density, fov: G.fov,
        sens: G.sens, invertY: G.invertY, bob: G.bob, vol: G.vol,
        quality: G.quality, msaa: G.msaa, scale: G.scale, dyn: G.dyn,
        particles: G.particleCap,
        dayMinutes: G.dayMinutes, timeFrozen: G.timeFrozen,
        seasonLock: G.seasonLock, seasonDays: MC.seasonDays(),
        weather: G.forceWeather, bright: G.bright, gamma: G.gamma,
        keys: G.keys, sprintMode: G.sprintMode,
        crosshair: G.crosshair, crossContrast: G.crossContrast,
        uiScale: G.uiScale, calm: G.calm
      }));
    } catch (e) {}
  }

  // NF-17: the comfort settings are classes and CSS variables, not shaders. One
  // function applies them so boot, a slider and a reloaded settings file all land
  // the same way - and so a gate can read back exactly what the screen is doing.
  function applyComfort() {
    const root = document.documentElement;
    // The HUD and the menu scale; the canvas does not, because scaling the canvas
    // would change what is rendered rather than what is written on top of it.
    root.style.setProperty("--uiscale", String(G.uiScale));
    root.style.setProperty("--crossalpha", String(G.crossContrast));
    if (document.body) {
      document.body.classList.toggle("calm", !!G.calm);
      document.body.dataset.crosshair = G.crosshair;
    }
    if (typeof player !== "undefined" && player) player.bob = G.bob && !G.calm;
    return { crosshair: G.crosshair, crossContrast: G.crossContrast,
             uiScale: G.uiScale, calm: !!G.calm, sprintMode: G.sprintMode };
  }

  function bindSettings() {
    const panel = document.getElementById("settingsPanel");
    if (!panel) return;
    const rSlider = document.getElementById("rSlider");
    const dSlider = document.getElementById("dSlider");
    const fSlider = document.getElementById("fSlider");
    const sSlider = document.getElementById("sSlider");
    const vSlider = document.getElementById("vSlider");
    const yBox = document.getElementById("invertY");
    const bBox = document.getElementById("bobOn");
    const kSlider = document.getElementById("scaleSlider");
    const pSlider = document.getElementById("pSlider");
    const kVal = document.getElementById("scaleVal");
    const pVal = document.getElementById("pVal");
    const dynBox = document.getElementById("dynOn");
    const aaBox = document.getElementById("aaOn");
    const qBtns = { low: document.getElementById("qLow"), medium: document.getElementById("qMed"),
      high: document.getElementById("qHigh"), ultra: document.getElementById("qUltra") };
    function markPreset() {
      for (const k in qBtns) if (qBtns[k]) qBtns[k].className = (k === G.quality) ? "on" : "";
    }
    const rVal = document.getElementById("rVal");
    const dVal = document.getElementById("dVal");
    const fVal = document.getElementById("fVal");
    const sVal = document.getElementById("sVal");
    const vVal = document.getElementById("vVal");
    // NF-36: the calendar row. Only present on pages that show the menu, so every
    // control is optional like the resolution and particle ones above.
    const daySlider = document.getElementById("daySlider");
    const dayVal = document.getElementById("dayVal");
    const freezeBox = document.getElementById("timeFreeze");
    const seasonSel = document.getElementById("seasonSel");
    const weatherSel = document.getElementById("weatherSel");
    const brightSlider = document.getElementById("brightSlider");
    const brightVal = document.getElementById("brightVal");
    const gammaSlider = document.getElementById("gammaSlider");
    const gammaVal = document.getElementById("gammaVal");
    function sync() {
      rSlider.value = G.R; rVal.textContent = G.R;
      dSlider.value = G.density; dVal.textContent = G.density.toFixed(1);
      fSlider.value = G.fov; fVal.textContent = G.fov.toFixed(2);
      sSlider.value = G.sens; sVal.textContent = G.sens.toFixed(2);
      vSlider.value = G.vol; vVal.textContent = Math.round(G.vol * 100) + "%";
      yBox.checked = G.invertY; bBox.checked = G.bob;
      if (kSlider) { kSlider.value = Math.round(G.scale * 100); kVal.textContent = Math.round(G.scale * 100) + "%"; }
      if (pSlider) { pSlider.value = G.particleCap; pVal.textContent = G.particleCap; }
      if (dynBox) dynBox.checked = G.dyn;
      if (aaBox) aaBox.checked = G.msaa !== 0;
      if (daySlider && dayVal) { daySlider.value = G.dayMinutes; dayVal.textContent = G.dayMinutes + " min"; }
      if (freezeBox) freezeBox.checked = G.timeFrozen;
      if (seasonSel) seasonSel.value = String(G.seasonLock);
      if (brightSlider && brightVal) { brightSlider.value = G.bright; brightVal.textContent = G.bright.toFixed(2); }
      if (gammaSlider && gammaVal) { gammaSlider.value = G.gamma; gammaVal.textContent = G.gamma.toFixed(2); }
      markPreset();
    }
    sync();
    rSlider.addEventListener("input", () => { G.R = MC.clamp(+rSlider.value, 3, 12); saveSettings(); sync(); toast("r" + G.R); });
    dSlider.addEventListener("input", () => { G.density = MC.clamp(+dSlider.value, 0.5, 3); saveSettings(); sync(); toast("density " + G.density.toFixed(1)); });
    fSlider.addEventListener("input", () => { G.fov = MC.clamp(+fSlider.value, 0.8, 1.6); saveSettings(); sync(); toast("fov " + G.fov.toFixed(2)); });
    sSlider.addEventListener("input", () => { G.sens = MC.clamp(+sSlider.value, 0.2, 3); saveSettings(); sync(); toast("mouse " + G.sens.toFixed(2)); });
    vSlider.addEventListener("input", () => {
      G.vol = MC.clamp(+vSlider.value, 0, 1);
      if (MC.audio.setVolume) MC.audio.setVolume(G.vol);
      saveSettings(); sync(); toast("volume " + Math.round(G.vol * 100) + "%");
    });
    if (kSlider) kSlider.addEventListener("input", () => {
      G.scale = MC.clamp(+kSlider.value / 100, 0.6, 1); G.dynScale = 1;
      saveSettings(); sync(); resize(); toast("resolution " + Math.round(G.scale * 100) + "%");
    });
    if (pSlider) pSlider.addEventListener("input", () => {
      G.particleCap = MC.clamp(+pSlider.value | 0, 40, MC.PARTICLE_MAX);
      MC.particleCap = G.particleCap;
      saveSettings(); sync(); toast("particles " + G.particleCap);
    });
    if (dynBox) dynBox.addEventListener("change", () => {
      G.dyn = !!dynBox.checked;
      if (!G.dyn && G.dynScale !== 1) { G.dynScale = 1; resize(); }
      saveSettings(); sync(); toast(G.dyn ? "auto resolution on" : "auto resolution off");
    });
    if (daySlider && dayVal) {
      daySlider.value = G.dayMinutes; dayVal.textContent = G.dayMinutes + " min";
      daySlider.addEventListener("input", () => {
        G.dayMinutes = MC.clamp(+daySlider.value, MC.CLOCK.MINUTES_MIN, MC.CLOCK.MINUTES_MAX);
        G.timeSpeed = MC.dayMinutesToSpeed(G.dayMinutes);
        saveSettings(); sync(); toast("a day now takes " + G.dayMinutes + " min");
      });
    }
    if (freezeBox) {
      freezeBox.checked = G.timeFrozen;
      freezeBox.addEventListener("change", () => {
        G.timeFrozen = !!freezeBox.checked;
        saveSettings(); sync(); toast(G.timeFrozen ? "time frozen" : "time running");
      });
    }
    if (seasonSel) {
      seasonSel.value = String(G.seasonLock);
      seasonSel.addEventListener("change", () => {
        G.seasonLock = MC.clamp(+seasonSel.value | 0, -1, 3);
        saveSettings(); sync();
        toast(G.seasonLock < 0 ? "seasons turning" : "season held at " + MC.SEASONS[G.seasonLock]);
      });
    }
    // NF-39: hold a state, or let the cycle run. Held in settings, so a world
    // reloaded next week is still under the storm you left it in.
    if (weatherSel) {
      weatherSel.value = G.forceWeather || "";
      weatherSel.addEventListener("change", () => {
        G.forceWeather = weatherSel.value || "";
        if (world && world.weather) world.weather.force = G.forceWeather || null;
        saveSettings(); sync();
        toast(G.forceWeather ? "weather held at " + G.forceWeather : "weather cycling");
      });
    }
    // NF-40: the eye is a setting, not a lighting model. It applies to the frame the
    // same way for a cave and for midnight.
    if (brightSlider) {
      brightSlider.addEventListener("input", () => {
        G.bright = MC.clamp(+brightSlider.value, 0.7, 1.6);
        if (brightVal) brightVal.textContent = G.bright.toFixed(2);
        saveSettings();
      });
    }
    if (gammaSlider) {
      gammaSlider.addEventListener("input", () => {
        G.gamma = MC.clamp(+gammaSlider.value, 0.6, 1.6);
        if (gammaVal) gammaVal.textContent = G.gamma.toFixed(2);
        saveSettings();
      });
    }
    if (aaBox) aaBox.addEventListener("change", () => {
      G.msaa = aaBox.checked ? 1 : 0; saveSettings(); sync();
      toast("anti-aliasing " + (G.msaa ? "on" : "off") + " - reload to apply");
    });
    for (const k in qBtns) if (qBtns[k]) qBtns[k].addEventListener("click", () => {
      setQuality(k); sync(); markPreset();
      toast("quality " + k + " - anti-aliasing needs a reload");
    });
    yBox.addEventListener("change", () => { G.invertY = !!yBox.checked; saveSettings(); sync(); toast(G.invertY ? "invert y on" : "invert y off"); });
    bBox.addEventListener("change", () => { G.bob = !!bBox.checked; saveSettings(); sync(); toast(G.bob ? "view bob on" : "view bob off"); });
  }

  // ---------- NF-17: the key list and the comfort controls ----------
  // The list is built from MC.KEYS.ACTIONS rather than written out in markup, so a
  // new action appears here the moment it exists in the table. Rebinding is
  // deliberately additive: a new key is added next to the old one, and the old one
  // is removed by clicking it. That way there is no state in which an action has no
  // key, which is the one thing a half-finished rebind should never leave behind.
  let refreshKeyList = () => {};
  function bindComfort() {
    const list = document.getElementById("keyList");
    const note = document.getElementById("keyNote");
    const resetBtn = document.getElementById("keyReset");
    let capture = null;                      // the action waiting for a key

    function draw() {
      if (!list) return;
      capture = null;                        // a redraw cancels an armed capture
      list.textContent = "";
      for (const a of MC.KEYS.ACTIONS) {
        const li = document.createElement("li");
        li.className = "keyrow";
        li.dataset.id = a.id;
        const nm = document.createElement("span");
        nm.className = "keyname";
        nm.textContent = a.label;
        li.appendChild(nm);
        const wraps = document.createElement("span");
        wraps.className = "keybinds";
        for (const c of (G.keys[a.id] || [])) {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "kb";
          b.dataset.chord = c;
          b.textContent = MC.KEYS.pretty(c);
          b.title = "click to unbind";
          b.addEventListener("click", () => {
            const r = MC.KEYS.unbind(G.keys, a.id, c);
            if (!r.ok) { if (note) note.textContent = a.label + " needs at least one key"; }
            else { saveSettings(); toast(a.label + ": " + MC.KEYS.pretty(c) + " freed"); }
            draw();
          });
          wraps.appendChild(b);
        }
        const add = document.createElement("button");
        add.type = "button";
        add.className = "kb add";
        add.textContent = "+";
        add.title = "click, then press a key";
        add.addEventListener("click", () => {
          capture = a.id;
          add.textContent = "press a key\u2026";
          add.classList.add("armed");
          if (note) note.textContent = a.label + ": press a key (Esc cancels)";
        });
        wraps.appendChild(add);
        li.appendChild(wraps);
        list.appendChild(li);
      }
      const cf = MC.KEYS.conflicts(G.keys);
      if (note && cf.length) note.textContent = "two actions share " + MC.KEYS.pretty(cf[0][0]);
    }
    refreshKeyList = draw;

    // Capture phase, so the game's own keydown handler never sees the key being
    // bound. It would not act on it anyway - the menu holds the pointer lock off,
    // and that handler returns early when the game is unlocked - but a rebind
    // should not depend on that.
    document.addEventListener("keydown", e => {
      if (!capture) return;
      e.preventDefault();
      e.stopPropagation();
      const id = capture;
      capture = null;
      if (e.code === "Escape") { if (note) note.textContent = "rebind cancelled"; draw(); return; }
      const chord = MC.KEYS.chordOf(e);
      const r = MC.KEYS.rebind(G.keys, id, chord);
      if (r.ok) {
        saveSettings();
        if (note) note.textContent = "";
        toast(MC.KEYS.labelOf(id) + " is now " + MC.KEYS.pretty(chord));
      } else if (note) {
        note.textContent = MC.KEYS.pretty(chord || e.code) + ": " + r.reason +
                           (r.by ? " (" + MC.KEYS.labelOf(r.by) + ")" : "");
      }
      draw();
    }, true);

    if (resetBtn) resetBtn.addEventListener("click", () => {
      G.keys = MC.KEYS.defaults();
      saveSettings();
      if (note) note.textContent = "";
      toast("keys back to the defaults");
      draw();
    });
    draw();

    // Comfort: crosshair, interface size, motion, sprint.
    const crossSel = document.getElementById("crossSel");
    const crossSlider = document.getElementById("crossSlider");
    const crossVal = document.getElementById("crossVal");
    const uiSlider = document.getElementById("uiSlider");
    const uiVal = document.getElementById("uiVal");
    const calmBox = document.getElementById("calmBox");
    const sprintSel = document.getElementById("sprintSel");
    function syncComfort() {
      if (crossSel) crossSel.value = G.crosshair;
      if (crossSlider && crossVal) {
        crossSlider.value = G.crossContrast;
        crossVal.textContent = Math.round(G.crossContrast * 100) + "%";
      }
      if (uiSlider && uiVal) {
        uiSlider.value = G.uiScale;
        uiVal.textContent = Math.round(G.uiScale * 100) + "%";
      }
      if (calmBox) calmBox.checked = !!G.calm;
      if (sprintSel) sprintSel.value = G.sprintMode;
    }
    syncComfort();
    applyComfort();
    if (crossSel) crossSel.addEventListener("change", () => {
      if (CROSSHAIRS.indexOf(crossSel.value) < 0) return;
      G.crosshair = crossSel.value;
      applyComfort(); saveSettings(); syncComfort(); toast("crosshair " + G.crosshair);
    });
    if (crossSlider) crossSlider.addEventListener("input", () => {
      G.crossContrast = MC.clamp(+crossSlider.value, 0.2, 1);
      applyComfort(); saveSettings(); syncComfort();
    });
    if (uiSlider) uiSlider.addEventListener("input", () => {
      G.uiScale = MC.clamp(+uiSlider.value, 0.8, 1.6);
      applyComfort(); saveSettings(); syncComfort();
    });
    if (calmBox) calmBox.addEventListener("change", () => {
      G.calm = !!calmBox.checked;
      applyComfort(); saveSettings(); syncComfort();
      toast(G.calm ? "reduced motion on" : "reduced motion off");
    });
    if (sprintSel) sprintSel.addEventListener("change", () => {
      G.sprintMode = sprintSel.value === "toggle" ? "toggle" : "hold";
      if (typeof player !== "undefined" && player) player.sprintLatch = false;
      applyComfort(); saveSettings(); syncComfort();
      toast(G.sprintMode === "toggle" ? "sprint toggles" : "sprint holds");
    });
  }

  // ---------- loop ----------
  // NF-24: one fixed tick, whatever the display does. Before this, dt was the
  // wall-clock gap clamped to 50 ms, so the same input landed in different places
  // at 30 and 144 fps (a 20 ms frame moved the player 20 ms of physics, a 7 ms
  // frame moved it 7 ms), and a stall over 50 ms silently threw game time away.
  // Now the world advances in 1/60 s steps and a frame runs as many of them as
  // its time allows, up to five; the rest of the gap is dropped and counted.
  const TICK = 1 / 60, MAX_STEPS = 5;
  let lastFrame = 0, acc = 0, stepsRun = 0, stepsDropped = 0, dropWarned = -1e9;
  // Monotonic game milliseconds: advanced by tick(), never reset. This is the clock
  // the undo merge window runs on, so it must not follow the wall clock (see the
  // undo stack above) and must not go backwards when the bench resets its counters.
  let simMs = 0;
  let fpsAcc = 0, fpsN = 0, hudTick = 0;
  const FT = new Float64Array(120);              // last two seconds of frame gaps, in ms
  let ftI = 0, ftN = 0;
  function ftPct(p) {
    if (!ftN) return 0;
    const a = Array.prototype.slice.call(FT, 0, ftN).sort((x, y) => x - y);
    return a[Math.min(a.length - 1, Math.floor(a.length * p))];
  }

  function frame(now) {
    advance(now);
    if (loopOn) rafId = requestAnimationFrame(frame);
  }

  // The browser harness runs pages under --virtual-time-budget: every rAF frame burns
  // 16.7 ms of it whether or not the gate needed the frame. Several gates drive the
  // loop themselves through MC.game.advance() at synthetic timestamps; while they do,
  // the real loop is only spending the budget. stopLoop() hands the clock over and
  // startLoop() gives it back. Nothing in the game stops it itself.
  let loopOn = true, rafId = 0;
  function stopLoop() { loopOn = false; if (rafId) cancelAnimationFrame(rafId); rafId = 0; }
  function startLoop() { if (loopOn) return; loopOn = true; lastFrame = 0; rafId = requestAnimationFrame(frame); }

  // One display frame: bank the elapsed time, run whole ticks, draw the leftover
  // fraction. Exposed on MC.game so test/play.html can feed it timestamps at
  // 15/30/60/144 fps and compare where the player ends up.
  function advance(now) {
    if (!G.ready) return;
    if (!lastFrame) { lastFrame = now; return; }   // the first frame has no gap to measure
    let raw = (now - lastFrame) / 1000;
    lastFrame = now;
    if (!(raw > 0)) return;                    // first frame, or a clock that went backwards
    const cap = MAX_STEPS * TICK;
    if (raw > cap) {                            // hidden tab, debugger, one long GC
      dropSteps(Math.floor((raw - cap) / TICK), "frame gap");
      raw = cap;
      acc = 0;
    }
    acc += raw;
    let n = 0;
    while (acc >= TICK && n < MAX_STEPS) { tick(TICK); acc -= TICK; n++; }
    stepsRun += n;
    if (acc >= TICK) {                          // still behind: drop, never spiral
      dropSteps(Math.floor(acc / TICK), "frame budget");
      acc -= Math.floor(acc / TICK) * TICK;
    }
    streamStep();                               // once per frame: the budget is about frame time
    draw(acc / TICK);
    hudPulse(raw);
    // NF-23: the frame-time window the debug panel shows. raw is the gap between
    // frames, which is the number that actually stutters; the window is fixed and
    // preallocated so measuring costs no allocation.
    FT[ftI] = raw * 1000; ftI = (ftI + 1) % FT.length;
    if (ftN < FT.length) ftN++;
    autoScale(now);
  }

  // NF-28: dynamic resolution. Every two seconds look at the p95 of the frame-gap
  // window: over the 30 ms budget, give up a tenth of the resolution; under 20 ms
  // (clear headroom) take it back. The floor is 0.6 of what the player asked for, so
  // it never turns into a blur, and the hysteresis between 20 and 33 ms stops it
  // oscillating at the boundary.
  const DR = { next: 0, changes: 0 };
  function autoScale(now) {
    if (!G.dyn || ftN < 24) return;
    if (now < DR.next) return;
    DR.next = now + 2000;
    const p95 = ftPct(0.95);
    const before = G.dynScale;
    if (p95 > 33) G.dynScale = Math.max(0.6, Math.round((G.dynScale - 0.1) * 100) / 100);
    else if (p95 < 20) G.dynScale = Math.min(1, Math.round((G.dynScale + 0.1) * 100) / 100);
    if (G.dynScale === before) return;
    DR.changes++;
    resize();
    if (G.dynToast) toast("resolution " + Math.round(G.scale * G.dynScale * 100) + "%");
  }

  function dropSteps(n, why) {
    if (n <= 0) return;
    stepsDropped += n;
    const t = performance.now();
    if (t - dropWarned < 1000) return;          // a stall logs once, not five times a frame
    dropWarned = t;
    console.warn("mine: dropped " + n + " tick(s) (" + why + "); " + stepsDropped + " total");
  }

  // The world half of a tick: no drawing, no streaming.
  // NF-12: how long since the ambient layers last looked at the world.
  let audioWorldT = 0;

  function tick(dt) {
    dt = Math.min(0.05, Math.max(0, Number(dt) || 0));
    simMs += dt * 1000;
    camPrev.x = player.eye[0]; camPrev.y = player.eye[1]; camPrev.z = player.eye[2];
    camPrev.yaw = player.yaw; camPrev.pitch = player.pitch; camPrev.on = true;
    // NF-36: the clock runs on the fixed step, so the same input produces the same
    // time of day every run - which is what makes the bench's sky comparable.
    if (!G.timeFrozen) {
      const clk = world.clock;
      clk.time += dt * G.timeSpeed;
      while (clk.time >= 1) { clk.time -= 1; clk.day++; }
    }
    // NF-38: a new season repaints four atlas tiles and asks for the land to be
    // meshed again, because snow is chosen where the mesh is built. The repaint is
    // one texture upload; the re-mesh is spread over frames by the streamer's
    // budget, so a season turns over without a stall.
    const seasonNow = MC.seasonIndex(calDay());
    if (seasonNow !== seasonApplied) {
      seasonApplied = seasonNow;
      if (MC.textures && MC.textures.tintSeason(calDay()) && renderer &&
          MC.textures.stamp() !== renderer.texStamp) {
        gl.bindTexture(gl.TEXTURE_2D, renderer.tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, MC.textures.canvas());
        renderer.texStamp = MC.textures.canvas();
      }
      world.dirtyAll();
    }
    if (G.locked && !G.dead) {
      player.bob = G.bob && !G.calm;
      player.update(dt);
      // NF-32: farmland gives way under a foot that stays on it. The body only
      // times the standing - the edit is made here, through world.set, so a
      // trampled field lands in the save and in the undo stack like any other
      // change to the world.
      const crumb = player.body.groundCrumble();
      if (crumb) {
        const cx = crumb[0], cy = crumb[1], cz = crumb[2], was = world.get(cx, cy, cz);
        const wasMeta = world.metaAt(cx, cy, cz);
        // Recorded like any other edit: a trampled field belongs in the save and
        // in the undo stack, so Ctrl+Z puts the farmland back.
        undo.record({ x: cx, y: cy, z: cz, from: was, to: MC.BY_NAME.Dirt, fromMeta: wasMeta, toMeta: 0 });
        world.set(cx, cy, cz, MC.BY_NAME.Dirt, 0);
      }
      // NF-34: the dust a landing kicks up. The player sensed the impact and played
      // the sound (it owns its footsteps); the particles live here, because the
      // particle list belongs to the game. Tinted with the block that stopped the
      // fall, so a landing in sand reads differently from one on stone.
      const hit = player.impact;
      if (hit) {
        const bb = MC.BLOCKS[hit.id];
        MC.impactParticles(G.particles, hit.x, hit.y, hit.z,
                           bb && bb.color ? bb.color : null, hit.power);
        player.impact = null;
      }
      // NF-18: the fall and the water above both report through js/health.js, and
      // this is where the fact of being dead becomes a screen. Checked inside the
      // locked branch because that is the only place the player is being simulated.
      if (player.health.dead) die();
    }
    // NF-10: water moves on the sim's clock, not the frame's. Ten passes a second,
    // each bounded, so a spill spreads at the same rate whether the game is running
    // at 30 or 144 fps and never costs a frame.
    if (water && ++flowTick >= FLOW_EVERY) {
      flowTick = 0;
      if (water.step(world)) scheduleSave();
    }

    // NF-54: furnaces tick with the world, not with the frame. One in an unloaded
    // chunk is not in the record at all; one that is loaded costs a handful of
    // subtractions. A full pack makes the furnace hold the result instead of losing it.
    if (world.meta && world.meta.furnaces)
      MC.furnaceTick(world, dt, (out) => {
        if (!inv) return true;
        if (inv.add(out, 1)) return false;
        toast("furnace made " + ((MC.BLOCKS[out] || {}).name || "something"));
        refreshHotbarCounts();
        scheduleSave();
        return true;
      });

    // NF-35: falling blocks are bodies, so they integrate with the sim every tick.
    // The queue of cells to *look at* is bounded per step; the bodies already in the
    // air are all stepped, because a block in flight has to land.
    if (fall) {
      const dropped = fall.step(world, dt);
      if (dropped) {
        scheduleSave();
        // A block that lands where the player is standing pushes them on top of it
        // rather than leaving them inside it. What it should *do* to them - damage,
        // suffocation - is Tier 6d's question, not this one's.
        const b = player.body, p = b.pos;
        for (const d of dropped) {
          if (d.x + 0.5 > p[0] - b.half && d.x - 0.5 < p[0] + b.half &&
              d.z + 0.5 > p[2] - b.half && d.z - 0.5 < p[2] + b.half &&
              d.y + 1 > p[1] && d.y < p[1] + b.height) {
            player.pos = [p[0], d.y + 1, p[2]];
          }
        }
      }
    }

    // NF-42: creatures are bodies, so they integrate with the sim every tick -
    // physics at the frame rate, decisions at 20 Hz, and 4 Hz beyond 64 blocks,
    // all of that inside the manager. It runs whether or not the pointer is
    // locked: a herd does not stop because the player opened the menu.
    if (entities) {
      entities.tick(dt, heardBy(), heldFood());
      if (entities.dirty) scheduleSave();
    }

    // and nothing else moves while the menu is open. The world used to drift a
    // slow 0.06 rad/s behind the panel, so the crosshair you left was not the
    // crosshair you came back to (follow-up to F-02).

    // Break progress (Stage 5): hold-to-break, timed in seconds.
    updateBreakProgress(dt);

    // NF-09: hold-to-place, same shape, same reason.
    updatePlaceHeld(dt);

    // T-20 (F-18): the underwater muffle is driven here, from the player, so it
    // keeps working even when nothing is being drawn.
    if (MC.audio.setUnderwater) MC.audio.setUnderwater(!!player.inWater);

    // NF-12: the world's own layers. Water swells when you are in it, a cave
    // drips. One looping voice each, driven from the player the way the muffle
    // is, so they keep working while the menu is open.
    //
    // Four times a second, not every tick: the gains ramp over half a second and
    // a drip is seconds apart, and reading the column every tick would cost a
    // noise lookup (colHeight fills colCache) for something you cannot hear.
    if (MC.audio.setWater) {
      audioWorldT += dt;
      if (audioWorldT >= 0.25) {
        audioWorldT = 0;
        if (!MC.audio.water) MC.audio.startWater();
        const fx = Math.floor(player.pos[0]), fz = Math.floor(player.pos[2]);
        const fy = Math.floor(player.pos[1]);
        const bf = MC.BLOCKS[world.get(fx, fy, fz)], bh = MC.BLOCKS[world.get(fx, fy + 1, fz)];
        const inFeet = !!(bf && bf.liquid), inHead = !!(bh && bh.liquid);
        MC.audio.setWater(inHead ? 1 : inFeet ? 0.55 : 0);
        // skyAt is the same per-voxel sky field the mesher already uses, and it
        // short-circuits through the column's cached openLevel, so at the surface
        // it costs one comparison. It also reads the sky through leaves, which a
        // "is there rock over you" column scan gets wrong: standing under a tree
        // must not drip.
        // Tier 5.2 replaces this with the light field, which is the honest version
        // of the question - the plan is explicit that this path must not grow a
        // cover-count heuristic of its own, so it borrows the one the renderer
        // already lives on rather than inventing a second.
        MC.audio.setCave(world.skyAt(fx, fy + 1, fz) < 0.5);
      // NF-13: the wind changes with the biome. biomeAt/ambienceAt are cached
      // column lookups, and setAmbience returns false when the id did not move,
      // so crossing a border is the only tick that touches a node.
      if (MC.audio.setAmbience) MC.audio.setAmbience(world.ambienceAt(fx, fz));
      }
    }

    // Tier 3 Stage 1: the wind bed follows the day cycle — loudest at the
    // extremes of the night, near-silent at noon.
    // NF-41: the season decides how loud the outdoors is, on top of the night
    // shape the bed has always had. Same sound, different season.
    if (MC.soundscape) {
      const sc = MC.soundscape(calDay(), world.clock.time, world.weather ? world.weather.at(calDay()) : null);
      MC.audio.setAmbient(sc.gain);
    } else {
      const sunv = MC.sunElev(calDay(), world.clock.time) * 0.5 + 0.5;
      MC.audio.setAmbient(0.25 + (1 - sunv) * 0.75);
    }

    // NF-39: what the weather does this tick. The state itself is a function of the
    // day (js/weather.js), so the only thing carried between ticks is the flash and
    // the thunder still on its way - which is why a save does not grow.
    if (world.weather) {
      const day = calDay(), wx = world.weather.at(day);
      const fx = Math.floor(player.pos[0]), fz = Math.floor(player.pos[2]);
      const kind = MC.precipAt(world, fx, fz, wx, day);
      // The same column test the particles use: if the top of this column is above
      // the player's feet, there is a roof over their head.
      const covered = world.topAt(fx, fz) > player.pos[1] + 0.1;
      if (MC.audio.setRain) {
        if (!MC.audio.rain) MC.audio.startRain();
        MC.audio.setRain(kind ? (wx.state === "storm" ? 1 : 0.65) : 0, covered);
      }
      if (kind && !player.inWater && G.particleCap > 0)
        MC.precipParticles(G.particles, world, player.eye, kind, wx, dt, null);
      // Lightning, on the clock rather than on a random draw, so two runs of the
      // same world flash at the same instants and the thunder lands the same gap
      // later. A strike is one slot in six of a storm; the delay is the distance.
      if (ENV.flash > 0) ENV.flash = Math.max(0, ENV.flash - dt * 3.4);
      if (wx.state === "storm") {
        const slot = Math.floor((day + world.clock.time) * 40);
        if (slot !== G.boltSlot) {
          const roll = MC.weatherHash(world.seed, slot, 11);
          G.boltSlot = slot;
          if (roll < 0.17) {
            ENV.flash = 1;
            MC.audio.playThunder(0.35 + 2.6 * MC.weatherHash(world.seed, slot, 12));
          }
        }
      }
    }

    // Stage 3: update particles (physics + fade). Pure helper in js/util.js so
    // the smoke test exercises the same code the game runs.
    MC.stepParticles(G.particles, dt, world);
  }

  // The drawing half. `alpha` is how far into the next tick the eye already is.
  // NF-27: the records handed to the renderer are reused too - the camera triple,
  // the highlight cell, the ghost cell, the break list and the aim vector were all
  // fresh objects every frame. The renderer reads each one inside render() and
  // keeps none of them (setParticles keeps a reference to the live list, which is
  // itself permanent).
  // What the player is holding, in the one vocabulary animals understand. There is
  // no inventory until NF-52, so the palette selection is the only thing a player
  // can be said to be holding - and wheat and carrots are blocks.
  // NF-44b: feeding is standing next to an animal, looking at it, holding its food.
  // There is no inventory until NF-52, so "holding" is the selected palette slot
  // (heldFood), and "looking at" is the nearest animal within five blocks whose
  // direction is within about 40 degrees of the crosshair - an entity raycast would
  // be the right shape, but it needs a picking pass the renderer does not have yet.
  // The animal the player is pointing at: within five blocks and about 40 degrees
  // of the crosshair. Feeding, shearing, leading and naming all ask the same
  // question, so they ask it once.
  function targetAnimal() {
    if (!entities) return null;
    const p = player.pos, fx = -Math.sin(player.yaw), fz = -Math.cos(player.yaw);
    let best = null, bestD = 1e9;
    for (const e of entities.list)
    {
      if (e.dead) continue;
      const q = e.body.pos, dx = q[0] - p[0], dz = q[2] - p[2];
      const d = Math.hypot(dx, dz);
      if (d > 5) continue;
      const dot = d < 0.05 ? 1 : (dx * fx + dz * fz) / d;
      if (dot < 0.75) continue;                 // about 40 degrees off the crosshair
      if (d < bestD) { bestD = d; best = e; }
    }
    return best;
  }

  function feedNearby() {
    if (!entities) { toast("no creatures here"); return false; }
    const food = heldFood();
    if (!food) { toast("nothing to feed"); return false; }
    const best = targetAnimal();
    if (!best) { toast("nothing in reach to feed"); return false; }
    if (!entities.feed(best, food))
    { toast(best.baby ? "a young one does not eat that" : "not interested"); return false; }
    best.voiceT = 0;                            // it answers
    toast("fed " + (best.name || best.type));
    return true;
  }

  // Shearing. There is no inventory yet (NF-52), so the wool goes where every
  // other block this player owns goes: onto the palette bar.
  function shearNearby() {
    const best = targetAnimal();
    if (!best) { toast("nothing in reach to shear"); return false; }
    const n = entities.shear(best);
    if (!n) {
      toast(best.baby ? "a young one has no wool" :
        (best.t.wool ? "already shorn" : "nothing to shear"));
      return false;
    }
    if (G.palette.indexOf(MC.BY_NAME.WoolWhite) < 0 && G.palette.length < 81)
      setPalette(G.palette.concat([MC.BY_NAME.WoolWhite]));
    best.voiceT = 0;
    toast("sheared " + n + " wool");
    return true;
  }

  // A lead ties to the nearest fence within reach, and to the player otherwise.
  // Tying to a fence is what makes a pen out of animals you already have.
  function fenceAnchor() {
    const p = player.pos, F = MC.BY_NAME.Fence;
    const x0 = Math.floor(p[0]), z0 = Math.floor(p[2]), y0 = Math.floor(p[1]);
    for (let r = 1; r <= 2; r++)
      for (let dx = -r; dx <= r; dx++)
        for (let dz = -r; dz <= r; dz++)
          for (let dy = -1; dy <= 1; dy++)
            if (world.get(x0 + dx, y0 + dy, z0 + dz) === F)
              return [x0 + dx + 0.5, y0 + dy, z0 + dz + 0.5];
    return null;
  }

  function toggleLead() {
    const best = targetAnimal();
    if (!best) { toast("nothing in reach to lead"); return false; }
    if (best.leash) { entities.unlead(best); toast("let go of " + (best.name || best.type)); return true; }
    const f = fenceAnchor();
    entities.lead(best, f || "player");
    best.voiceT = 0;
    toast(f ? (best.name || best.type) + " tied to the fence" : (best.name || best.type) + " on a lead");
    return true;
  }

  // A name tag. Naming is what makes an animal persistent: it is saved with its
  // chunk instead of being let go when the chunk unloads.
  function nameNearby() {
    const best = targetAnimal();
    if (!best) { toast("nothing in reach to name"); return false; }
    if (best.name) { toast("already " + best.name); return false; }
    let n = 1;
    for (const e of entities.list) if (e.name) n++;
    const label = entities.name(best, best.type + " " + n);
    toast("named " + label);
    return true;
  }

  function heldFood() {
    const id = G.palette && G.palette[G.sel];
    const b = id && MC.BLOCKS[id];
    if (!b) return null;
    if (b.name.indexOf("Wheat") === 0) return "wheat";
    if (b.name === "Carrot" || b.name === "Potato") return "carrot";
    return null;
  }

  // What the thing in hand is worth to the appetite (js/food.js). Wheat is the only
  // food this world grows today: there is no bread until the furnace (NF-54) and no
  // inventory to hold a stack of anything until NF-52, so the honest set is small.
  function foodKind() {
    const id = G.palette && G.palette[G.sel];
    const b = id && MC.BLOCKS[id];
    if (!b) return null;
    if (b.name.indexOf("Wheat") === 0) return "wheat";
    return null;
  }

  function eatHeld()
  {
    if (!player.hunger) { toast("no appetite in this build"); return false; }
    const kind = foodKind();
    if (!kind) { toast("nothing in hand to eat"); return false; }
    const r = player.hunger.eat(kind);
    if (!r.ok)
    {
      toast(r.reason === "full" ? "not hungry" : r.reason === "cooldown" ? "still chewing" : "not food");
      return false;
    }
    toast("ate " + kind);
    // A crunch. The audio system is built out of block materials, and grass is the
    // closest thing this world has to the sound of biting into a plant.
    MC.audio.playFootstep(MC.BY_NAME.Grass, 1.2);
    scheduleSave();
    return true;
  }

  // The entity manager pans a species voice from the player's facing, so it wants
  // the yaw next to the position. Camera-right is (cos yaw, -sin yaw), which is the
  // same basis js/player.js walks with.
  function heardBy() {
    return [player.pos[0], player.pos[1], player.pos[2], player.yaw];
  }

  const CAM = { proj: null, view: null, pos: null };
  const HL = [0, 0, 0], GH = [0, 0, 0], DIR = [0, 0, 0];
  const BREAK = [{ x: 0, y: 0, z: 0, progress: 0 }];
  const GHOST = { x: 0, y: 0, z: 0, from: 0 };

  function draw(alpha) {
    camMatrices(alpha);
    const h = G.locked ? target() : null;
    // NF-09: the ghost box marks the cell a right-click would fill *now*. Computed
    // from the same hit the wireframe uses, so no second raycast per frame.
    const ghost = placeCellFor(h, GHOST);
    // NF-07: the aim wireframe traces the block's shape rather than its cell, so a
    // torch or a half slab is outlined as the thing you are pointing at.
    if (h) renderer.setSelection(world, h.x, h.y, h.z); else renderer.clearSelection();
    // The renderer wants a 0..1 fraction of the block's hardness to pick the crack stage.
    if (G.breakTarget) {
      const b = G.breakTarget;
      BREAK[0].x = b.x; BREAK[0].y = b.y; BREAK[0].z = b.z;
      BREAK[0].progress = b.progress / (b.hardness || 1);
    }
    renderer.setBreakTargets(G.breakTarget ? BREAK : null);
    // Stage 3: pass particles to renderer
    renderer.setParticles(G.particles);
    if (G.mapOn) drawMap();
    CAM.proj = proj; CAM.view = view; CAM.pos = player.eye;
    renderer.render(world, CAM, env(),
      h ? (HL[0] = h.x, HL[1] = h.y, HL[2] = h.z, HL) : null,
      ghost ? (GH[0] = ghost.x, GH[1] = ghost.y, GH[2] = ghost.z, GH) : null);
    // NF-43: the animals, after the terrain so the depth buffer already knows what
    // is in front of them. An empty population costs this one call.
    if (entities && entities.list.length) renderer.creatures(entities.list, CAM, env(), world);
    // NF-55: the drops, same program and same lighting as the animals, so a drop in a
    // corridor goes dark with the corridor. The list is shared: the item pass skips
    // the animals and the animal pass skips the drops (MC.modelFor returns null).
    if (entities && entities.dropCount()) renderer.items(entities.list, CAM, env(), world);
    // NF-35: a block in the air is out of the world, so the terrain mesh no longer
    // draws it. It is drawn here instead, as a full-size cube in the block's own
    // tiles, through the same program and lighting as a drop.
    if (fall && fall.bodies.length) renderer.fallingBlocks(fallViews(), CAM, env(), world);
  }

  // One view record per falling body, built once and kept on the body record, so a
  // collapse in progress costs no allocation per frame (NF-27).
  const FALL_VIEWS = [];
  function fallViews() {
    FALL_VIEWS.length = 0;
    for (const f of fall.bodies) {
      if (!f.view) f.view = { item: { id: f.id }, body: f.body, spin: 0, scale: 1 / MC.ITEM_CUBE };
      FALL_VIEWS.push(f.view);
    }
    return FALL_VIEWS;
  }

  // NF-15: the map itself. Sync is bounded (a hundred-odd cells a frame at most),
  // so opening it mid-stream fills in over a few frames instead of hitching.
  let minimap = null, mapCtx = null, mapCanvas = null;
  let entities = null;                                 // NF-42: the population
  function drawMap()
  {
    if (!minimap) return;
    if (!mapCtx)
    {
      mapCanvas = document.getElementById("minimap");
      if (!mapCanvas) return;
      mapCtx = mapCanvas.getContext("2d");
    }
    minimap.sync(world, player.pos[0], player.pos[2]);
    minimap.draw(mapCtx, player, world.waypoints());
  }

  function hudPulse(dt) {
    fpsAcc += dt; fpsN++;
    if (++hudTick % 15 === 0) { G.fps = fpsAcc > 0 ? Math.round(fpsN / fpsAcc) : 0; fpsAcc = 0; fpsN = 0; updateHud(); }
  }

  // One tick of the world plus one draw, split out of frame() and exposed on
  // MC.game. Headless Chrome hands a page only ~15 animation frames in total, so a
  // test that waits on rAF measures nothing (test/stream.html already drives
  // streamStep() for the same reason); test/play.html drives step(dt) to get a
  // deterministic number of seconds of game time. It deliberately does NOT go
  // through the accumulator: a gate wants exactly the seconds it asked for.
  function step(dt) {
    dt = Math.min(0.05, Math.max(0, Number(dt) || 0));
    tick(dt);
    streamStep();
    draw(1);
    hudPulse(dt);
  }

  // One streaming step, exactly as frame() runs it. Split out so test/stream.html
  // can drive the real path (rAF barely ticks under --virtual-time-budget).
  let lastRing = null;
  function streamStep() {
    const pcx = chunkOf(player.pos[0]), pcz = chunkOf(player.pos[2]);
    if (GENQ.on) {
      const n = workerStream(pcx, pcz);
      if (GENQ.worker) return n;
      GENQ.on = false;                    // worker could not start: finish this frame the old way
    }
    const t0 = perfNow();
    const ring = world.stream(pcx, pcz, G.R, G.worldBudgetMs);
    lastRing = ring;
    world.unloadFar(pcx, pcz, G.R + 2);
    let built = 0;
    for (const e of ring) {
      if (!e.mesh) continue;                    // outer ring: generated, not drawn
      const c = world.chunkAt(e.cx, e.cz);
      if (!c || (!c.dirty && c.lod === lodFor(e.cx, e.cz)) || !world.neighboursReady(e.cx, e.cz)) continue;
      renderer.upload(c, meshFor(c));
      built++;
      // Generation already spent part of the budget. The break sits after the
      // upload so the first mesh of a frame is never refused.
      if (perfNow() - t0 >= G.worldBudgetMs) break;
    }
    return built;
  }

  // ---------- NF-01c: generation and meshing off the main thread ----------
  //
  // The main thread decides WHICH chunks the next frames need and asks the worker
  // for them; the worker generates, applies the edits we send with the request,
  // meshes, and hands back the block array plus the three mesh buckets as
  // transferable buffers. Nothing about terrain is computed here any more in this
  // mode, which is the whole point: the frame budget stops paying for noise and
  // the mesher.
  //
  // `?nogen=sync` forces the old inline path. The worker is the default when it
  // can start, because a path nobody runs is a path that breaks.
  const GENQ = {
    on: false, dead: false, worker: null, seq: 0, sent: 0, built: 0, dropped: 0, adopted: 0,
    inflight: new Map(),                 // id -> {cx, cz}
    want: [],                            // requests not yet sent, nearest first
    maxInflight: 6, perFrame: 3, frameApplied: 0,
    stale: 0,                            // answers thrown away because the chunk moved on
    local: 0,                            // edited chunks re-meshed on this thread instead
    mode: "sync", errors: 0
  };

  function workerPath() {
    // The page can be /index.html or /test/play.html; borrow the path of a
    // script we know is loaded next to the worker.
    const s = document.querySelector("script[src$='js/game.js']") ||
              document.querySelector("script[src$='js/world.js']");
    if (s && s.src) return s.src.replace(/\/js\/(game|world)\.js.*$/, "/js/gen-worker.js");
    return "js/gen-worker.js";
  }

  function startWorker() {
    if (typeof Worker === "undefined" || location.protocol === "file://") { GENQ.dead = true; return null; }
    try {
      const w = new Worker(workerPath());
      w.onerror = (e) => { GENQ.errors++; GENQ.on = false; GENQ.dead = true; GENQ.worker = null;
                           GENQ.inflight.clear();
                           console.warn("generation worker failed, falling back:", e.message); };
      w.onmessage = (m) => onBuilt(m.data);
      GENQ.worker = w;
      return w;
    } catch (e) { GENQ.dead = true; return null; }
  }

  // The edits for the 3x3 the worker is about to generate. Sent with every
  // request rather than kept in sync incrementally: it is a handful of numbers
  // for a world the player has touched, and a request that carries its own edits
  // cannot be applied out of order.
  function editsNear(cx, cz) {
    const out = [];
    for (let oz = -1; oz <= 1; oz++) for (let ox = -1; ox <= 1; ox++) {
      const m = world._editIndex.get((cx + ox) + "," + (cz + oz));
      if (m && m.size) out.push([cx + ox, cz + oz, Array.from(m)]);
    }
    return out;
  }

  // NF-29: how coarse a chunk's mesh should be. Beyond R-2 a voxel is a couple of
  // pixels wide and mostly fog, so the outer rings are meshed from 2x2x2 cells and
  // the last ring from 4x4x4 - about a quarter and a sixteenth of the triangles for
  // terrain nobody can resolve at that distance. Chebyshev distance rather than
  // euclidean on purpose: the mesh disc is a circle, and bands that follow it would
  // move almost every chunk on the ring each time the player crossed a corner.
  function lodFor(cx, cz) {
    if (!G.lod) return 1;
    const pcx = chunkOf(player.pos[0]), pcz = chunkOf(player.pos[2]);
    const d = Math.max(Math.abs(cx - pcx), Math.abs(cz - pcz));
    if (d <= G.R - 2) return 1;
    return d <= G.R - 1 ? 2 : 4;
  }

  // The mesh a chunk should hold right now, and a note of the level it was built at
  // so a band change can be noticed and paid for on a later frame.
  function meshFor(c) {
    world.frostDay = calDay();     // NF-38: snow follows the calendar, season lock included
    const lv = lodFor(c.cx, c.cz);
    c.lod = lv;
    return lv > 1 ? MC.mesh.lod(world, c.cx, c.cz, lv) : MC.mesh.build(world, c.cx, c.cz);
  }

  function workerStream(pcx, pcz) {
    const applied = GENQ.frameApplied;      // replies that landed since the last frame
    GENQ.frameApplied = 0;
    const ring = world.ring(pcx, pcz, G.R);
    lastRing = ring;
    world.unloadFar(pcx, pcz, G.R + 2);
    if (!GENQ.worker && !GENQ.dead) startWorker();
    if (!GENQ.worker) return applied;       // no worker this session: the caller keeps the sync path
    // Physics cannot wait for a round trip: the player would fall through terrain
    // that is still being generated. The 3x3 around them is generated inline,
    // nearest first, inside the same time budget the old path used - everything
    // beyond arm's length goes to the worker.
    const t0 = perfNow();
    for (const e of ring) {
      if (Math.abs(e.cx - pcx) > 1 || Math.abs(e.cz - pcz) > 1) continue;
      if (world.map.has(e.cx + "," + e.cz)) continue;
      world.ensure(e.cx, e.cz);
      if (perfNow() - t0 >= G.worldBudgetMs) break;
    }
    // NF-01: the edit path stays on this thread. A chunk that was written to since
    // its last mesh - a block broken or placed, water that moved, sand that fell -
    // is meshed here, in this frame, so the change is on screen in the frame it was
    // made. The worker only ever builds chunks this thread has nothing newer for.
    // Its neighbours are generated here first if they are missing (the mesher reads
    // all nine), inside the same budget; what does not fit waits for the next
    // frame rather than going to the worker, because this thread's copy is the one
    // that holds the edit.
    const t1 = perfNow();
    let local = 0;
    for (const e of ring) {
      if (!e.mesh) continue;
      const c = world.map.get(e.cx + "," + e.cz);
      if (!c || !c.gen || !c.dirty || (c.dseq | 0) === (c.meshSeq | 0)) continue;
      let ready = true;
      for (let oz = -1; oz <= 1 && ready; oz++) for (let ox = -1; ox <= 1 && ready; ox++) {
        const n = world.map.get((e.cx + ox) + "," + (e.cz + oz));
        if (n && n.gen) continue;
        if (perfNow() - t1 >= G.worldBudgetMs && local) { ready = false; break; }
        world.ensure(e.cx + ox, e.cz + oz);
      }
      if (!ready) break;
      renderer.upload(c, meshFor(c));
      c.lod = lodFor(c.cx, c.cz);
      local++;
      GENQ.local++;
      if (perfNow() - t1 >= G.worldBudgetMs) break;
    }
    GENQ.want.length = 0;
    for (const e of ring) {
      if (!e.mesh) continue;
      const k = e.cx + "," + e.cz;
      const c = world.map.get(k);
      if (c && !c.dirty) continue;
      // Written to since its last mesh: this thread's job (above), not the worker's.
      if (c && c.gen && (c.dseq | 0) !== (c.meshSeq | 0)) continue;
      let waiting = false;
      GENQ.inflight.forEach(v => { if (v.cx === e.cx && v.cz === e.cz) waiting = true; });
      if (waiting) continue;
      // A chunk that only needs re-meshing because it moved into a different LOD
      // band is not dirty, and it is not urgent either: the mesh it has is the same
      // terrain at a coarser grain.
      if (c && !c.dirty && c.lod === lodFor(e.cx, e.cz)) continue;
      GENQ.want.push(e);
    }
    // Nearest first: the chunk under the crosshair matters more than one two
    // rings out, and the worker answers in the order it is asked.
    GENQ.want.sort((a, b) => (Math.abs(a.cx - pcx) + Math.abs(a.cz - pcz)) -
                             (Math.abs(b.cx - pcx) + Math.abs(b.cz - pcz)));
    let sent = 0;
    while (GENQ.inflight.size < GENQ.maxInflight && sent < GENQ.perFrame && GENQ.want.length) {
      const e = GENQ.want.shift();
      const id = ++GENQ.seq;
      // What the request was built from: the chunk's write count on this thread and
      // the calendar day. An answer built from older values is stale (see onBuilt).
      const have = world.map.get(e.cx + "," + e.cz);
      GENQ.inflight.set(id, { cx: e.cx, cz: e.cz, dseq: have ? have.dseq | 0 : 0, day: calDay() });
      GENQ.worker.postMessage({
        t: "build", id, seed: world.seed, cx: e.cx, cz: e.cz, lv: lodFor(e.cx, e.cz),
        grid: MC.textures ? MC.textures.GRID : 4,
        // NF-38: the worker's World has a clock that never ticks, so the calendar
        // day (season lock included) and the season length travel with the request.
        day: calDay(), seasonDays: MC.seasonDays ? MC.seasonDays() : 8,
        edits: editsNear(e.cx, e.cz), pcx, pcz, keep: G.R + 4
      });
      GENQ.sent++;
      sent++;
    }
    return applied;
  }

  function onBuilt(msg) {
    if (msg.t === "err") { GENQ.errors++; return; }
    if (msg.t !== "built") return;
    const sent = GENQ.inflight.get(msg.id);
    GENQ.inflight.delete(msg.id);
    if (!sent || msg.seed !== world.seed) { GENQ.dropped++; return; }   // a request from another world
    const at = chunkOf(player.pos[0]), az = chunkOf(player.pos[2]);
    if (Math.abs(msg.cx - at) > G.R + 1 || Math.abs(msg.cz - az) > G.R + 1) {
      GENQ.dropped++;
      return;                                  // walked past it while it was being built
    }
    // Stale answers are dropped, not drawn. If the chunk was written to after the
    // request left (a block placed while it was being built), the mesh is missing
    // that write, and uploading it would also clear the dirty flag - the edit would
    // never be drawn. Same for a season that turned while it was in flight: the
    // snow would be last season's. Either way the chunk is still dirty, and it is
    // built again.
    const cur = world.map.get(msg.cx + "," + msg.cz);
    if ((cur && (cur.dseq | 0) !== sent.dseq) ||
        MC.seasonIndex(sent.day) !== MC.seasonIndex(calDay())) {
      // Nothing to mark: the write that made it stale already set the dirty flag (or
      // this thread has re-meshed the chunk since), and a season turn did too.
      GENQ.stale++;
      return;
    }
    // A chunk this thread already generated keeps its own bytes: they are the
    // authority (they hold every edit, and anything a harness wrote with setRaw),
    // and the worker's copy can only be equal to them or wrong. Only a chunk this
    // thread has never generated adopts the worker's bytes.
    const c = cur && cur.gen ? cur : world.adoptChunk(msg.cx, msg.cz, new Uint8Array(msg.data));
    if (!c) { GENQ.dropped++; return; }
    const p = msg.parts, b = {};
    for (const k of ["op", "wa", "gl"]) {
      // NF-25: the buckets cross the wire as bytes. n is a byte count, m an index
      // count, and secV/secI say where each 16-tall section sits inside the stream.
      b[k] = { v: new Uint8Array(p[k].v, 0, p[k].n), i: new Uint32Array(p[k].i, 0, p[k].m),
               secV: p[k].secV, secI: p[k].secI };
    }
    b.stats = p.stats;
    b.scale = p.scale || 1;      // NF-29: the shader needs the coarse cell size
    renderer.upload(c, b);
    c.lod = msg.lv || 1;
    c.dirty = false;
    GENQ.built++;
    GENQ.frameApplied++;
    GENQ.adopted++;
  }


  // ---------- NF-23: benchmark mode ----------
  //
  // ?bench drives the world from a scripted route instead of from a person. Everything
  // the bench does is a function of the route: a fixed number of ticks, no input, no
  // saves - and, unlike normal play, no time-based streaming budget. "How many chunks
  // happened to be meshed by now" is exactly the run-to-run variation that would make
  // the triangle and draw-call totals useless as a gate.
  const BENCH = {
    on: false, t: 0, frames: 0, built: 0,
    ms: { sim: 0, stream: 0, mesh: 0, render: 0 }, frameMs: []
  };

  // Two laps of a 40-block circle around spawn, a straight run across the map, then a
  // climb with the world below. Position and look direction only - no physics - so the
  // chunks that have to be streamed, meshed and drawn are the same on every run. The
  // route stays inside the 128x128 world.
  function benchPlace(t) {
    let x, z, yaw, up = 0;
    if (t <= 36) {
      const a = (t / 36) * Math.PI * 4;
      x = 64 + Math.cos(a) * 40; z = 64 + Math.sin(a) * 40;
      yaw = -(a + Math.PI / 2);
    } else if (t <= 50) {
      const k = (t - 36) / 14;
      x = 104 - k * 80; z = 64 + k * 40;
      yaw = -Math.atan2(40, -80);
    } else {
      const k = (t - 50) / 10;
      x = 24; z = 104; yaw = -Math.PI / 4; up = k * 8;
    }
    const gy = world.colHeight(Math.floor(x), Math.floor(z));
    player.pos[0] = x; player.pos[1] = gy + 3 + up; player.pos[2] = z;
    player.eye[0] = x; player.eye[1] = player.pos[1] + MC.PLAYER.EYE; player.eye[2] = z;
    player.yaw = yaw; player.pitch = -0.35;
    player.vel[0] = player.vel[1] = player.vel[2] = 0;
  }

  // The streaming pass with no time budget: every chunk the route has arrived at is
  // generated and meshed in the frame it becomes eligible.
  function benchStream() {
    const pcx = chunkOf(player.pos[0]), pcz = chunkOf(player.pos[2]);
    const ring = world.stream(pcx, pcz, G.R, Infinity);
    lastRing = ring;
    world.unloadFar(pcx, pcz, G.R + 2);
    const now = BENCH.clock;
    let built = 0, meshMs = 0;
    for (const e of ring) {
      if (!e.mesh) continue;
      const c = world.chunkAt(e.cx, e.cz);
      if (!c || (!c.dirty && c.lod === lodFor(e.cx, e.cz)) || !world.neighboursReady(e.cx, e.cz)) continue;
      const m0 = now();
      renderer.upload(c, meshFor(c));
      meshMs += now() - m0;
      built++;
    }
    return { built, meshMs };
  }

  // Which clock to measure with. Under --virtual-time-budget (the headless harness)
  // performance.now() is the virtual clock: it barely moves inside one task, so a
  // synchronous bench run reads 0 ms for every frame. Date.now() stays real. The
  // probe burns a few milliseconds of arithmetic and keeps whichever clock noticed.
  function benchClock() {
    const a = perfNow(), d0 = Date.now();
    let sink = 0;
    for (let i = 0; i < 4000000; i++) sink += i % 7;
    BENCH.sink = sink;                          // keep the probe from being optimised away
    const dp = perfNow() - a, dd = Date.now() - d0;
    BENCH.clockName = dp >= 1 ? "performance.now"
      : dd >= 1 ? "Date.now"
      : "frozen: headless --virtual-time-budget stops both clocks inside one task, " +
        "so frame times here read 0 - run test/perf.html in a real browser for those";
    return dp >= 1 ? perfNow : () => Date.now();
  }

  // One bench frame: one tick, one streaming pass, one draw. Driven synchronously by
  // benchRun(), never by requestAnimationFrame, so the clock it measures is its own.
  function benchStep() {
    if (!BENCH.on || !G.ready) return false;
    const now = BENCH.clock;
    const t0 = now();
    benchPlace(BENCH.t);
    tick(TICK);
    const t1 = now();
    const st = benchStream();
    const t2 = now();
    draw(0);
    const t3 = now();
    BENCH.ms.sim += t1 - t0; BENCH.ms.stream += t2 - t1; BENCH.ms.render += t3 - t2;
    BENCH.ms.mesh += st.meshMs; BENCH.built += st.built;
    BENCH.frameMs.push(t3 - t0);
    BENCH.t += TICK; BENCH.frames++;
    return true;
  }

  function benchReset() {
    BENCH.t = 0; BENCH.frames = 0; BENCH.built = 0; BENCH.frameMs = [];
    BENCH.ms = { sim: 0, stream: 0, mesh: 0, render: 0 };
    const s = renderer ? renderer.stats : { draws: 0, otherDraws: 0, creatureDraws: 0, tris: 0, uploads: 0, attribBinds: 0 };
    // the renderer's counters are cumulative over the page's life; a run reports its
    // own share of them
    BENCH.base = { draws: s.draws, otherDraws: s.otherDraws, creatureDraws: s.creatureDraws || 0,
                   tris: s.tris,
                   uploads: s.uploads, attribBinds: s.attribBinds,
                   sectionsSeen: s.sectionsSeen, sectionsOut: s.sectionsOut,
                   sectionsEmpty: s.sectionsEmpty, sectionsCulled: s.sectionsCulled };
  }

  function benchStart(opts) {
    const o = opts || {};
    BENCH.on = true;
    BENCH.clock = benchClock();
    benchReset();
    // A bench run must not write to storage and must not be driven by a person: the
    // route owns the player, and the world is disposable.
    G.ephemeral = true;
    G.locked = true; player.fly = true; player.vel = [0, 0, 0];
    world.clock.time = 0.30;             // fixed time of day: the sky pass costs the same every run
    // the same clamps MC.game.setRenderDistance/setFogDensity/setFOV apply
    if (o.R) G.R = MC.clamp(o.R | 0, 3, 12);
    if (o.density) G.density = MC.clamp(Number(o.density), 0.5, 3);
    if (o.fov) G.fov = MC.clamp(Number(o.fov), 0.8, 1.6);
    return { on: true, seconds: 0, R: G.R, density: G.density, fov: G.fov, seed: world.seed };
  }

  // Run `seconds` of bench frames and report. Synchronous on purpose: the whole route
  // is one task, so nothing else can interleave with it.
  function benchRun(seconds) {
    const n = Math.max(1, Math.round((seconds || 60) * 60));
    benchReset();
    for (let i = 0; i < n; i++) benchStep();
    return benchReport();
  }

  function pct(a, p) {
    if (!a.length) return 0;
    const v = a[Math.min(a.length - 1, Math.floor(a.length * p))];
    return Math.round(v * 100) / 100;
  }

  function benchReport() {
    const sorted = BENCH.frameMs.slice().sort((x, y) => x - y);
    const f = BENCH.frames || 1;
    let sum = 0; for (const v of BENCH.frameMs) sum += v;
    const st = renderer.stats, b = BENCH.base || { draws: 0, otherDraws: 0, tris: 0, uploads: 0, attribBinds: 0 };
    const mean = sum / f;
    const ms = {
      sim: Math.round(BENCH.ms.sim / f * 100) / 100,
      stream: Math.round(BENCH.ms.stream / f * 100) / 100,
      mesh: Math.round(BENCH.ms.mesh / f * 100) / 100,
      render: Math.round(BENCH.ms.render / f * 100) / 100
    };
    ms.other = Math.round((mean - ms.sim - ms.stream - ms.render) * 100) / 100;
    return {
      seed: world.seed, frames: BENCH.frames, seconds: Math.round(BENCH.t),
      clock: BENCH.clockName,
      R: G.R, density: G.density, fov: G.fov,
      frame: { p50: pct(sorted, 0.5), p95: pct(sorted, 0.95), p99: pct(sorted, 0.99),
               max: Math.round((sorted[sorted.length - 1] || 0) * 100) / 100,
               mean: Math.round(mean * 100) / 100 },
      ms,
      gl: { draws: st.draws - b.draws, otherDraws: st.otherDraws - b.otherDraws,
            creatureDraws: (st.creatureDraws || 0) - (b.creatureDraws || 0),
            tris: st.tris - b.tris, bufBytes: st.bufBytes,
            uploads: st.uploads - b.uploads, attribBinds: st.attribBinds - b.attribBinds,
            // NF-26: what the per-section tests did to this run.
            sectionsSeen: st.sectionsSeen - b.sectionsSeen,
            sectionsOut: st.sectionsOut - b.sectionsOut,
            sectionsEmpty: st.sectionsEmpty - b.sectionsEmpty,
            sectionsCulled: st.sectionsCulled - b.sectionsCulled },
      chunks: { loaded: world.loadedCount(), visible: renderer.visible, meshed: BENCH.built },
      steps: { tick: TICK, dropped: stepsDropped }
    };
  }

  // ---------- NF-14: debug panel, HUD visibility, screenshots ----------
  function setDebug(on) {
    G.debug = !!on;
    document.body.classList.toggle("debug", G.debug);
    if (G.perfEl) updateHud();
    toast(G.debug ? "debug on" : "debug off");
  }

  function setHudHidden(on) {
    G.hudHidden = !!on;
    document.body.classList.toggle("hudhidden", G.hudHidden);
    toast(G.hudHidden ? "hud hidden" : "hud shown");
  }

  // Decision D4: the GL context is created without preserveDrawingBuffer
  // (js/renderer.js:64) - that flag makes the browser copy every frame, a cost paid on
  // every frame forever to serve a key pressed once. So the capture asks the renderer
  // for the pixels of the next frame it draws, flips them (readPixels starts at the
  // bottom-left) and re-encodes them as PNG through a 2D canvas. What you get is the
  // world: the crosshair, the hotbar and the underwater tint are DOM layers over the
  // canvas, not part of the framebuffer.
  // A fingerprint of the pixels the capture read. Sampling every fourth pixel costs
  // ~90k steps for a 756x469 frame, nothing next to the readPixels it sits beside. The
  // browser gate re-computes it over its own readPixels of the same framebuffer: equal
  // means the PNG came from the frame that was on screen, not from some earlier one.
  // It cannot compare the pixels itself - decoding the PNG back inside the page
  // (createImageBitmap + drawImage + getImageData) costs ~28 s of virtual time under
  // headless Chrome, more than the rest of the harness put together.
  function pixelSum(px) {
    let h = 0x811c9dc5;
    for (let i = 0; i < px.length; i += 16) {
      h ^= px[i];
      h = (h * 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function screenshot() {
    if (G.shotPending) return;
    G.shotPending = true;
    let got = false;
    renderer.requestCapture((px, w, h) => {
      got = true;
      const sum = pixelSum(px);
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const ctx = c.getContext("2d");
      const img = ctx.createImageData(w, h);
      const row = w * 4;
      for (let y = 0; y < h; y++)
        img.data.set(px.subarray((h - 1 - y) * row, (h - y) * row), y * row);
      ctx.putImageData(img, 0, 0);
      c.toBlob(blob => {
        G.shotPending = false;
        if (!blob) { G.lastShot = null; toast("screenshot failed"); return; }
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const base = (G.slotName || "world").replace(/[^\w.-]+/g, "-") || "world";
        const name = base + "-" + stamp + ".png";
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        G.lastShot = { blob, size: blob.size, w, h, name, sum };
        toast("screenshot " + w + "x" + h + " (" + Math.round(blob.size / 1024) + " KB)");
      }, "image/png");
    });
    // Headless Chrome hands a page only ~15 animation frames in total (see step()
    // below), and a real browser can be sitting on a paused loop. Waiting for "the
    // next frame" would leave F2 doing nothing at all in both cases, so the capture
    // draws the frame it needs: a zero-length tick and a render, which ends inside
    // renderer.render() where the pixels are still on the glass.
    step(0);
    // A frame that never comes must not hold the flag open: the menu can be up with
    // the loop idle, and every later press would then be ignored.
    setTimeout(() => {
      if (!got) { G.shotPending = false; toast("screenshot: no frame to read"); }
    }, 2000);
  }
  // Chunks that should be on screen but are not ready yet. Two different misses
  // matter and the old check only saw one of them: a meshed chunk waiting to be
  // re-meshed, and a chunk inside the mesh radius that has no mesh at all yet. The
  // latter is why a gate could "settle", find nothing dirty, and then photograph a
  // frame with a hole in it - the chunk it was standing in had not been meshed.
  // world.dirtyCount() alone is no use either: the outer generation ring is left
  // unmeshed on purpose (js/world.js:711), so it always shows ~90.
  function ringPending() {
    if (!world || !lastRing) return 0;
    let n = 0;
    for (const e of lastRing) {
      if (!e.mesh) continue;              // outside the draw radius on purpose (world.ring: d <= R*R)
      const c = world.chunkAt(e.cx, e.cz);
      if (!c || !c.meshCount || c.dirty) n++;
    }
    return n;
  }

  function updateHud() {
    const p = player.pos;
    const pending = ringPending();
    document.body.classList.toggle("underwater", !!player.inWater && G.locked);
    // the biome under the player's feet (Stage 4). biomeAt is a cached pure
    // lookup, so this costs nothing even at 60 fps.
    const bio = world.biomeAt(Math.floor(p[0]), Math.floor(p[2]));
    G.statsEl.innerHTML =
      p[0].toFixed(1) + ", " + p[1].toFixed(1) + ", " + p[2].toFixed(1) +
      " · " + bio.name + (bio.alpine ? " (snow)" : "") +
      (player.fly ? " · fly" : "") + (player.inWater ? " · water" : "");
    // NF-14: the plain HUD says where you are and what is under your feet. Frame rate,
    // edit count and chunk bookkeeping wait for F3. Pages with no #perf element (the
    // test harnesses) simply have nothing to write.
    if (G.perfEl) G.perfEl.innerHTML =
      G.fps + " fps · frame " + ftPct(0.5).toFixed(1) + " / " + ftPct(0.95).toFixed(1) + " ms<br>" +
      world.editCount + " changes" + (G.saved ? " \u00b7 saved" : "") + "<br>" +
      "c " + world.loadedCount() + " \u00b7 " + pending + " dirty \u00b7 r" + G.R + "<br>" +
      "seed " + world.seed + "<br>" +
      // NF-08: how much light is at your head and which field is putting it there.
      // This is the same number the mesher shaded the faces around you with, so a
      // dark room finally explains itself on screen.
      "light " + lightHere() + "<br>" +
      // NF-33: the breath meter, read from the eye cell like everything else here.
      "breath " + Math.round(player.air * 100) + "%" + (player.drowning ? " DROWNING" : "") + "<br>" +
      (G.slotName ? G.slotName : G.ephemeral ? "not saved" : "unsaved");
    // NF-36: the calendar line. "Day 12 · Spring · 14:20" - the day number, the
    // season, and the time to the minute, with the bar still showing how far into
    // the day you are.
    const bear = document.getElementById("bearing");
    if (bear && G.mapOn && player)
    {
      const b = MC.bearing(player.yaw);
      bear.textContent = b.name + " " + Math.round(b.deg) + "\u00b0";
    }
    // NF-16: the nearest mark, with the distance and the direction to walk. Only
    // the nearest one: three bearings on the HUD is a puzzle, one is a signpost.
    const wpEl = document.getElementById("waypointHud");
    if (wpEl && player)
    {
      const near = world.nearestWaypoint(player.pos[0], player.pos[2]);
      if (!near) wpEl.textContent = "";
      else {
        const b = MC.bearing(Math.atan2(-(near.wp.z - player.pos[2]), near.wp.x - player.pos[0]) + Math.PI / 2);
        wpEl.textContent = "\u25c7 " + near.wp.name + " " + Math.round(near.dist) + " m " + b.name;
      }
    }
    G.clockEl.innerHTML = MC.clockString(calDay(), world.clock.time) +
      '<span class="bar"><i style="width:' + (world.clock.time * 100).toFixed(1) + '%"></i></span>';
    // NF-18: the hearts. Ten slots rebuilt only when the bar actually changes -
    // updateHud runs on a 15-frame cadence, but a bar that is innerHTML'd every
    // time is a layout every time.
    const heartsEl = document.getElementById("hearts");
    if (heartsEl && player)
    {
      const hs = player.health.hearts(), sig = hs.join("");
      if (heartsEl.dataset.sig !== sig)
      {
        heartsEl.dataset.sig = sig;
        heartsEl.innerHTML = hs.map(v => '<i class="' + (v === 1 ? "full" : v ? "half" : "empty") + '"></i>').join("");
      }
    }
    const airEl = document.getElementById("air");
    if (airEl && player)
    {
      // The bar only exists when there is water in your face; on dry land the row
      // of hearts is the whole of the vitals.
      airEl.hidden = player.air >= 1;
      const fill = document.getElementById("airFill");
      if (fill) fill.style.width = (player.air * 100).toFixed(0) + "%";
    }
    // NF-52: the appetite, ten drumsticks, same half-unit trick as the hearts.
    const foodEl = document.getElementById("food");
    if (foodEl && player && player.hunger)
    {
      const st = player.hunger.sticks(), sig = st.join("");
      if (foodEl.dataset.sig !== sig)
      {
        foodEl.dataset.sig = sig;
        foodEl.innerHTML = st.map(v => '<i class="' + (v === 1 ? "full" : v ? "half" : "empty") + '"></i>').join("");
      }
    }
  }

  // The light readout for the F3 panel: the cell at head height, both fields, and
  // the one that wins. skyAt is 0..1 (it is what the audio cave layer reads), so it
  // is scaled back to levels here to sit next to the block-light number.
  function lightHere() {
    const p = player.pos;
    const lx = Math.floor(p[0]), ly = Math.floor(p[1] + 1.2), lz = Math.floor(p[2]);
    const sky = Math.round(world.skyAt(lx, ly, lz) * 15), blk = world.blockLightAt(lx, ly, lz);
    return sky + " sky + " + blk + " block = " + Math.max(sky, blk) + "/15";
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

  // small surface for debugging / automated smoke tests
  MC.game = {
    state: G,
    world: () => world,
    player: () => player,
    breakBlock, placeBlock, pickBlock, setSlot, newWorld, requestNewWorld, target,
    // NF-05: the palette is data, so the menu (and test/play.html) can drive it
    setPalette, palette: () => G.palette.slice(), pages, setPage,
    barState: () => ({ sel: G.sel, page: G.page, slot: G.slot, pages: pages(),
                       len: G.palette.length, last: G.lastPick,
                       bar: G.palette.slice(G.page * PAGE, G.page * PAGE + PAGE) }),
    // NF-03: the history itself, so the browser gate can drive undo/redo without
    // synthesising keyboard events (and check the depth, not just the voxels).
    undoEdit, redoEdit, undoStack: () => undo,
    // NF-09: the cell a right-click would fill right now (null if none). The gate
    // asserts the ghost box is drawn on this cell, not on a guess.
    ghostCell: () => placeCellFor(target()),
    // NF-39: the frame's lighting state, so a gate can see the lightning flash
    // without reaching into the closure.
    env: () => ENV,
    flushSave,                               // what unload does; the tests call it
    gl: () => gl,                            // NF-14: the gate counts framebuffer
                                             // pixels to prove a screenshot is the
                                             // frame that was asked for
    renderer: () => renderer,                // NF-07: the gate checks the aim
                                             // wireframe follows a block's shape
    // NF-26: the gate (test/cull.html) renders the same cave twice, culling on and
    // off, and compares the pixels, so the switch has to be reachable at runtime.
    setCullSections: (on) => { renderer.cullSections = !!on; },
    // NF-10: the water queue itself, so a gate can schedule a spill and watch it
    // drain, and so switching worlds can be seen to clear it.
    flow: () => water,
    wakeWaterAt,
    fall: () => fall,
    wakeFallAt,
    audio: MC.audio, unlockAudio,
    // Tier 3 Stage 2: the slot UI, driven directly by test/play.html
    switchSlot, newSlot, deleteSlot, refreshSlots, getSlots: MC.getSlots,
    // NF-04: the file half of the menu, exposed so the gate can export a world and
    // hand a file (or its text) straight back without a real file picker.
    exportWorld, importWorld, importReason,
    renameWorld, refreshMeta, worldMeta: () => world && world.syncMeta(),
    slotName: () => G.slotName,
    setTime: t => { world.clock.time = t; },
    // NF-36: the calendar, for the clock gate and for anything that wants to know
    // what season it is without reaching into the world.
    clock: () => world.clock,
    calendarDay: () => calDay(),
    setDay: d => { world.clock.day = Math.max(0, d | 0); },
    advanceDays: n => { world.clock.day += n | 0; },
    setSeasonDays: n => { MC.setSeasonDays(n); saveSettings(); },
    dayMinutes: () => G.dayMinutes,
    timeFrozen: () => G.timeFrozen,
    seasonLock: () => G.seasonLock,
    seasonDays: () => MC.seasonDays(),
    setSeasonLock: i => { G.seasonLock = i | 0; saveSettings(); },
    setTimeFrozen: f => { G.timeFrozen = !!f; saveSettings(); },
    setDayMinutes: m => {
      G.dayMinutes = MC.clamp(Number(m) || MC.DAY_MINUTES, MC.CLOCK.MINUTES_MIN, MC.CLOCK.MINUTES_MAX);
      G.timeSpeed = MC.dayMinutesToSpeed(G.dayMinutes);
      saveSettings();
    },
    skipTime: skipTime,
    // NF-39: the weather, for the gates and for the pause menu. setWeather("") puts
    // the cycle back in charge; a name holds that state until it is cleared.
    weather: () => (world.weather ? world.weather.at(calDay()) : null),
    weatherAt: day => (world.weather ? world.weather.at(day) : null),
    weatherChain: days => {
      // A fresh machine per call, so asking for a chain never disturbs the world's.
      const w = new MC.Weather(world.seed);
      const out = [];
      for (let d = 0; d < days; d++) out.push(w.at(d).state);
      return out;
    },
    precipAt: (x, z) => MC.precipAt(world, x, z,
      world.weather.at(calDay()), calDay()),
    ecology: day => MC.ECOLOGY ? MC.ECOLOGY.season(day === undefined ? calDay() : day) : null,
    cropGrowth: (day, light) => MC.cropGrowth(day === undefined ? calDay() : day, light,
      world.weather ? world.weather.at(day === undefined ? calDay() : day) : null),
    spawnWeight: (kind, day, time) => MC.spawnWeight(kind, day === undefined ? calDay() : day,
      time === undefined ? world.clock.time : time),
    bloom: day => MC.bloom(day === undefined ? calDay() : day),
    soundscape: () => MC.soundscape(calDay(), world.clock.time, world.weather ? world.weather.at(calDay()) : null),
    windAt: (x, z) => MC.windAt(world, x, z, calDay()),
    minimap: () => minimap,
    mapOn: () => G.mapOn,
    // NF-16: the waypoint list, and the two things a list is for.
    waypoints: () => world.waypoints(),
    addWaypoint: (name, x, y, z) => world.addWaypoint(name, x, y, z),
    removeWaypoint: i => { const ok = world.removeWaypoint(i); if (ok) { scheduleSave(); refreshWaypoints(); } return ok; },
    renameWaypoint: (i, name) => { const ok = world.renameWaypoint(i, name); if (ok) { scheduleSave(); refreshWaypoints(); } return ok; },
    gotoWaypoint, gotoSpawn: () => { const s = world.spawn(); return gotoXY(s[0], s[2]); },
    nearestWaypoint: () => world.nearestWaypoint(player.pos[0], player.pos[2]),
    setMap: on => { G.mapOn = !!on; document.body.classList.toggle("mapon", G.mapOn); },
    // NF-17: what a gate needs to press a key without a mouse, and to read back
    // what the comfort settings actually did to the page.
    keyMap: () => JSON.parse(JSON.stringify(G.keys)),
    keyConflicts: () => MC.KEYS.conflicts(G.keys),
    rebindKey: (id, chord) => {
      const r = MC.KEYS.rebind(G.keys, id, chord);
      if (r.ok) { saveSettings(); refreshKeyList(); }
      return r;
    },
    resetKeys: () => { G.keys = MC.KEYS.defaults(); saveSettings(); refreshKeyList(); return JSON.parse(JSON.stringify(G.keys)); },
    unbindKey: (id, chord) => {
      const r = MC.KEYS.unbind(G.keys, id, chord);
      if (r.ok) { saveSettings(); refreshKeyList(); }
      return r;
    },
    reloadSettings: () => loadSettings(),
    comfortValues: () => ({
      crosshair: G.crosshair, crossContrast: G.crossContrast, uiScale: G.uiScale,
      calm: !!G.calm, sprintMode: G.sprintMode, sprintLatch: !!player.sprintLatch,
      bobOn: !!player.bob,
      bodyClass: document.body.className,
      crosshairAlpha: getComputedStyle(document.documentElement).getPropertyValue("--crossalpha").trim(),
      uiScaleVar: getComputedStyle(document.documentElement).getPropertyValue("--uiscale").trim()
    }),
    setComfort: o => { applySettings(o || {}); saveSettings(); refreshKeyList(); return applyComfort(); },
    setWeather: name => {
      G.forceWeather = MC.WEATHER.STATES.indexOf(name) >= 0 ? name : "";
      if (world.weather) world.weather.force = G.forceWeather || null;
      saveSettings();
    },
    teleport: (x, z) => startAt(x, z),
    streamStep,
    step,                                  // one tick + draw, for the browser tests
    // NF-24: the fixed-timestep loop. advance(now) is frame() without the
    // requestAnimationFrame, so a gate can feed it timestamps at any cadence;
    // loopStats() is what it asserts on.
    advance, tick, TICK,
    stopLoop, startLoop,
    loopStats: () => ({ tick: TICK, maxSteps: MAX_STEPS, steps: stepsRun, dropped: stepsDropped,
                        bank: acc, alpha: lastAlpha, cam: camDrawn.slice(),
                        eye: player.eye.slice(), pos: player.pos.slice() }),
    resetLoop: () => { acc = 0; lastFrame = 0; stepsRun = 0; stepsDropped = 0; },
    // NF-27: what the renderer counted since the last reset. Throwing away the
    // per-frame objects is only a claim until something counts them, so the
    // renderer keeps the tallies and test/play.html checks them against a Proxy
    // wrapped around the real GL context.
    ringPending,
    genMode: () => (GENQ.worker ? "worker" : (GENQ.on ? "worker-pending" : "sync")),
    genStats: () => ({ mode: GENQ.worker ? "worker" : (GENQ.on ? "worker-pending" : "sync"),
                       sent: GENQ.sent, built: GENQ.built, adopted: GENQ.adopted,
                       dropped: GENQ.dropped, inflight: GENQ.inflight.size,
                       stale: GENQ.stale, local: GENQ.local,
                       errors: GENQ.errors, dead: GENQ.dead }),
    renderStats: () => (renderer ? Object.assign({}, renderer.stats, { visible: renderer.visible }) : null),
    resetRenderStats: () => { if (renderer) for (const k in renderer.stats) renderer.stats[k] = 0; },
    rendererRef: () => renderer,
    // NF-23: benchmark mode. start() arms it (and pins R/density/fov/time of day),
    // run(seconds) drives that many frames synchronously and returns the report,
    // report() re-reads the current accumulators without running anything.
    bench: { start: benchStart, run: benchRun, step: benchStep, report: benchReport,
             state: BENCH, place: benchPlace },           // the gate wraps its own counters around this
    refreshHud: updateHud,                 // F-21: the HUD only refreshes every 15 rAF
                                           // frames, which a headless page never gets
    // NF-14: the three F-keys, exposed so the gate can drive them and read the blob.
    // pixelSum is the fingerprint the capture leaves in lastShot; the gate recomputes
    // it over its own readPixels to prove the PNG is the frame it drew.
    setDebug, setHudHidden, screenshot, pixelSum,
    breakTarget: () => G.breakTarget,
    setRenderDistance: r => { G.R = MC.clamp(r | 0, 3, 12); },
    setFogDensity: d => { G.density = MC.clamp(Number(d), 0.5, 3); },
    setFOV: f => { G.fov = MC.clamp(Number(f), 0.8, 1.6); },
    // NF-42: the population, exposed so a gate can put creatures down, walk them,
    // and read what a streaming world did with them. NF-43 will add the drawing.
    entityList: () => (entities ? entities.list : []),
    creatureDraws: () => renderer.creatureCount || 0,
    modelInfo: (type) => {
      const m = MC.modelMesh(type);
      return m ? { parts: m.parts, verts: m.n, tris: m.m / 3 } : null;
    },
    modelAnimAt: (type, phase, speed) => {
      const out = new Float32Array(16 * MC.MODEL_PART_MAX);
      MC.modelAnim(type, { heading: 0, anim: { phase: phase, offset: 0, speed: speed,
        headYaw: 0, headPitch: 0, hurt: 0, fallen: 0, moving: speed > 0.05 } }, out);
      return out;
    },
    entityStats: () => entities ? Object.assign({ count: entities.count(), cap: entities.cap,
      drops: entities.dropCount(), itemCap: entities.itemCap,
      stored: Object.keys(entities.stored).length, capByPreset: MC.ENTITY_CAPS[G.quality] },
      entities.stats) : null,
    // NF-55: a gate has to be able to put an item down, count what is down, and count
    // what that cost to draw.
    dropItem: (id, n, x, y, z) => (entities ? !!entities.drop(id, n || 1, x, y, z) : false),
    dropCount: () => (entities ? entities.dropCount() : 0),
    itemDraws: () => renderer.itemCount || 0,
    // The litter ceiling is a policy, not a law of physics: the game runs it at
    // MC.ENTITY_ITEM_CAP, and the perf gate raises it to price a field of six hundred
    // drops. Same knob, one line apart.
    setItemCap: n => (entities ? (entities.itemCap = Math.max(1, n | 0)) : 0),
    // The boot path for the population, factored out so a gate can prove the record
    // survives a save and a load rather than only a tick: throw the population away
    // and read it back from world.meta.entities, exactly as a reload would.
    reloadEntities: () => {
      if (!entities) return 0;
      entities.clear();
      entities.restore(world.meta && world.meta.entities);
      for (const c of world.active) entities.onChunkLoad(c.cx, c.cz);
      return entities.count();
    },
    spawnEntity: (type, x, z) => {
      if (!entities) return null;
      const e = entities.spawn(type, x, 0, z);
      if (e) scheduleSave();
      return e;
    },
    clearEntities: () => { if (entities) { entities.clear(); scheduleSave(); } },
    entityTick: dt => { if (entities) entities.tick(dt, heardBy(), heldFood()); },
    heldFood: heldFood,
    feedNearby: feedNearby,
    // NF-18: being alive, from the outside.
    health: () => player && { hp: player.health.hp, max: player.health.max, dead: player.health.dead,
                               cause: player.health.lastCause, deaths: player.health.deaths,
                               hearts: player.health.hearts().join(""), air: player.air },
    hurtPlayer: (amount, cause) => mode() === "creative" ? 0 : player.health.damage(amount, cause || "test"),
    inventory: () => inv, breakBlock: breakBlock, placeBlock: placeBlock,
    invCount: id => (inv ? inv.count(id) : 0),
    giveItem: (id, n) => (inv ? inv.add(id, n || 1) : 0),
    clearPack: () => { if (inv) inv.clear(); refreshHotbarCounts(); },
    mode: mode, setMode: m => setMode(m, true),
    useFurnace: (x, y, z) => useFurnace(x, y, z),
    openChest: (x, y, z) => openChest(x, y, z),
    closeChest: () => closeChest(),
    moveChestItem: (id, dir) => moveChestItem(id, dir),
    chestContents: (x, y, z) => MC.chestAt(world, x, y, z),
    chestCount: () => Object.keys((world.meta && world.meta.chests) || {}).length,
    furnaceAt: (x, y, z) => MC.furnaceAt(world, x, y, z),
    furnaceCount: () => Object.keys((world.meta && world.meta.furnaces) || {}).length,
    craftGrid: (ids) => { if (ids) { craftGrid = ids.slice(0, MC.CRAFT.GRID); refreshCraft(); } return craftGrid.slice(); },
    craftNow: craftNow, craftMatch: ids => MC.craftMatch(ids),
    craftList: () => MC.craftable(inv || new MC.Inv()).map(r => ({ out: r.out, n: r.n })),
    setPack: (pairs) => { if (inv) { inv.clear(); for (const e of pairs) inv.add(e[0], e[1]); } refreshCraft(); refreshHotbarCounts(); },
    healPlayer: (amount) => player.health.heal(amount || 99),
    respawnPlayer: respawnPlayer, attackNearby: attackNearby,
    // A gate (or a creative player) that wants its heart bar back without
    // being moved. respawnPlayer is the honest route; this is the one that
    // does not teleport, so a test can reset the vitals between measurements.
    revivePlayer: () => { player.health.respawn(); G.dead = false; if (deathEl) deathEl.classList.add("hidden"); },
    hunger: () => (player.hunger ? { value: player.hunger.value, sticks: player.hunger.sticks(),
                                     starving: player.hunger.starving } : null),
    setHunger: v => { if (player.hunger) player.hunger.value = MC.clamp(v, 0, MC.HUNGER.MAX); return player.hunger ? player.hunger.value : null; },
    eatHeld: eatHeld,
    isDead: () => !!G.dead,
    targetAnimal: () => { const e = targetAnimal(); return e ? e.id : -1; },
    shearNearby: shearNearby, toggleLead: toggleLead, nameNearby: nameNearby,
    animalAt: (id) => { const e = entities && entities.list.find(x => x.id === id); return e ? { id: e.id, type: e.type, name: e.name, shorn: !!e.shorn, leash: e.leash, persistent: !!e.persistent } : null; },
    entityReason: () => (entities ? entities.lastReason : "no entity manager"),
    // A bench switch. Grazing edits voxels (grass to dirt), which marks a chunk dirty
    // and re-meshes it, so a harness measuring the stream/mesh route has to be able
    // to turn the herd off or it is measuring the animals.
    setHerds: on => {
      if (!entities) return false;
      entities.herds = !!on;
      if (!on) { entities.clear(); entities.prime = () => 0; }
      return entities.herds;
    },
    animalNear: () => {
      if (!entities) return null;
      const p = player.pos;
      let best = null, bestD = 1e9;
      for (const e of entities.list) {
        const q = e.body.pos, d = Math.hypot(q[0] - p[0], q[2] - p[2]);
        if (d < bestD) { bestD = d; best = e; }
      }
      return best ? { type: best.type, dist: +bestD.toFixed(2), baby: !!best.baby,
                      fed: +best.fedT.toFixed(1), state: best.state } : null;
    },
    // T-18: the settings record, exposed so test/play.html can round-trip every
    // key through storage the way a reload does, without reloading the page.
    settings: { load: loadSettings, save: saveSettings, apply: applySettings,
                defaults: SETTINGS_DEFAULTS, presets: PRESETS, setQuality: setQuality },
    // NF-28: the quality knobs as they stand now (a preset sets them, a slider can
    // still move one). dynScale is what dynamic resolution is applying on top of the
    // player's own scale; autoScaleChanges counts the trades it has made.
    quality: () => G.quality,
    qualityValues: () => ({ R: G.R, density: G.density, msaa: G.msaa, scale: G.scale,
                            particles: G.particleCap, dyn: G.dyn }),
    eyeValues: () => ({ bright: G.bright, gamma: G.gamma }),
    dynScale: () => G.dynScale,
    setDynScale: v => { G.dynScale = MC.clamp(Number(v), 0.4, 1); resize(); },
    autoScaleChanges: () => DR.changes
  };
})(window.MC);
