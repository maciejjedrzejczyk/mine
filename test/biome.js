// biome sanity: registry, atlas, generation, determinism. node test/biome.js
const fs = require("fs"), path = require("path"), vm = require("vm");

// A fake canvas that actually keeps the pixels textures.js paints, so the test
// can read tiles back (avg(), "is this tile painted?"). The stub in geom.js
// returns zeroes, which would let a blank atlas pass.
let atlasBuf = null, AW = 0;
const fakeCanvas = { width: 0, height: 0, getContext: () => ({
  createImageData: (w, h) => { AW = w; return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
  putImageData(img) { atlasBuf = img; },
  getImageData(x, y, w, h) {
    const out = new Uint8ClampedArray(w * h * 4);
    if (atlasBuf) for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const s = ((y + j) * AW + (x + i)) * 4, d = (j * w + i) * 4;
        for (let k = 0; k < 4; k++) out[d + k] = atlasBuf.data[s + k];
      }
    return { width: w, height: h, data: out };
  },
  imageSmoothingEnabled: true }) };

const sandbox = { console, setTimeout, document: { createElement: () => fakeCanvas }, localStorage: {} };
sandbox.window = sandbox; vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "audio.js", "textures.js", "noise.js", "gen-core.js", "clock.js", "weather.js","world.js", "light.js", "shapes.js", "mesher.js"])
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), sandbox, { filename: f });
const MC = sandbox.MC, B = MC.BY_NAME, BIO = MC.BIOMES;
let fails = 0, total = 0;
// T-01 / F-10: every verdict marker is counted, and the suite exits non-zero when
// any of them is a FAIL. It used to print the word FAIL and exit 0.
const ok = c => { total++; if (!c) fails++; return c ? "ok" : "FAIL"; };

// ---- 1. the registry has the biome blocks and their tiles fit the atlas ----
MC.textures.build();
const GRID = MC.textures.GRID;
const NEW = ["Cactus", "Spruce", "SpruceLeaves"];
const tilesOf = n => { const b = MC.BLOCKS[B[n]]; return [b.top, b.side, b.bottom]; };
console.log("biome blocks registered:", NEW.map(n => n + "#" + B[n]).join(" "),
  "| tiles fit a " + GRID + "x" + GRID + " atlas:",
  ok(NEW.every(n => B[n] > 0 && tilesOf(n).every(t => t >= 0 && t < GRID * GRID))));

// every biome tile must be painted (a tile left empty renders as black) and the
// three materials must not be the same colour
function tileStats(t) {
  const TS = MC.textures.TS, d = MC.textures.getImageData
    ? null : fakeCanvas.getContext().getImageData((t % GRID) * TS, ((t / GRID) | 0) * TS, TS, TS).data;
  let n = 0, sum = [0, 0, 0], uniq = new Set();
  for (let i = 0; i < d.length; i += 4) { sum[0] += d[i]; sum[1] += d[i + 1]; sum[2] += d[i + 2]; uniq.add(d[i] + "," + d[i + 1] + "," + d[i + 2]); n++; }
  return { avg: sum.map(v => v / n), distinct: uniq.size };
}
const ts = {};
for (const n of NEW) for (const t of tilesOf(n)) ts[t] = tileStats(t);
console.log("biome tiles painted (not blank, not flat):",
  Object.keys(ts).map(t => t + ":" + ts[t].distinct).join(" "),
  ok(Object.keys(ts).every(t => ts[t].distinct > 3)));
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
console.log("cactus / spruce log / spruce needles read as different materials:",
  ok(far(ts[tilesOf("Cactus")[1]].avg, ts[tilesOf("Spruce")[1]].avg) > 30 &&
     far(ts[tilesOf("Spruce")[1]].avg, ts[tilesOf("SpruceLeaves")[1]].avg) > 30));

// ---- 2. audio: the new blocks have their own recipe, keyed by a real name ----
const rec = MC.audio.RECIPE;
console.log("audio recipes for the biome blocks:",
  ok(NEW.every(n => rec[n] && rec[n].freq > 0)),
  "| all recipe keys are block names:", ok(Object.keys(rec).every(k => MC.BY_NAME[k] > 0)));

// ---- 3. every biome actually happens, on more than one seed ----
// Sampled on a coarse lattice so a seed cannot pass by accident.
const SEEDS = [4242, 12345, 777, 99, 31337];
const census = [];
for (const sd of SEEDS) {
  const w = new MC.World(sd, false), cnt = [0, 0, 0, 0];
  for (let z = -260; z <= 260; z += 4) for (let x = -260; x <= 260; x += 4) cnt[w.biomeAt(x, z).id]++;
  const n = cnt.reduce((a, b) => a + b, 0);
  census.push(cnt.map(v => (100 * v / n)));
}
console.log("biome census % (plains/desert/taiga/mountain):");
census.forEach((c, i) => console.log("  seed", SEEDS[i], c.map(v => v.toFixed(1)).join(" / ")));
console.log("all four biomes cover >= 3% on every seed:",
  ok(census.every(c => c.every(v => v >= 3))));

// ---- 4. the biome is a pure function of (x, z, seed) (R5) ----
// Same answer from a world that never generated anything, one that generated the
// whole 8x8 map first, and one that generated the same chunks in reverse order.
{
  const A = new MC.World(4242, false), B1 = new MC.World(4242, false), C = new MC.World(4242, false);
  B1.generate();
  for (let cz = 4; cz >= -4; cz--) for (let cx = 4; cx >= -4; cx--) C.generateChunk(cx, cz);
  let diff = 0, samples = 0;
  for (let z = -70; z < 70; z += 3) for (let x = -70; x < 70; x += 3) {
    const a = A.biomeAt(x, z), b = B1.biomeAt(x, z), c = C.biomeAt(x, z);
    samples++;
    if (a.id !== b.id || a.id !== c.id || a.top !== b.top || a.tree !== c.tree) diff++;
  }
  // and after the chunk is dropped and generated again
  A.unloadFar(0, 0, 1);
  let after = 0;
  for (let z = -70; z < 70; z += 3) for (let x = -70; x < 70; x += 3) if (A.biomeAt(x, z).id !== B1.biomeAt(x, z).id) after++;
  console.log("biome order independence:", diff, "diffs in", samples, "| after unload/reload:", after, ok(diff === 0 && after === 0));
}

// ---- 5. the voxels agree too, whichever order the chunks came in ----
{
  const F = new MC.World(777, false), R = new MC.World(777, false);
  for (let cz = -3; cz <= 3; cz++) for (let cx = -3; cx <= 3; cx++) F.ensure(cx, cz);
  for (let cz = 3; cz >= -3; cz--) for (let cx = 3; cx >= -3; cx--) R.ensure(cx, cz);
  let bad = 0, bytes = 0;
  for (const [cx, cz] of [[-2, -1], [0, 0], [1, 2], [3, 3]]) {
    const a = F.ensure(cx, cz).data, b = R.ensure(cx, cz).data;
    for (let i = 0; i < a.length; i++) { bytes++; if (a[i] !== b[i]) bad++; }
  }
  console.log("chunk bytes identical across generation order:", bad, "of", bytes, ok(bad === 0));
}

// ---- 6. the biome's palette is what lands in the voxel ----
{
  const w = new MC.World(4242, false);
  let wrong = 0, seen = {}, checked = 0;
  for (let z = -60; z <= 60; z += 2) for (let x = -60; x <= 60; x += 2) {
    w.ensure(x >> 4, z >> 4);
    const bio = w.biomeAt(x, z), h = w.colHeight(x, z);
    if (h <= w.sea) continue;                       // underwater fill is its own rule
    const id = w.get(x, h - 1, z);
    const want = h <= w.sea + 2 ? B.Sand : bio.top;  // beach beats biome
    checked++;
    seen[bio.name] = (seen[bio.name] || 0) + 1;
    if (id !== want) wrong++;
  }
  console.log("surface block matches the biome:", checked, "columns,", wrong, "wrong",
    "| biomes seen:", Object.keys(seen).join(","), ok(wrong === 0));
}

// ---- 7. what grows where ----
{
  const w = new MC.World(4242, false);
  const grow = {};   // biome -> block ids found above the fill surface
  for (let cz = -4; cz <= 4; cz++) for (let cx = -4; cx <= 4; cx++) {
    const c = w.ensure(cx, cz);
    for (let lz = 0; lz < 16; lz++) for (let lx = 0; lx < 16; lx++) {
      const x = cx * 16 + lx, z = cz * 16 + lz, h = w.colHeight(x, z), bio = w.biomeAt(x, z);
      for (let y = h; y < Math.min(h + 12, 64); y++) {
        const id = c.data[lx + 16 * (lz + 16 * y)];
        if (!id) continue;
        (grow[bio.name] = grow[bio.name] || new Set()).add(id);
      }
    }
  }
  const has = (b, id) => grow[b] && grow[b].has(id);
  console.log("growth by biome:", Object.keys(grow).map(k => k + ":[" + [...grow[k]].join(",") + "]").join(" "));
  console.log("desert grows cactus, taiga grows spruce, plains grows oak:",
    ok(has("desert", B.Cactus) && has("taiga", B.Spruce) && has("taiga", B.SpruceLeaves) && has("plains", B.Wood)));
  // Trunks only: a canopy may overhang a beach or a snow cap from a neighbour
  // that is allowed to grow trees, but a trunk may never stand in one.
  const w2 = new MC.World(99, false);
  const TRUNK = [B.Wood, B.Spruce, B.Cactus];
  let bad = 0, cols = 0;
  for (let z = -60; z <= 60; z += 2) for (let x = -60; x <= 60; x += 2) {
    const bio = w2.biomeAt(x, z), h = w2.colHeight(x, z);
    if (bio.treeP > 0 && h > w2.sea + 2) continue;
    cols++;
    w2.ensure(x >> 4, z >> 4);
    for (let y = h; y < Math.min(h + 10, 64); y++)
      if (TRUNK.indexOf(w2.get(x, y, z)) >= 0) bad++;
  }
  console.log("no trunk on a beach, a snow cap or a no-tree column:", bad, "in", cols, ok(bad === 0));
}

// ---- 8. borders are bands, not per-column confetti ----
// argmax of continuous weights always draws *some* line; the point is that the
// line follows a noise field (tens of columns per patch) instead of chasing the
// per-column hash. A short average run means the map is salt-and-pepper.
{
  let changes = 0, cols = 0, lines = 0, longest = 0;
  for (const sd of [4242, 777]) {
    const w = new MC.World(sd, false);
    for (let z = -180; z <= 180; z += 23) {
      lines++;
      let prev = w.biomeAt(-180, z), run = 1;
      for (let x = -179; x <= 180; x++) {
        const id = w.biomeAt(x, z).id; cols++;
        if (id !== prev) { changes++; longest = Math.max(longest, run); run = 1; prev = id; }
        else run++;
      }
    }
  }
  const avgRun = cols / changes;
  console.log("biome border coherence:", lines, "lines |", (changes / lines).toFixed(1),
    "changes per 360 columns | avg run", avgRun.toFixed(1), "| longest", longest,
    ok(avgRun >= 8 && longest >= 30));
}

// ---- 9. the biome survives a save round trip (it is a function of the seed) ----
{
  const w = new MC.World(31337, false);
  w.ensure(0, 0);
  w.set(3, w.colHeight(3, 3), 3, B.Cactus);
  const w2 = new MC.World(31337, false);
  let diff = 0;
  for (let z = -40; z <= 40; z += 3) for (let x = -40; x <= 40; x += 3)
    if (w.biomeAt(x, z).id !== w2.biomeAt(x, z).id) diff++;
  console.log("biome identical after a reload from seed alone:", diff, "diffs", ok(diff === 0));
  // and the player's cactus is an edit worth saving
  console.log("a placed cactus is recorded as an edit:",
    ok(w.edits.some(e => e[3] === B.Cactus && e[0] === 3 && e[2] === 3)));
}

// ---- 10. compactEdits knows what the biome would have generated anyway ----
{
  const w = new MC.World(4242, false);
  let x = 0, z = 0, bio = null;
  for (let r = 0; r < 200 && !(bio && bio.id === BIO.DESERT); r++) {
    x = r % 20 - 10; z = (r / 20) | 0; bio = w.biomeAt(x, z);
  }
  const h = w.colHeight(x, z);
  w.ensure(x >> 4, z >> 4);
  w.set(x, h - 1, z, B.Stone);      // dig the desert surface out
  w.set(x, h - 1, z, B.Sand);       // put back exactly what the biome makes there
  w.set(x, h, z, B.Cactus);         // this one is the player's
  const dropped = w.compactEdits();
  // T-12 filters a redundant edit when it is made rather than at save, so the
  // count compactEdits reports is no longer the interesting number: the outcome
  // is, and it is the same one - only the player's cactus gets stored.
  console.log("desert biome found at", x + "," + z, "| edits dropped at save:", dropped,
    "| real edit kept:", w.edits.length === 1 && w.edits[0][3] === B.Cactus,
    ok(w.edits.length === 1 && w.edits[0][3] === B.Cactus));
}

// ---- 11. the mesher addresses the new tiles through the 5x5 grid ----
// A synthetic scene, so every new tile is guaranteed to have a visible face:
// a cactus column with air above, a bare spruce log, a spruce needle block.
{
  const w = new MC.World(1, false);
  for (const [cx, cz] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [0, 0], [1, 0], [-1, 1], [0, 1], [1, 1]])
    w.fillChunk(cx, cz, 0);
  for (const [x, id] of [[2, B.Cactus], [6, B.Spruce], [10, B.SpruceLeaves]]) {
    w.setRaw(x, 4, 4, id); w.setRaw(x, 5, 4, id);          // column: side + top + bottom
  }
  const b = MC.mesh.expand(MC.mesh.build(w, 0, 0), 0, 0);
  const seen = new Set();
  let outside = 0, verts = 0;
  for (const key of ["op", "wa", "gl"]) {
    const v = b[key].v;
    for (let k = 0; k < v.length; k += 6) {
      verts++;
      const tu = v[k + 3], tv = v[k + 4];
      if (tu < 0 || tu > 1 || tv < 0 || tv > 1) outside++;
      // the mesher insets by 0.02 texels inside the tile, so floor(u*GRID) is the
      // tile's column and floor(v*GRID) its row; the tile id is row*GRID + column
      seen.add(Math.floor(tv * GRID) * GRID + Math.floor(tu * GRID));
    }
  }
  const want = [];
  for (const n of NEW) for (const t of tilesOf(n)) if (want.indexOf(t) < 0) want.push(t);
  const hit = want.filter(t => seen.has(t));
  console.log("synthetic biome scene:", verts, "verts,", outside, "uv outside [0,1]",
    ok(outside === 0));
  console.log("new tiles the mesher reached:", hit.join(","), "of", want.join(","),
    ok(hit.length === want.length));
}

// and on real generated terrain: the tiles in the mesh are tiles the registry
// actually references (a stale 4x4 assumption would sample empty atlas slots)
{
  const w = new MC.World(4242, false);
  let found = null;
  for (let cz = -6; cz <= 6 && !found; cz++) for (let cx = -6; cx <= 6 && !found; cx++) {
    const c = w.ensure(cx, cz);
    let n = 0;
    for (let i = 0; i < c.data.length; i++) if (c.data[i] === B.Cactus || c.data[i] === B.Spruce) n++;
    if (n >= 3) found = { cx, cz };
  }
  const refs = new Set();
  for (const blk of MC.BLOCKS) if (blk) { refs.add(blk.top); refs.add(blk.side); refs.add(blk.bottom); }
  const b = MC.mesh.expand(MC.mesh.build(w, found.cx, found.cz), found.cx, found.cz), seen = new Set();
  for (const key of ["op", "wa", "gl"]) {
    const v = b[key].v;
    for (let k = 0; k < v.length; k += 6)
      seen.add(Math.floor(v[k + 4] * GRID) * GRID + Math.floor(v[k + 3] * GRID));
  }
  const stray = [...seen].filter(t => !refs.has(t));
  console.log("generated chunk", found.cx + "," + found.cz + " uses tiles",
    [...seen].sort((p, q) => p - q).join(","), "| all referenced by the registry:", ok(stray.length === 0));
}

// ---- NF-13: one ambience id per biome, and it changes where the biome does ----
{
  const ids = BIO.names.map(n => MC.ambienceFor(n));
  console.log("ambience per biome:", BIO.names.join("/") + " -> " + ids.join("/"),
    "| one known id each, none repeated:",
    ok(ids.every(x => x && MC.AMBIENCE[x]) && new Set(ids).size === ids.length &&
       ids.length === BIO.names.length));

  // The point of the table is that the sound border *is* the biome border. Walk a
  // grid and count where each of the two changes: any difference is drift.
  const w = new MC.World(31337, false);
  let drift = 0, cols = 0, ambEdge = 0, bioEdge = 0, prevA = null, prevB = null;
  for (let z = -200; z <= 200; z += 2) {
    for (let x = -200; x <= 200; x += 2) {
      const b = w.biomeAt(x, z).id, a = w.ambienceAt(x, z);
      cols++;
      if (a !== MC.ambienceFor(b)) drift++;
      if (prevA !== null && a !== prevA) ambEdge++;
      if (prevB !== null && b !== prevB) bioEdge++;
      prevA = a; prevB = b;
    }
  }
  console.log("ambience follows the biome exactly:", drift + " of " + cols + " columns off",
    "| biome borders " + bioEdge + ", ambience changes " + ambEdge,
    ok(drift === 0 && bioEdge === ambEdge && bioEdge > 0));

  // The audio layer keeps the id even with no AudioContext - which is what the
  // node suites have - and an id it does not know falls back instead of throwing.
  MC.audio.setAmbience("forest");
  const got = MC.audio.ambience;
  const changed = MC.audio.setAmbience("forest");     // same biome: nothing to do
  MC.audio.setAmbience("tundra");
  console.log("setAmbience keeps the id:", got, "| re-asking for the same one is a no-op:",
    changed === false, "| an unknown id falls back:", MC.audio.ambience,
    ok(got === "forest" && changed === false && MC.audio.ambience === "meadow" &&
       MC.audio.stats.ambience === "meadow"));
}

console.log(fails ? "\n" + fails + " of " + total + " checks FAILED" : "\nall " + total + " biome checks ok");
console.log("RESULT " + (fails ? "FAIL " + fails + " of " + total : "PASS " + total) + " checks");
process.exitCode = fails ? 1 : 0;
