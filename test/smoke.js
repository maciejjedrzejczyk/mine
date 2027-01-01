// headless smoke test: node test/smoke.js
const fs = require("fs"), path = require("path"), vm = require("vm");

const fakeCanvas = {
  width: 0, height: 0,
  getContext() {
    return {
      createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(16 * 16 * 4) }),
      imageSmoothingEnabled: true
    };
  }
};
const sandbox = {
  console, setTimeout, clearTimeout, performance,
  document: { createElement: () => fakeCanvas, readyState: "complete", addEventListener() {}, getElementById: () => null, body: { appendChild() {} } },
  localStorage: (() => { const s = {}; return { getItem(k) { return s[k] || null; }, setItem(k, v) { s[k] = v; }, removeItem(k) { delete s[k]; } }; })(),
  addEventListener() {}, innerWidth: 800, innerHeight: 600, devicePixelRatio: 1,
  requestAnimationFrame() {}
};
sandbox.window = sandbox;
vm.createContext(sandbox);

for (const f of ["util.js", "blocks.js", "audio.js", "textures.js", "noise.js", "gen-core.js", "clock.js", "weather.js","world.js", "light.js", "flow.js", "shapes.js", "mesher.js", "body.js", "health.js", "player.js", "fall.js", "undo.js"]) {
  const p = path.join(__dirname, "..", "js", f);
  vm.runInContext(fs.readFileSync(p, "utf8"), sandbox, { filename: f });
}

const MC = sandbox.MC;

// ---- T-01 (F-10): the suite must be able to fail ----
// Before this, every line below printed "ok" or "FAIL" as free text and the
// process always exited 0, so a regression was only caught by a human reading
// the log. `check` is the single way to assert: it counts, it labels, and a
// non-zero count sets process.exitCode. Informational prints stay console.log.
let CHECKS = 0, FAILS = 0;
function check(name, cond, detail) {
  CHECKS++;
  cond = !!cond;
  if (!cond) FAILS++;
  console.log((cond ? "ok   " : "FAIL ") + name +
    (detail === undefined || detail === "" ? "" : " | " + detail));
  return cond;
}
function near(v, want, eps) { return Math.abs(v - want) <= (eps === undefined ? 0.005 : eps); }
function nm(id) { return (id && MC.BLOCKS[id]) ? MC.BLOCKS[id].name : "Air"; }
function report() {
  console.log("\n" + (FAILS ? "RESULT FAIL " + FAILS + " of " + CHECKS + " checks"
                            : "RESULT PASS " + CHECKS + " checks"));
  if (FAILS) process.exitCode = 1;
}

const t0 = Date.now();
const w = new MC.World(12345);
console.log("gen ms:", Date.now() - t0);

const counts = {};
for (const c of w.active) for (let i = 0; i < c.data.length; i++) counts[c.data[i]] = (counts[c.data[i]] || 0) + 1;
console.log("block histogram (over " + w.active.length + " loaded chunks):", counts);

const spawn = w.spawn();
console.log("spawn:", spawn, "block under:", w.get(Math.floor(spawn.x), Math.floor(spawn.y) - 1, Math.floor(spawn.z)));

let verts = 0, tris = 0, maxIdx = 0, t1 = Date.now();
for (const c of w.active) {
  const b = MC.mesh.expand(MC.mesh.build(w, c.cx, c.cz), c.cx, c.cz);
  for (const k of ["op", "wa", "gl"]) {
    verts += b[k].v.length / 6;
    tris += b[k].i.length / 3;
    for (const i of b[k].i) maxIdx = Math.max(maxIdx, i);
    for (const v of b[k].v) if (!isFinite(v)) throw new Error("NaN vertex");
  }
}
console.log("mesh ms:", Date.now() - t1, "verts:", verts, "tris:", tris, "maxIdx:", maxIdx);

// raycast straight down from above spawn should hit the ground
const hit = MC.raycast(w, spawn.x, spawn.y + 3, spawn.z, 0, -1, 0, 20);
console.log("raycast down:", hit);

// physics: drop the player and let it settle
const p = new MC.Player(w, { x: spawn.x, y: spawn.y + 4, z: spawn.z });
for (let i = 0; i < 240; i++) p.update(1 / 60);
console.log("after fall:", p.pos.map(v => +v.toFixed(2)), "onGround:", p.onGround);
p.keys.w = true; p.keys.space = true;
for (let i = 0; i < 240; i++) p.update(1 / 60);
console.log("after walk/jump:", p.pos.map(v => +v.toFixed(2)), "onGround:", p.onGround);

// ---- F-19: two ways to sprint, and sneaking outranks both ----
{
  const sp = new MC.Player(w, w.spawn());
  sp.keys.w = true;
  sp.sprintTapped = true;  sp.update(0); const fromTap = sp.sprint;
  sp.sprintTapped = false; sp.keys.ctrl = true; sp.update(0); const fromCtrl = sp.sprint;
  sp.keys.ctrl = false;    sp.update(0); const neither = sp.sprint;
  sp.keys.shift = true;    sp.sprintTapped = true; sp.update(0); const sneaking = sp.sprint;
  const speed = sp.sprint ? 1.7 : 4.3;
  check("sprint comes from a double-tap or from Ctrl, and sneaking cancels it",
    fromTap === true && fromCtrl === true && neither === false && sneaking === false,
    "double-tap " + fromTap + " | Ctrl " + fromCtrl + " | neither " + neither +
    " | Ctrl+shift " + sneaking + " | MC.SPRINT_TAP_MS " + MC.SPRINT_TAP_MS);
}

// break + place
if (hit) {
  w.set(hit.x, hit.y, hit.z, 0);
  const h2 = MC.raycast(w, spawn.x, spawn.y + 3, spawn.z, 0, -1, 0, 20);
  console.log("after break, next hit:", h2);
}

// ---- generation is deterministic and order-independent (Stage 2 gate) ----
{
  const A = new MC.World(4242, false), B = new MC.World(4242, false);
  A.ensure(3, 3); A.ensure(0, 0);          // far chunk first
  B.ensure(0, 0); B.ensure(3, 3);          // ... and the other way round
  const a = A.chunkAt(0, 0), b = B.chunkAt(0, 0);
  let d1 = 0;
  for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) d1++;
  let d2 = 0;
  const rr = MC.rng(7);
  for (let k = 0; k < 500; k++) {
    const x = 3 * 16 + (rr() * 16 | 0), z = 3 * 16 + (rr() * 16 | 0), y = rr() * 64 | 0;
    if (A.get(x, y, z) !== B.get(x, y, z)) d2++;
  }
  // negative coords: (-2,1) generated next to other chunks vs. on its own
  const C = new MC.World(4242, false); C.ensure(0, 0); C.ensure(-1, 1); C.ensure(-2, 1);
  const D = new MC.World(4242, false); D.ensure(-2, 1);
  let d3 = 0;
  for (let z = -32; z < -16; z++) for (let x = -32; x < -16; x++)
    for (let y = 0; y < 64; y += 3) if (C.get(x, y, z) !== D.get(x, y, z)) d3++;
  const cC = C.chunkAt(-2, 1), cD = D.chunkAt(-2, 1);
  let d4 = 0;
  for (let i = 0; i < cC.data.length; i++) if (cC.data[i] !== cD.data[i]) d4++;
  check("generation is deterministic + order-independent",
    !(d1 || d2 || d3 || d4),
    "order diffs " + d1 + " | 500 samples in (3,3) " + d2 +
    " | negative-coord get diffs " + d3 + " | chunk(-2,1) voxel diffs " + d4);
}

// ---- a set on a chunk border must dirty the neighbour too (R2) ----
{
  const w2 = new MC.World(99, false);
  w2.ensure(0, 0); w2.ensure(-1, 0); w2.ensure(1, 0);
  for (const c of w2.active) c.dirty = false;
  w2.set(0, 5, 0, MC.BY_NAME.Brick);          // local x === 0 -> cx-1 must dirty
  w2.set(15, 5, 3, MC.BY_NAME.Brick);         // local x === 15 -> cx+1 must dirty
  const dirty = w2.active.map(c => c.cx + "," + c.cz + (c.dirty ? "*" : "")).join(" ");
  check("border dirtying", [-1, 0, 1].every(cx => { const c = w2.chunkAt(cx, 0); return c && c.dirty; }),
    dirty + " (expect -1,0* 0,0* 1,0*)");
}

// ---- a voxel on both borders must dirty the diagonal as well (F-14) ----
{
  const w3 = new MC.World(99, false);
  for (let cx = -1; cx <= 0; cx++) for (let cz = -1; cz <= 0; cz++) w3.ensure(cx, cz);
  for (const c of w3.active) c.dirty = false;
  w3.set(0, 5, 0, MC.BY_NAME.Brick);          // local (0, y, 0): the shared corner
  const four = [[0, 0], [-1, 0], [0, -1], [-1, -1]];
  const miss = four.filter(([cx, cz]) => { const c = w3.chunkAt(cx, cz); return !c || !c.dirty; })
    .map(([cx, cz]) => cx + "," + cz);
  check("corner dirtying reaches the diagonal chunk", miss.length === 0,
    "not dirtied: " + (miss.join(" ") || "none") + " (expect 0,0 -1,0 0,-1 -1,-1)");
}

// ---- per-chunk index range stays inside Uint16 (R11) ----
check("maxIdx < 65536", maxIdx < 65536, String(maxIdx));

// ---- save format v3: save, reload, assert edits restored (Stage 4 gate) ----
{
  const w3 = new MC.World(7777, false);
  w3.ensure(0, 0);
  w3.set(5, 10, 5, MC.BY_NAME.Brick);
  w3.set(8, 20, 3, MC.BY_NAME.Planks);
  w3.set(-3, 15, 7, MC.BY_NAME.Sand);  // negative chunk coord
  MC.saveWorld(w3);
  const w3r = MC.loadWorld();
  // chunksLoaded should be small, not 64 (no eager generation)
  check("v3 loads lazily", w3r.loadedCount() <= 4, w3r.loadedCount() + " chunks (expect small, not 64)");
  // Ensure the edited chunks and verify edits restored
  w3r.ensure(0, 0); w3r.ensure(-1, 0);
  const g1 = w3r.get(5, 10, 5);
  const g2 = w3r.get(8, 20, 3);
  const g3 = w3r.get(-3, 15, 7);
  check("v3 round-trip", g1 === MC.BY_NAME.Brick && g2 === MC.BY_NAME.Planks && g3 === MC.BY_NAME.Sand,
    "brick=" + g1 + " planks=" + g2 + " sand=" + g3);
  // Clear for v2 test
  sandbox.localStorage.removeItem("mine.world.v3");
}

// ---- v2 migration test ----
{
  // Write a v2 blob by hand (old format: flat index = x + 128*(z + 128*y))
  const v2Blob = JSON.stringify({ seed: 42, edits: [[128*128*0 + 128*5 + 3, 9], [128*128*0 + 128*10 + 7, 7]] });
  sandbox.localStorage.setItem("mine.world.v2", v2Blob);
  const wm = MC.loadWorld();
  console.log("v2 migration loaded chunks:", wm.loadedCount());
  // Check that it was converted to v3 (v3 key should exist now)
  const v3raw = sandbox.localStorage.getItem("mine.world.v3");
  check("v2 migrated to v3", !!v3raw, v3raw ? "v3 key written" : "no v3 key");
  if (v3raw) {
    const v3 = JSON.parse(v3raw);
    console.log("v3 edits keys:", Object.keys(v3.edits).join(", "));
  }
  sandbox.localStorage.removeItem("mine.world.v2");
  sandbox.localStorage.removeItem("mine.world.v3");
}

// ---- edits survive across sessions (T-02 / F-01 gate) ----
// Three sessions through the localStorage save. Session 2 edits one chunk and never
// sets foot in the other; the third load has to hold all three blocks. Before the
// fix the second save wrote out only session 2's edit and the Brick vanished.
{
  const S = sandbox.localStorage;
  S.removeItem("mine.world.v3"); S.removeItem("mine.world.v2");

  const s1 = new MC.World(4242, false);
  const y1 = s1.colHeight(2, 2) - 1, y2 = s1.colHeight(100, 100) - 1;
  s1.set(2, y1, 2, MC.BY_NAME.Brick);
  s1.set(100, y2, 100, MC.BY_NAME.Glass);   // chunk 6,6: session 2 never loads it
  check("session 1 records its edits", s1.editCount === 2 && s1.edits.length === 2,
    "editCount " + s1.editCount + " | edits " + s1.edits.length + " (expect 2 / 2)");
  MC.saveWorld(s1);

  const s2 = MC.loadWorld();
  check("a loaded world puts the save's edits in its edit list",
    s2.editCount === 2 && s2.edits.length === 2,
    "editCount " + s2.editCount + " | edits.length " + s2.edits.length + " (expect 2 / 2)");
  s2.ensure(0, 0);                          // only this chunk is ever ensured
  s2.set(3, y1, 3, MC.BY_NAME.Planks);
  MC.saveWorld(s2);

  const s3 = MC.loadWorld();
  s3.ensure(0, 0);
  const a = s3.get(2, y1, 2), b = s3.get(3, y1, 3);
  s3.ensure(6, 6);
  const c = s3.get(100, y2, 100);
  check("a later save keeps an earlier session's edits",
    a === MC.BY_NAME.Brick && b === MC.BY_NAME.Planks && c === MC.BY_NAME.Glass,
    "session 1 in chunk 0,0: " + nm(a) + " (expect Brick) | session 2: " + nm(b) +
    " (expect Planks) | chunk 6,6, never ensured by session 2: " + nm(c) + " (expect Glass)");

  // (d) the count is one number, not one per reload
  const counts = [s3.editCount];
  let cur = s3;
  for (let i = 0; i < 2; i++) { MC.saveWorld(cur); cur = MC.loadWorld(); counts.push(cur.editCount); }
  check("editCount is stable across three reloads",
    counts.every(n => n === 3) && cur.editCount === cur.edits.length,
    counts.join(" -> ") + " (expect 3 every time) | edits.length " + cur.edits.length);

  // F-16: set() reports whether the voxel actually changed, so the caller can
  // skip the sound, the debris and the save for a write that never happened.
  {
    const ws = new MC.World(4242, false);
    ws.ensure(0, 0);
    const gy = ws.colHeight(5, 5) - 1, was = ws.get(5, gy, 5), n0 = ws.editCount;
    const above = ws.set(5, 64, 5, MC.BY_NAME.Brick);        // y = 64 is outside the world
    const same = ws.set(5, gy, 5, was);                      // already that value
    const real = ws.set(5, gy, 5, MC.BY_NAME.Brick);
    check("set returns whether the voxel changed",
      above === false && same === false && real === true && ws.editCount === n0 + 1,
      "y=64 -> " + above + " | same id -> " + same + " | real -> " + real +
      " | editCount " + n0 + " -> " + ws.editCount + " (expect false false true, +1)");
  }

  // an edit is re-applied when a chunk is dropped and regenerated, not just once
  const s4 = MC.loadWorld();
  s4.ensure(0, 0);
  const before = s4.get(2, y1, 2);
  s4.drop(s4.chunkAt(0, 0));
  s4.ensure(0, 0);
  check("a regenerated chunk comes back edited",
    before === MC.BY_NAME.Brick && s4.get(2, y1, 2) === MC.BY_NAME.Brick,
    "before unload " + nm(before) + " | after regenerate " + nm(s4.get(2, y1, 2)));

  S.removeItem("mine.world.v3"); S.removeItem("mine.world.v2");
}

// ---- Stage 1: edit compaction (D1) ----
{
  const wc = new MC.World(31415, false);
  wc.ensure(0, 0);
  // 10 real edits: swap the surface block for Brick. (Editing the air cell above
  // the surface would be a no-op and prove nothing.)
  const surf = [];
  for (let i = 0; i < 10; i++) {
    const x = 3 + (i % 5), z = (i / 5) | 0;
    const y = wc.colHeight(x, z) - 1;
    surf.push({ x, y, z, gen: wc.get(x, y, z) });
  }
  for (const p of surf) wc.set(p.x, p.y, p.z, MC.BY_NAME.Brick);
  // 5 of them undone again -> back to whatever the terrain generated there
  for (let i = 0; i < 5; i++) wc.set(surf[i].x, surf[i].y, surf[i].z, surf[i].gen);
  const totalEdits = wc.edits.length;
  const dropped = wc.compactEdits();
  console.log("compaction: edits before=" + totalEdits
    + " | dropped=" + dropped + " | remaining=" + wc.edits.length);
  // Last-edit-wins per position: the 5 undone positions match the generated
  // terrain and must go; the 5 bricks must survive.
  const keptOk = wc.edits.length === 5 && surf.slice(5).every(p =>
    wc.edits.some(e => e[0] === p.x && e[1] === p.y && e[2] === p.z && e[3] === MC.BY_NAME.Brick));
  check("compaction keeps real edits", keptOk, wc.edits.length + " kept of " + totalEdits);
  // Save + reload round-trip: the build must survive, the undone cells must not.
  MC.saveWorld(wc);
  const wc2 = MC.loadWorld();
  wc2.ensure(0, 0);
  let rtOk = true;
  for (let i = 5; i < 10; i++) if (wc2.get(surf[i].x, surf[i].y, surf[i].z) !== MC.BY_NAME.Brick) rtOk = false;
  for (let i = 0; i < 5; i++) if (wc2.get(surf[i].x, surf[i].y, surf[i].z) !== surf[i].gen) rtOk = false;
  check("compaction round-trip", rtOk, "bricks kept / undone cells reverted");
  // An edit in a chunk that has since been unloaded must not be thrown away.
  const wu = new MC.World(2718, false);
  wu.ensure(0, 0);
  const uy = wu.colHeight(2, 2) - 1;
  wu.set(2, uy, 2, MC.BY_NAME.Glass);
  wu.unloadFar(0, 0, -1);          // drop every chunk
  const kept = wu.compactEdits();
  check("compaction of unloaded chunks", wu.edits.length === 1, wu.edits.length + " kept (expect 1)");
  sandbox.localStorage.removeItem("mine.world.v3");
}

// ---- T-12: saving must not regenerate terrain (F-12) ----
// The old compactEdits filled a fresh terrain copy of every edited chunk, ~3 ms
// each: 36 edited chunks cost 107 ms per save, and a save fires 1.2 s after every
// edit. set() now compares against a per-chunk snapshot taken when the edit is
// made, so a save only dedupes. 100 edited chunks is the audit's gate.
{
  const ws = new MC.World(99001, false);
  for (let cz = 0; cz < 10; cz++) for (let cx = 0; cx < 10; cx++) {
    const x = cx * 16 + 3, z = cz * 16 + 3;
    ws.ensure(cx, cz);
    ws.set(x, ws.colHeight(x, z) - 1, z, MC.BY_NAME.Brick);
  }
  const t0 = process.hrtime.bigint();
  MC.saveWorld(ws);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  check("a save with 100 edited chunks stays under 10 ms", ms < 10,
    ws.edits.length + " edits across 100 chunks saved in " + ms.toFixed(1) + " ms");
  // and the snapshot must not leak: chunks with nothing left to save are forgotten
  for (const p of [[3, 3], [19, 3], [35, 3]]) ws.set(p[0], ws.colHeight(p[0], p[1]) - 1, p[1], MC.BY_NAME.Air);
  ws.compactEdits();
  check("snapshots are freed with the edits", ws._genSnap.size <= 100,
    ws._genSnap.size + " snapshots for " + ws.edits.length + " edits");
  sandbox.localStorage.removeItem("mine.world.v3");
}

// ---- Stage 1 / NF-08: the light field, through the world's own accessor ----
// test/light.js is the detailed gate for the field itself. What this section
// keeps honest is js/world.js skyAt(): the numbers below are what the mesher
// shades with, what F3 prints and what the audio cave layer decides on.
{
  const wl = new MC.World(4242, false);
  wl.ensure(0, 0);
  const surf = wl.topAt(0, 0);
  check("skyAt open sky", near(wl.skyAt(0, surf + 1, 0), 1), wl.skyAt(0, surf + 1, 0).toFixed(2) + " (expect 1.00)");
  // Inside solid rock the field is 0. The cover-count heuristic reported 0.93
  // here because it only ever looked *up* from the cell, which called the inside
  // of a hill sunlit.
  check("skyAt inside the ground is dark", wl.skyAt(0, surf - 1, 0) === 0,
    wl.skyAt(0, surf - 1, 0).toFixed(2) + " (expect 0.00: the cell is stone)");
  // a roof of exactly 5 solid blocks over one cell, in a hand-built scene
  const wr = new MC.World(1, false);
  wr.fillChunk(0, 0, 0);
  for (let y = 8; y <= 12; y++) for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) wr.setRaw(x, y, z, MC.BY_NAME.Stone);
  // The roof fills the chunk, so nothing bends in from the side and the cell
  // under it is dark. The heuristic said 0.67 because it subtracted five blocks of
  // cover from 15; light does not work that way, it goes around obstacles.
  check("skyAt under a roof that fills the chunk", wr.skyAt(5, 7, 5) === 0,
    wr.skyAt(5, 7, 5).toFixed(2) + " (expect 0.00: no way in for the light)");
  check("skyAt above the same roof", near(wr.skyAt(5, 13, 5), 1), wr.skyAt(5, 13, 5).toFixed(2) + " (expect 1.00)");
  // Punch a one-cell skylight through it and the field shows what light actually
  // does: straight down at full strength, then one level per cell sideways.
  for (let y = 8; y <= 12; y++) wr.setRaw(5, y, 5, 0);
  check("light comes straight down a one-cell shaft", near(wr.skyAt(5, 7, 5), 1),
    wr.skyAt(5, 7, 5).toFixed(2) + " (expect 1.00)");
  check("and bends, losing one level per cell", near(wr.skyAt(6, 7, 5), 14 / 15) && near(wr.skyAt(7, 7, 5), 13 / 15),
    wr.skyAt(6, 7, 5).toFixed(2) + " / " + wr.skyAt(7, 7, 5).toFixed(2) + " (expect 0.93 / 0.87)");
  // A column solid all the way to the ceiling. The heuristic got both ends of this
  // wrong in opposite directions, and before the openLevel fix (js/world.js) it
  // reported *open sky* for every cell buried inside the column - which is how
  // NF-12's cave layer finally noticed it. The field is right at both ends.
  wr.fillChunk(3, 0, 0);
  for (let y = 20; y < MC.DIMS.H; y++) wr.setRaw(5, y, 5, MC.BY_NAME.Stone);
  check("skyAt inside a column solid to the ceiling", wr.skyAt(5, 30, 5) === 0,
    wr.skyAt(5, 30, 5).toFixed(2) + " (expect 0.00: 33 blocks of stone over it)");
  check("the air at the foot of that column is lit from the side", near(wr.skyAt(5, 19, 5), 14 / 15),
    wr.skyAt(5, 19, 5).toFixed(2) + " (expect 0.93: one step in from open sky)");
  // Breaking the cover block must re-light the cell it opened, and must not touch
  // the rock under it: the cache is per chunk, so this is the invalidation path.
  wl.set(0, surf, 0, 0);
  check("light follows edits", near(wl.skyAt(0, surf, 0), 1),
    wl.skyAt(0, surf, 0).toFixed(2) + " (expect 1.00 in the cell the edit opened)");
  check("and the rock under it stays dark", wl.skyAt(0, surf - 1, 0) === 0,
    wl.skyAt(0, surf - 1, 0).toFixed(2) + " (expect 0.00: still solid ground)");
  const bb = MC.mesh.expand(MC.mesh.build(wl, 0, 0), 0, 0);
  let black = 0, tot = 0, maxL = 0;
  for (let k = 5; k < bb.op.v.length; k += 6) { tot++; if (bb.op.v[k] < 0.05) black++; maxL = Math.max(maxL, bb.op.v[k]); }
  check("no black faces, bright max", black === 0 && maxL > 0.9, "opaque verts " + tot + " | black " + black + " | max light " + maxL.toFixed(2));
  // an ungenerated chunk reads as air, so it must never shade a face
  check("skyAt unloaded chunk", near(wl.skyAt(1e6, 40, 1e6), 1), wl.skyAt(1e6, 40, 1e6).toFixed(2) + " (expect 1.00)");

  // PLAN-TIER2 Stage 1 gate: a natural cave must read darker than the surface.
  const wc = new MC.World(12345, false);
  wc.ensure(0, 0);
  let cave = null, caveLight = 1, surfLight = 1;
  for (let z = 0; z < 16 && !cave; z++) {
    for (let x = 0; x < 16 && !cave; x++) {
      for (let y = wc.colHeight(x, z) - 2; y > 3; y--) {
        if (!wc.get(x, y, z) && MC.isOpaque(wc.get(x, y + 1, z)) && MC.isOpaque(wc.get(x, y - 1, z))) {
          cave = { x, y, z };
          caveLight = wc.skyAt(x, y, z);
          surfLight = wc.skyAt(x, wc.colHeight(x, z), z);
          break;
        }
      }
    }
  }
  check("caves read darker than the surface", !!cave && caveLight < surfLight,
    "cave at " + (cave && [cave.x, cave.y, cave.z].join(",")) + " | light " + caveLight.toFixed(2) +
    " vs surface " + surfLight.toFixed(2));
}

// ---- Stage 3: particles (drives the real MC.spawnBreakParticles / MC.stepParticles) ----
{
  const wp = new MC.World(4242, false);
  wp.ensure(0, 0);
  const list = [];
  const bx = 4, bz = 4, by = wp.topAt(bx, bz);
  wp.set(bx, by, bz, 0);                       // break it, exactly as breakBlock does
  const n = MC.spawnBreakParticles(list, bx, by, bz, MC.BLOCKS[MC.BY_NAME.Stone].color);
  check("particles spawned", n === 10, n + " (expect 10) | cap " + MC.PARTICLE_CAP);
  let inside = 0, lowest = 99;
  for (let f = 0; f < 60; f++) {
    MC.stepParticles(list, 1 / 60, wp);
    for (const p of list) {
      if (MC.isSolid(wp.get(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)))) inside++;
      lowest = Math.min(lowest, p.y);
    }
  }
  check("debris never enters a solid voxel", inside === 0, "inside-solid samples " + inside + " (R6)");
  check("debris rests on the floor", lowest >= by,
    "lowest y " + lowest.toFixed(2) + " (expect >= " + by + ") after 1s, " + list.length + " alive");
  for (let i = 0; i < 30; i++) MC.spawnBreakParticles(list, bx, by, bz, null);
  check("particle cap holds (R5)", list.length <= MC.PARTICLE_CAP,
    list.length + " alive (expect <= " + MC.PARTICLE_CAP + ") after 300 spawns");
  for (let f = 0; f < 120; f++) MC.stepParticles(list, 1 / 60, wp);
  check("all particles fade out", list.length === 0, list.length + " alive (expect 0) after 2 more seconds");
}

// ---- NF-34: the dust an impact throws up ----
{
  const wp = new MC.World(4242, false);
  wp.ensure(0, 0);
  const bx = 6, bz = 6, by = wp.topAt(bx, bz);
  const soft = [], hard = [];
  MC.impactParticles(soft, bx, by + 1, bz, null, 0.15);
  MC.impactParticles(hard, bx, by + 1, bz, null, 1);
  check("a harder impact throws more dust, and less than a break does",
    hard.length > soft.length + 3 && hard.length < 10 + 10 && soft.length >= 3,
    "soft " + soft.length + " bits, hard " + hard.length + " (a break burst is 10)");
  const stone = MC.BLOCKS[MC.BY_NAME.Stone].color;
  const tinted = [];
  MC.impactParticles(tinted, bx, by + 1, bz, stone, 0.6);
  check("the dust is the colour of the block that stopped the fall",
    tinted.every(p => Math.abs(p.r - stone[0]) < 1e-6 && Math.abs(p.g - stone[1]) < 1e-6),
    "stone " + stone.join(",") + " | first bit " + [tinted[0].r, tinted[0].g, tinted[0].b].join(","));
  // Born on the top face of the cell that stopped the body, and it has to stay on it:
  // a landing puff that sank into the floor would be invisible.
  const puff = [];
  MC.impactParticles(puff, bx, by + 1, bz, null, 0.8);
  let sank = 0, far = 0;
  for (let f = 0; f < 45; f++) {
    MC.stepParticles(puff, 1 / 60, wp);
    for (const p of puff) {
      if (MC.isSolid(wp.get(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)))) sank++;
      if (Math.abs(p.x - (bx + 0.5)) > 1.6 || Math.abs(p.z - (bz + 0.5)) > 1.6) far++;
    }
  }
  check("landing dust stays on the floor and stays local",
    sank === 0 && far === 0,
    "inside-solid samples " + sank + " | out-of-ring samples " + far + " | " + puff.length + " alive after 0.75s");
  check("a landing puff fades on its own, sooner than debris does",
    (function () { for (let f = 0; f < 120; f++) MC.stepParticles(puff, 1 / 60, wp); return puff.length === 0; })(),
    "2 s later " + puff.length + " alive");
  const many = [];
  for (let i = 0; i < 60; i++) MC.impactParticles(many, bx, by + 1, bz, null, 1);
  check("impact dust obeys the same cap as debris", many.length <= MC.PARTICLE_CAP,
    many.length + " alive (expect <= " + MC.PARTICLE_CAP + ") after 60 landings");
}

// ---- F-17: every particle carries its own alpha, and its own size ----
{
  const pl = [];
  MC.spawnBreakParticles(pl, 10, 5, 10, [1, 0, 0]);
  MC.spawnBreakParticles(pl, 12, 5, 10, [0, 1, 0]);
  pl.forEach((p, i) => { p.life = i < 10 ? 0.2 : 0.9; });   // one burst older than the other
  const buf = new Float32Array(MC.PARTICLE_CAP * 6 * MC.PARTICLE_FLOATS);
  const eye = [11, 6, 11];
  const verts = MC.particleQuads(buf, pl, [1, 0, 0], [0, 1, 0], 0.5144, 600, eye);
  const alphas = [];
  for (let v = 0; v < verts; v++) { const a = buf[v * MC.PARTICLE_FLOATS + 6]; if (!alphas.some(x => Math.abs(x - a) < 1e-4)) alphas.push(a); }
  alphas.sort((a, b) => a - b);
  check("particle alpha is per-particle, not one shared value",
    verts === pl.length * 6 && alphas.length === 2 &&
    Math.abs(alphas[0] - 0.2) < 1e-4 && Math.abs(alphas[1] - 0.9) < 1e-4,
    verts + " verts for " + pl.length + " particles | alphas " + [...alphas].join(",") +
    " (expect 0.2 and 0.9 both present)");

  // The old point size was 3 px at any distance. Now the world size grows with
  // depth so the screen footprint stays inside 2..8 px.
  const pxAt = d => {
    const one = [{ x: eye[0] + d, y: eye[1], z: eye[2], r: 1, g: 1, b: 1, life: 1 }];
    MC.particleQuads(buf, one, [0, 0, 1], [0, 1, 0], 0.5144, 600, eye);
    const wide = Math.abs(buf[2] - buf[1 * MC.PARTICLE_FLOATS + 2]);   // the quad's width
    return wide * 600 / (2 * d * 0.5144);                          // back to screen pixels
  };
  const at = [2, 4, 8, 16, 40].map(pxAt);
  // float32 positions, so allow a couple of hundredths of a pixel
  check("particle screen size stays inside 2..8 px at any depth",
    at.every(px => px >= 1.98 && px <= 8.02) && at[0] > at[2] && at[2] > at[4],
    [2, 4, 8, 16, 40].map((d, i) => d + " blocks -> " + at[i].toFixed(2) + " px").join(" | "));
}

// ---- Tier 3 Stage 1: procedural audio ----
// Node has no AudioContext, so this pins the parts that are pure: the material
// map, the envelope, the no-op fallback (R1) and the footstep cadence that
// Player.update() drives.
{
  const A = MC.audio;
  console.log("AudioContext available:", A.supported ? "yes" : "no (Node.js — audio stays silent)");
  const freq = n => A.recipeOf(MC.BY_NAME[n]).freq;
  check("footstep map per material",
    freq("Stone") === 800 && freq("Grass") === 400 && freq("Sand") === 200,
    "stone " + freq("Stone") + " grass " + freq("Grass") + " sand " + freq("Sand"));
  let missing = [];
  for (const b of MC.BLOCKS) if (b && A.recipeOf(b.id) === undefined) missing.push(b.name);
  check("every block resolves to a recipe", missing.length === 0,
    (missing.length ? "missing " + missing.join(",") : "all " + MC.BLOCKS.length + " blocks") +
    " | air -> " + A.recipeOf(0).freq + " | unknown id 99 -> " + A.recipeOf(99).freq);
  check("envelope attack/release (D1)", A.ENVELOPE.attack === 0.01 && A.ENVELOPE.release === 0.05,
    A.ENVELOPE.attack + " / " + A.ENVELOPE.release);
  check("footstep level (R2)", A.VOL.step <= 0.1, String(A.VOL.step));

  // ---- NF-34: an impact is the material plus the force behind it ----
  // Pure shaping, so it can be pinned without an AudioContext.
  const ls = (n, p) => A.landShape(MC.BY_NAME[n], p);
  check("a landing is the same material as the footstep, pitched down",
    ls("Stone", 1).freq < A.recipeOf(MC.BY_NAME.Stone).freq &&
    ls("Sand", 1).freq < ls("Stone", 1).freq,
    "stone step " + A.recipeOf(MC.BY_NAME.Stone).freq + " Hz -> stone land " +
    ls("Stone", 1).freq.toFixed(0) + " | sand land " + ls("Sand", 1).freq.toFixed(0));
  check("a heavier landing is lower, longer and louder",
    ls("Stone", 1).freq < ls("Stone", 0.2).freq &&
    ls("Stone", 1).decay > ls("Stone", 0.2).decay &&
    ls("Stone", 1).gain > ls("Stone", 0.2).gain,
    "0.2: " + ls("Stone", 0.2).freq.toFixed(0) + " Hz / " + ls("Stone", 0.2).decay.toFixed(2) +
    "s / gain " + ls("Stone", 0.2).gain.toFixed(2) +
    " | 1.0: " + ls("Stone", 1).freq.toFixed(0) + " Hz / " + ls("Stone", 1).decay.toFixed(2) +
    "s / gain " + ls("Stone", 1).gain.toFixed(2));
  check("the landing body never outshines the sun of the click",
    ls("Stone", 1).tone <= 0.9 && ls("Leaves", 1).tone >= A.recipeOf(MC.BY_NAME.Leaves).tone,
    "stone tone " + ls("Stone", 1).tone.toFixed(2) + " | leaves " + ls("Leaves", 1).tone.toFixed(2));
  check("an unknown block still lands on stone",
    A.landShape(99, 1).freq === ls("Stone", 1).freq, "id 99 -> " + A.landShape(99, 1).freq.toFixed(0));

  // ---- T-20 (F-18): the underwater muffle is state the tests can read ----
  // There is no AudioContext here, so what gets pinned is the state and the
  // cutoff it implies. The node itself is exercised in the browser harness.
  check("audio starts dry", A.muffle === 0 && A.cutoffHz() === 20000,
    "muffle " + A.muffle + " | cutoff " + A.cutoffHz());
  check("diving closes the low-pass", A.setUnderwater(true) === true && A.muffle === 1 &&
    A.cutoffHz() === 700 && A.stats.muffle === 1,
    "muffle " + A.muffle + " | cutoff " + A.cutoffHz() + " Hz | stats.muffle " + A.stats.muffle);
  check("staying underwater changes nothing", A.setUnderwater(true) === false && A.muffle === 1,
    "second call returns false (the frame loop calls it every frame)");
  check("surfacing opens it again", A.setUnderwater(false) === true && A.muffle === 0 &&
    A.cutoffHz() === 20000 && A.stats.muffle === 0,
    "muffle " + A.muffle + " | cutoff " + A.cutoffHz());
  // The wet cutoff has to sit inside the band the material sounds live in, or it
  // would muffle nothing (or everything equally). Stone footsteps are 800 Hz,
  // sand 200: at 700 the click goes and the thud stays.
  const freqs = MC.BLOCKS.filter(b => b && A.recipeOf(b.id)).map(b => A.recipeOf(b.id).freq);
  check("the wet cutoff falls inside the range the block sounds use",
    700 > Math.min(...freqs) && 700 < Math.max(...freqs),
    "materials span " + Math.min(...freqs) + ".." + Math.max(...freqs) + " Hz | wet cutoff 700 Hz");

  // With no context the calls must be silent but must not throw, and must not
  // pretend a context exists.
  const s0 = { ...A.stats };
  A.playFootstep(MC.BY_NAME.Stone); A.playBreak(MC.BY_NAME.Glass); A.playPlace(MC.BY_NAME.Sand);
  A.setAmbient(0.5); A.startAmbient();
  const counted = A.stats.step === s0.step + 1 && A.stats.brk === s0.brk + 1 && A.stats.place === s0.place + 1;
  check("silent calls counted, no throw", counted && !A.ok && !A.air,
    "last " + (A.last && A.last.what) + " " + (A.last && A.last.name));

  // Cadence: one click per stride, from the real Player.update(). Find a flat
  // run of ground first — walking into a wall or off a cliff is not a cadence.
  const wa = new MC.World(4242, false);
  for (let cz = 0; cz <= 4; cz++) for (let cx = 0; cx <= 4; cx++) wa.ensure(cx, cz);
  let flat = null;
  for (let z = 1; z < 60 && !flat; z++) {
    for (let x = 1; x < 50 && !flat; x++) {
      const h = wa.colHeight(x, z);
      if (h <= wa.sea + 3 || h >= 44) continue;
      let ok = true;
      for (let d = 1; d < 14; d++) if (wa.colHeight(x + d, z) !== h) { ok = false; break; }
      if (ok) flat = { x: x + 0.5, y: h + 0.05, z: z + 0.5 };
    }
  }
  if (!flat) console.log("FAIL: no flat ground to walk on — the cadence test proves nothing");  const pa = new MC.Player(wa, flat || wa.spawn());
  pa.yaw = -Math.PI / 2;                                 // walk +x along the flat run
  for (let i = 0; i < 120; i++) pa.update(1 / 60);        // settle on the ground
  const st0 = pa.steps;
  pa.keys.w = true;
  let dist = 0, prev = pa.pos.slice();
  for (let i = 0; i < 120; i++) {
    pa.update(1 / 60);
    dist += Math.hypot(pa.pos[0] - prev[0], pa.pos[2] - prev[2]);
    prev = pa.pos.slice();
  }
  pa.keys.w = false;
  const steps = pa.steps - st0;
  // ~2 m per stride walking; allow for the acceleration ramp and collisions
  const cadenceOk = steps > 0 && steps >= Math.floor(dist / 2.6) && steps <= Math.ceil(dist / 1.35) + 1;
  check("footstep cadence follows stride length", cadenceOk && !!flat,
    "walk 2s: " + dist.toFixed(1) + " m -> " + steps + " footsteps (expect ~" + Math.round(dist / 2) + ")");
  check("last sound is a footstep", !!(A.last && A.last.what === "step"),
    "block under foot " + (pa.lastBlock && MC.BLOCKS[pa.lastBlock].name) +
    " | last sound " + (A.last && A.last.what) + " " + (A.last && A.last.name));

  const st1 = pa.steps;
  for (let i = 0; i < 120; i++) pa.update(1 / 60);          // standing still
  check("standing still is silent", pa.steps === st1, (pa.steps - st1) + " steps (expect 0)");

  pa.fly = true; pa.keys.w = true;
  const st2 = pa.steps;
  for (let i = 0; i < 120; i++) pa.update(1 / 60);
  pa.keys.w = false; pa.fly = false;
  check("flying is silent", pa.steps === st2, (pa.steps - st2) + " steps (expect 0)");

  // Wading must be silent. Dig a wide, deep water shaft and swim through it fast
  // enough that a stride would otherwise fire — so a FAIL means the guard broke,
  // not that the player never moved.
  const fx = 3, fz = 8, gy = wa.colHeight(fx, fz) - 1;
  // Three cells of headroom above the top water: NF-33's buoyancy leaves a swimming
  // body floating with its eyes at the surface, and a shaft only one cell deeper
  // than the water puts the head inside the terrain above it, which stops the swim
  // and makes the distance guard measure a wall instead of wading.
  for (let y = gy - 12; y <= gy + 3; y++)
    for (let z = fz - 3; z <= fz + 3; z++)
      for (let x = fx; x <= fx + 12; x++) wa.set(x, y, z, MC.BY_NAME.Water);
  pa.pos = [fx + 0.5, gy - 0.5, fz + 0.5]; pa.vel = [0, 0, 0]; pa.fly = false; pa.stride = 0;
  pa.yaw = -Math.PI / 2;                                 // swim +x, 12 m of room
  for (let i = 0; i < 5; i++) pa.update(1 / 60);
  const st3 = pa.steps, inW = pa.inWater;
  pa.keys.w = true;
  let wdist = 0; prev = pa.pos.slice();
  for (let i = 0; i < 90; i++) {
    pa.update(1 / 60);
    wdist += Math.hypot(pa.pos[0] - prev[0], pa.pos[2] - prev[2]);
    prev = pa.pos.slice();
  }
  pa.keys.w = false;
  check("wading is silent", pa.steps === st3 && inW && wdist > 2,
    (pa.steps - st3) + " steps (expect 0) | inWater " + inW + " | swam " + wdist.toFixed(1) + " m");
}

// ---- strafing goes where the camera points (T-06 / F-04 gate) ----
{
  const wf = new MC.World(4242, false);
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) wf.ensure(cx, cz);
  // Carve our own flat deck rather than hunting terrain for one: 24x24 of stone at
  // y=30, clear above, so half a second of walking in any direction cannot hit a hill.
  const bx = 8, bz = 8, by = 30;
  for (let z = bz - 12; z <= bz + 12; z++) {
    for (let x = bx - 12; x <= bx + 12; x++) {
      for (let y = by - 3; y <= by; y++) wf.set(x, y, z, MC.BY_NAME.Stone);
      for (let y = by + 1; y <= by + 4; y++) wf.set(x, y, z, 0);
    }
  }
  const flat = { x: bx + 0.5, y: by + 1.05, z: bz + 0.5 };
  const yaws = [0, Math.PI / 4, Math.PI / 2, Math.PI, -Math.PI / 3];
  const strafe = (yaw, key) => {
    const pl = new MC.Player(wf, flat);
    pl.yaw = yaw;
    for (let i = 0; i < 60; i++) pl.update(1 / 60);        // settle onto the ground
    const x0 = pl.pos[0], z0 = pl.pos[2];
    pl.keys[key] = true;
    for (let i = 0; i < 30; i++) pl.update(1 / 60);        // 0.5 s
    pl.keys[key] = false;
    const dx = pl.pos[0] - x0, dz = pl.pos[2] - z0;
    return { dx, dz, dl: Math.hypot(dx, dz),
             dot: Math.hypot(dx, dz) > 0.4 ? (dx * Math.cos(yaw) - dz * Math.sin(yaw)) / Math.hypot(dx, dz) : 0 };
  };
  let worstD = 1, worstA = -1, note = [];
  for (const yaw of yaws) {
    const d = strafe(yaw, "d"), a = strafe(yaw, "a");
    if (d.dot < worstD) worstD = d.dot;
    if (a.dot > worstA) worstA = a.dot;
    note.push("yaw " + yaw.toFixed(2) + ": D " + d.dot.toFixed(2) + " A " + a.dot.toFixed(2));
  }
  console.log("strafe probe:", note.join(" | "));
  check("D walks along camera-right (cos yaw, -sin yaw)", worstD > 0.99,
    "worst dot " + worstD.toFixed(3) + " (expect > 0.99)");
  check("A walks against camera-right", worstA < -0.99,
    "worst dot " + worstA.toFixed(3) + " (expect < -0.99)");
}

// ---- sneaking stops at the lip (T-10 / F-08 gate) ----
{
  const we = new MC.World(4242, false);
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) we.ensure(cx, cz);
  const x0 = 4, z0 = 4, top = 10;          // a 4x4 deck at y=10, nothing under it
  for (let z = z0 - 10; z <= z0 + 13; z++)
    for (let x = x0 - 10; x <= x0 + 13; x++)
      for (let y = 0; y <= 14; y++)
        we.set(x, y, z, (y === top && x >= x0 && x < x0 + 4 && z >= z0 && z < z0 + 4)
          ? MC.BY_NAME.Stone : 0);
  const stand = { x: x0 + 2, y: top + 1.05, z: z0 + 2 };
  const walkOff = sneak => {
    const pl = new MC.Player(we, stand);
    pl.yaw = -Math.PI / 2;                 // W walks towards +x: straight off the deck
    pl.keys.w = true;
    if (sneak) pl.keys.shift = true;
    let minY = Infinity;
    for (let i = 0; i < 240; i++) { pl.update(1 / 60); minY = Math.min(minY, pl.pos[1]); }
    return { minY, y: pl.pos[1], out: pl.pos[0] - stand.x };
  };
  const s = walkOff(true), n = walkOff(false);
  check("sneaking off a 4x4 deck does not walk into the air", s.minY >= top + 0.99,
    "lowest y " + s.minY.toFixed(2) + " over 4 s (expect >= " + (top + 0.99).toFixed(2) +
    ") | stopped " + s.out.toFixed(2) + " blocks from the middle");
  check("the same walk without sneak falls off", n.minY < top - 4,
    "lowest y " + n.minY.toFixed(2) + " after 4 s (expect well under " + top + "; " +
    "the respawn guard catches it at -8)");
}


// ---- NF-03: undo / redo (js/undo.js) ----
// The logic gate runs against a real World with an injected clock, so the merge
// window is tested in milliseconds rather than in wall time. test/play.html adds
// the integration half: the real breakBlock/placeBlock path and the Ctrl+Z chord.
{
  const wu = new MC.World(4242, false);
  wu.ensure(0, 0); wu.ensure(1, 0);
  let clock = 10000;
  const BRICK = MC.BY_NAME.Brick, PLANKS = MC.BY_NAME.Planks, SAND = MC.BY_NAME.Sand, AIR = 0;
  const y0 = 30;
  const mk = () => { const notes = []; const U = MC.createUndoStack({
    world: wu, now: () => clock, notify: m => notes.push(m) }); U.notes = notes; return U; };
  // The recorder mirrors what game.js does: read the old value, write the new one,
  // then hand the pair to the stack.
  const put = (U, x, y, z, id) => {
    const from = wu.get(x, y, z);
    wu.set(x, y, z, id);
    U.record({ x, y, z, from, to: id });
    return from;
  };

  const U = mk();
  check("undo stack starts empty", U.undoDepth() === 0 && !U.canUndo() && !U.canRedo(),
    "depth " + U.undoDepth());
  check("undo of nothing says so", U.undo() === null, "null (expect null)");

  // one placement: one action, one block back
  put(U, 2, y0, 2, BRICK);
  check("a placement writes the block", wu.get(2, y0, 2) === BRICK, nm(wu.get(2, y0, 2)));
  let r = U.undo();
  check("undo puts the air back", wu.get(2, y0, 2) === AIR && r && r.blocks === 1 && !U.canUndo(),
    nm(wu.get(2, y0, 2)) + " | " + JSON.stringify(r));
  r = U.redo();
  check("redo puts the block back", wu.get(2, y0, 2) === BRICK && r && r.blocks === 1 &&
    U.canUndo() && !U.canRedo(), nm(wu.get(2, y0, 2)) + " | depth " + U.undoDepth() + "/" + U.size());

  // a burst inside the merge window, in one chunk, is ONE action
  U.clear(); clock = 20000;
  put(U, 4, y0, 4, BRICK); clock += 400;
  put(U, 5, y0, 4, BRICK); clock += 400;
  put(U, 6, y0, 4, BRICK);
  check("a burst in one chunk merges into one action", U.undoDepth() === 1 && U.size() === 1,
    U.undoDepth() + " action(s), " + U.itemAt(0).blocks.length + " blocks (expect 1 action, 3 blocks)");
  r = U.undo();
  check("one undo peels off the whole burst",
    wu.get(4, y0, 4) === AIR && wu.get(5, y0, 4) === AIR && wu.get(6, y0, 4) === AIR &&
    r && r.blocks === 3 && !U.canUndo(),
    (r ? r.blocks : -1) + " blocks restored (expect 3)");
  r = U.redo();
  check("one redo restores the whole burst",
    wu.get(4, y0, 4) === BRICK && wu.get(5, y0, 4) === BRICK && wu.get(6, y0, 4) === BRICK &&
    r.blocks === 3, r.blocks + " blocks re-applied (expect 3)");

  // walking as you build must not merge across chunks: undo peels one chunk at a time
  clock += 400; put(U, 20, y0, 4, BRICK);            // chunk 1,0
  check("an edit in another chunk is a separate action", U.undoDepth() === 2,
    U.undoDepth() + " actions (expect 2: the burst, then the new chunk)");
  U.undo();
  check("undo stops at the chunk border", wu.get(20, y0, 4) === AIR && wu.get(4, y0, 4) === BRICK,
    "chunk 1,0 undone, chunk 0,0 intact");
  U.redo();

  // out of the merge window -> its own action
  clock += MC.UNDO_MERGE_MS + 500;
  put(U, 7, y0, 4, PLANKS);
  check("past the merge window it is a new action", U.undoDepth() === 3,
    U.undoDepth() + " actions (expect 3) | window " + MC.UNDO_MERGE_MS + " ms");

  // the same cell twice inside one burst: reverse order must land on the value the
  // burst *began* with, not the one written in the middle of it
  clock += MC.UNDO_MERGE_MS + 500;
  put(U, 7, y0, 4, BRICK); clock += 300; put(U, 7, y0, 4, SAND);
  const last = U.itemAt(U.size() - 1);
  check("a second edit of a cell inside a burst stays one action",
    U.undoDepth() === 4 && last.blocks.length === 2,
    U.undoDepth() + " actions | last item " + last.blocks.length + " blocks (expect 4, 2)");
  U.undo();
  check("reverse order restores the value from before the burst, not the middle one",
    wu.get(7, y0, 4) === PLANKS, nm(wu.get(7, y0, 4)) + " (expect Planks: the value the burst began with)");

  // a fresh edit drops the redo tail
  check("redo is available before a new edit", U.canRedo() && U.redoDepth() === 1,
    "redo depth " + U.redoDepth());
  clock += 4000; put(U, 8, y0, 4, BRICK);
  check("a new edit drops the redo tail", !U.canRedo() && U.undoDepth() === U.size(),
    "depth " + U.undoDepth() + " of " + U.size() + " items");

  // the cap: 300 single-block actions, only the newest 256 are reachable
  const U2 = mk();
  for (let i = 0; i < 300; i++) {
    clock += 5000;                              // far apart: never merge
    const x = 100 + (i % 12), z = 100 + ((i / 12) | 0);
    put(U2, x, y0, z, BRICK);
  }
  check("the stack is capped at 256 actions", U2.size() === MC.UNDO_LIMIT && U2.undoDepth() === MC.UNDO_LIMIT,
    U2.size() + " items, depth " + U2.undoDepth() + " (expect " + MC.UNDO_LIMIT + ")");
  let undone = 0;
  while (U2.undo()) undone++;
  check("every kept action is reachable by undo", undone === MC.UNDO_LIMIT,
    undone + " undos (expect " + MC.UNDO_LIMIT + ")");

  // an edit whose chunk has been unloaded still comes back: World.set() regenerates
  // the chunk and repaints the edit index, so undo is not silently lossy.
  const U3 = mk();
  clock += 9000;
  put(U3, 17, y0, 4, BRICK);                    // chunk 1,0, loaded right now
  const before = wu.loadedCount();
  wu.drop(wu.chunkAt(1, 0));
  check("the chunk really went away", wu.chunkAt(1, 0) === null && wu.loadedCount() === before - 1,
    before + " -> " + wu.loadedCount() + " chunks");
  r = U3.undo();
  check("undo across an unloaded chunk still restores the voxel",
    wu.get(17, y0, 4) === AIR && r && r.blocks === 1 && r.failed === 0 && !!wu.chunkAt(1, 0),
    nm(wu.get(17, y0, 4)) + " | " + JSON.stringify(r) + " | chunk 1,0 loaded again " + !!wu.chunkAt(1, 0));
  check("the undone edit leaves the save too, so the block cannot come back on reload",
    !wu.edits.some(e => e[0] === 17 && e[1] === y0 && e[2] === 4),
    wu.edits.length + " stored edits (expect none for 17," + y0 + ",4)");

  // a voxel that cannot be restored is reported, not swallowed
  const U4 = mk();
  U4.record({ x: 3, y: 999, z: 3, from: BRICK, to: AIR });
  r = U4.undo();
  check("an out-of-range voxel is counted as failed and announced",
    r && r.failed === 1 && r.blocks === 0 && U4.notes.length === 1,
    JSON.stringify(r) + " | " + JSON.stringify(U4.notes));

  // NF-02 x NF-03: the meta byte is part of what a cell was. Breaking a top slab and
  // undoing it must give back a top slab, not the bottom half the id alone implies.
  {
    const SLAB = MC.BY_NAME.Slab;
    const UM = mk();
    clock += MC.UNDO_MERGE_MS + 10;
    wu.set(5, y0, 5, SLAB, 1);                    // the upper half
    UM.record({ x: 5, y: y0, z: 5, from: AIR, to: SLAB, fromMeta: 0, toMeta: 1 });
    clock += MC.UNDO_MERGE_MS + 10;
    wu.set(5, y0, 5, AIR, 0);
    UM.record({ x: 5, y: y0, z: 5, from: SLAB, to: AIR, fromMeta: 1, toMeta: 0 });
    let rm = UM.undo();
    check("undoing a broken top slab gives back a top slab",
      wu.get(5, y0, 5) === SLAB && wu.metaAt(5, y0, 5) === 1 && rm && rm.blocks === 1,
      nm(wu.get(5, y0, 5)) + " meta " + wu.metaAt(5, y0, 5) + " (expect Slab meta 1)");
    check("the restored meta is in the save, not only in the chunk",
      wu.edits.some(e => e[0] === 5 && e[1] === y0 && e[2] === 5 && e[3] === SLAB && e[4] === 1),
      JSON.stringify(wu.edits.filter(e => e[0] === 5 && e[2] === 5)));
    rm = UM.redo();
    check("redo takes it away again, meta and all",
      wu.get(5, y0, 5) === AIR && wu.metaAt(5, y0, 5) === 0,
      nm(wu.get(5, y0, 5)) + " meta " + wu.metaAt(5, y0, 5));
    UM.undo();
    UM.undo();
    check("undoing the placement too leaves the cell as generated",
      wu.get(5, y0, 5) === AIR && wu.metaAt(5, y0, 5) === 0, nm(wu.get(5, y0, 5)) + " meta " + wu.metaAt(5, y0, 5));
    // A cell whose id is right but whose meta is not is still an undo to perform: a
    // water level of 3 put back as a source is the wrong world.
    clock += MC.UNDO_MERGE_MS + 10;
    const WATER = MC.BY_NAME.Water;
    wu.set(6, y0, 6, WATER, 3);
    UM.record({ x: 6, y: y0, z: 6, from: AIR, to: WATER, fromMeta: 0, toMeta: 3 });
    clock += MC.UNDO_MERGE_MS + 10;
    wu.set(6, y0, 6, WATER, 0);
    UM.record({ x: 6, y: y0, z: 6, from: WATER, to: WATER, fromMeta: 3, toMeta: 0 });
    rm = UM.undo();
    check("a meta-only change is undone too",
      wu.get(6, y0, 6) === WATER && wu.metaAt(6, y0, 6) === 3 && rm && rm.blocks === 1,
      nm(wu.get(6, y0, 6)) + " meta " + wu.metaAt(6, y0, 6) + " (expect Water 3) | " + JSON.stringify(rm));
    UM.undo();
    wu.set(6, y0, 6, AIR, 0);
  }

  // a new world must not inherit the old world's coordinates
  U4.clear();
  check("clear() forgets everything", !U4.canUndo() && !U4.canRedo() && U4.size() === 0,
    U4.size() + " items");

  // A line that happens to cross a chunk line is one piece of building. The chunk
  // rule alone split those, so one Ctrl+Z left half the wall standing - and the
  // play.html place gate flaked on it whenever the player drifted past x%16.
  const U5 = mk();
  clock += MC.UNDO_MERGE_MS + 10;
  put(U5, 14, y0, 6, PLANKS); clock += 300;
  put(U5, 15, y0, 6, PLANKS); clock += 300;
  put(U5, 16, y0, 6, PLANKS); clock += 300;     // chunk 1,0 begins at x=16
  put(U5, 17, y0, 6, PLANKS);
  check("a line across a chunk line is still one action",
    U5.undoDepth() === 1 && U5.itemAt(0) && U5.itemAt(0).blocks.length === 4,
    U5.undoDepth() + " action(s), " + (U5.itemAt(0) ? U5.itemAt(0).blocks.length : -1) +
    " blocks (expect 1 action, 4 blocks)");
  r = U5.undo();
  check("one undo takes the whole line over the border",
    wu.get(14, y0, 6) === AIR && wu.get(15, y0, 6) === AIR &&
    wu.get(16, y0, 6) === AIR && wu.get(17, y0, 6) === AIR && r && r.blocks === 4,
    [14, 15, 16, 17].map(x => nm(wu.get(x, y0, 6))).join(",") + " | " + (r ? r.blocks : -1));
  U5.redo();                                    // the line is the world again
  clock += 300; put(U5, 33, y0, 6, PLANKS);     // another chunk, 16 cells clear
  check("a burst that jumps clear of the last block starts a new action",
    U5.undoDepth() === 2, U5.undoDepth() + " actions (expect 2)");
  U5.undo();
}
// ---- Tier 3 Stage 2: world slots (D2) ----
// Node has no indexedDB, so this exercises the localStorage fallback: same API,
// same record shape, promises resolving in a microtask. The chain is appended at
// the end of the file because the API is async; nothing above depends on it.
{
  const S = sandbox.localStorage;
  S.removeItem("mine.slots.v1"); S.removeItem("mine.slot.v1");
  S.removeItem("mine.world.v3"); S.removeItem("mine.world.v2");
  console.log("slot backend:", MC.slotBackend(), "(expect localStorage)");
  const clean = () => MC.getSlots().then(list =>
    Promise.all(list.map(s => MC.deleteWorldSlot(s.name))).then(() => MC.getSlots()));

  const slotChain = clean()
    .then(list => { check("slots at start", list.length === 0, list.length + " (expect 0)"); return MC.createWorldSlot("Alpha", 111111); })
    .then(r => {
      check("create Alpha", r.ok, r.reason + " | " + JSON.stringify(r));
      return MC.createWorldSlot("Alpha", 222222);
    })
    .then(r => {
      check("duplicate name refused", r.ok === false && r.reason === "exists", JSON.stringify(r));
      return MC.loadWorldSlot("Alpha");
    })
    .then(w => {
      check("load Alpha keeps its seed", !!(w && w.seed === 111111),
        "seed " + (w && w.seed) + " | loaded chunks at once " + (w && w.loadedCount()) + " (expect 0 — lazy)");
      w.ensure(0, 0);
      const y = w.colHeight(4, 4) - 1;
      w.set(4, y, 4, MC.BY_NAME.Brick);
      w.set(4, y + 1, 4, MC.BY_NAME.Glass);
      return MC.saveWorldSlot("Alpha", w).then(() => MC.loadWorldSlot("Alpha"));
    })
    .then(w2 => {
      w2.ensure(0, 0);
      const y = w2.colHeight(4, 4) - 1;
      check("Alpha round-trip",
        w2.get(4, y, 4) === MC.BY_NAME.Brick && w2.get(4, y + 1, 4) === MC.BY_NAME.Glass && w2.editCount === 2,
        "brick " + w2.get(4, y, 4) + " | glass " + w2.get(4, y + 1, 4) + " | edits " + w2.editCount + " (expect 2)");
      return MC.getSlots();
    })
    .then(list => {
      // T-19: the picker has to answer "how big is this, when did I last save it"
      // without opening the record.
      const a = list.find(s => s.name === "Alpha");
      check("a saved world reports its size and save time",
        !!a && a.bytes > 0 && a.saved > 0 && a.saved <= Date.now(),
        a ? MC.formatBytes(a.bytes) + " | saved " + MC.formatWhen(a.saved) : "no Alpha row in " + list.length);
      return MC.createWorldSlot("Beta", 222222);
    })
    .then(() => MC.loadWorldSlot("Beta"))
    .then(w => {
      w.ensure(0, 0);
      const y = w.colHeight(4, 4) - 1;
      check("slots are independent", w.get(4, y, 4) !== MC.BY_NAME.Brick,
        "Beta seed " + w.seed + " | Alpha's brick in Beta: " + (w.get(4, y, 4) === MC.BY_NAME.Brick ? "LEAK" : "absent"));
      return MC.getSlotNames();
    })
    .then(names => { check("getSlotNames", names.length === 2 && names[0] === "Alpha" && names[1] === "Beta", JSON.stringify(names)); })
    .then(() => {
      // R3: the cap is a refusal, never a silent delete of somebody's world.
      const fill = () => MC.getSlots().then(l =>
        l.length >= MC.SLOT_MAX ? l : MC.createWorldSlot("cap" + l.length, 5).then(fill));
      return fill();
    })
    .then(list => MC.createWorldSlot("over-the-cap", 6).then(r => [list, r]))
    .then(rr => {
      check("cap (R3): 6th slot refused", rr[1].ok === false && rr[1].reason === "full",
        rr[0].length + " slots | " + JSON.stringify(rr[1]));
      return MC.deleteWorldSlot("Beta");
    })
    .then(ok => MC.getSlotNames().then(names =>
      check("delete Beta", ok && names.indexOf("Beta") < 0, "gone " + (names.indexOf("Beta") < 0) + " | names " + names.length)))
    // (c) the same three sessions through the slot store, which writes the same
    // edit buckets as the localStorage mirror
    .then(() => MC.createWorldSlot("Edits", 31313))
    .then(() => MC.loadWorldSlot("Edits"))
    .then(w => {
      w.set(2, w.colHeight(2, 2) - 1, 2, MC.BY_NAME.Brick);
      w.set(100, w.colHeight(100, 100) - 1, 100, MC.BY_NAME.Glass);  // chunk 6,6
      return MC.saveWorldSlot("Edits", w).then(() => MC.loadWorldSlot("Edits"));
    })
    .then(w2 => {
      w2.ensure(0, 0);                       // chunk 6,6 is never opened this session
      w2.set(3, w2.colHeight(2, 2) - 1, 3, MC.BY_NAME.Planks);
      return MC.saveWorldSlot("Edits", w2).then(() => MC.loadWorldSlot("Edits"));
    })
    .then(w3 => {
      w3.ensure(0, 0); w3.ensure(6, 6);
      const a = w3.get(2, w3.colHeight(2, 2) - 1, 2),
            b = w3.get(3, w3.colHeight(2, 2) - 1, 3),
            c = w3.get(100, w3.colHeight(100, 100) - 1, 100);
      check("slot edits survive three sessions",
        a === MC.BY_NAME.Brick && b === MC.BY_NAME.Planks && c === MC.BY_NAME.Glass && w3.editCount === 3,
        "session 1: " + nm(a) + " (expect Brick) | session 2: " + nm(b) + " (expect Planks)" +
        " | chunk 6,6: " + nm(c) + " (expect Glass) | edits " + w3.editCount + " (expect 3)");
      return MC.deleteWorldSlot("Edits");
    })
    .then(() => {
      MC.setCurrentSlot("Alpha");
      check("current slot pointer", MC.getCurrentSlot() === "Alpha", JSON.stringify(MC.getCurrentSlot()));
      // A pre-slot browser: the legacy save is adopted into a named slot.
      const lw = new MC.World(90909, false);
      lw.ensure(0, 0);
      const y = lw.colHeight(1, 1) - 1;
      lw.set(1, y, 1, MC.BY_NAME.Planks);
      MC.saveWorld(lw);
      return MC.importLegacySlot();
    })
    .then(r => {
      check("legacy save adopted into a new slot", !!(r && r.migrated && MC.getCurrentSlot() === r.name),
        r && r.name + " | migrated " + (r && r.migrated) + " | pointer " + MC.getCurrentSlot());
      return MC.loadWorldSlot(r.name);
    })
    .then(w => {
      w.ensure(0, 0);
      const y = w.colHeight(1, 1) - 1;
      check("adopted slot keeps the build", w.get(1, y, 1) === MC.BY_NAME.Planks, "seed " + w.seed);
      return clean();
    })
    .then(list => {
      check("slot cleanup", list.length === 0, list.length + " (expect 0)");
      S.removeItem("mine.slot.v1"); S.removeItem("mine.world.v3"); S.removeItem("mine.world.v2");
    })
    // F-03: five slots full plus an old single-world save. The import used to hand
    // back slot 0's *name* with the legacy world inside it, so the next autosave
    // wrote a different world over S0.
    .then(() => ["S0", "S1", "S2", "S3", "S4"].reduce(
      (p, n, i) => p.then(() => MC.createWorldSlot(n, 1000 + i)), Promise.resolve()))
    .then(() => {
      const lw = new MC.World(77, false);
      lw.ensure(0, 0);
      lw.set(1, lw.colHeight(1, 1) - 1, 1, MC.BY_NAME.Glass);
      MC.saveWorld(lw);                          // the legacy key, seed 77
      MC.setCurrentSlot(null);
      return MC.importLegacySlot();
    })
    .then(r => {
      check("a full slot list refuses the legacy import instead of overwriting",
        !!r && r.refused === "full" && r.name === "S0" && r.world && r.world.seed === 1000,
        JSON.stringify(r && { name: r.name, seed: r.world && r.world.seed, refused: r.refused,
                              migrated: r.migrated }) + " (expect S0 / seed 1000 / refused: full)");
      return MC.saveWorldSlot(r.name, r.world).then(() => MC.loadWorldSlot("S0"));   // the autosave
    })
    .then(w => {
      check("slot 0 keeps its own seed after that autosave", w.seed === 1000,
        "seed after the autosave: " + w.seed + " (expect 1000, not the legacy 77)");
      return MC.getSlots();
    })
    .then(list => {
      check("the legacy save is left where it is, unwritten",
        list.length === MC.SLOT_MAX && list.every(s => s.seed !== 77),
        JSON.stringify(list.map(s => s.name + ":" + s.seed)) + " (expect 5 slots, none at seed 77)");
      S.removeItem("mine.world.v3"); S.removeItem("mine.slot.v1");
      return clean();
    })
    .catch(e => check("slot chain completed", false, "threw: " + (e && (e.message || e))));

  // ---- Tier 3 Stage 3: world metadata (D3) ----
  // name / seed / created / editCount travel with the world: into the legacy key,
  // into the slot record, and back out again. Terrain is untouched — the proof of
  // that is every line above this one being byte-identical to the pre-stage run.
  function metaGate() {
    check("meta helpers exported",
      ["cleanWorldName", "defaultWorldName", "formatWhen"].every(f => typeof MC[f] === "function"),
      ["cleanWorldName", "defaultWorldName", "formatWhen"].map(f => typeof MC[f]).join("/"));
    check("name cleaning",
      MC.cleanWorldName("  two\n words  ") === "two words" && MC.cleanWorldName("y".repeat(40)).length === MC.WORLD_NAME_MAX &&
      MC.cleanWorldName("   ") === "",
      JSON.stringify(MC.cleanWorldName("  two\n words  ")) + " | 40 chars -> " +
      MC.cleanWorldName("y".repeat(40)).length + " | empty -> " + JSON.stringify(MC.cleanWorldName("   ")));
    const w = new MC.World(70707, false);
    w.ensure(0, 0);
    const y = w.colHeight(2, 2) - 1;
    w.set(2, y, 2, MC.BY_NAME.Brick);
    w.set(2, y, 2, 0);                       // break it again: the count still moves
    check("meta at birth", w.meta.name === "World 70707" && w.meta.seed === 70707 &&
      w.meta.created > 0 && w.meta.editCount === 2, JSON.stringify(w.meta));
    MC.saveWorld(w);
    const raw = JSON.parse(S.getItem("mine.world.v3"));
    check("legacy save carries meta", raw.meta && raw.meta.name === w.meta.name && raw.meta.created === w.meta.created,
      JSON.stringify(raw.meta) + " | " + JSON.stringify(raw.meta).length + "B of " + JSON.stringify(raw).length + "B");
    const w2 = MC.loadWorld();
    check("meta survives a reload", w2.meta.name === w.meta.name && w2.meta.created === w.meta.created &&
      w2.meta.editCount === w.meta.editCount, JSON.stringify(w2.meta));
    const w4 = new MC.World(31, false);
    w4.carryMeta({ name: w.meta.name, created: w.meta.created });   // what R does
    check("re-roll keeps name + birthday", w4.meta.name === w.meta.name && w4.meta.created === w.meta.created &&
      w4.meta.seed === 31, w4.meta.name + " seed " + w4.meta.seed);
    check("formatWhen", /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(MC.formatWhen(w.meta.created)),
      MC.formatWhen(w.meta.created));
    check("formatWhen(0) says unknown", MC.formatWhen(0) === "unknown", JSON.stringify(MC.formatWhen(0)));

    // T-19: typed seeds. Digits are the seed; text hashes to one, always the same
    // one; empty rolls. And the size formatter the picker uses.
    check("seedFromText: digits are the seed", MC.seedFromText("4242") === 4242 && MC.seedFromText(" 4242 ") === 4242,
      '"4242" -> ' + MC.seedFromText("4242"));
    check("seedFromText: text hashes, and hashes the same way twice",
      MC.seedFromText("hello") === MC.seedFromText("hello") &&
      MC.seedFromText("hello") !== MC.seedFromText("Hello") &&
      MC.seedFromText("hello") > 0 && MC.seedFromText("hello") <= 0xffffffff,
      '"hello" -> ' + MC.seedFromText("hello") + ' | "Hello" -> ' + MC.seedFromText("Hello"));
    check("seedFromText: empty rolls a seed", MC.seedFromText("") > 0 && MC.seedFromText(null) > 0,
      '"" -> ' + MC.seedFromText(""));
    check("formatBytes", MC.formatBytes(512) === "512 B" && MC.formatBytes(2048) === "2.0 KB" &&
      MC.formatBytes(3145728) === "3.00 MB" && MC.formatBytes(undefined) === "unknown",
      [512, 2048, 3145728, undefined].map(MC.formatBytes).join(" | "));

    return MC.createWorldSlot("Old   Name  A", 80808).then(r => {
      MC.setCurrentSlot("Old Name A");       // the name is stored trimmed and collapsed
      check("create with an untidy name", r.ok && r.name === "Old Name A", JSON.stringify(r.name));
      return MC.renameWorldSlot("Old Name A", "New Name!");
    }).then(r => {
      check("rename", r.ok && r.renamed && r.name === "New Name!" && MC.getCurrentSlot() === "New Name!", JSON.stringify(r));
      return MC.getSlots();
    }).then(list => {
      check("renamed slot listed once", list.length === 1 && list[0].name === "New Name!" &&
        list[0].seed === 80808 && list[0].created > 0, JSON.stringify(list.map(s => s.name)));
      return MC.loadWorldSlot("New Name!");
    }).then(w3 => {
      check("rename keeps the world", w3.seed === 80808 && w3.meta.name === "New Name!" && w3.meta.created > 0,
        "seed " + w3.seed + " | name " + w3.meta.name + " | created " + MC.formatWhen(w3.meta.created));
      return MC.renameWorldSlot("New Name!", "   ");
    }).then(r => {
      check("empty name refused", r.ok === false && r.reason === "bad name", JSON.stringify(r));
      return MC.renameWorldSlot("Gone", "Whatever");
    }).then(r => {
      check("renaming a missing slot refused", r.ok === false && r.reason === "missing", JSON.stringify(r));
      return MC.createWorldSlot("Second", 90909);
    }).then(() => MC.renameWorldSlot("Second", "New Name!")).then(r => {
      check("rename onto an existing name refused", r.ok === false && r.reason === "exists", JSON.stringify(r));
      return MC.getSlots();
    }).then(list => {
      check("refusals changed nothing", list.length === 2, list.length + " slots " + JSON.stringify(list.map(s => s.name)));
      // The legacy mirror key follows only the world being renamed.
      return MC.createWorldSlot("Seventy", 70707).then(() => MC.renameWorldSlot("Seventy", "Seventy Two"));
    }).then(() => {
      const o = JSON.parse(S.getItem("mine.world.v3"));
      check("mirror key renamed with its world", o.meta.name === "Seventy Two", o.meta.name + " (seed " + o.seed + ")");
      return MC.renameWorldSlot("Second", "x");
    }).then(r => {
      check("a one-character name is allowed", r.ok, JSON.stringify(r.name));
      // A record written by a pre-metadata browser (Stage 2 shape).
      S.setItem("mine.slots.v1", JSON.stringify({
        "Legacy World": { name: "Legacy World", seed: 5150, edits: { "0,0": [[3, 9]] } }
      }));
      return MC.loadWorldSlot("Legacy World");
    }).then(w5 => {
      check("a record with no created field", w5.meta.created === 0 && MC.formatWhen(w5.meta.created) === "unknown" &&
        w5.meta.name === "Legacy World" && w5.meta.editCount === 1,
        w5.meta.name + " | " + MC.formatWhen(w5.meta.created) + " | " + w5.meta.editCount + " edits");
      return MC.getSlots();
    }).then(list => {
      return Promise.all(list.map(s => MC.deleteWorldSlot(s.name))).then(() => {
        S.removeItem("mine.slot.v1"); S.removeItem("mine.slots.v1");
        S.removeItem("mine.world.v3"); S.removeItem("mine.world.v2");
        return MC.getSlots();
      });
    }).then(list => check("meta cleanup", list.length === 0, list.length + " slots left"))
      .catch(e => check("meta chain completed", false, "threw: " + (e && (e.message || e))));
  }

  // ---- NF-02: per-voxel metadata ----
  // The byte lives in the chunk, but it has to behave like an edit: recorded,
  // compacted, saved, repainted onto a chunk that was unloaded and regenerated,
  // and invisible in the file when it is 0 - so a world that never uses meta
  // saves byte for byte the way it did before the field existed.
  function voxelMetaGate() {
    const B = MC.BY_NAME;
    // A world with edits and no meta, serialised. Frozen on purpose: this is the
    // old format, and a save that grows a third element where meta is 0 breaks
    // every world already on disk.
    const FIXTURE = "{\"seed\":20251102,\"edits\":{\"0,0\":[[5171,9],[5188,0]],\"1,0\":[[4948,8]]}}";
    const fx = 3, fz = 3;
    const wf = new MC.World(20251102, false);
    wf.ensure(0, 0); wf.ensure(1, 0);
    const fy = wf.colHeight(fx, fz);
    wf.set(fx, fy, fz, B.Brick);
    wf.set(20, wf.colHeight(20, 5), 5, B.Glass);      // chunk 1,0
    wf.set(4, fy, 4, B.Stone);
    wf.set(4, fy, 4, 0);                              // back to terrain -> not stored

    const w = new MC.World(42424, false);
    w.ensure(0, 0); w.ensure(1, 0);
    const y = w.colHeight(3, 3);
    w.set(3, y, 3, B.Brick, 7);
    check("set() takes a meta byte with the id",
      w.get(3, y, 3) === B.Brick && w.metaAt(3, y, 3) === 7,
      nm(w.get(3, y, 3)) + " meta " + w.metaAt(3, y, 3) + " (expect Brick 7)");
    const c00 = w.map.get("0,0"), c10 = w.map.get("1,0");
    check("only the chunk that was written allocates its meta array",
      !!c00.meta && c00.meta.length === 16 * 16 * 64 && !c10.meta,
      "0,0 " + (c00.meta ? "Uint8Array(" + c00.meta.length + ")" : "null") +
      " | 1,0 " + (c10.meta ? "allocated" : "null"));

    // a meta write on a cell the terrain already provides is still an edit
    const gy = w.colHeight(6, 6), e0 = w.editCount, rev0 = c00.rev;
    c00.dirty = false;
    const did = w.setMeta(6, gy, 6, 3);
    check("setMeta on terrain nobody edited is an edit, and it dirties the chunk",
      did && w.editCount === e0 + 1 && c00.dirty === true && c00.rev > rev0,
      "changed " + did + " | edits " + e0 + " -> " + w.editCount + " | rev " + rev0 + " -> " + c00.rev);
    check("setMeta clears the column's open cache like set does",
      !c00.openOk || c00.openOk[(6 & 15) + 16 * (6 & 15)] === 0,
      c00.openOk ? "openOk " + c00.openOk[(6 & 15) + 16 * (6 & 15)] : "no openOk yet");

    w.map.delete("0,0");
    w.ensure(0, 0);
    check("meta is repainted onto a chunk that was unloaded and regenerated",
      w.metaAt(6, gy, 6) === 3 && w.get(3, y, 3) === B.Brick && w.metaAt(3, y, 3) === 7,
      "meta " + w.metaAt(6, gy, 6) + " | " + nm(w.get(3, y, 3)) + " meta " + w.metaAt(3, y, 3));

    w.setMeta(6, gy, 6, 0);
    check("clearing the meta drops the edit again",
      w.metaAt(6, gy, 6) === 0 && w.editCount === e0,
      "meta " + w.metaAt(6, gy, 6) + " | edits " + w.editCount + " (expect " + e0 + ")");
    w.setMeta(6, gy, 6, 3);              // put it back for the save
    w.set(9, w.colHeight(9, 9), 9, B.Glass);   // a plain edit, no meta, same chunk

    return MC.createWorldSlot("MetaVoxel", 42424)
      .then(() => MC.saveWorldSlot("MetaVoxel", w))
      .then(() => MC.loadWorldSlot("MetaVoxel"))
      .then(w2 => {
        w2.ensure(0, 0); w2.ensure(1, 0);      // metaAt reads the chunk, it does not generate one
        check("meta round-trips through a slot save",
          w2.metaAt(3, y, 3) === 7 && w2.metaAt(6, gy, 6) === 3 && w2.editCount === w.editCount,
          "meta " + w2.metaAt(3, y, 3) + "/" + w2.metaAt(6, gy, 6) +
          " | edits " + w2.editCount + " (expect " + w.editCount + ")");
        return MC.exportWorldSlot("MetaVoxel");
      })
      .then(x => {
        const body = JSON.parse(x.json);
        check("a meta edit is written as [li, id, meta] and a plain one as [li, id]",
          body.edits["0,0"].some(e => e.length === 3 && e[2] === 3) &&
          body.edits["0,0"].some(e => e.length === 2),
          JSON.stringify(body.edits["0,0"]));
        return MC.createWorldSlot("MetaFmt", 20251102).then(() => MC.saveWorldSlot("MetaFmt", wf));
      })
      .then(() => MC.exportWorldSlot("MetaFmt"))
      .then(x2 => {
        const b2 = JSON.parse(x2.json);
        const got = JSON.stringify({ seed: b2.seed, edits: b2.edits });
        check("a save with no meta is byte-identical to the old format", got === FIXTURE, got);
        return MC.importWorldSlot(FIXTURE);
      })
      .then(r => MC.loadWorldSlot(r.name).then(w3 => {
        w3.ensure(0, 0); w3.ensure(1, 0);
        check("an old two-element edit still loads, with meta 0",
          r.ok && w3.get(fx, fy, fz) === B.Brick && w3.metaAt(fx, fy, fz) === 0 &&
          w3.get(20, wf.colHeight(20, 5), 5) === B.Glass,
          JSON.stringify(r) + " | " + nm(w3.get(fx, fy, fz)) + " meta " + w3.metaAt(fx, fy, fz));
      }))
      .then(() => {
        const bad = MC.parseWorldFile('{"seed":1,"edits":{"0,0":[[0,1,256]]}}');
        const long = MC.parseWorldFile('{"seed":1,"edits":{"0,0":[[0,1,3,4]]}}');
        check("a meta byte outside 0-255 is refused, and so is a fourth element",
          bad.reason === "bad meta" && long.reason === "bad edit",
          JSON.stringify(bad) + " | " + JSON.stringify(long));
        return MC.getSlots();
      })
      .then(list => Promise.all(list.map(s => MC.deleteWorldSlot(s.name))))
      .then(() => MC.getSlots())
      .then(list => check("meta gate cleanup", list.length === 0, list.length + " slots left"))
      .catch(e => check("meta gate chain completed", false, "threw: " + (e && (e.message || e))));
  }

  // T-01: the async gates must finish before the summary, or their failures
  // would print after the exit code was already decided.
  slotChain.then(metaGate).then(voxelMetaGate).then(report, e => {
    check("gate chain completed", false, "threw: " + (e && (e.message || e)));
    report();
  });
}
