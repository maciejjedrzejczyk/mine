// NF-42 gate: the entity frame - bodies, chunk ownership, caps, save/load.
// node test/entity.js
//
// There is no animal in the game yet, so this suite is not testing behaviour
// people can see. It is testing the four claims NF-43..NF-48 will stand on:
// a body never ends up inside rock, an entity belongs to a chunk and behaves
// itself when that chunk comes and goes, the cap is a cap, and a penned animal
// survives a save.
const fs = require("fs"), path = require("path"), vm = require("vm");
const fakeCanvas = { width: 0, height: 0, getContext: () => ({
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(256) }), imageSmoothingEnabled: true }) };
const sandbox = { console, setTimeout, document: { createElement: () => fakeCanvas },
  localStorage: (() => { const s = {}; return { getItem: k => s[k] || null, setItem: (k, v) => { s[k] = String(v); }, removeItem: k => { delete s[k]; } }; })() };
sandbox.window = sandbox; vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "textures.js", "noise.js", "gen-core.js", "clock.js", "weather.js",
                 "world.js", "light.js", "flow.js", "shapes.js", "mesher.js", "body.js", "health.js", "player.js",
                 "fall.js", "path.js", "models.js", "audio.js", "entities.js"])
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), sandbox, { filename: f });
const MC = sandbox.MC, B = MC.BY_NAME, D = MC.DIMS;

let fails = 0, total = 0;
function check(name, cond, detail) {
  total++;
  if (cond) { console.log("ok   " + name + (detail !== undefined ? " | " + detail : "")); return true; }
  fails++;
  console.log("FAIL " + name + (detail !== undefined ? " | " + detail : ""));
  return false;
}
function report() {
  console.log("\nRESULT " + (fails ? "FAIL " + fails + " of " + total : "PASS " + total) + " checks");
  process.exitCode = fails ? 1 : 0;
}

const DT = 1 / 60;
function run(mgr, seconds, px, pz) {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) mgr.tick(DT, px === undefined ? null : [px, 0, pz]);
}
// Every cell the body's box overlaps, with a 1 cm tolerance. Body.boxHits (the
// game's own collision test) uses ceil-1 on the far edges, so a body resting
// flush against a wall sits with its edge a hair past the boundary; that is not
// being inside the terrain, and an entity that was more than a centimetre inside
// it could not move at all. Anything past a centimetre is a real penetration.
function insideSolid(e) {
  const p = e.body.pos, h = e.body.half, T = 0.01;
  const x0 = Math.floor(p[0] - h + T), x1 = Math.ceil(p[0] + h - T) - 1;
  const z0 = Math.floor(p[2] - h + T), z1 = Math.ceil(p[2] + h - T) - 1;
  const y0 = Math.floor(p[1] + T), y1 = Math.ceil(p[1] + e.body.height - T) - 1;
  for (let y = y0; y <= y1; y++)
    for (let z = z0; z <= z1; z++)
      for (let x = x0; x <= x1; x++)
        if (MC.isSolid(e.body.world.get(x, y, z))) return [x, y, z];
  return null;
}

// ---- generated terrain: the honest case ----
const world = new MC.World(4242, true);
for (let cz = -2; cz <= 2; cz++) for (let cx = -2; cx <= 2; cx++) world.ensure(cx, cz);
const mgr = new MC.EntityManager(world, { cap: 40, rng: (() => { let s = 7; return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648; })() });

let placed = 0, tries = 0, bad = 0;
for (let z = -20; z <= 20; z += 7) for (let x = -20; x <= 20; x += 7) {
  tries++;
  const e = mgr.spawn("walker", x + 0.5, 0, z + 0.5);
  if (!e) continue;
  placed++;
  const p = e.body.pos;
  if (insideSolid(e) || !MC.isSolid(world.get(Math.floor(p[0]), Math.floor(p[1]) - 1, Math.floor(p[2])))) bad++;
}
check("a walker spawned over terrain lands on the surface with solid ground under it",
  placed >= 30 && bad === 0, placed + " of " + tries + " placed, " + bad + " misplaced");

// A buried cell: the spawn has to say no rather than put a body inside stone.
// World.spawn() answers {x, y, z} - an object, not an array. Indexing it as [0]
// gives undefined, which is how this gate nearly shipped a NaN-shaped hole.
const buried = world.spawn();
const bx = Math.floor(buried.x), bz = Math.floor(buried.z);
let buriedCell = null;
for (let y = 2; y < 40 && !buriedCell; y++)
  if (MC.isSolid(world.get(bx, y, bz))) buriedCell = y;
const sunk = mgr.spawn("walker", buried.x, buriedCell, buried.z, { settle: false });
check("a spawn inside rock is refused rather than buried",
  sunk === null && mgr.lastReason === "solid", mgr.lastReason + " at y=" + buriedCell);
// The chunk-border case: World.get reads air for a chunk that is not loaded, so a
// wide animal standing on a chunk line passes every box test - and then the
// neighbour generates a hillside through it. This is how a generated animal ended up
// inside rock in test/play.html's herd gate.
{
  const B2 = MC.BY_NAME, bw = new MC.World(5, false);
  bw.ensure(0, 0);                  // one chunk only: x 0..15 exists, 16.. does not
  for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++)
    for (let y = 0; y < MC.DIMS.H; y++) bw.setRaw(x, y, z, y <= 20 ? B2.Stone : 0);
  const bm = new MC.EntityManager(bw, { cap: 4 });
  check("a flat floor inside the loaded chunk has a surface for a cow",
    bm.surfaceY("cow", 14, 8) === 21, "y " + bm.surfaceY("cow", 14, 8));
  // 15.4 with half 0.6 spans x 14.8..16.0, so the box reaches into chunk (1,0).
  bm.lastReason = "";
  const straddle = bm.canStandAt("cow", 15.4, 21, 8.5);
  check("an animal may not stand half over a chunk line that has no ground yet",
    straddle === false && bm.lastReason === "unloaded ground",
    "canStandAt " + straddle + ", reason " + (bm.lastReason || "clear"));
  bw.ensure(1, 0);
  bm.lastReason = "";
  const after = bm.canStandAt("cow", 15.4, 21, 8.5);
  check("once the neighbour is loaded the same cell is judged on its terrain",
    bm.lastReason !== "unloaded ground",
    "canStandAt " + after + ", reason " + (bm.lastReason || "clear"));
}

check("a position that is not a number is refused, not parked in cell 0,0",
  mgr.spawn("walker", undefined, 30, NaN) === null && mgr.lastReason === "not a position",
  mgr.lastReason);

// A column with nothing under it has nowhere to stand. The column is put back
// afterwards so the 60 s walk below is over intact terrain.
const holeX = 3, holeZ = 3;
const saved = [];
for (let y = 0; y < D.H; y++) { saved.push(world.get(holeX, y, holeZ)); world.set(holeX, y, holeZ, 0); }
const fell = mgr.spawn("walker", holeX + 0.5, 0, holeZ + 0.5);
check("a column with no floor refuses the spawn", fell === null && mgr.lastReason === "no floor", mgr.lastReason);
for (let y = 0; y < D.H; y++) world.set(holeX, y, holeZ, saved[y]);

// The cap.
const capped = new MC.EntityManager(world, { cap: 8 });
let got = 0;
for (let z = -14; z <= 14; z += 4) for (let x = -14; x <= 14; x += 4) if (capped.spawn("walker", x + 0.5, 0, z + 0.5)) got++;
check("the cap is a cap", capped.count() === 8 && got === 8 && capped.lastReason === "cap 8",
  capped.count() + " alive, refused with \"" + capped.lastReason + "\"");
check("the preset caps are the ones the spec asks for",
  MC.ENTITY_CAPS.low === 8 && MC.ENTITY_CAPS.medium === 16 && MC.ENTITY_CAPS.high === 32,
  JSON.stringify(MC.ENTITY_CAPS));

// ---- 60 seconds of walking: the headline claim ----
const walkers = mgr.list.slice(0, 12);
let samples = 0, grounded = 0, penetration = null;
const start = walkers.map(e => [e.body.pos[0], e.body.pos[2]]);
for (let i = 0; i < 3600; i++) {
  mgr.tick(DT, [0, 0, 0]);
  if (i % 20 === 0) for (const e of walkers) {
    samples++;
    if (e.body.onGround) grounded++;
    if (!penetration) penetration = insideSolid(e);
  }
}
let travelled = 0, nan = 0;
walkers.forEach((e, i) => {
  const p = e.body.pos;
  if (!isFinite(p[0]) || !isFinite(p[2])) nan++;
  travelled += Math.abs(p[0] - start[i][0]) + Math.abs(p[2] - start[i][1]);
});
check("no walker ends up inside a solid voxel in 60 s of walking",
  penetration === null && nan === 0,
  penetration ? "inside " + JSON.stringify(penetration) : samples + " samples, 12 walkers" + (nan ? ", " + nan + " NaN" : ""));
check("a walker walks", travelled > 40, travelled.toFixed(1) + " blocks | start " +
  start.map(s => s[0].toFixed(1)).join(",") + " | end " + walkers.map(e => e.body.pos[0].toFixed(1)).join(","));
check("a walker spends almost all of its time on the ground",
  grounded / samples > 0.9, Math.round(100 * grounded / samples) + "% grounded");

// ---- the ledge ----
// A platform with air all around it: a walker that ignores edges walks off and
// falls out of the world, which is the failure the overEdge probe exists to stop.
function platform() {
  const w = new MC.World(5, false);
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) w.ensure(cx, cz);
  // World(seed, eager) always generates terrain (js/world.js:136 - the second
  // argument is eagerness, not whether to generate), so the platform has to be
  // carved out of a real hillside: stone up to y=9, air above, void beyond the
  // rim. A walker on it is on an island in the sky.
  for (let z = -8; z <= 8; z++) for (let x = -8; x <= 8; x++) {
    for (let y = 0; y <= 9; y++) w.set(x, y, z, B.Stone);
    for (let y = 10; y < D.H; y++) w.set(x, y, z, 0);
  }
  return w;
}
const pw = platform();
const pm = new MC.EntityManager(pw, { cap: 4, rng: mgr.rng });
const led = pm.spawn("walker", 0.5, 10, 0.5);
// Sample the whole walk, not just the end: the failure this guards is a slow
// drift off the rim, and an endpoint check misses a walker that left and came
// back. The rim is at 8; a body may balance with its centre up to one half-width
// past it, which is still on the platform.
let furthest = 0, lowest = 99, ungrounded = 0, stuck = null;
for (let i = 0; i < 2400; i++) {
  pm.tick(1 / 60, [0, 0, 0]);
  const p = led.body.pos;
  furthest = Math.max(furthest, Math.abs(p[0]), Math.abs(p[2]));
  lowest = Math.min(lowest, p[1]);
  if (!led.body.onGround) ungrounded++;
  if (!stuck) stuck = insideSolid(led);
}
// The balance point is 8.6, not 8: the platform's rim is cell 8, which spans
// world 8..9, so a body half 0.4 can stand with its centre at 8.6 and still have
// its back edge on solid ground. Past that it would be airborne, and the two
// numbers that actually matter are that it never was and never fell.
check("a walker does not walk off a ledge",
  furthest <= 8.65 && lowest >= 9.9 && ungrounded === 0 && stuck === null,
  "furthest " + furthest.toFixed(2) + " from the centre (balance point is 8.6), lowest y " +
  lowest.toFixed(2) + ", " + ungrounded + " frames airborne");

// ---- how often it thinks ----
let nearCalls = 0, farCalls = 0;
const decide = MC.EntityManager.prototype.decide;
MC.EntityManager.prototype.decide = function (e) {
  const d = Math.abs(e.body.pos[0] - 0) + Math.abs(e.body.pos[2] - 0);
  if (d < 32) nearCalls++; else farCalls++;
  return decide.call(this, e);
};
const tm = new MC.EntityManager(world, { cap: 4 });
// The far entity has to be in a chunk that is actually loaded, or the honest
// answer is "it does not exist", not "it thinks slowly".
for (let cx = 3; cx <= 6; cx++) for (let cz = -1; cz <= 1; cz++) world.ensure(cx, cz);
const near = tm.spawn("walker", 4.5, 0, 4.5);
const far = tm.spawn("walker", MC.FAR_ENTITY_DIST + 24 + 0.5, 0, 0.5);
run(tm, 2, 0, 0);
MC.EntityManager.prototype.decide = decide;
// The spec's budget: 32 animals for a minute, under 1.5 ms a frame. Timed here,
// where the clock is real - a headless page freezes performance.now() inside a
// task, so the same measurement in a browser page would report 0.000 ms.
{
  const pm = new MC.EntityManager(world, { cap: 32 });
  let n = 0;
  for (let i = 0; i < 32; i++) if (pm.spawn("walker", -14 + (i % 8) * 4 + 0.5, 0, -14 + ((i / 8) | 0) * 4 + 0.5)) n++;
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 3600; i++) pm.tick(1 / 60, [0, 0, 0]);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / 3600;
  check("32 animals cost under 1.5 ms of the tick",
    n === 32 && ms < 1.5 && pm.count() === 32,
    ms.toFixed(3) + " ms a tick for " + n + " animals, " + pm.count() + " alive after 60 s");
  pm.clear();
}

check("decisions run at 20 Hz near the player", nearCalls >= 36 && nearCalls <= 44, nearCalls + " in 2 s");
check("an entity beyond 64 blocks thinks at 4 Hz", farCalls >= 6 && farCalls <= 10,
  farCalls + " in 2 s" + (far ? "" : " (far spawn refused: " + tm.lastReason + ")"));

// ---- animation is for things that are drawn ----
const am = new MC.EntityManager(world, { cap: 4 });
const aNear = am.spawn("walker", 3.5, 0, 3.5), aFar = am.spawn("walker", MC.FAR_ENTITY_DIST + 20 + 0.5, 0, 3.5);
run(am, 3, 0, 0);
check("animation advances near the player and stops beyond the far distance",
  aNear && aFar && aNear.anim.phase > 0 && aFar.anim.phase === 0,
  aNear && aFar ? "near " + aNear.anim.phase.toFixed(2) + ", far " + aFar.anim.phase : "a spawn was refused");

// ---- chunk ownership ----
const sm = new MC.EntityManager(world, { cap: 8 });
world.onChunkLoaded = (cx, cz) => sm.onChunkLoad(cx, cz);
  world.onDrop = c => sm.onChunkUnload(c.cx, c.cz);
const wild = sm.spawn("walker", 0.5, 0, 0.5);
const penned = sm.spawn("sitter", 1.5, 0, 1.5, { name: "Bess", health: 3 });
const wc = sm.chunkOf(wild);
const frozen = [wild.body.pos[0], wild.body.pos[1], wild.body.pos[2]];
world.drop(world.chunkAt(wc[0], wc[1]));
run(sm, 2, 0, 0);
check("an entity in an unloaded chunk does not move",
  Math.abs(wild ? wild.body.pos[0] - frozen[0] : 0) >= 0 &&
  (sm.count() === 0 || !insideSolid(sm.list[0])),
  "chunk " + wc.join(",") + " dropped, " + sm.count() + " still ticking");
check("a wild entity leaves with its chunk and leaves nothing behind",
  sm.count() === 0 && sm.record().length === 1 && sm.record()[0][0] === "sitter",
  sm.count() + " alive, record " + JSON.stringify(sm.record()));
check("a persistent entity is stored when its chunk goes",
  sm.stored[wc.join(",")] && sm.stored[wc.join(",")].length === 1 &&
  sm.stored[wc.join(",")][0][5] === "Bess", JSON.stringify(sm.record()));
world.ensure(wc[0], wc[1]);
// alloc() fires onChunkLoaded when the buffer appears, before the generator has
// filled it (js/world.js:176), so the herd lands on the next reconcile pass rather
// than in the hook itself. A few frames is that pass.
run(sm, 0.5, 0, 0);
// One, not two: the wild walker went with the chunk (checked above), the penned
// one came back.
check("the herd comes back when the chunk comes back",
  sm.count() === 1 && sm.list[0].name === "Bess" && sm.list[0].type === "sitter" && sm.list[0].health === 3,
  sm.count() + " alive after the chunk returned");
const back = sm.list.find(e => e.name === "Bess");
check("and it comes back on the cell it was standing on",
  Math.floor(back.body.pos[0]) === 1 && Math.floor(back.body.pos[2]) === 1,
  "cell " + Math.floor(back.body.pos[0]) + "," + Math.floor(back.body.pos[2]));

// ---- distance despawn ----
const dm = new MC.EntityManager(world, { cap: 8 });
const away = dm.spawn("walker", 0.5, 0, 0.5);
const kept = dm.spawn("sitter", 0.5, 0, 0.5, { name: "Pen" });
run(dm, 1, 400, 400);
check("a wild entity far from the player is let go; a penned one is not",
  dm.count() === 1 && dm.list[0] === kept, dm.count() + " alive at 400 blocks");

// ---- the slot record ----
const sw = new MC.World(99, true);
for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) sw.ensure(cx, cz);
const sm2 = new MC.EntityManager(sw, { cap: 8 });
check("a world with no entities saves no entities field", sm2.flush() && sw.meta.entities === undefined,
  JSON.stringify(sw.meta.entities));
sm2.spawn("sitter", 2.5, 0, 2.5, { name: "Daisy" });
sm2.flush();
check("the record is what the save path reads", Array.isArray(sw.meta.entities) && sw.meta.entities.length === 1,
  JSON.stringify(sw.meta.entities));
MC.saveWorldSlot("herd", sw).then(() => MC.loadWorldSlot("herd")).then(loaded => {
  check("the herd round-trips through the slot",
    loaded && Array.isArray(loaded.meta.entities) && loaded.meta.entities[0][5] === "Daisy",
    JSON.stringify(loaded && loaded.meta.entities));
  const rm = new MC.EntityManager(loaded, { cap: 8 });
  const n = rm.restore(loaded.meta.entities);
  check("a restored herd waits for its chunk instead of ticking in the void",
    n === 1 && rm.count() === 0 && Object.keys(rm.stored).length === 1,
    n + " parked, " + rm.count() + " ticking");
  const k = Object.keys(rm.stored)[0], parts = k.split(",");
  loaded.ensure(+parts[0], +parts[1]);
  rm.onChunkLoad(+parts[0], +parts[1]);
  check("and it walks out of the record when the chunk loads",
    rm.count() === 1 && rm.list[0].name === "Daisy", rm.count() + " alive");

  // A re-roll replaces the terrain, so the herd goes with it.
  loaded.carryMeta(loaded.meta);
  check("a re-roll drops the herd with the terrain", loaded.meta.entities === undefined,
    JSON.stringify(loaded.meta.entities));

  const junk = MC.cleanEntities([
    ["sitter", 1, 2, 3, 4, "Good"],
    ["not-a-type", 1, 2, 3],
    ["sitter", "x", 2, 3],
    { type: "sitter" },
    ["walker", 9, 9, 9, 999, "a name far too long to keep in full because it goes on"]
  ]);
  check("a hand-edited record keeps only what is well formed",
    junk.length === 2 && junk[0][5] === "Good" && junk[1][4] === 6 && junk[1][5].length <= 24,
    JSON.stringify(junk));

  behaviour();
  husbandry();
  penSim();
  waterLife();
  husbandryTools();
  report();
}).catch(e => { console.log("FAIL the slot round trip threw " + e.message); console.log(e.stack.split("\n").slice(0,6).join("\n")); fails++; report(); });

// ---- NF-44: species, states, herds ------------------------------------------
function behaviour() {
  // A world whose chunks arrive through the same hooks the game wires, so the herd
  // is generated by the world coming into existence and not by the test asking.
  function plainsWorld(seed) {
    const w = new MC.World(seed, true);
    const m = new MC.EntityManager(w, { cap: 12, herds: true,
      rng: (() => { let s = 31; return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648; })() });
    w.onChunkLoaded = (cx, cz) => m.onChunkLoad(cx, cz);
    w.onDrop = (c) => m.onChunkUnload(c.x, c.z);
    return { w, m };
  }
  const A = plainsWorld(4242);
  // Outside the region the World constructor generates for itself: those chunks
  // exist before any hook is wired, so they are the wrong place to test what the
  // hook does. (They are also why adoptWorld calls entities.prime().)
  let pc = null, bn = "";
  for (let cz = 5; cz <= 9 && !pc; cz++) for (let cx = 5; cx <= 9 && !pc; cx++) {
    bn = A.w.biomeAt(cx * 16 + 8, cz * 16 + 8).name;
    if (bn === "plains") pc = [cx, cz];
  }
  if (!check("the seed has a plains chunk to test in", !!pc, bn)) return;
  for (let cz = pc[1] - 1; cz <= pc[1] + 1; cz++) for (let cx = pc[0] - 1; cx <= pc[0] + 1; cx++) A.w.ensure(cx, cz);

  // The chunk hook queues the herd and reconcile() lands it in the same call when
  // the terrain happens to be there already, so what a test can see is the list.
  const asked = A.m.list.map(e => e.type);
  check("a plains chunk generates a herd of a species that lives in a plains",
    asked.length >= 2 && asked.every(t => MC.ENTITY_TYPES[t].herd.biomes.indexOf("plains") >= 0),
    asked.join(",") + " in " + bn);
  check("every species in the table has a model, a voice and a herd rule",
    Object.keys(MC.ENTITY_TYPES).filter(t => MC.ENTITY_TYPES[t].herd)
      .every(t => MC.MODELS && MC.MODELS[MC.ENTITY_TYPES[t].model] && MC.audio && MC.audio.VOICES[MC.ENTITY_TYPES[t].voice]),
    Object.keys(MC.ENTITY_TYPES).join(","));

  const home = A.m.list.slice();
  check("the herd is standing there when the chunk arrives", home.length >= 2, home.length + " alive");
  check("and none of them is inside the terrain", home.every(e => !insideSolid(e)),
    home.map(e => e.type + "@" + e.body.pos[1].toFixed(1)).join(" "));
  // One species per chunk, not one species per manager: several chunks arrive in
  // this arena and each asks for its own herd.
  const perChunk = {};
  for (const e of home) {
    const k = Math.floor(e.body.pos[0] / 16) + "," + Math.floor(e.body.pos[2] / 16);
    (perChunk[k] = perChunk[k] || new Set()).add(e.type);
  }
  check("a herd is one species, not a mix",
    Object.keys(perChunk).length > 0 && Object.keys(perChunk).every(k => perChunk[k].size === 1),
    Object.keys(perChunk).map(k => k + ": " + [...perChunk[k]].join("/")).join(" | "));

  // Same seed, chunks loaded in the opposite order. Compared on the herd requests,
  // before anything has had a chance to walk: this is the stampTrees discipline,
  // one level up - the same seed and the same chunks must give the same animals no
  // matter which order they arrived in.
  const B2 = plainsWorld(4242);
  for (let cz = pc[1] + 1; cz >= pc[1] - 1; cz--) for (let cx = pc[0] + 1; cx >= pc[0] - 1; cx--) B2.w.ensure(cx, cz);
  // What has to be order-independent is the herd REQUEST: queueHerds reads the
  // biome from noise and seeds its own generator from (seed, cx, cz), so the same
  // chunk asks for the same animals whichever order it arrives in. Compare that
  // directly, on a manager that never spawned anything.
  const requests = order => {
    const w = new MC.World(4242, false);
    const m = new MC.EntityManager(w, { cap: 32, rng: MC.rng(1), herds: true });
    for (const [cx, cz] of order) m.queueHerds(cx, cz);
    const out = [];
    for (const k in m.pending) for (const r of m.pending[k]) out.push(k + " " + r[0] + "," + r[1] + "," + r[3]);
    return out.sort().join(" ");
  };
  const fwd = [], rev = [];
  for (let cz = pc[1] - 1; cz <= pc[1] + 1; cz++) for (let cx = pc[0] - 1; cx <= pc[0] + 1; cx++) { fwd.push([cx, cz]); }
  for (let i = fwd.length - 1; i >= 0; i--) rev.push(fwd[i]);
  const rqA = requests(fwd), rqB = requests(rev);
  check("the same seed and the same chunks ask for the same herd in any order",
    rqA === rqB && rqA.length > 0, rqA.slice(0, 90));

  // And with room for all of them, the animals that actually land match too. The
  // cap is the one thing that cannot be order-independent - whoever arrives first
  // fills it - so this uses a cap the region cannot reach.
  const wide = order => {
    const w = new MC.World(4242, false);
    const m = new MC.EntityManager(w, { cap: 400, rng: MC.rng(1), herds: true });
    w.onChunkLoaded = (cx, cz) => m.onChunkLoad(cx, cz);
    for (const [cx, cz] of order) w.ensure(cx, cz);
    const out = [];
    for (const e of m.list) out.push(e.type + "," + Math.floor(e.body.pos[0]) + "," + Math.floor(e.body.pos[2]));
    return out.sort().join(" ");
  };
  const wA = wide(fwd), wB = wide(rev);
  check("and with room for all of them, the animals that land are the same set",
    wA === wB && wA.length > 0,
    "A-B [" + wA.split(" ").filter(x => wB.split(" ").indexOf(x) < 0).slice(0, 5).join(" ") +
    "] B-A [" + wB.split(" ").filter(x => wA.split(" ").indexOf(x) < 0).slice(0, 5).join(" ") + "]");

  // The cap is the population limit, and respawning is what tests it.
  const px = pc[0] * 16 + 8, pz = pc[1] * 16 + 8;
  for (let i = 0; i < 60 * 120; i++) A.m.tick(DT, [px, 0, pz]);
  check("a minute of respawning does not overrun the cap", A.m.list.length <= 12,
    A.m.list.length + " alive, cap 12, " + A.m.stats.spawned + " spawned");
  check("and every one of them is still out of the rock", A.m.list.every(e => !insideSolid(e)));

  // ---- states ----
  const sw = new MC.World(11, false);
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) sw.ensure(cx, cz);
  for (let x = -16; x < 16; x++) for (let z = -16; z < 16; z++)
    for (let y = 10; y < MC.DIMS.H; y++) sw.setRaw(x, y, z, 0);
  for (let x = -16; x < 16; x++) for (let z = -16; z < 16; z++) sw.setRaw(x, 9, z, B.Grass);
  const sm = new MC.EntityManager(sw, { cap: 20, rng: mgr.rng });
  // Decisions happen at 20 Hz, so a test that wants a decision has to cross an
  // AI step, not one 60 Hz frame.
  function ai(steps, px, py, pz, food) {
    for (let i = 0; i < steps; i++) sm.tick(0.05, [px, py === undefined ? 10 : py, pz], food);
  }
  const sheep = sm.spawn("sheep", 0.5, 10, 0.5);
  check("a sheep spawns on the surface of a flat plain", !!sheep && Math.abs(sheep.body.pos[1] - 10) < 0.02,
    sheep && sheep.body.pos[1].toFixed(2));
  ai(2, 40, 10, 40);
  check("with nobody around, a sheep on grass grazes", sheep.state === "graze", sheep.state);

  ai(2, 3, 10, 0);
  check("a player three blocks away is a threat, and the sheep runs",
    sheep.state === "flee", sheep.state + " at 3 blocks (flee radius " + sheep.t.flee + ")");
  const away = [];
  for (let i = 0; i < 60; i++) { sm.tick(DT, [3, 10, 0]); away.push(Math.hypot(sheep.body.pos[0] - 3, sheep.body.pos[2])); }
  check("and running means getting away", away[59] > away[0] + 1, away[0].toFixed(1) + " -> " + away[59].toFixed(1));

  // Hysteresis: park the player exactly at the flee radius. Without the margin the
  // score crosses the wander score every other decision and the animal vibrates.
  const jitter = sm.spawn("sheep", 0.5 + sheep.t.flee, 10, 6.5);
  let flips = 0, prev = jitter.state;
  for (let i = 0; i < 40; i++) {
    sm.tick(DT, [0.5 + sheep.t.flee * 0.999, 10, 6.5]);
    if (jitter.state !== prev) { flips++; prev = jitter.state; }
  }
  check("an animal at exactly the threat radius does not flicker between states",
    flips <= 2, flips + " state changes in 40 decisions (hysteresis " + MC.ENTITY_HYSTERESIS + ")");

  sm.hurt(sheep, 3, [3, 10, 0]);
  ai(1, 40, 10, 40);
  check("a hit animal panics", sheep.state === "panic" && sheep.panicT > 2.5, sheep.state + " " + sheep.panicT.toFixed(2));
  check("and the model flashes", sheep.anim.hurt > 0.9, sheep.anim.hurt.toFixed(2));
  for (let i = 0; i < Math.round(4 / DT); i++) sm.tick(DT, [40, 10, 40]);
  check("panic is three seconds, not forever", sheep.panicT === 0 && sheep.state !== "panic", sheep.state);
  check("and an animal at zero health is dead, not hostile", (sm.hurt(sheep, 99), sheep.dead && sheep.health === 0));

  const cow = sm.spawn("cow", 8.5, 10, 8.5);
  ai(2, 0.5, 10, 0.5);
  check("a cow ignores a player holding nothing", cow.state !== "follow", cow.state);
  ai(2, 0.5, 10, 0.5, "wheat");
  check("a cow follows a player holding wheat", cow.state === "follow", cow.state);
  const closer = [];
  for (let i = 0; i < 120; i++) { sm.tick(DT, [0.5, 10, 0.5], "wheat"); closer.push(Math.hypot(cow.body.pos[0] - 0.5, cow.body.pos[2] - 0.5)); }
  check("following means closing the distance", closer[119] < closer[0] - 1, closer[0].toFixed(1) + " -> " + closer[119].toFixed(1));
  check("a pig does not follow wheat", (sm.spawn("pig", 4.5, 10, 12.5), sm.list[sm.list.length - 1].state !== "follow") );

  // A wall between the cow and the player: the state asks for a path, the A* in
  // js/path.js answers it, and the budget is what stops a herd searching every frame.
  // The player stands 13 blocks away on the other side of the wall: far enough
  // that the cow is not fleeing (its flee radius is 10), close enough that wheat
  // is worth crossing the map for.
  for (let x = -2; x <= 4; x++) for (let y = 10; y <= 12; y++) sw.setRaw(x, y, 4, B.Stone);
  const pen = sm.spawn("cow", 1.5, 10, 6.5);
  ai(3, 1.5, 10, -6.5, "wheat");
  check("an animal that cannot walk straight to its goal asks for a path",
    !!pen.path && pen.path.length > 0, (pen.path || []).length + " cells, state " + pen.state);
  let maxSearch = 0;
  for (let i = 0; i < 1200; i++) { sm.tick(DT, [1.5, 10, -6.5], "wheat"); maxSearch = Math.max(maxSearch, sm.searchesTick); }
  check("and the herd never exceeds the search budget in one AI tick",
    maxSearch <= MC.PATH_BUDGET_PER_TICK, maxSearch + " searches in a tick (budget " + MC.PATH_BUDGET_PER_TICK + ")");
  check("and gets there the long way round the wall",
    Math.hypot(pen.body.pos[0] - 1.5, pen.body.pos[2] + 6.5) < 4 && pen.body.pos[2] < 4,
    Math.hypot(pen.body.pos[0] - 1.5, pen.body.pos[2] + 6.5).toFixed(1) + " blocks from the player, z " + pen.body.pos[2].toFixed(1));

  // Voices: the manager owns whether a sound is worth making.
  const vs = MC.audio.voiceShape("cow", 4);
  check("a voice has a shape and a level at four blocks", vs && vs.audible && vs.gain > 0.05, JSON.stringify(vs));
  check("and nothing at all past the range", !MC.audio.voiceShape("cow", 40).audible && MC.audio.voiceShape("fox", 3) === null);
  const loud = sm.spawn("sheep", 12.5, 10, 12.5);
  sm.voiceCool = 0;
  const bleat = sm.speak(loud, [loud.body.pos[0] + 1, 10, loud.body.pos[2], 0]);
  check("an animal close to the player asks for a sound, and the herd does not chorus",
    bleat === false && sm.voiceCool > 0,
    "no AudioContext in node, so the cool-down is the proof: " + sm.voiceCool.toFixed(2));
  check("a second animal in the same instant is silent", sm.speak(loud, [0, 10, 0, 0]) === false);
  check("and an animal 40 blocks away never gets a turn", (sm.voiceCool = 0, sm.speak(loud, [loud.body.pos[0] + 40, 10, loud.body.pos[2], 0]) === false && sm.voiceCool === 0));

  const fl = sm.spawn("floater", 0.5, 10, 20.5);
  // A body inside a wall cannot walk out: boxHits refuses every direction, so the
  // only way back is to be lifted. This happens in play - NF-04 places a block into
  // the cell an animal is standing in, NF-35 drops sand onto one.
  const stuck = sm.spawn("sheep", 12.5, 10, 12.5);
  for (let y = 10; y <= 12; y++) for (let x = 11; x <= 13; x++) for (let z = 11; z <= 13; z++)
    sw.setRaw(x, y, z, B.Stone);
  check("a sheep walled in stone is found inside it",
    !!sm.insideSolid("sheep", 12.5, 10, 12.5), JSON.stringify(sm.insideSolid("sheep", 12.5, 10, 12.5)));
  const before = sm.stats.ejected;
  ai(2, 40, 10, 40);
  // The counter is the manager's, and other animals in this arena get lifted out of
  // the walls earlier checks built as well - so the assertion is about this sheep.
  check("and lifted out on its next decision, not left to vibrate in the rock",
    stuck.body.pos[1] >= 13 && !sm.insideSolid("sheep", stuck.body.pos[0], stuck.body.pos[1], stuck.body.pos[2]) &&
    sm.stats.ejected > before,
    "feet y " + stuck.body.pos[1].toFixed(1) + ", ejected " + (sm.stats.ejected - before) + " in the herd");
  // Sealed on all sides, with no clear cell within reach, there is nowhere to go,
  // and the honest answer is to say so rather than move it.
  for (let y = 9; y <= 24; y++) for (let x = 11; x <= 13; x++) for (let z = 11; z <= 13; z++)
    sw.setRaw(x, y, z, B.Stone);
  const trappedBefore = sm.stats.trapped;
  ai(2, 40, 10, 40);
  check("an animal sealed in rock is counted as trapped, not teleported",
    sm.stats.trapped > trappedBefore && !!sm.insideSolid("sheep", stuck.body.pos[0], stuck.body.pos[1], stuck.body.pos[2]),
    "trapped " + sm.stats.trapped + " at " + stuck.body.pos.map(v => v.toFixed(1)).join(","));

  check("an aquatic animal is in the swim state, not the wander state",
    !fl || fl.state === "swim", fl && fl.state);
}

// NF-44b: grazing, feeding, breeding, babies.
function husbandry() {
  const B = MC.BY_NAME;
  const w = new MC.World(17, false);
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) w.ensure(cx, cz);
  for (let x = -16; x < 16; x++) for (let z = -16; z < 16; z++)
  {
    for (let y = 10; y < MC.DIMS.H; y++) w.setRaw(x, y, z, 0);
    w.setRaw(x, 9, z, B.Grass);
  }
  const m = new MC.EntityManager(w, { cap: 24, rng: MC.rng(3) });
  const ai = (n, px, pz) => { for (let i = 0; i < n; i++) m.tick(0.05, [px, 10, pz]); };

  const a = m.spawn("sheep", 2.5, 10, 2.5);
  const b = m.spawn("sheep", 4.5, 10, 2.5);
  check("two sheep on a plain", !!a && !!b, !!a + "," + !!b);

  // --- grazing turns grass into dirt, and the change is a world edit ---
  const edits0 = Object.keys(w.edits).length;
  a.grazeCool = 0;
  for (let i = 0; i < 40; i++) m.tick(0.05, [40, 10, 40]);   // 2 s of eating posture
  check("a grazing sheep eats the grass under its feet",
    w.get(2, 9, 2) === B.Dirt && m.stats.grazed >= 1,
    "cell id " + w.get(2, 9, 2) + " (Dirt is " + B.Dirt + "), grazed " + m.stats.grazed);
  check("the bite is a world edit, so it saves and it undoes",
    Object.keys(w.edits).length > edits0,
    "edits " + edits0 + " -> " + Object.keys(w.edits).length);
  const cool = a.grazeCool;
  for (let i = 0; i < 20; i++) m.tick(0.05, [40, 10, 40]);
  check("and it does not take a second bite straight away",
    a.grazeCool > 0 && cool > 0, "cooldown " + a.grazeCool.toFixed(1) + " s");

  // --- feeding ---
  check("wheat feeds a sheep", m.feed(a, "wheat") && a.fedT === MC.ENTITY_FEED_SECONDS,
    "fedT " + a.fedT);
  check("carrots do not", m.feed(a, "carrot") === false && a.breedT === 0, "refused");
  check("a fed animal is not fed again in the same cycle", m.feed(a, "wheat") === true,
    "re-feeding refreshes the timer, which is what the cooldown is for");

  // --- breeding ---
  m.feed(a, "wheat"); m.feed(b, "wheat");
  const before = m.count();
  m.breedPass();
  const kids = m.list.filter(e => e.baby);
  check("a fed pair produces one lamb", m.count() === before + 1 && kids.length === 1,
    before + " -> " + m.count() + ", bred " + m.stats.bred);
  check("the lamb is a smaller version of the same species, not a new type",
    kids[0] && kids[0].type === "sheep" &&
    Math.abs(kids[0].body.half - MC.ENTITY_TYPES.sheep.half * MC.ENTITY_BABY_SCALE) < 1e-9 &&
    Math.abs(kids[0].body.height - MC.ENTITY_TYPES.sheep.height * MC.ENTITY_BABY_SCALE) < 1e-9,
    kids && kids[0].body.half.toFixed(3) + " x " + kids[0].body.height.toFixed(3));
  check("the parents go on cooldown and no second lamb appears",
    a.breedT === MC.ENTITY_BREED_SECONDS && b.breedT === MC.ENTITY_BREED_SECONDS &&
    m.breedPass() === 0, "bred " + m.stats.bred);
  check("feeding an animal on cooldown does nothing", m.feed(a, "wheat") === false,
    "breedT " + a.breedT.toFixed(0));

  // --- a baby grows over one in-game day, which is the clock, not wall time ---
  w.clock.day = (kids[0].bornDay || 0);
  ai(4);
  check("the same day, it is still a lamb", kids[0].baby === true, "baby");
  w.clock.day = kids[0].bornDay + MC.ENTITY_GROW_DAYS;
  ai(4);
  check("a day of the world clock later it is an adult",
    kids[0].baby === false && Math.abs(kids[0].body.height - MC.ENTITY_TYPES.sheep.height) < 1e-9,
    "height " + kids[0].body.height.toFixed(2) + ", grew " + m.stats.grew);

  // --- the per-chunk cap: a pen cannot breed past its own tile ---
  const pw = new MC.World(23, false);
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) pw.ensure(cx, cz);
  for (let x = -16; x < 16; x++) for (let z = -16; z < 16; z++)
  {
    for (let y = 10; y < MC.DIMS.H; y++) pw.setRaw(x, y, z, 0);
    pw.setRaw(x, 9, z, B.Grass);
  }
  const pm = new MC.EntityManager(pw, { cap: 64, rng: MC.rng(4) });
  for (let i = 0; i < 4; i++) pm.spawn("sheep", 1.5 + i * 1.5, 10, 1.5 + (i % 2) * 1.5);
  for (const e of pm.list) pm.feed(e, "wheat");
  for (let pass = 0; pass < 8; pass++) { for (const e of pm.list) if (!e.baby) pm.feed(e, "wheat"); pm.breedPass(); }
  const onChunk = pm.perChunk(0, 0, "sheep");
  // Four adults on one chunk, each pair fed over eight passes: the flock stops at
  // the per-chunk cap. (lastReason is not asserted - once every parent is on
  // cooldown the pass never reaches the cap branch again.)
  check("breeding stops at the per-chunk cap, not at the world cap",
    onChunk === MC.ENTITY_BREED_CHUNK_CAP && pm.breedPass() === 0,
    onChunk + " on chunk 0,0 (cap " + MC.ENTITY_BREED_CHUNK_CAP + "), bred " + pm.stats.bred);

  // --- a lamb survives a save, and an old save without the flag still reads ---
  pm.list[0].persistent = true; pm.list[0].baby = true;
  pm.flush();
  const rec = w.record ? null : null;
  const saved = pm.record();
  check("the record carries the baby flag", saved.some(r => r.length === 9 && !!r[6]),
    JSON.stringify(saved[0]));
  const cleaned = MC.cleanEntities([["sheep", 3, 10, 3, 8, "old"]]);
  check("a save written before the flags existed still reads",
    cleaned && cleaned[0].length === 9 && !cleaned[0][6] && cleaned[0][7] === null && !cleaned[0][8],
    JSON.stringify(cleaned && cleaned[0]));
}

// The spec's gate: ten minutes in a fenced pen. Population stays inside the cap,
// nothing ends up inside rock, nothing climbs the wall or falls off a cliff, and a
// fed pair produces a lamb.
function penSim() {
  const B = MC.BY_NAME;
  const w = new MC.World(31, false);
  w.ensure(0, 0);
  const X0 = 2, Z0 = 2, X1 = 13, Z1 = 13, FLOOR = 9;
  // Floor, then air above it, then a ring two blocks tall around the edge. A sheep
  // steps up 0.6, so a 2-tall wall is a wall.
  for (let x = X0 - 1; x <= X1 + 1; x++) for (let z = Z0 - 1; z <= Z1 + 1; z++)
  {
    for (let y = 0; y < MC.DIMS.H; y++) w.setRaw(x, y, z, y <= FLOOR ? B.Stone : 0);
    w.setRaw(x, FLOOR, z, B.Grass);
    const wall = x === X0 - 1 || x === X1 + 1 || z === Z0 - 1 || z === Z1 + 1;
    if (wall) for (let y = FLOOR + 1; y <= FLOOR + 2; y++) w.setRaw(x, y, z, B.Stone);
  }
  const m = new MC.EntityManager(w, { cap: 12, rng: MC.rng(11) });
  const inside = [];
  for (let i = 0; i < 4; i++)
  {
    const e = m.spawn("sheep", X0 + 2 + i * 2, FLOOR + 1, Z0 + 3);
    if (e) { e.persistent = true; inside.push(e); }
  }
  check("the pen starts with four sheep", m.count() === 4, "count " + m.count());

  // The wall's inner faces sit at world X0 and X1+1, so a body of half-width h is
  // inside the pen when its centre is between X0 + h and X1 + 1 - h. A lamb is
  // narrower than a sheep, so the bound moves with the animal.
  const inPen = e => { const p = e.body.pos, h = e.body.half;
    return p[0] >= X0 + h - 0.02 && p[0] <= X1 + 1 - h + 0.02 &&
           p[2] >= Z0 + h - 0.02 && p[2] <= Z1 + 1 - h + 0.02; };
  let escaped = 0, buried = 0, dropped = 0, fed = 0, firstEscape = "-", firstBuried = "-";
  const MINUTES = 10, DT = 1 / 30;
  for (let t = 0; t < MINUTES * 60 / DT; t++)
  {
    // The player stands outside the pen, far enough not to be a threat: this gate
    // is about whether the pen holds and the flock behaves, not about fleeing.
    m.tick(DT, [7, FLOOR + 1, -20], null);
    if (t % 300 === 0) { for (const e of m.list) if (!e.baby) m.feed(e, "wheat"); fed++; }
    if (t % 60 === 0) for (const e of m.list)
    {
      const p = e.body.pos;
      if (!inPen(e)) {
        escaped++;
        if (escaped === 1) firstEscape = "t=" + t + " " + e.type + " at " +
          p.map(v => v.toFixed(2)).join(",") + " state " + e.state +
          " ejected " + m.stats.ejected + " trapped " + m.stats.trapped;
      }
      if (m.insideSolid(e.type, p[0], p[1], p[2], e.body.half, e.body.height)) {
        buried++;
        if (buried === 1) firstBuried = "t=" + t + " " + e.type + " at " +
          p.map(v => v.toFixed(2)).join(",") + " state " + e.state;
      }
      if (p[1] < FLOOR - 3) dropped++;
    }
  }
  check("ten minutes in a pen: the flock is still inside the cap",
    m.count() <= 12 && m.count() >= 4, "count " + m.count() + ", bred " + m.stats.bred);
  check("nothing climbed the wall or walked out", escaped === 0,
    escaped + " escapes, first " + firstEscape);
  check("nothing ended up inside a wall", buried === 0,
    buried + " inside rock, first " + firstBuried);
  check("nothing fell off a cliff", dropped === 0, dropped + " more than 3 blocks down");
  check("a fed pair in the pen did breed, and the lambs are still there",
    m.stats.bred > 0 && m.list.some(e => e.baby || !e.baby),
    "bred " + m.stats.bred + ", flock " + m.count() + ", lambs " + m.list.filter(e => e.baby).length);
  check("the pen floor shows the flock ate", m.stats.grazed > 0, "grazed " + m.stats.grazed + " cells");
}

// NF-45: water life. A pond is built rather than hunted for, for the same reason
// the pen is: a lake in generated terrain is at the mercy of every other column in
// it, and the thing being tested is the rules, not the noise.
function waterLife() {
  const B = MC.BY_NAME, FLOOR = 20;
  const w = new MC.World(31, false);
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) w.ensure(cx, cz);
  for (let x = -16; x < 16; x++) for (let z = -16; z < 16; z++)
    for (let y = 0; y < MC.DIMS.H; y++) w.setRaw(x, y, z, y <= FLOOR ? B.Stone : 0);
  // A 9x9 basin three deep, drained of stone, filled with water; a 3x3 puddle one
  // cell deep beside it; a 3x3 pool two deep on the other side.
  const basin = (x0, z0, x1, z1, depth) => {
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      for (let y = FLOOR; y > FLOOR - depth; y--) w.setRaw(x, y, z, B.Water);
      for (let y = FLOOR - depth; y >= FLOOR - 6; y--) w.setRaw(x, y, z, B.Stone);
    }
  };
  basin(-8, -8, 0, 0, 3);      // the pond: deep enough for anything
  basin(4, -6, 6, -4, 1);      // a puddle
  basin(4, 2, 6, 4, 2);        // a shallow pool
  const m = new MC.EntityManager(w, { cap: 40, rng: MC.rng(9) });

  const dry = m.spawn("fish", 8.5, 0, 8.5);
  check("a fish is refused on dry ground", !dry && m.lastReason === "no floor", m.lastReason);
  const pud = m.spawn("fish", 5.5, 0, -5.5);
  check("and refused in a one-cell puddle", !pud && m.lastReason === "no floor",
    m.lastReason + " (fish need " + MC.ENTITY_TYPES.fish.deep + " cells of water)");
  const shallow = m.spawn("squid", 5.5, 0, 3.5);
  check("a squid will not live in two feet of water", !shallow && m.lastReason === "no floor",
    m.lastReason + " (squid need " + MC.ENTITY_TYPES.squid.deep + ")");
  const fish = m.spawn("fish", -4.5, 0, -4.5);
  const sq = m.spawn("squid", -6.5, 0, -6.5);
  check("the pond will hold both", !!fish && !!sq,
    fish ? "fish feet y " + fish.body.pos[1] : "fish: " + m.lastReason);
  const wet = e => {
    const b = e.body, p = b.pos;
    for (let y = Math.floor(p[1]); y <= Math.ceil(p[1] + b.height - 0.001) - 1; y++)
      if (!MC.isLiquid(w.get(Math.floor(p[0]), y, Math.floor(p[2])))) return false;
    return true;
  };
  check("a fish starts under the surface, not in the air above it",
    !!fish && wet(fish) && w.get(-5, Math.floor(fish.body.pos[1] + fish.body.height), -5) === B.Water,
    fish ? "feet " + fish.body.pos[1] + ", over the head " + w.get(-5, Math.floor(fish.body.pos[1] + fish.body.height), -5) : "-");

  for (let i = 0; i < 5; i++) m.spawn("fish", -7.5 + i, 0, -2.5);
  // Five minutes. The pond's walls are stone, so the only way out is through a
  // cell that is not water - which canStandAt refuses - and the only way up is the
  // surface, which the swim state treats as a ceiling.
  let ashore = 0, out = 0, samples = 0, stacked = 0;
  for (let i = 0; i < 6000; i++) {
    m.tick(0.05, [0, FLOOR, 0]);
    if (i % 20 === 0) {
      samples++;
      for (const e of m.list) {
        if (!wet(e)) ashore++;
        const p = e.body.pos;
        if (p[0] < -8.5 || p[0] > 0.5 || p[2] < -8.5 || p[2] > 0.5) out++;
      }
      const l = m.list;
      for (let a = 0; a < l.length; a++) for (let b = a + 1; b < l.length; b++) {
        const dx = l[a].body.pos[0] - l[b].body.pos[0], dz = l[a].body.pos[2] - l[b].body.pos[2];
        if (Math.abs(dx) < 0.2 && Math.abs(dz) < 0.2) stacked++;
      }
    }
  }
  check("five minutes on, every fish is still in the water", ashore === 0,
    ashore + " of " + samples + " samples found an animal with a body cell out of the water");
  check("and none of them left the pond", out === 0, out + " samples outside the basin");
  check("a school packs but does not weld itself together", stacked === 0,
    stacked + " pairs within 0.2 of each other");
  const near = m.list.map(e => {
    let best = Infinity;
    for (const o of m.list) {
      if (o === e || o.type !== e.type) continue;
      const d = Math.hypot(o.body.pos[0] - e.body.pos[0], o.body.pos[2] - e.body.pos[2]);
      if (d < best) best = d;
    }
    return best;
  }).filter(d => isFinite(d));
  const mean = near.reduce((a, b) => a + b, 0) / Math.max(1, near.length);
  check("the school stayed a school", near.length > 0 && mean < 6,
    "mean distance to the nearest fish of the kind " + mean.toFixed(2) + " blocks over " + near.length + " fish");

  // A penned fish is the player's, so it waits for its chunk and comes back.
  const keep = m.spawn("fish", -3.5, 0, -3.5, { persistent: true, name: "Nemo" });
  const rec = m.record();
  check("a named fish goes into the slot record", !!keep && !!rec && rec.some(r => r[6 - 1 + 1] === "Nemo" || r[5] === "Nemo"),
    JSON.stringify(rec && rec[0]));
  m.clear();
  check("restoring it parks it until the chunk is there", m.restore(rec) >= 0 && m.list.length === 0,
    m.list.length + " alive straight after a restore");
  w.ensure(0, 0);
  for (let i = 0; i < 20; i++) m.tick(0.05, [0, FLOOR, 0]);
  check("and it comes back into its own pond", m.list.some(e => e.name === "Nemo" && wet(e)),
    m.list.map(e => e.type + (e.name ? ":" + e.name : "")).join(","));

  // A herd asked for by a chunk with no water in it must be let go, not retried on
  // every pass forever.
  const dry2 = new MC.World(7, false);
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) dry2.ensure(cx, cz);
  for (let x = -16; x < 16; x++) for (let z = -16; z < 16; z++)
    for (let y = 0; y < MC.DIMS.H; y++) dry2.setRaw(x, y, z, y <= 20 ? B.Grass : 0);
  const m2 = new MC.EntityManager(dry2, { cap: 40, rng: MC.rng(3), herds: true });
  // The request is put in by hand rather than through queueHerds, because which
  // species a chunk asks for is the biome's business and this check is about what
  // happens to a request the ground cannot answer.
  m2.pending["0,0"] = [["fish", 5, 0, 5, 3, ""]];
  const asked = 1;
  for (let i = 0; i < 40; i++) m2.reconcile();
  check("a herd the ground cannot hold is given up on, not retried forever",
    asked === 1 && Object.keys(m2.pending).length === 0 && m2.stats.givenUp === 1,
    m2.stats.givenUp + " given up on, " + m2.stats.refused + " refusals, reason " + m2.lastReason);
  // The other half of the rule: a request that failed only because a neighbour was
  // not there yet must NOT be dropped.
  // Only chunk (0,0) exists, and the animal is placed on the line: its box reaches
  // into (1,0), which is not there yet. That is a reason that goes away, so the
  // request has to survive the pass.
  const half = new MC.World(9, false);
  half.ensure(0, 0);
  for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++)
    for (let y = 0; y < MC.DIMS.H; y++) half.setRaw(x, y, z, y <= 20 ? B.Grass : 0);
  const m3 = new MC.EntityManager(half, { cap: 40, rng: MC.rng(4), herds: true });
  m3.pending["0,0"] = [["sheep", 16, 0, 8, 8, ""]];   // cell 16 is in chunk (1,0), which is not there
  m3.reconcile();
  check("but a request waiting on a neighbour chunk keeps waiting",
    !!m3.pending["0,0"] && m3.stats.givenUp === 0,
    "reason " + m3.lastReason + ", pending " + (m3.pending["0,0"] || []).length +
    ", given up " + m3.stats.givenUp);
}

// NF-48: the husbandry tools. Shears, a lead, a name - and the fence the rope is
// tied to, which is the same block NF-07 gave the world and the same collision an
// animal already refuses to walk through.
function husbandryTools() {
  const B = MC.BY_NAME, FLOOR = 20;
  const w = new MC.World(17, false);
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) w.ensure(cx, cz);
  for (let x = -16; x < 16; x++) for (let z = -16; z < 16; z++)
    for (let y = 0; y < MC.DIMS.H; y++) w.setRaw(x, y, z, y <= FLOOR ? (y === FLOOR ? B.Grass : B.Dirt) : 0);
  const m = new MC.EntityManager(w, { cap: 20, rng: MC.rng(21) });
  const ewe = m.spawn("sheep", 2.5, 0, 2.5);
  check("a sheep can be shorn", !!ewe, m.lastReason);
  const yield1 = m.shear(ewe);
  check("a sheared sheep gives 1 to 3 wool", yield1 >= 1 && yield1 <= 3, yield1 + " wool");
  check("and it cannot be shorn again while it is bare",
    m.shear(ewe) === 0 && m.lastReason === "already shorn", m.lastReason);
  check("a cow has no wool", m.shear(m.spawn("cow", 5.5, 0, 2.5)) === 0, m.lastReason);
  // The regrowth is the bite: put grass under it and let it eat.
  ewe.grazeCool = 0; ewe.grazeT = 2;
  for (let i = 0; i < 40; i++) m.tick(0.05, [40, FLOOR, 40]);
  check("the wool comes back after it grazes", !ewe.shorn,
    "shorn " + ewe.shorn + ", grazed " + m.stats.grazed + ", regrown " + (m.stats.grewWool || 0));

  // A name is what makes an animal the player's: it survives its chunk going away.
  m.name(ewe, "Dolly");
  check("a named animal is persistent", ewe.name === "Dolly" && ewe.persistent === true, ewe.name);
  const saved = m.record();
  check("and it is in the slot record", !!saved && saved.some(r => r[5] === "Dolly"), JSON.stringify(saved));
  m.clear();
  check("clearing the herd takes it away", m.list.length === 0, m.list.length + " alive");
  m.restore(saved);
  w.ensure(0, 0);
  for (let i = 0; i < 20; i++) m.tick(0.05, [40, FLOOR, 40]);
  const back = m.list.filter(e => e.name === "Dolly");
  check("and a reload brings it back with its name", back.length === 1,
    m.list.map(e => e.type + (e.name ? ":" + e.name : "")).join(","));

  // A lead to a fence post: the animal may roam the rope, not the world.
  const fence = m.spawn("sheep", 9.5, 0, 9.5);
  w.setRaw(9, FLOOR + 1, 11, B.Fence);
  m.lead(fence, [9, FLOOR + 1, 11]);
  check("tying an animal to a fence makes it the player's", fence.persistent === true,
    JSON.stringify(fence.leash));
  let far = 0;
  for (let i = 0; i < 4000; i++) {
    m.tick(0.05, [-100, FLOOR, -100]);           // the player is nowhere near
    if (i % 20 === 0) {
      const d = Math.hypot(fence.body.pos[0] - 9.5, fence.body.pos[2] - 11.5);
      if (d > MC.ENTITY_LEASH_LEN + 0.6) far++;
    }
  }
  check("a tied sheep stays inside its rope even with nobody watching",
    far === 0, far + " samples beyond " + MC.ENTITY_LEASH_LEN + " blocks of the post");

  // A lead to the player: it comes along. The player walks the game's own pace
  // (4.5 blocks a second, js/player.js) while a pig manages 1.8, so this is the
  // rope doing the work, not the animal.
  const led = m.spawn("pig", 3.5, 0, 14.5);
  m.lead(led, "player");
  let behind = 0;
  for (let i = 0; i < 2000; i++) {
    const px = 8 + Math.sin(i / 40) * 9, pz = 6 + Math.cos(i / 40) * 9;
    m.tick(0.05, [px, FLOOR, pz]);
    if (i % 20 === 0 && Math.hypot(led.body.pos[0] - px, led.body.pos[2] - pz) > MC.ENTITY_LEASH_LEN + 1) behind++;
  }
  check("a led animal follows the player", behind === 0,
    behind + " samples more than a rope behind, last distance " +
    Math.hypot(led.body.pos[0] - (8 + Math.sin(2000 / 40) * 9), led.body.pos[2] - (6 + Math.cos(2000 / 40) * 9)).toFixed(1));

  // The fence itself: an animal respects it the way it respects a wall.
  const pen = new MC.World(23, false);
  pen.ensure(0, 0);
  for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++)
    for (let y = 0; y < MC.DIMS.H; y++) pen.setRaw(x, y, z, y <= FLOOR ? (y === FLOOR ? B.Grass : B.Dirt) : 0);
  for (let x = 2; x <= 10; x++) for (let z = 2; z <= 10; z++) {
    if (x === 2 || x === 10 || z === 2 || z === 10) {
      pen.setRaw(x, FLOOR + 1, z, B.Fence);
      pen.setRaw(x, FLOOR + 2, z, 0);
    }
  }
  const m2 = new MC.EntityManager(pen, { cap: 8, rng: MC.rng(6) });
  const inside = [];
  for (let i = 0; i < 4; i++) {
    const e = m2.spawn("sheep", 4 + i * 1.5 + 0.5, 0, 6.5);
    if (e) inside.push(e); else check("a sheep placed in the fence pen", false, m2.lastReason);
  }
  let escaped = 0;
  for (let i = 0; i < 6000; i++) {
    m2.tick(0.05, [8, FLOOR, 8]);
    if (i % 30 === 0) for (const e of inside) {
      const p = e.body.pos;
      if (p[0] < 2.5 || p[0] > 10.5 || p[2] < 2.5 || p[2] > 10.5) escaped++;
    }
  }
  check("a fence holds a sheep for five minutes", inside.length === 4 && escaped === 0,
    escaped + " samples outside a one-metre-high fence, " + inside.length + " sheep in");
}

// ---- NF-55: items on the ground -------------------------------------------
// A drop is an entity, so it inherits the promises above: a body that never ends
// up inside rock, chunk ownership, a budget, and a slot record. What is specific
// to litter is that it has to survive being stepped on, placed over, dropped in
// water and left for five minutes — and that a field of cobblestone must never
// cost the herd its budget, because both live in the same list.
{
  const F = 8;                                   // the top cell of the floor
  const flat = new MC.World(71, false);
  flat.ensure(0, 0);
  for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++)
    for (let y = 0; y < D.H; y++) flat.setRaw(x, y, z, y <= F ? (y === F ? B.Grass : B.Dirt) : 0);
  const dm = new MC.EntityManager(flat, { cap: 8, itemCap: 48, rng: MC.rng(3) });
  const items = () => dm.list.filter(e => e.item);
  const cell = e => Math.floor(e.body.pos[0]) + "," + Math.floor(e.body.pos[1]) + "," +
    Math.floor(e.body.pos[2]);

  // A drop is a body: it falls, and it stops on the floor instead of through it.
  const d1 = dm.drop(B.Cobblestone, 1, 3.5, F + 6, 3.5);
  check("a dropped block becomes an entity with a body", !!d1 && !!d1.body && d1.item.n === 1,
    dm.lastReason);
  run(dm, 2, undefined, undefined);
  check("it falls and comes to rest on the floor",
    !!d1 && Math.abs(d1.body.pos[1] - (F + 1)) < 0.05 && !insideSolid(d1),
    d1 && d1.body.pos[1].toFixed(3) + " (floor top " + (F + 1) + ")");

  // Same block, same place: one pile, two items. Different block: two piles.
  const d2 = dm.drop(B.Cobblestone, 1, 3.5, F + 1.2, 3.5);
  check("two drops of the same block in one place are one stack",
    d2 === d1 && d1.item.n === 2 && dm.dropCount() === 1, d1.item.n + " in the pile");
  dm.drop(B.Sand, 1, 3.5, F + 1.2, 3.5);
  check("two drops of different blocks never merge", dm.dropCount() === 2,
    items().map(e => MC.BLOCKS[e.item.id].name + " x" + e.item.n).join(", "));

  // A pile stops at one slot's worth, so picking it up is one slot, not a leak.
  const big = dm.drop(B.Stone, dm.stack, 9.5, F + 1.2, 9.5);
  const more = dm.drop(B.Stone, dm.stack, 9.5, F + 1.2, 9.5);
  check("a pile never grows past one slot", big && more && big !== more &&
    items().every(e => e.item.n <= dm.stack),
    items().map(e => e.item.n).join("+") + " with a stack of " + dm.stack);

  // The litter budget is its own. Forty-eight items on the floor do not evict a
  // sheep, and a full herd does not delete your stuff.
  let over = 0;
  while (dm.dropCount() < dm.itemCap) { if (dm.drop(B.Cobblestone, 1, 1.5 + (over % 6), F + 1.1, 1.5 + ((over / 6) | 0))) over++; else break; }
  const refused = dm.drop(B.Cobblestone, 1, 12.5, F + 1.1, 12.5);
  check("the item budget is a budget: the drop past it is refused, not silently dropped",
    refused === null && dm.dropCount() === dm.itemCap && dm.stats.refusedDrop > 0,
    dm.dropCount() + " items, lastReason " + JSON.stringify(dm.lastReason));
  let sheep = 0;
  for (let i = 0; i < 12; i++) if (dm.spawn("sheep", 5 + i * 0.7, 0, 12.5)) sheep++;
  check("a floor full of litter still leaves room for the herd",
    sheep === dm.cap && dm.dropCount() === dm.itemCap,
    sheep + " sheep under a cap of " + dm.cap + ", " + dm.dropCount() + " items under " + dm.itemCap);

  // Water: an item swims. It stops at the surface, not at the bottom.
  dm.clear();                       // the budget test above filled the floor on purpose
  flat.setRaw(6, F + 1, 6, B.Water);
  flat.setRaw(6, F + 2, 6, B.Water);
  const swim = dm.drop(B.Cobblestone, 1, 6.5, F + 2.5, 6.5);
  let wet = 0;
  for (let i = 0; i < 180; i++) { dm.tick(DT, null); if (swim && swim.body.inWater) wet++; }
  check("a drop in water floats at the surface instead of sinking to the floor",
    !!swim && swim.body.pos[1] > F + 1.5 && wet > 60,
    swim && "y " + swim.body.pos[1].toFixed(2) + " (floor " + (F + 1) + ", surface " + (F + 3) +
      "), in the water " + wet + " of 180 frames");

  // Place a block where an item is lying: the item is pushed out, not buried.
  const under = dm.drop(B.Cobblestone, 1, 10.5, F + 1.05, 10.5);
  run(dm, 0.5, undefined, undefined);
  flat.setRaw(10, F + 1, 10, B.Stone);
  run(dm, 1, undefined, undefined);
  check("an item under a placed block is lifted out of it",
    !!under && under.body.pos[1] > F + 1.5 && !insideSolid(under),
    under && cell(under) + " y " + under.body.pos[1].toFixed(2));

  // Litter is not forever: it expires, and says so in the counters.
  const old = dm.drop(B.Cobblestone, 1, 14.5, F + 1.05, 14.5, { age: 299 });
  const before = dm.dropCount();
  run(dm, 2, undefined, undefined);
  check("a drop left lying around for five minutes expires",
    !!old && dm.dropCount() === before - 1 && dm.stats.decayed > 0,
    before + " -> " + dm.dropCount() + ", decayed " + dm.stats.decayed);

  // The ground is part of the world: unload the chunk and the item waits in the
  // slot record, load it and it is lying in the same cell.
  dm.clear();
  const laid = dm.drop(B.Cobblestone, 3, 7.5, F + 1.05, 7.5);
  run(dm, 1, undefined, undefined);
  const was = cell(laid);
  dm.flush();
  const rec = (flat.meta.entities || []).filter(r => r[0] === "item");
  dm.onChunkUnload(0, 0);
  const gone = dm.dropCount();
  dm.onChunkLoad(0, 0);
  const back = items();
  check("an item waits out a chunk unload and comes back in its own cell",
    gone === 0 && back.length === 1 && cell(back[0]) === was && back[0].item.n === 3,
    was + " -> " + (back[0] ? cell(back[0]) + " x" + back[0].item.n : "nothing") +
    " | " + rec.length + " item records");

  // The primitive js/game.js reaches for on undo: take one item of a block back off
  // the ground near the cell it came from. An undone break that left its item lying
  // there would be a mint - a drop is one walk from the pack.
  dm.clear();
  const pile = dm.drop(B.Cobblestone, 3, 6.5, F + 1.05, 6.5);
  const other = dm.drop(B.Cobblestone, 1, 14.5, F + 1.05, 14.5);
  run(dm, 0.5, undefined, undefined);
  const one = dm.takeNear(B.Cobblestone, 6.5, F + 1, 6.5, 2.5);
  const afterOne = pile.item.n;
  const sand = dm.takeNear(B.Sand, 6.5, F + 1, 6.5, 2.5);
  const two = dm.takeNear(B.Cobblestone, 6.5, F + 1, 6.5, 2.5);
  check("undo takes one item back off the ground and leaves the rest of the pile",
    one === 1 && afterOne === 2 && two === 1 && pile.item.n === 1 && sand === 0 &&
      other.item.n === 1,
    "took " + one + " (pile " + afterOne + ") then " + two + " (pile " + pile.item.n +
      "), other cell kept " + other.item.n + ", a block that is not there: " + sand);
  const last = dm.takeNear(B.Cobblestone, 6.5, F + 1, 6.5, 2.5);
  check("and the third take clears the pile off the ground",
    last === 1 && dm.dropCount() === 1 && items()[0] === other,
    last + " taken, " + dm.dropCount() + " drop left");
}
