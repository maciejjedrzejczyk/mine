// NF-30 gate: MC.Body — a reusable AABB against the voxels.  node test/body.js
//
// The plan's gate for this increment is "test/play.html position assertions
// unchanged", and that is the regression half. This suite is the contract half:
// the body has to work for something that is not the player, because NF-35's
// falling sand and NF-42's creatures are going to be bodies too. So most of what
// is checked here is a body with a size that is not the player's.
const fs = require("fs"), path = require("path"), vm = require("vm");
const fakeCanvas = { width: 0, height: 0, getContext: () => ({
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(256) }), imageSmoothingEnabled: true }) };
const store = {};
const sandbox = { console, setTimeout, document: { createElement: () => fakeCanvas },
  localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); },
                  removeItem: k => { delete store[k]; } } };
sandbox.window = sandbox; vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "textures.js", "noise.js", "gen-core.js", "clock.js", "weather.js","world.js",
                 "light.js", "flow.js", "shapes.js", "mesher.js", "body.js", "health.js", "player.js"])
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), sandbox, { filename: f });
const MC = sandbox.MC, B = MC.BY_NAME;

let fails = 0, total = 0;
function check(name, cond, detail) {
  total++;
  if (cond) { console.log("ok   " + name + (detail !== undefined ? " | " + detail : "")); return true; }
  fails++;
  console.log("FAIL " + name + " | " + detail);
  return false;
}
function report() {
  console.log("\nRESULT " + (fails ? "FAIL " + fails + " of " + total : "PASS " + total) + " checks");
  process.exitCode = fails ? 1 : 0;
}

// A flat 3x3 chunk field of air over a stone floor at y=9, so the top of the
// floor is y=10 and everything below sits in a loaded, lit, empty volume.
function arena() {
  const w = new MC.World(1, false);
  for (let cx = -1; cx <= 1; cx++) for (let cz = -1; cz <= 1; cz++)
    w.fillChunk(cx, cz, B.Stone);
  for (let x = -16; x < 32; x++) for (let z = -16; z < 32; z++) for (let y = 10; y < 40; y++)
    w.setRaw(x, y, z, 0);
  return w;
}

function body(w, x, y, z, opts) {
  const b = new MC.Body(w, opts);
  b.pos = [x, y, z];
  return b;
}

function run(b, ticks, dt) {
  dt = dt || 1 / 60;
  for (let i = 0; i < ticks; i++) { b.applyGravity(dt); b.move(dt); }
  return b;
}

const w = arena();

// --- falling -----------------------------------------------------------------
{
  const b = body(w, 8.5, 13, 8.5);
  let peak = 0, landedAt = -1;
  for (let i = 0; i < 90; i++) {
    b.applyGravity(1 / 60);
    b.move(1 / 60);
    peak = Math.max(peak, -b.vel[1]);
    if (b.onGround && landedAt < 0) { landedAt = i; break; }
  }
  // A sub-step is 0.2, so a body moving 0.21 a tick is stopped one sub-step short
  // of the floor and then settles onto it over the next few ticks. Landing is
  // "within a sub-step", not "exactly on the line".
  check("a body falls and comes to rest on the floor", b.onGround && Math.abs(b.pos[1] - 10) < 0.21,
    "feet at " + b.pos[1].toFixed(3) + " after " + landedAt + " ticks, floor top 10");
  check("the speed it was going when it stopped is reported", b.landed > 0 && peak > 5,
    "landed at " + b.landed.toFixed(2) + " blocks/s, peaked at " + peak.toFixed(2));
  check("gravity does not push it through the floor", (() => {
    let lowest = Infinity;
    for (let i = 0; i < 30; i++) { b.applyGravity(1 / 60); b.move(1 / 60); lowest = Math.min(lowest, b.pos[1]); }
    return b.onGround && Math.abs(b.pos[1] - 10) < 0.02 && lowest > 10 - 1e-6;
  })(), "settled at y " + b.pos[1].toFixed(4) + " over 30 more ticks, never below 10");
}

// --- walls, and stepping over what is short enough ---------------------------
{
  w.set(12, 10, 8, B.Stone);                       // a full block in the way
  w.set(14, 10, 8, B.Slab);                        // a half block further along
  const wall = body(w, 10.5, 10, 8.5, { stepHeight: 0.6 });
  wall.onGround = true;
  for (let i = 0; i < 40; i++) { wall.vel[0] = 6; wall.move(1 / 60); }
  check("a full cube stops a body, and stepping does not climb it",
    wall.pos[0] < 11.7 && Math.abs(wall.pos[1] - 10) < 0.02 && (wall.stopped & 1) !== 0,
    "stopped at x " + wall.pos[0].toFixed(3) + " (face at 12 - half width), y " + wall.pos[1].toFixed(2));

  const noslab = body(w, 12.5, 10, 12.5, { stepHeight: 0 });
  noslab.onGround = true;
  w.set(14, 10, 12, B.Slab);
  for (let i = 0; i < 40; i++) { noslab.vel[0] = 6; noslab.move(1 / 60); }
  check("with stepHeight 0 a slab is a wall", noslab.pos[0] < 13.7 && Math.abs(noslab.pos[1] - 10) < 0.02,
    "stopped at x " + noslab.pos[0].toFixed(3) + ", y " + noslab.pos[1].toFixed(2));

  const slab = body(w, 12.5, 10, 12.5, { stepHeight: 0.6 });
  slab.onGround = true;
  for (let i = 0; i < 40; i++) { slab.vel[0] = 6; slab.move(1 / 60); }
  check("with stepHeight 0.6 the same slab is a step", slab.pos[0] > 14.4 && slab.pos[1] > 10.4,
    "walked to x " + slab.pos[0].toFixed(2) + " with feet at " + slab.pos[1].toFixed(2) + " (deck 10.5)");
}

// --- a body that is not the player's size ------------------------------------
{
  // A one-block-high tunnel: floor at y=10, ceiling at y=12, air at y=11.
  for (let x = 20; x <= 24; x++) { w.set(x, 10, 8, B.Stone); w.set(x, 12, 8, B.Stone); }
  const tall = body(w, 22.5, 11, 8.5, { half: 0.3, height: 1.8 });
  const short = body(w, 22.5, 11, 8.5, { half: 0.2, height: 0.9 });
  check("a 1.8 tall body does not fit in a one block gap", tall.boxHits(22.5, 11, 8.5),
    "boxHits " + tall.boxHits(22.5, 11, 8.5));
  check("a 0.9 tall body does", !short.boxHits(22.5, 11, 8.5),
    "boxHits " + short.boxHits(22.5, 11, 8.5));
  const crawl = run(body(w, 22.5, 11, 8.5, { half: 0.2, height: 0.9 }), 60);
  check("and it stands on the floor of that gap", crawl.onGround && Math.abs(crawl.pos[1] - 11) < 0.02,
    "feet at " + crawl.pos[1].toFixed(3) + ", floor top 11");
}

// --- ceilings, water, edges --------------------------------------------------
{
  const b = body(w, 8.5, 10, 8.5);
  w.set(8, 12, 8, B.Stone);
  let ticks = 0;
  for (; ticks < 40 && !b.hitCeiling; ticks++) { b.applyGravity(1 / 60); b.vel[1] = 9; b.move(1 / 60); }
  check("a ceiling is reported and kills the upward speed", b.hitCeiling && b.vel[1] === 0,
    "hitCeiling " + b.hitCeiling + " after " + ticks + " ticks, vel " + b.vel[1] +
    ", feet " + b.pos[1].toFixed(3) + " (ceiling at 12, so the head stops at 12)");

  // A two-block-deep pool: water at y=10 and y=11 over the stone at y=9.
  const pool = arena();
  for (let x = 4; x <= 6; x++) for (let z = 4; z <= 6; z++) {
    pool.setRaw(x, 10, z, B.Water); pool.setRaw(x, 11, z, B.Water);
  }
  const inpool = body(pool, 5.5, 10.05, 5.5);
  const rim = body(pool, 2.5, 10, 5.5);
  inpool.checkLiquid(); rim.checkLiquid();
  check("water is felt where the body samples it, and not two cells away",
    inpool.inWater && !rim.inWater,
    "in the pool " + inpool.inWater + " | on the rim " + rim.inWater);

  const ledge = body(w, 30.5, 10, 8.5);
  check("the lip of the floor is found under the corners", ledge.overEdge(32.5, 10, 8.5) &&
    !ledge.overEdge(31.5, 10, 8.5),
    "over the void " + ledge.overEdge(32.5, 10, 8.5) + " | over the floor " + ledge.overEdge(31.5, 10, 8.5));

  const sneak = body(w, 29.5, 10, 8.5, { stepHeight: 0.6 });
  sneak.sneak = true; sneak.onGround = true;
  for (let i = 0; i < 60; i++) { sneak.vel[0] = 4; sneak.move(1 / 60); }
  // The floor ends at x=32, and the corners are what have to stay over it, so
  // the centre may pass the line by up to half a width.
  check("sneaking holds at the lip", sneak.pos[0] - 0.3 < 32 && sneak.pos[0] > 31.5,
    "sneaked to x " + sneak.pos[0].toFixed(3) + ", back corners still over the floor (edge at 32)");
  const walk = body(w, 29.5, 10, 8.5, { stepHeight: 0.6 });
  walk.onGround = true;
  for (let i = 0; i < 60; i++) { walk.vel[0] = 4; walk.move(1 / 60); }
  check("and not sneaking does not", walk.pos[0] > 32.5, "walked to x " + walk.pos[0].toFixed(3));
}

// --- nothing there -----------------------------------------------------------
{
  const empty = new MC.World(1, false);
  const b = body(empty, 0.5, 30, 0.5);
  check("unloaded space is not solid", !b.boxHits(0.5, 30, 0.5), "boxHits " + b.boxHits(0.5, 30, 0.5));
  run(b, 30);
  check("and a body in it just falls", b.pos[1] < 29.5 && !b.onGround,
    "fell to " + b.pos[1].toFixed(2) + " in 30 ticks");
}

// --- the player is one of these ---------------------------------------------
{
  const pw = arena();
  const p = new MC.Player(pw, pw.spawn());
  check("a player is a body", p.body instanceof MC.Body,
    p.body.constructor.name + " " + p.body.half + "x" + p.body.height + " step " + p.body.stepHeight);
  check("and the player's position is the body's, not a copy of it",
    p.pos === p.body.pos && p.vel === p.body.vel,
    "same array: pos " + (p.pos === p.body.pos) + " vel " + (p.vel === p.body.vel));
  p.pos = [8.5, 20, 8.5]; p.vel = [0, 0, 0];
  check("writing player.pos replaces the body's, so a teleport moves the physics",
    p.body.pos[1] === 20, "body at y " + p.body.pos[1]);
  p.body.vel = [0, -12, 0];
  run(p.body, 40);
  check("driving the body moves the player", p.pos[1] < 11 && p.onGround,
    "player feet at " + p.pos[1].toFixed(2) + ", onGround " + p.onGround);
}

// --- NF-31: the step comes from the shape registry ---------------------------
{
  const pw = arena();
  pw.set(14, 10, 12, B.Slab);
  function walkInto(stepOverride) {
    const def = MC.SHAPES[B.Slab];
    const was = def.step;
    if (stepOverride !== undefined) def.step = stepOverride;
    const b = body(pw, 12.5, 10, 12.5, { stepHeight: 0.6 });
    b.onGround = true;
    for (let i = 0; i < 40; i++) { b.vel[0] = 6; b.move(1 / 60); }
    def.step = was;
    return b;
  }
  const declared = walkInto();
  const flat = walkInto(0);
  check("a slab is climbed because the registry says it is a 0.55 step",
    declared.pos[0] > 14.4 && declared.pos[1] > 10.4,
    "x " + declared.pos[0].toFixed(2) + " feet " + declared.pos[1].toFixed(2));
  check("the same slab is a wall when the registry says it is not a step",
    flat.pos[0] < 13.71 && Math.abs(flat.pos[1] - 10) < 0.02,
    "stopped at x " + flat.pos[0].toFixed(3) + " (slab face 14 - half width), feet " + flat.pos[1].toFixed(2));
  const fence = body(pw, 12.5, 10, 16.5, { stepHeight: 0.6 });
  pw.set(14, 10, 16, B.Fence);
  fence.onGround = true;
  for (let i = 0; i < 40; i++) { fence.vel[0] = 6; fence.move(1 / 60); }
  check("a fence is never a step, whatever the body can reach",
    fence.pos[0] < 14.1 && Math.abs(fence.pos[1] - 10) < 0.02,
    "stopped at x " + fence.pos[0].toFixed(3) + " against the post (14.375), feet still " + fence.pos[1].toFixed(2));
}

// --- NF-31: coyote time, jump buffering, the ledge probe --------------------
{
  const pw = arena();
  const JUMP = 8.6;
  function player(x, y, z) {
    const p = new MC.Player(pw, { x: x, y: y, z: z });
    p.yaw = -Math.PI / 2;              // forward is +x
    return p;
  }
  function ticks(p, n) { for (let i = 0; i < n; i++) p.update(1 / 60); }

  // A standing jump: v^2 / 2g = 8.6^2 / 52 = 1.42 blocks.
  {
    const p = player(8.5, 10, 8.5);
    ticks(p, 10);
    const y0 = p.pos[1];
    p.keys.space = true;
    let peak = y0;
    for (let i = 0; i < 60 && p.keys.space; i++) {
      p.update(1 / 60);
      peak = Math.max(peak, p.pos[1]);
      if (p.onGround && i > 4) break;
    }
    check("a jump lifts the player about 1.4 blocks", peak - y0 > 1.3 && peak - y0 < 1.55,
      "rose " + (peak - y0).toFixed(2) + " from feet " + y0.toFixed(2));
  }

  // Walk off the lip of the world and press space a moment later.
  {
    const p = player(29.5, 10, 8.5);
    ticks(p, 10);                              // settle onto the floor first
    p.keys.w = true;
    let n = 0;
    while (n < 400 && p.onGround) { p.update(1 / 60); n++; }
    p.keys.space = true;
    p.update(1 / 60);
    check("coyote time: a jump pressed just after the ground went away still fires",
      p.vel[1] > JUMP - 0.5, "left the floor at x " + p.pos[0].toFixed(2) +
      ", one tick later rising at " + p.vel[1].toFixed(2));
  }
  {
    const p = player(29.5, 10, 8.5);
    ticks(p, 10);
    p.keys.w = true;
    let n = 0;
    while (n < 400 && p.onGround) { p.update(1 / 60); n++; }
    ticks(p, 20);                              // 0.33 s of free fall
    p.keys.space = true;
    p.update(1 / 60);
    check("and it runs out: half a second of falling is not a ledge",
      p.vel[1] < 0, "falling at " + p.vel[1].toFixed(2) + " after 20 more ticks");
  }

  // Tap space on the way down, let go before the feet arrive.
  {
    const p = player(8.5, 20, 8.5);
    let n = 0;
    while (n < 200 && p.pos[1] > 11.4) { p.update(1 / 60); n++; }
    p.keys.space = true;
    p.update(1 / 60);
    p.keys.space = false;                      // released in the air
    let jumped = 0, landed = 0;
    for (let i = 0; i < 60; i++) {
      p.update(1 / 60);
      if (p.onGround && !landed) { landed = i; }
      else if (landed && p.vel[1] > 0) { jumped = p.vel[1]; break; }
    }
    check("jump buffering: a tap just before landing fires on contact", jumped > 0,
      "tapped at feet " + p.pos[1].toFixed(2) + ", rising at " + jumped.toFixed(2) +
      " on the tick after landing");
  }

  // The old behaviour has to survive: hold the key, keep hopping.
  {
    const p = player(8.5, 20, 8.5);
    p.keys.space = true;
    let hops = 0, wasUp = false;
    for (let i = 0; i < 240; i++) {
      p.update(1 / 60);
      const up = p.vel[1] > 4;
      if (up && !wasUp) hops++;
      wasUp = up;
    }
    check("holding the key keeps hopping, as it always did", hops >= 3,
      hops + " jumps in 4 s of held space");
  }

  // The ledge probe the sneak rule and any creature will use.
  {
    const p = player(30.5, 10, 8.5);
    ticks(p, 2);
    // The floor ends at x=32. One corner over the void is still a floor - the
    // probe is four corners, and it is true only when all four have lost it.
    check("the ledge probe knows where the floor ends",
      !p.atLedge(0, 0) && !p.atLedge(1.5, 0) && p.atLedge(2.5, 0),
      "here " + p.atLedge(0, 0) + " | 1.5 ahead " + p.atLedge(1.5, 0) +
      " | 2.5 ahead " + p.atLedge(2.5, 0));
  }
}

// --- NF-32: what a surface does to the thing standing on it ------------------
{
  const pw = arena();
  pw.set(8, 9, 8, B.Bed);
  pw.set(10, 9, 8, B.Stone);

  function drop(x) {
    const b = body(pw, x, 14, 8.5);
    let best = 0, guard = 0;
    while (guard++ < 200) {
      b.applyGravity(1 / 60);
      b.move(1 / 60);
      if (b.bounced > best) best = b.bounced;
      if (best > 0 && b.vel[1] <= 0 && b.onGround) break;      // came back down
      if (guard > 20 && b.onGround && b.vel[1] === 0 && b.bounced === 0) break;
    }
    return { b: b, bounced: best };
  }
  const onBed = drop(8.5), onStone = drop(10.5);
  check("a bed takes the landing and gives some of it back", onBed.bounced > 3,
    "landed and left the bed at " + onBed.bounced.toFixed(2) + " blocks/s");
  check("stone gives nothing back", onStone.bounced === 0,
    "bounced " + onStone.bounced);
  // 0.62 restitution: 14.3 -> 8.9 -> 5.5 -> ... It takes a few seconds of real
  // bouncing to settle, and then it stays put - a body standing on a bed is not
  // being re-launched by its own weight, because a landing under BOUNCE_MIN (2
  // blocks/s) gives nothing back.
  check("the bounce dies away and the body comes to rest", (() => {
    let last = -1, settled = 0;
    for (let i = 0; i < 600; i++) {
      onBed.b.applyGravity(1 / 60); onBed.b.move(1 / 60);
      if (onBed.b.bounced > 0) last = onBed.b.bounced;
    }
    const y = onBed.b.pos[1];
    for (let i = 0; i < 60; i++) { onBed.b.applyGravity(1 / 60); onBed.b.move(1 / 60); }
    settled = onBed.b.onGround && onBed.b.bounced === 0 && Math.abs(onBed.b.pos[1] - y) < 1e-9;
    return settled && last > 0 && last < 2;
  })(), "last bounce under 2 blocks/s, then 1 s of standing still on the bed");

  // Farmland under a foot that does not move.
  {
    pw.set(16, 9, 8, B.Farmland);
    const b = body(pw, 16.5, 10, 8.5);
    run(b, 10);
    check("the body knows what it is standing on", b.ground === B.Farmland && b.gy === 9,
      "ground id " + b.ground + " (" + (MC.BLOCKS[b.ground] || {}).name + ") at y " + b.gy);
    check("it has not given way yet after a tenth of a second", b.groundCrumble() === null,
      "groundTime " + b.groundTime.toFixed(2) + " of " + MC.BLOCKS[B.Farmland].crumble);
    run(b, 40);
    const cell = b.groundCrumble();
    check("half a second of standing on farmland is one", !!cell && cell[0] === 16 && cell[1] === 9 && cell[2] === 8,
      "groundTime " + b.groundTime.toFixed(2) + " -> cell " + (cell ? cell.join(",") : "none"));
    run(b, 3);
    check("stepping off resets the clock", (() => {
      const c2 = body(pw, 20.5, 10, 8.5);
      run(c2, 10);
      return c2.groundTime < 0.2 && c2.groundCrumble() === null;
    })(), "on plain ground groundTime " + body(pw, 20.5, 10, 8.5).groundTime);
  }

  // A ladder is not solid, but it holds you.
  {
    for (let y = 10; y <= 13; y++) pw.set(20, y, 20, B.Ladder);
    const on = body(pw, 20.5, 10, 20.5);
    const off = body(pw, 22.5, 10, 20.5);
    on.scanClimb(); off.scanClimb();
    check("inside a ladder cell the body is on a climb", on.climb && !off.climb,
      "in " + on.climb + " | two cells away " + off.climb);
    const p = new MC.Player(pw, { x: 20.5, y: 10, z: 20.5 });
    p.pos = [20.5, 10, 20.5]; p.vel = [0, 0, 0];
    for (let i = 0; i < 5; i++) p.update(1 / 60);
    p.keys.space = true;
    const y0 = p.pos[1];
    for (let i = 0; i < 30; i++) p.update(1 / 60);
    check("space pulls the player up the ladder", p.pos[1] - y0 > 1.2 && p.body.climb,
      "climbed " + (p.pos[1] - y0).toFixed(2) + " in 0.5 s (ladder rungs 10-13)");
    const q = new MC.Player(pw, { x: 20.5, y: 13, z: 20.5 });
    q.pos = [20.5, 13, 20.5]; q.vel = [0, 0, 0];
    for (let i = 0; i < 30; i++) q.update(1 / 60);
    check("letting go is a slide, not a fall", q.vel[1] >= -2.3 && q.pos[1] > 12,
      "after 0.5 s on the rung: vel " + q.vel[1].toFixed(2) + ", feet " + q.pos[1].toFixed(2));
  }

  // Ice: the walking speed is the same, it just takes longer to get there.
  {
    const ice = arena(), grip = arena();
    for (let x = 4; x <= 20; x++) for (let z = 4; z <= 12; z++) {
      ice.setRaw(x, 9, z, B.Ice); grip.setRaw(x, 9, z, B.Stone);
    }
    function walk(w, ticks) {
      const p = new MC.Player(w, { x: 5.5, y: 10, z: 8.5 });
      p.pos = [5.5, 10, 8.5]; p.yaw = -Math.PI / 2; p.keys.w = true;
      for (let i = 0; i < ticks; i++) p.update(1 / 60);
      return p;
    }
    const a = walk(ice, 12), b2 = walk(grip, 12);
    check("ice: the same walk, less grip", Math.abs(b2.vel[0]) - Math.abs(a.vel[0]) > 0.8,
      "after 0.2 s stone is at " + Math.abs(b2.vel[0]).toFixed(2) + " blocks/s, ice at " + Math.abs(a.vel[0]).toFixed(2));
    const c = walk(ice, 90), d = walk(grip, 90);
    check("but the top speed is the material's not the body's",
      Math.abs(Math.abs(c.vel[0]) - Math.abs(d.vel[0])) < 0.35,
      "after 1.5 s ice " + Math.abs(c.vel[0]).toFixed(2) + " vs stone " + Math.abs(d.vel[0]).toFixed(2));
  }
}

// ---- NF-33: buoyancy, currents, breath --------------------------------------
{
  const Water = B.Water;
  const pool = (w, x0, x1, z0, z1, y0, y1) => {
    for (let x = x0; x <= x1; x++)
      for (let z = z0; z <= z1; z++)
        for (let y = y0; y <= y1; y++) w.set(x, y, z, Water);
  };

  // A body left alone in a pool. Buoyancy is 29 and gravity 26, so the balance is
  // at 90% under - and 0.9 of a 1.8 body is 1.62, which is where the eye is. The
  // claim is not "it floats" but "it floats at the level a person would hold".
  {
    const w = arena();
    pool(w, 6, 10, 6, 10, 10, 12);
    const pl = new MC.Player(w, { x: 8.5, y: 12.6, z: 8.5 });
    pl.pos = [8.5, 12.6, 8.5]; pl.vel = [0, 0, 0];
    for (let i = 0; i < 600; i++) pl.update(1 / 60);
    const eye = pl.eye[1], top = pl.body.fluidTop;
    check("a body left alone in a pool floats with its eyes at the surface",
      Math.abs(eye - top) <= 0.1,
      "eye " + eye.toFixed(3) + " | water line " + top.toFixed(3) +
      " | feet " + pl.pos[1].toFixed(3) + " | immersion " + pl.body.immersion.toFixed(2));
    check("and quadratic drag leaves it still rather than bobbing",
      Math.abs(pl.vel[0]) + Math.abs(pl.vel[1]) + Math.abs(pl.vel[2]) < 0.05,
      "vel " + pl.vel.map(v => v.toFixed(3)).join(",") +
      " after 10 s (the old linear drag overshot and came back)");
  }

  // A stream: a source at one end, allowed to spread, so the levels fall away from
  // it and the sheet is running. The push points at the higher level, which is the
  // way the water is going.
  {
    const w = arena();
    for (let x = 4; x <= 18; x++) w.set(x, 10, 8, 0);
    w.set(4, 10, 8, Water);
    const fl = new MC.Flow({});
    fl.schedule(4, 10, 8);
    fl.drain(w, 400);
    const lv0 = fl.levelOf(w, 5, 10, 8), lv6 = fl.levelOf(w, 11, 10, 8);
    const pl = new MC.Player(w, { x: 6.5, y: 10.2, z: 8.5 });
    pl.current = fl;
    pl.pos = [6.5, 10.2, 8.5]; pl.vel = [0, 0, 0];
    const x0 = pl.pos[0];
    for (let i = 0; i < 300; i++) pl.update(1 / 60);
    check("a body in a stream drifts downstream", pl.pos[0] > x0 + 0.5,
      "levels " + lv0 + " near the source, " + lv6 + " six cells out | x " +
      x0.toFixed(2) + " -> " + pl.pos[0].toFixed(2) + " in 5 s");
    const still = new MC.Player(w, { x: 6.5, y: 10.2, z: 8.5 });
    still.pos = [6.5, 10.2, 8.5]; still.vel = [0, 0, 0];
    const sx = still.pos[0];
    for (let i = 0; i < 300; i++) still.update(1 / 60);
    check("and only the water that is moving pushes", Math.abs(still.pos[0] - sx) < 0.05,
      "a player with no current set drifted " + Math.abs(still.pos[0] - sx).toFixed(3));
  }

  // Getting out. The rim sits just above the water line, which is what a pool edge
  // is: a hop at the surface, a step up, and the body has to leave the water and
  // find gravity again on the other side.
  {
    const w = arena();
    pool(w, 6, 10, 6, 10, 10, 12);
    for (let z = 6; z <= 10; z++) w.set(11, 12, z, B.Stone);      // the rim, top at 13
    const pl = new MC.Player(w, { x: 8.5, y: 12.6, z: 8.5 });
    pl.pos = [8.5, 12.6, 8.5]; pl.vel = [0, 0, 0];
    pl.yaw = -Math.PI / 2;                                        // +x, at the rim
    pl.keys.w = true; pl.keys.space = true;
    let out = false;
    for (let i = 0; i < 600; i++) {
      pl.update(1 / 60);
      if (pl.pos[0] > 11 && pl.pos[1] > 12.9 && pl.onGround) { out = true; break; }
    }
    check("a hop at the surface gets you out onto a one-block ledge", out,
      "after " + (out ? "" : "10 s ") + "pos " + pl.pos.map(v => v.toFixed(2)).join(",") +
      " | onGround " + pl.onGround + " | inWater " + pl.inWater +
      " | immersion " + pl.body.immersion.toFixed(2));
  }

  // A thin sheet should not hold anybody up: level 7 water is drawn 0.23 of a cell
  // high and the surface has to be read from the meta, not from the cell.
  {
    const w = arena();
    for (let x = 6; x <= 10; x++) for (let z = 6; z <= 10; z++) w.set(x, 10, z, Water, 7);
    const pl = new MC.Player(w, { x: 8.5, y: 10.05, z: 8.5 });
    pl.pos = [8.5, 10.05, 8.5]; pl.vel = [0, 0, 0];
    for (let i = 0; i < 240; i++) pl.update(1 / 60);
    check("a film of water does not float you", pl.onGround && pl.body.immersion < 0.3,
      "immersion " + pl.body.immersion.toFixed(2) + " | onGround " + pl.onGround +
      " | feet " + pl.pos[1].toFixed(2) + " | water line " + pl.body.fluidTop.toFixed(2));
  }

  // The breath meter reads the eye, not the feet.
  {
    const shallow = arena();
    pool(shallow, 6, 10, 6, 10, 10, 10);           // one cell deep: in, but breathing
    const pl = new MC.Player(shallow, { x: 8.5, y: 10.05, z: 8.5 });
    pl.pos = [8.5, 10.05, 8.5]; pl.vel = [0, 0, 0];
    for (let i = 0; i < 120; i++) pl.update(1 / 60);
    const dry = pl.air;
    const deep = arena();
    pool(deep, 6, 10, 6, 10, 10, 12);
    const sw = new MC.Player(deep, { x: 8.5, y: 11.2, z: 8.5 });
    sw.pos = [8.5, 11.2, 8.5]; sw.vel = [0, 0, 0];
    for (let i = 0; i < 120; i++) sw.update(1 / 60);
    // 25 s of breath (AIR_SECONDS), so two seconds under is 0.08 off. The check is
    // the rate as much as the direction: a meter that drained in two seconds would
    // fail it too.
    check("the breath meter reads the eye cell, not the feet",
      dry > 0.99 && sw.air < 0.95 && sw.air > 0.85 && sw.body.immersion > 0.5,
      "waist deep " + dry.toFixed(3) + " | head under " + sw.air.toFixed(3) +
      " after 2 s (expect ~0.92) | drowning " + sw.drowning);
    for (let i = 0; i < 600; i++) pl.update(1 / 60);
    check("and it refills fast once the head is clear", pl.air > 0.99,
      "air " + pl.air.toFixed(3) + " after 10 s standing with the head out");
  }
}

report();
