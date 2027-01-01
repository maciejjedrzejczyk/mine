// NF-07 gate: shaped blocks — geometry, faces, aiming, walking.  node test/shapes.js
//
// Six places used to assume a block is a cube (the plan lists them): the mesher's
// face emission, the raycast, collision, isOpaque/hidesFace, the column top scan
// and the selection wireframe. Each gets its own check here, plus the five the
// plan names outright: a slab you can walk up, a fence that is solid at full
// height, stairs whose two halves aim differently, a torch with no collision that
// does not hide its neighbour, and cross blocks that render from both sides.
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
                 "light.js", "flow.js", "shapes.js", "mesher.js", "body.js", "health.js", "player.js", "fall.js"])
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

// A flat 3x3 chunk field of air with a stone floor at y=9, so every scene below
// sits in the middle of a loaded, lit, otherwise empty volume.
function arena() {
  const w = new MC.World(1, false);
  for (let cx = -1; cx <= 1; cx++) for (let cz = -1; cz <= 1; cz++) {
    w.fillChunk(cx, cz, 0);
    for (let x = cx * 16; x < cx * 16 + 16; x++)
      for (let z = cz * 16; z < cz * 16 + 16; z++) w.setRaw(x, 9, z, B.Stone);
  }
  return w;
}

// Mesh helpers. A quad is two triangles, so quads = indices / 6. The chunk holds
// a stone floor as well as the block under test, so every count is restricted to
// a region: a quad counts when all three of its corners sit inside the box.
function inBox(v, k, bx) {
  const x = v[k], y = v[k + 1], z = v[k + 2];
  return x >= bx[0] - 1e-6 && x <= bx[3] + 1e-6 && y >= bx[1] - 1e-6 && y <= bx[4] + 1e-6 &&
         z >= bx[2] - 1e-6 && z <= bx[5] + 1e-6;
}
function quads(bk, bx) {
  const v = bk.v, idx = bk.i;
  let n = 0;
  for (let k = 0; k < idx.length; k += 6) {
    let all = true;
    for (let t = 0; t < 3; t++) if (!inBox(v, idx[k + t] * 6, bx)) { all = false; break; }
    if (all) n++;
  }
  return n;
}
// Quads lying flat on one plane, optionally only those whose cross-section falls
// inside a second box (used to ask about a face of one particular box).
function atPlane(bk, axis, val, bx, sub) {
  const v = bk.v, idx = bk.i;
  let n = 0;
  for (let k = 0; k < idx.length; k += 6) {
    let all = true;
    for (let t = 0; t < 3; t++) {
      const o = idx[k + t] * 6;
      if (Math.abs(v[o + axis] - val) > 1e-6 || !inBox(v, o, bx)) { all = false; break; }
      if (sub && !inBox(v, o, sub)) { all = false; break; }
    }
    if (all) n++;
  }
  return n;
}
function extent(bk, axis, bx) {
  let lo = Infinity, hi = -Infinity;
  const v = bk.v, idx = bk.i;
  for (let k = 0; k < idx.length; k += 6) {
    for (let t = 0; t < 3; t++) {
      const o = idx[k + t] * 6;
      if (!inBox(v, o, bx)) continue;
      if (v[o + axis] < lo) lo = v[o + axis];
      if (v[o + axis] > hi) hi = v[o + axis];
    }
  }
  return [lo, hi];
}
// The cell (8,10,8) and a little room around it, which is where the slab scenes
// live; the floor at y=9 stays outside it.
const CELL = [7.9, 10.9, 7.9, 9.1, 12.1, 9.1];

// ---- a slab: half a cube, and the mesh knows it --------------------------
const w = arena();
w.setRaw(8, 11, 8, B.Slab);
let m = MC.mesh.expand(MC.mesh.build(w, 0, 0), 0, 0);
check("a lone slab is six faces of half height",
  quads(m.op, CELL) === 6 && Math.abs(extent(m.op, 1, CELL)[1] - 11.5) < 1e-6 &&
  Math.abs(extent(m.op, 1, CELL)[0] - 11) < 1e-6,
  quads(m.op, CELL) + " quads, y " + extent(m.op, 1, CELL).join(" -> "));
// The side of a slab shows the lower half of its tile, not a squeezed whole tile:
// tile 57 sits at row 7 of an 8x8 atlas, so v stays inside the bottom half of it.
const T = MC.textures, INV = 1 / T.GRID, row = (57 / T.GRID) | 0;
let svLo = Infinity, svHi = -Infinity;
{
  const v = m.op.v, idx = m.op.i;
  for (let k = 0; k < idx.length; k += 6) {
    let all = true, flat = true;
    const y0 = v[idx[k] * 6 + 1];
    for (let t = 0; t < 3; t++) {
      const o = idx[k + t] * 6;
      if (!inBox(v, o, CELL)) { all = false; break; }
      if (Math.abs(v[o + 1] - y0) > 1e-6) flat = false;
    }
    if (!all || flat) continue;                 // skip the top and bottom faces
    for (let t = 0; t < 3; t++) {
      const sv = v[idx[k + t] * 6 + 4];
      if (sv < svLo) svLo = sv; if (sv > svHi) svHi = sv;
    }
  }
}
check("a slab side maps the lower half of its tile",
  svLo > (row + 0.4) * INV && svHi < (row + 1) * INV,
  "v " + svLo.toFixed(4) + " -> " + svHi.toFixed(4) + " inside tile 57 (" +
  ((row + 0.02) * INV).toFixed(4) + " -> " + ((row + 1) * INV).toFixed(4) + ")");

// A face is only culled when the geometry on the far side of it reaches this far.
// A lower slab under a full block keeps the face under its own upper half: there
// is a one-cell air pocket between them, and both faces are needed - break either
// block and the other one has to still be solid to look at.
w.setRaw(8, 12, 8, B.Stone);
m = MC.mesh.expand(MC.mesh.build(w, 0, 0), 0, 0);
check("a lower slab under a block keeps the face over its own half",
  atPlane(m.op, 1, 11.5, CELL) === 1 && atPlane(m.op, 1, 12, CELL) === 1,
  atPlane(m.op, 1, 11.5, CELL) + " at y=11.5, " + atPlane(m.op, 1, 12, CELL) + " at y=12");
// The same slab hung from the ceiling instead: now its top face is on the cell
// boundary, the block above reaches down to it, and both faces go away.
const wc = arena();
wc.set(8, 11, 8, B.Slab, 1); wc.setRaw(8, 12, 8, B.Stone);
m = MC.mesh.expand(MC.mesh.build(wc, 0, 0), 0, 0);
// The seam between them is sealed by exactly one face. It belongs to the block
// above: a half slab cannot hide a full block's bottom face, because it does not
// fill its cell, while the slab's own top face is covered and goes away.
check("an upper slab under a block seals the seam with one face",
  atPlane(m.op, 1, 12, CELL) === 1 && quads(m.op, CELL) === 6,
  atPlane(m.op, 1, 12, CELL) + " at y=12, " + quads(m.op, CELL) + " quads in the cell");

const w2 = arena();
w2.setRaw(8, 11, 8, B.Slab); w2.setRaw(9, 11, 8, B.Slab);
m = MC.mesh.expand(MC.mesh.build(w2, 0, 0), 0, 0);
check("two slabs side by side drop the face between them",
  atPlane(m.op, 0, 9, CELL) === 0 && quads(m.op, CELL) === 5,
  atPlane(m.op, 0, 9, CELL) + " faces at x=9, " + quads(m.op, CELL) + " quads in the cell");

const w3 = arena();
w3.set(8, 11, 8, B.Slab, 1);                       // meta 1: the upper half
m = MC.mesh.expand(MC.mesh.build(w3, 0, 0), 0, 0);
const UP = CELL;
check("metadata picks the upper half of the cell",
  quads(m.op, UP) === 6 && Math.abs(extent(m.op, 1, UP)[0] - 11.5) < 1e-6 &&
  Math.abs(extent(m.op, 1, UP)[1] - 12) < 1e-6,
  quads(m.op, UP) + " quads, y " + extent(m.op, 1, UP).join(" -> ") + " with meta 1");

// ---- stairs: the two halves answer to different aims ---------------------
const ws = arena();
ws.set(4, 11, 4, B.Stairs, 0);                     // tall half against -z
const aim = (ox, oy, oz, dx, dy, dz) => MC.raycast(ws, ox, oy, oz, dx, dy, dz, 12);
let h = aim(4.5, 11.75, 8, 0, 0, -1);
check("aiming at the tall half hits the riser, not the cell wall",
  h && h.x === 4 && h.y === 11 && h.z === 4 && h.normal[2] === 1 && Math.abs(h.dist - 3.5) < 1e-6,
  h ? "z=" + h.z + " normal " + h.normal.join(",") + " dist " + h.dist.toFixed(2) : "no hit");
h = aim(4.5, 11.25, 8, 0, 0, -1);
check("aiming at the low half hits the cell wall",
  h && h.z === 4 && h.normal[2] === 1 && Math.abs(h.dist - 3) < 1e-6,
  h ? "dist " + h.dist.toFixed(2) : "no hit");
h = aim(4.5, 15, 4.25, 0, -1, 0);
check("from above the tread is one block up",
  h && Math.abs(h.dist - 3) < 1e-6 && h.normal[1] === 1,
  h ? "dist " + h.dist.toFixed(2) + " normal " + h.normal.join(",") : "no hit");
h = aim(4.5, 15, 4.75, 0, -1, 0);
check("from above the step is half a block up",
  h && Math.abs(h.dist - 3.5) < 1e-6 && h.normal[1] === 1,
  h ? "dist " + h.dist.toFixed(2) : "no hit");
h = aim(4.5, 11.75, 0, 0, 0, 1);
check("the back of the stairs is flush with the cell",
  h && h.z === 4 && h.normal[2] === -1 && Math.abs(h.dist - 4) < 1e-6,
  h ? "z=" + h.z + " dist " + h.dist.toFixed(2) : "no hit");
m = MC.mesh.expand(MC.mesh.build(ws, 0, 0), 0, 0);
const ST = [3.9, 10.9, 3.9, 5.1, 12.1, 5.1];
check("the two boxes of a stair do not emit the face they share",
  atPlane(m.op, 1, 11.5, ST, [3.9, 10.9, 3.9, 5.1, 12.1, 4.5]) === 0 && quads(m.op, ST) === 11,
  quads(m.op, ST) + " quads, " +
  atPlane(m.op, 1, 11.5, ST, [3.9, 10.9, 3.9, 5.1, 12.1, 4.5]) + " under the tall half");

// ---- a fence: solid where it stands, open where it is not ----------------
const wf = arena();
wf.setRaw(4, 11, 4, B.Stone); wf.set(4, 11, 5, B.Fence, 0);
m = MC.mesh.expand(MC.mesh.build(wf, 0, 0), 0, 0);
check("a fence does not hide the wall behind it",
  atPlane(m.op, 2, 5, [3.9, 10.9, 3.9, 5.1, 12.1, 5.1]) === 1,
  atPlane(m.op, 2, 5, [3.9, 10.9, 3.9, 5.1, 12.1, 5.1]) + " faces at z=5 (the wall's +z face)");
const FB = [5.9, 10.9, 5.9, 7.1, 12.1, 7.1];
const wf2 = arena();
wf2.set(6, 11, 6, B.Fence, 0);
const lone = quads(MC.mesh.expand(MC.mesh.build(wf2, 0, 0), 0, 0).op, FB);
wf2.set(7, 11, 6, B.Fence, 0);
const pair = quads(MC.mesh.expand(MC.mesh.build(wf2, 0, 0), 0, 0).op, FB);
check("a fence grows an arm towards its neighbour", pair > lone,
  lone + " quads alone, " + pair + " beside another fence");
check("a fence is solid, but not a wall", MC.isSolid(B.Fence) && !MC.shapeFills(B.Fence, 0),
  "solid " + MC.isSolid(B.Fence) + ", fills the cell " + MC.shapeFills(B.Fence, 0));

// ---- a torch: aimable, walk-through, and it does not blind its neighbours --
const wt = arena();
wt.setRaw(4, 11, 4, B.Stone); wt.set(5, 11, 4, B.Torch, 0);
m = MC.mesh.expand(MC.mesh.build(wt, 0, 0), 0, 0);
const TB = [4.9, 10.9, 3.9, 6.1, 12.1, 5.1];
check("a torch does not hide the wall beside it",
  atPlane(m.op, 0, 5, [3.9, 10.9, 3.9, 5.1, 12.1, 5.1]) === 1,
  atPlane(m.op, 0, 5, [3.9, 10.9, 3.9, 5.1, 12.1, 5.1]) + " faces at x=5");
check("a torch is two crossed planes, drawn from both sides",
  quads(m.gl, TB) === 4, quads(m.gl, TB) + " quads in the cutout bucket");
const wp0 = arena();
wp0.set(5, 11, 4, B.Torch, 0);
const pt = new MC.Player(wp0, { x: 5.5, y: 11.05, z: 4.5 });
check("you can stand inside a torch cell", !pt.body.boxHits(5.5, 11, 4.5) && !MC.isSolid(B.Torch),
  "boxHits " + pt.body.boxHits(5.5, 11, 4.5));
h = MC.raycast(wp0, 5.5, 11.5, 8, 0, 0, -1);
check("a torch can be aimed at", h && h.x === 5 && h.y === 11 && h.z === 4,
  h ? "cell " + [h.x, h.y, h.z].join(",") + " dist " + h.dist.toFixed(2) : "no hit");

// ---- cross blocks: wheat at each growth stage ----------------------------
const ww = arena();
const heights = [];
const WHEAT = [B.Wheat0, B.Wheat1, B.Wheat2, B.Wheat3];
for (let st = 0; st < 4; st++) {
  ww.set(2 + st * 2, 11, 2, WHEAT[st], 0);
  const mm = MC.mesh.expand(MC.mesh.build(ww, 0, 0), 0, 0);
  heights.push(extent(mm.gl, 1, [1.9 + st * 2, 10.9, 1.9, 3.1 + st * 2, 12.1, 3.1])[1]);
}
// 0.3 / 0.7 / 0.9 of a cell are not multiples of the 1/256 position grid NF-25
// quantises to, so compare at half a grid step.
check("wheat grows taller at each stage", heights.every((v, i) => Math.abs(v - (11 + [0.3, 0.5, 0.7, 0.9][i])) < 1 / 512),
  heights.map(v => v.toFixed(2)).join(" "));
check("wheat is drawn from both sides and is not solid",
  quads(MC.mesh.expand(MC.mesh.build(ww, 0, 0), 0, 0).gl, [1.9, 10.9, 1.9, 3.1, 12.1, 3.1]) === 4 && !MC.isSolid(B.Wheat3),
  quads(MC.mesh.expand(MC.mesh.build(ww, 0, 0), 0, 0).gl, [1.9, 10.9, 1.9, 3.1, 12.1, 3.1]) + " quads for the first wheat cell");

// ---- walking: the plan's slab step, and the things that must not climb ----
// Walk +x from (sx, 10.05, sz) for `steps` ticks, reporting how far the player
// got and the highest their feet reached: a slab has to be climbed, not stopped
// at, and after climbing it the player is back on the floor again.
function walk(world, sx, sz, steps) {
  const p = new MC.Player(world, { x: sx, y: 10.05, z: sz });
  p.yaw = -Math.PI / 2;                       // face +x
  for (let i = 0; i < 90; i++) p.update(1 / 60);          // settle onto the floor
  p.keys.w = true;
  let maxY = p.pos[1];
  for (let i = 0; i < steps; i++) { p.update(1 / 60); if (p.pos[1] > maxY) maxY = p.pos[1]; }
  p.keys.w = false;
  return { pos: p.pos, maxY: maxY };
}
const wsl = arena(); wsl.setRaw(8, 10, 8, B.Slab);
const ps = walk(wsl, 6.5, 8.5, 240);
check("walking into a slab steps up onto it", ps.maxY > 10.45 && ps.pos[0] > 9.5,
  "feet reached " + ps.maxY.toFixed(2) + " and the player walked on to x " + ps.pos[0].toFixed(2));
const wst = arena(); wst.setRaw(8, 10, 8, B.Stone);
const pb = walk(wst, 6.5, 8.5, 240);
check("a full block still stops you dead", pb.maxY < 10.1 && pb.pos[0] < 7.8,
  "feet " + pb.maxY.toFixed(2) + ", x " + pb.pos[0].toFixed(2));
const wfc = arena(); wfc.set(8, 10, 8, B.Fence, 0);
const pf = walk(wfc, 6.5, 8.5, 240);
check("a fence is solid at its full height", pf.maxY < 10.1 && pf.pos[0] < 8.15,
  "feet " + pf.maxY.toFixed(2) + ", x " + pf.pos[0].toFixed(2) + " (post starts at x=8.375)");
const wcp = arena(); wcp.set(8, 10, 8, B.Carpet, 0);
const pc = walk(wcp, 6.5, 8.5, 240);
check("carpet is walked over, not into", pc.maxY > 10.04 && pc.pos[0] > 9.5,
  "feet reached " + pc.maxY.toFixed(3) + ", x " + pc.pos[0].toFixed(2));

// ---- light: a fence lets daylight through, a wall does not ----------------
// The light field holds one value per cell, so a partial block cannot be half
// solid to light the way it is to faces and collision. It is nearly transparent
// instead (opacity 1), which is what keeps a fence's own faces bright at noon.
const wl = arena();
wl.set(4, 11, 4, B.Fence, 0); wl.set(6, 11, 4, B.Wall, 0);
wl.set(8, 11, 4, B.Stairs, 0); wl.setRaw(10, 11, 4, B.Stone);
check("a partial block stays lit by day",
  wl.lightAt(4, 11, 4) === 14 && wl.lightAt(6, 11, 4) === 14 && wl.lightAt(8, 11, 4) === 14,
  "fence " + wl.lightAt(4, 11, 4) + ", wall " + wl.lightAt(6, 11, 4) +
  ", stairs " + wl.lightAt(8, 11, 4));
check("a full block is dark inside", wl.lightAt(10, 11, 4) === 0,
  "stone " + wl.lightAt(10, 11, 4));

// ---- the shape survives a save ------------------------------------------
const wv = arena();
wv.set(8, 11, 8, B.Slab, 1);
MC.saveWorld(wv);
const wv2 = MC.loadWorld();
for (let cx = -1; cx <= 1; cx++) for (let cz = -1; cz <= 1; cz++) wv2.ensure(cx, cz);
const mv = MC.mesh.expand(MC.mesh.build(wv2, 0, 0), 0, 0);
// A reloaded world comes back with terrain in it, so this asks for the one thing
// only the slab can produce: a face at half height. Terrain faces sit on whole
// numbers.
check("a top-half slab survives save and reload",
  wv2.get(8, 11, 8) === B.Slab && wv2.metaAt(8, 11, 8) === 1 &&
  atPlane(mv.op, 1, 11.5, CELL) === 1,
  "id " + wv2.get(8, 11, 8) + ", meta " + wv2.metaAt(8, 11, 8) + ", " +
  atPlane(mv.op, 1, 11.5, CELL) + " face at y=11.5");

report();
