// NF-08 gate: the light field. node test/light.js
//
// What this pins down is the model, not the numbers in a screenshot: skylight
// coming straight down a column and bending one level per cell, block light
// spreading from an emitter at exactly that rate, opacity getting in the way,
// the cache invalidating on an edit, and the whole thing surviving a save.
const fs = require("fs"), path = require("path"), vm = require("vm");
const fakeCanvas = { width: 0, height: 0, getContext: () => ({
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(256) }), imageSmoothingEnabled: true }) };
const sandbox = { console, setTimeout, document: { createElement: () => fakeCanvas },
  localStorage: (() => { const s = {}; return { getItem: k => s[k] || null, setItem: (k, v) => { s[k] = v; }, removeItem: k => { delete s[k]; } }; })() };
sandbox.window = sandbox; vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "textures.js", "noise.js", "gen-core.js", "clock.js", "weather.js","world.js", "light.js", "shapes.js", "mesher.js"])
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), sandbox, { filename: f });
const MC = sandbox.MC, B = MC.BY_NAME;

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

// A chunk of solid stone, so nothing outside the scene can leak in.
function rockWorld(seed) {
  const w = new MC.World(seed, false);
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) w.fillChunk(cx, cz, B.Stone);
  return w;
}
function carve(w, x0, y0, z0, x1, y1, z1) {
  for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) w.setRaw(x, y, z, 0);
}

// ---- skylight ----
{
  const w = new MC.World(7, false);
  w.fillChunk(0, 0, 0);                       // all air
  check("an open column is 15 from the ceiling to the floor",
    w.skyAt(4, 63, 4) === 1 && w.skyAt(4, 32, 4) === 1 && w.skyAt(4, 1, 4) === 1,
    "top " + w.skyAt(4, 63, 4).toFixed(2) + " mid " + w.skyAt(4, 32, 4).toFixed(2) + " bottom " + w.skyAt(4, 1, 4).toFixed(2));
  check("and the level is exactly 15", w.lightAt(4, 32, 4) === 15, "lightAt " + w.lightAt(4, 32, 4));
}
{
  const w = rockWorld(1);
  check("rock is dark", w.skyAt(8, 30, 8) === 0 && w.lightAt(8, 30, 8) === 0, "sky " + w.skyAt(8, 30, 8));
  w.setRaw(8, 30, 8, 0);
  check("one cell of air inside rock is still dark", w.skyAt(8, 30, 8) === 0,
    w.skyAt(8, 30, 8).toFixed(2) + " (the light has to come in from somewhere)");
  for (let y = 31; y < MC.DIMS.H; y++) w.setRaw(8, y, 8, 0);   // a shaft to the surface
  check("and lit the moment a shaft reaches the sky", w.skyAt(8, 30, 8) === 1,
    w.skyAt(8, 30, 8).toFixed(2));
}

// ---- a sealed box ----
{
  const w = rockWorld(2);
  carve(w, 7, 29, 7, 9, 31, 9);               // a 3x3x3 cavity inside solid rock
  let inside = 0, dark = 0;
  for (let y = 29; y <= 31; y++) for (let z = 7; z <= 9; z++) for (let x = 7; x <= 9; x++) {
    if (w.get(x, y, z)) continue;             // the shell itself is stone
    inside++;
    if (w.lightAt(x, y, z) === 0) dark++;
  }
  check("a sealed cavity is 0 everywhere", inside === 27 && dark === inside, dark + "/" + inside + " cells dark");
}

// ---- block light: a torch falls exactly one level per cell ----
{
  const w = rockWorld(3);
  carve(w, 8, 30, 0, 8, 30, 15);              // a corridor along z through chunk 0
  w.setRaw(8, 30, 8, B.Torch);
  const at = z => w.lightAt(8, 30, z);
  check("a torch sets its own cell to its level", at(8) === MC.BLOCKS[B.Torch].light, "level " + at(8));
  // The corridor runs z=0..15, so both sides are only air up to d=7.
  let steps = true;
  for (let d = 1; d <= 7; d++) if (at(8 + d) !== 12 - d || at(8 - d) !== 12 - d) steps = false;
  check("and falls by exactly 1 per cell in both directions", steps,
    [0, 2, 4, 6, 8, 10, 12, 14].map(z => z + ":" + at(z)).join(" "));
  check("the corridor goes dark 12 cells away", at(8 + 12) === 0 && at(8 - 12) === 0,
    "at +12 " + at(20) + " (chunk 1, so this also crossed a chunk border)");
  check("the rock beside the corridor stays dark", w.lightAt(9, 30, 8) === 0, "beside the torch " + w.lightAt(9, 30, 8));
}

// ---- a 14-light lamp lights a 13-radius room ----
{
  const w = new MC.World(4, false);
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) w.fillChunk(cx, cz, B.Stone);
  carve(w, 1, 28, 1, 30, 33, 30);             // a room 30 cells across
  w.setRaw(15, 30, 15, B.GlowLamp);
  const lamp = MC.BLOCKS[B.GlowLamp].light;
  check("the lamp is one short of daylight", lamp === 14, "light " + lamp);
  check("it reaches exactly 13 cells", w.lightAt(15 + 13, 30, 15) === 1 && w.lightAt(15 - 13, 30, 15) === 1,
    "+13 " + w.lightAt(28, 30, 15) + " -13 " + w.lightAt(2, 30, 15));
  check("and not 14", w.lightAt(15 + 14, 30, 15) === 0, "+14 " + w.lightAt(29, 30, 15));
  check("the middle of the room is bright", w.lightAt(15, 30, 16) === 13, "above the lamp " + w.lightAt(15, 30, 16));
  // Diagonal steps cost the same as straight ones: 13 cells of Manhattan distance.
  check("distance is counted in steps, not crow-flight",
    w.lightAt(15 + 7, 30, 15 + 6) === 1, "7+6 steps " + w.lightAt(22, 30, 21));
}

// ---- opacity ----
{
  const w = new MC.World(5, false);
  w.fillChunk(0, 0, 0);
  // A pool, not a one-cell column: a lone column of water reads 12/15 at every
  // depth because the light simply walks in from the sides, which is correct and
  // is exactly what a pool has to be measured against.
  for (let y = 20; y <= 30; y++) for (let z = 2; z <= 11; z++) for (let x = 2; x <= 11; x++) w.setRaw(x, y, z, B.Water);
  check("water dims the light by 3 per cell of depth",
    w.skyAt(6, 31, 6) === 1 && w.skyAt(6, 30, 6) === 12 / 15 && w.skyAt(6, 28, 6) === 6 / 15 && w.skyAt(6, 26, 6) === 0,
    "air " + w.skyAt(6, 31, 6).toFixed(2) + " surface " + w.skyAt(6, 30, 6).toFixed(2) +
    " -3 " + w.skyAt(6, 28, 6).toFixed(2) + " -5 " + w.skyAt(6, 26, 6).toFixed(2) + " (opacity 3)");
  // A canopy, same reason: light under one leaf cell just comes in from the side.
  w.fillChunk(1, 0, 0);
  for (let y = 29; y <= 30; y++) for (let z = 2; z <= 11; z++) for (let x = 18; x <= 27; x++) w.setRaw(x, y, z, B.Leaves);
  check("a two-leaf canopy only dims it by one per leaf",
    w.skyAt(22, 28, 6) === 13 / 15 && w.skyAt(22, 31, 6) === 1,
    "under " + w.skyAt(22, 28, 6).toFixed(2) + " above " + w.skyAt(22, 31, 6).toFixed(2));
  check("glass does not dim it at all", MC.OPACITY[B.Glass] === 0 && MC.OPACITY[B.Stone] === 15,
    "glass " + MC.OPACITY[B.Glass] + " stone " + MC.OPACITY[B.Stone]);
}

// ---- the cache ----
{
  const w = rockWorld(6);
  carve(w, 6, 30, 6, 10, 32, 10);
  let relights = 0;
  const real = MC.Light.relight;
  MC.Light.relight = function (world, cx, cz) { relights++; return real.call(MC.Light, world, cx, cz); };
  w.lightAt(8, 31, 8); w.lightAt(8, 31, 9); w.lightAt(9, 31, 8);
  check("reading the field nine times is one relight", relights === 1, "relights " + relights);
  w.setRaw(8, 31, 8, B.Torch);
  check("an edit relights the window", w.lightAt(8, 31, 8) === 12 && relights === 2, "relights " + relights);
  w.setRaw(8, 31, 8, 0);
  check("and taking the torch away darkens it again", w.lightAt(8, 31, 8) === 0, "level " + w.lightAt(8, 31, 8));
  MC.Light.relight = real;
  const c = w.chunkAt(0, 0);
  check("the field lives on the chunk, cached by revision",
    c.lightOk === 1 && c.lightRev === c.rev && c.sky.length === MC.DIMS.CS * MC.DIMS.CS * MC.DIMS.H,
    "lightOk " + c.lightOk + " lightRev " + c.lightRev + " rev " + c.rev);
}

// ---- the cache keeps the chunks it already lit ----
// Streaming walks a disc, so every new chunk's window is mostly chunks that were
// lit a moment ago. Rebuilding those nine at a time is what put the generation
// worker behind its queue, so the current chunks have to be kept and read as
// seeds - and the light still has to cross the border in both directions.
{
  const CS = MC.DIMS.CS;
  const w = rockWorld(11);
  // A corridor at y=31 running from x=6 to x=20, so it crosses the chunk border at
  // x=16, with a torch at one end. Solid rock everywhere else keeps the scene shut.
  for (let x = 6; x <= 20; x++) w.setRaw(x, 31, 8, 0);
  w.setRaw(15, 31, 8, B.Torch);
  MC.Light.debugReset();
  w.lightAt(8, 31, 8);
  check("the first read lights the whole window once",
    MC.Light.relights === 1 && MC.Light.columns === 48 * 48,
    "relights " + MC.Light.relights + " columns " + MC.Light.columns);

  w.fillChunk(1, 2, B.Stone);              // a fresh chunk arrives next door
  MC.Light.debugReset();
  w.lightAt(24, 31, 40);
  check("a new chunk next door reuses the chunks already lit",
    MC.Light.relights === 1 && MC.Light.columns <= 4 * 16 * 16,
    "relights " + MC.Light.relights + " columns " + MC.Light.columns +
    " (a full window would be 2304; this paid for the new chunk and the neighbours its load dirtied)");
  const cn = w.chunkAt(1, 2);
  check("and the new chunk comes out current", cn.lightOk === 1 && cn.lightRev === cn.rev,
    "lightOk " + cn.lightOk + " lightRev " + cn.lightRev);

  // Light crossing INTO the stale chunk from a current neighbour. The torch is in
  // chunk 0,0; only chunk 1,0 is made stale, so the only way the far half of the
  // corridor can be lit is by carrying the value across the border.
  w.chunkAt(1, 0).lightOk = 0;
  check("a stale chunk takes light across the border",
    w.lightAt(16, 31, 8) === 11 && w.lightAt(20, 31, 8) === 7,
    "16 -> " + w.lightAt(16, 31, 8) + " (want 11), 20 -> " + w.lightAt(20, 31, 8) + " (want 7)");

  // And the other way: a chunk that stays current but gains a cell from a seed has
  // to spread again, or the border would come out one level short. Raise the torch
  // cell to 15 by hand - that is what a seed from a neighbour would do to it.
  const c00 = w.chunkAt(0, 0);
  c00.blk[15 + CS * (8 + CS * 31)] = 15;
  w.chunkAt(1, 0).lightOk = 0;
  check("a current chunk that gains light spreads it again",
    w.lightAt(16, 31, 8) === 14 && w.lightAt(17, 31, 8) === 13,
    "16 -> " + w.lightAt(16, 31, 8) + " (want 14), 17 -> " + w.lightAt(17, 31, 8) + " (want 13)");
}

// ---- the mesher shades with the field ----
{
  const w = rockWorld(8);
  carve(w, 5, 29, 5, 9, 33, 9);               // a cave box, no light in it
  const dark = MC.mesh.expand(MC.mesh.build(w, 0, 0), 0, 0);
  // Only the cave's own faces: this world is a solid block floating in the void,
  // so its top layer faces open sky and reads 1.0, which is correct and not what
  // is being measured here.
  const inCave = (v, k) => v[k] >= 4 && v[k] <= 10 && v[k + 1] >= 28 && v[k + 1] <= 34 && v[k + 2] >= 4 && v[k + 2] <= 10;
  let maxDark = 0, caveVerts = 0;
  for (let k = 0; k + 5 < dark.op.v.length; k += 6)
    if (inCave(dark.op.v, k)) { caveVerts++; maxDark = Math.max(maxDark, dark.op.v[k + 5]); }
  w.setRaw(7, 31, 7, B.Torch);
  const lit = MC.mesh.expand(MC.mesh.build(w, 0, 0), 0, 0);
  let maxLit = 0, black = 0;
  for (let k = 0; k + 5 < lit.op.v.length; k += 6) {
    if (inCave(lit.op.v, k)) maxLit = Math.max(maxLit, lit.op.v[k + 5]);
    if (lit.op.v[k + 5] < 0.05) black++;
  }
  check("an unlit cave is only a silhouette", caveVerts > 100 && maxDark > 0 && maxDark < 0.35,
    caveVerts + " cave verts | max light " + maxDark.toFixed(3));
  // The brightest face looks into the cell next to the torch, which is one level
  // below the source: 11/15 on a fully shaded face is 0.73, and that is the
  // ceiling for a level-12 torch.
  check("a torch lights the cave it is in", maxLit > 0.6 && maxLit > maxDark + 0.3,
    "max light " + maxLit.toFixed(3) + " vs " + maxDark.toFixed(3) + " (a level-12 source tops out near 0.73)");
  check("and nothing goes fully black", black === 0, "black verts " + black);
}

// ---- save / load ----
{
  const clear = () => { sandbox.localStorage.removeItem("mine.world.v3"); sandbox.localStorage.removeItem("mine.world.v2"); };
  clear();
  const w = new MC.World(4242, false);
  w.ensure(0, 0);
  const surf = w.topAt(4, 4);
  w.set(4, surf + 1, 4, B.GlowLamp);
  const before = w.lightAt(4, surf + 1, 4);
  check("the lamp lights before the save", before === 14, "level " + before);
  check("the world saves", MC.saveWorld(w));
  const w2 = MC.loadWorld();
  w2.ensure(0, 0);                 // a loaded world starts with no chunks, like any other
  check("the lamp comes back", w2.get(4, surf + 1, 4) === B.GlowLamp, "id " + w2.get(4, surf + 1, 4));
  check("and so does its light", w2.lightAt(4, surf + 1, 4) === 14 && w2.lightAt(4, surf + 1, 6) === 12,
    "at the lamp " + w2.lightAt(4, surf + 1, 4) + " two cells away " + w2.lightAt(4, surf + 1, 6));
  clear();
}

// ---- edges ----
{
  const w = rockWorld(9);
  check("below the world is dark", w.lightAt(8, 0, 8) >= 0 && MC.Light.levelAt(w, 8, -1, 8) === 0, "y=-1 -> " + MC.Light.levelAt(w, 8, -1, 8));
  check("above the world is open sky", MC.Light.levelAt(w, 8, MC.DIMS.H, 8) === 15, "y=H -> " + MC.Light.levelAt(w, 8, MC.DIMS.H, 8));
  check("an unloaded chunk reads as open sky", w.skyAt(1e6, 40, 1e6) === 1, w.skyAt(1e6, 40, 1e6));
  const a = rockWorld(10), b = rockWorld(10);
  for (const w2 of [a, b]) { carve(w2, 4, 28, 4, 12, 34, 12); w2.setRaw(8, 30, 8, B.Torch); }
  const sum = w2 => { let s = 0; w2.lightAt(8, 30, 8); const c = w2.chunkAt(0, 0); for (let i = 0; i < c.blk.length; i++) s = (s + c.blk[i] * (i % 7 + 1)) | 0; return s; };
  check("the same scene lights identically every time", sum(a) === sum(b), "checksum " + sum(a) + " / " + sum(b));
}

report();
