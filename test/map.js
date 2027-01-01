// NF-15: the minimap buffer, in node. node test/map.js
//
// The drawing (canvas, arrow, HUD) is gated in the browser; what is gated here is
// the part that can be wrong quietly: what colour a column becomes, what happens
// when the map follows the player, and what the map costs when a chunk arrives.
const fs = require("fs"), path = require("path"), vm = require("vm");
const fakeCanvas = { width: 0, height: 0, getContext: () => ({
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(256) }), imageSmoothingEnabled: true }) };
const sandbox = { console, setTimeout, document: { createElement: () => fakeCanvas }, localStorage: {} };
sandbox.window = sandbox; vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "textures.js", "noise.js", "gen-core.js", "clock.js", "weather.js",
                 "world.js", "light.js", "map.js"])
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), sandbox, { filename: f });
const MC = sandbox.MC;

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

const B = MC.BY_NAME, D = MC.DIMS;

// A flat world we own: stone up to y=9, grass on top, air above, over 3x3 chunks.
function flat() {
  const w = new MC.World(4242, false);
  for (let cx = -1; cx <= 1; cx++) for (let cz = -1; cz <= 1; cz++) {
    w.ensure(cx, cz);
    w.fillChunk(cx, cz, B.Stone);
  }
  for (let x = -16; x < 32; x++) for (let z = -16; z < 32; z++) {
    for (let y = 10; y < D.H; y++) w.setRaw(x, y, z, 0);
    w.setRaw(x, 9, z, B.Grass);
  }
  return w;
}
const px = (m, x, z) => { const i = m.index(x, z); return i < 0 ? null : [m.buf[i], m.buf[i + 1], m.buf[i + 2], m.buf[i + 3]]; };

const w = flat();
const m = new MC.Minimap({});
m.focusOn(8, 8);
m.sync(w, 8, 8);

// ---- what a column becomes ----
const col = MC.BLOCKS[B.Grass].color, sh = 0.62 + 0.38 * ((9 - 4) / (D.H - 8));
const got = px(m, 8, 8);
check("the map pixel under a column is that column's surface block, shaded by height",
  got && Math.abs(got[0] - col[0] * 255 * sh) <= 1 && Math.abs(got[1] - col[1] * 255 * sh) <= 1 &&
  Math.abs(got[2] - col[2] * 255 * sh) <= 1 && got[3] === 255,
  "grass " + col.join(",") + " at y 9 -> " + got.join(","));
check("a column that has not loaded is a hole, not a guess",
  px(m, 400, 400) === null, "index(400,400) -> " + m.index(400, 400));

// Water is not solid, so the top of the column is its bed. The map has to look
// one higher or every lake is drawn as its floor.
for (let x = 4; x <= 7; x++) for (let z = 4; z <= 7; z++) {
  w.setRaw(x, 10, z, B.Water); w.setRaw(x, 11, z, B.Water);
}
m.markChunk(0, 0);
m.sync(w, 8, 8);
const lake = px(m, 5, 5), shore = px(m, 12, 5);
const wc = MC.BLOCKS[B.Water].color;
check("a lake reads as water, not as the stone under it",
  lake && lake[2] > lake[1] + 20 && lake[2] > 60 && lake[0] < shore[0],
  "lake " + lake.join(",") + " vs shore " + shore.join(","));
check("deep water is darker than shallow water",
  (() => {
    for (let x = 4; x <= 7; x++) for (let z = 4; z <= 7; z++) w.setRaw(x, 12, z, B.Water);
    m.markChunk(0, 0); m.sync(w, 8, 8);
    const deep = px(m, 5, 5);
    return deep[2] < lake[2];
  })(), "two deep " + lake[2] + " -> three deep " + (px(m, 5, 5) || [0, 0, 0, 0])[2]);

// ---- following the player ----
const before = px(m, 5, 5), painted = m.stats.painted;
m.focusOn(12, 8);
const after = px(m, 5, 5);
check("the map follows the player by moving pixels, not by repainting",
  m.stats.painted === painted && after && Math.abs(after[2] - before[2]) <= 1,
  "painted " + painted + " -> " + m.stats.painted + " | cell 5,5 " + before.join(",") + " -> " + after.join(","));
check("the cells that scrolled in are the ones marked dirty again",
  (() => {
    let dirtyEdge = 0, dirtyNear = 0;
    const half = m.size >> 1;
    for (let i = 0; i < m.dirty.length; i++) {
      if (m.dirty[i] !== 1) continue;
      const d = Math.max(Math.abs((i % m.size) - half), Math.abs(((i / m.size) | 0) - half));
      if (d >= half - 4) dirtyEdge++; else if (d <= 20) dirtyNear++;
    }
    return dirtyNear === 0 && dirtyEdge > 0;
  })(), "after a " + m.stats.shifts + "-cell shift: " + (m.stats.painted - painted) + " repainted, the near field clean, the scrolled-in band dirty");

// ---- what a chunk load costs ----
const m2 = new MC.Minimap({});
m2.focusOn(8, 8);
check("a chunk inside the window marks its 256 cells, one outside marks none",
  m2.markChunk(0, 0) === 256 && m2.markChunk(40, 40) === 0, "256 / 0");
{
  // A chunk off the z axis marks its own rows. markChunk used to step z by the
  // world's chunk count (D.CZ, 8) instead of the chunk size (D.CS, 16), so chunk
  // (1,2) marked rows 16..31 - somebody else's chunk - and its own stayed stale.
  const mz = new MC.Minimap({});
  mz.focusOn(24, 40);
  mz.dirty.fill(0);
  mz.markChunk(1, 2);
  const isDirty = (x, z) => { const i = mz.index(x, z); return i >= 0 && mz.dirty[i >> 2] === 1; };
  let inside = 0, outside = 0;
  for (let x = 0; x < 64; x++) for (let z = 0; z < 64; z++) {
    if (!isDirty(x, z)) continue;
    if (x >= 16 && x < 32 && z >= 32 && z < 48) inside++; else outside++;
  }
  check("a chunk off the z axis marks its own 256 cells and nobody else's",
    inside === 256 && outside === 0, inside + " inside chunk (1,2), " + outside + " outside (expect 256 / 0)");
}
const m3 = new MC.Minimap({ budget: 100 });
m3.focusOn(8, 8);
const did = m3.sync(w, 8, 8);
check("a sync paints what it is told to and no more", did <= 100 && did > 0, did + " cells with a budget of 100");
check("the middle of the map is filled before the edges",
  (() => {
    const near = px(m3, 9, 8), far = px(m3, 8 + 60, 8);
    return near && near[3] === 255 && (!far || far[3] === 0);
  })(), "one step from the player painted, sixty steps out still empty");

// ---- the compass ----
const b0 = MC.bearing(0), b1 = MC.bearing(-Math.PI / 2), b2 = MC.bearing(Math.PI / 2), b3 = MC.bearing(Math.PI);
check("the bearing is the heading, clockwise from the top of the map",
  b0.deg === 0 && b0.name === "N" && Math.abs(b1.deg - 90) < 1e-9 && b1.name === "E" &&
  Math.abs(b2.deg - 270) < 1e-9 && b2.name === "W" && Math.abs(b3.deg - 180) < 1e-9 && b3.name === "S",
  "yaw 0 " + b0.name + " | -90 " + b1.name + " | +90 " + b2.name + " | 180 " + b3.name);
check("the bearing wraps instead of running off",
  MC.bearing(-7 * Math.PI).deg >= 0 && MC.bearing(-7 * Math.PI).deg < 360,
  "yaw -7pi -> " + MC.bearing(-7 * Math.PI).deg.toFixed(1) + " deg");

// A generated world, because the point of the map is the world the player has.
const gen = new MC.World(4242, true);
for (let cx = -2; cx <= 2; cx++) for (let cz = -2; cz <= 2; cz++) gen.ensure(cx, cz);
const gm = new MC.Minimap({});
gm.focusOn(0, 0);
gm.sync(gen, 0, 0);
gm.sync(gen, 0, 0); gm.sync(gen, 0, 0);
let seen = 0, hues = new Set();
for (let x = -14; x <= 14; x += 2) for (let z = -14; z <= 14; z += 2) {
  const p = px(gm, x, z);
  if (p && p[3] === 255) { seen++; hues.add((p[0] >> 5) + "," + (p[1] >> 5) + "," + (p[2] >> 5)); }
}
check("a generated world paints a varied map, not one flat colour",
  seen > 200 && hues.size >= 6, seen + " cells, " + hues.size + " colour families");

// The player's position is fractional and the map is a byte buffer. The first
// version floored the focus but swept the rings with the raw floats, so every
// painted pixel landed a few bytes off its slot: alphas turned into colours and
// colours into alphas. This is the check that would have caught it.
const fm = new MC.Minimap({});
fm.sync(gen, 0.37, -11.62);
for (let i = 0; i < 6; i++) fm.sync(gen, 0.37 + i * 0.11, -11.62 - i * 0.07);
const WATER = MC.BY_NAME.Water;
function expect(world, x, z) {
  const y = world.topAt(x, z);
  if (y < 0) return [0, 0, 0, 0];
  let id = world.get(x, y, z), depth = 0;
  if (world.get(x, y + 1, z) === WATER) {
    id = WATER; depth = 1;
    while (depth < 4 && world.get(x, y + 1 + depth, z) === WATER) depth++;
  }
  const c = MC.BLOCKS[id].color;
  let r = c[0] * 255, g = c[1] * 255, b = c[2] * 255;
  if (depth) { const t = 1 - (depth - 1) * 0.18; r *= t; g *= t; b *= t; }
  const s = 0.62 + 0.38 * Math.min(1, Math.max(0, (y - 4) / (D.H - 8)));
  return [Math.min(255, Math.round(r * s)), Math.min(255, Math.round(g * s)), Math.min(255, Math.round(b * s)), 255];
}
let bad = 0, cmp = 0, firstBad = "";
for (let x = -20; x <= 20; x++) for (let z = -32; z <= 12; z++) {
  const p = px(fm, x, z);
  if (!p || p[3] === 0) continue;
  const e = expect(gen, x, z);
  cmp++;
  if (p[3] !== 255 || Math.abs(p[0] - e[0]) > 1 || Math.abs(p[1] - e[1]) > 1 || Math.abs(p[2] - e[2]) > 1) {
    bad++;
    if (!firstBad) firstBad = "cell " + x + "," + z + " got " + p.join(",") + " want " + e.join(",");
  }
}
check("a fractional player position still paints whole pixels",
  cmp > 300 && bad === 0, bad + " wrong of " + cmp + (firstBad ? " | " + firstBad : ""));
// ---- NF-16: where a mark lands on the canvas ----
// markerAt is the only part of the marker drawing that is not a canvas call, so
// it is the part that can be asserted on: the pin has to sit on its own cell,
// and a cell off the window has to be nothing at all rather than a pin that
// wrapped around to the other side.
const pm = new MC.Minimap({});
pm.sync(gen, 0.4, -11.6);
const pl = { pos: [0.4, 31, -11.6] };
const mid = pm.markerAt(pl, 0, -12);
const far = pm.markerAt(pl, 0, -12 - pm.size);
check("a mark under the player lands in the middle of the map",
  mid && Math.abs(mid.px - (pm.size >> 1)) <= 1 && Math.abs(mid.py - (pm.size >> 1)) <= 1,
  "centre is " + (pm.size >> 1) + ", mark at " + (mid ? mid.px + "," + mid.py : "nowhere"));
check("a mark outside the window is no mark at all",
  far === null, "a mark " + pm.size + " cells out -> " + JSON.stringify(far));
const east = pm.markerAt(pl, 6, -12);
check("a mark six cells east is six pixels right and not six up",
  east && east.px - mid.px === 6 && east.py === mid.py,
  "centre " + mid.px + "," + mid.py + " | east " + (east ? east.px + "," + east.py : "nowhere"));
// The buffer scrolls when the player walks; the pin must stay on its cell, which
// means its canvas position has to move by the same amount the player did.
pm.sync(gen, 6.4, -11.6);
const pl2 = { pos: [6.4, 31, -11.6] };
const moved = pm.markerAt(pl2, 0, -12);
check("a mark stays on its cell as the map scrolls under it",
  moved && mid.px - moved.px === 6 && moved.py === mid.py,
  "walked 6 east: pin " + mid.px + " -> " + (moved ? moved.px : "?") + " (want -6)");

check("index() refuses a fractional cell instead of truncating it",
  fm.index(0.5, -11) === -1 && fm.index(0, -11.25) === -1 && fm.index(0, -11) >= 0,
  "0.5 -> " + fm.index(0.5, -11) + " | -11.25 -> " + fm.index(0, -11.25));

report();
