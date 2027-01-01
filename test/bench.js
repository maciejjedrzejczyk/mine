// node test/bench.js
// Per-chunk cost of generation and meshing — the inputs to the streaming budget
// (§10). Runs in node: no GL, no DOM.

const fs = require("fs"), path = require("path"), vm = require("vm");
const sandbox = {
  console, setTimeout,
  document: { createElement: () => ({ width: 0, height: 0, getContext: () => ({
    createImageData: () => ({ data: new Uint8ClampedArray(16 * 16 * 4) }),
    putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(256) }),
    imageSmoothingEnabled: true }) }) },
  localStorage: {},
};
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "textures.js", "noise.js", "gen-core.js", "clock.js", "weather.js","world.js", "light.js", "shapes.js", "mesher.js"])
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), sandbox, { filename: f });
const MC = sandbox.MC;

function bench(seed) {
  const w = new MC.World(seed, false);
  const R = 8, ring = [];
  for (let cz = -R; cz <= R; cz++) for (let cx = -R; cx <= R; cx++)
    if (Math.max(Math.abs(cx), Math.abs(cz)) <= R) ring.push([cx, cz]);

  let gt = 0;
  for (const [cx, cz] of ring) { const t = Date.now(); w.ensure(cx, cz); gt += Date.now() - t; }
  const n = ring.length;

  let mt = 0, verts = 0, tris = 0, maxIdx = 0;
  for (const [cx, cz] of ring) {
    const t = Date.now();
    const b = MC.mesh.build(w, cx, cz);
    mt += Date.now() - t;
    // NF-25: the buckets are bytes now, and n/m are the counts. Expanding to the
    // old float layout just to count them would measure the wrong thing.
    for (const k of ["op", "wa", "gl"]) {
      verts += b[k].v.length / MC.mesh.VSTRIDE; tris += b[k].i.length / 3;
      for (const ix of b[k].i) if (ix > maxIdx) maxIdx = ix;
    }
  }
  console.log("seed", seed, "| chunks", n,
    "| gen", (gt / n).toFixed(2), "ms/chunk",
    "| mesh", (mt / n).toFixed(2), "ms/chunk",
    "| verts/chunk", Math.round(verts / n),
    "| tris/chunk", Math.round(tris / n),
    "| maxIdx", maxIdx);
  return { gt: gt / n, mt: mt / n };
}

const a = bench(4242), b = bench(12345), c = bench(777);
console.log("mean: gen", ((a.gt + b.gt + c.gt) / 3).toFixed(2), "ms/chunk | mesh",
  ((a.mt + b.mt + c.mt) / 3).toFixed(2), "ms/chunk");

// NF-29: what the coarse rings are worth where they are used. The outer bands of a
// walk are re-meshed constantly - every chunk crossing, every band shift - so the
// per-chunk build cost is the number that matters, not the steady-state draw.
(function lodCost() {
  const wl = new MC.World(8, true);
  const R = 8, ring = [];
  for (let cz = -R; cz <= R; cz++) for (let cx = -R; cx <= R; cx++)
    if (cx * cx + cz * cz <= R * R) ring.push([cx, cz]);
  for (const [cx, cz] of ring) wl.ensure(cx, cz);
  const out = [];
  for (const lv of [1, 2, 4]) {
    let t = 0, tris = 0;
    for (const [cx, cz] of ring) {
      const t0 = Date.now();
      const b = lv === 1 ? MC.mesh.build(wl, cx, cz) : MC.mesh.lod(wl, cx, cz, lv);
      t += Date.now() - t0;
      for (const k of ["op", "wa", "gl"]) tris += b[k].i.length / 3;
    }
    out.push(lv + "x " + (t / ring.length).toFixed(2) + " ms/chunk, " +
      Math.round(tris / ring.length) + " tris/chunk");
  }
  console.log("NF-29 mesh cost over the same R=8 disc (seed " + wl.seed + "):", out.join(" | "));
})();

// how long a whole R=8 disc costs, i.e. what a teleport would cost
const R = 8, n = (2 * R + 1) ** 2;
console.log("full R=8 disc:", n, "chunks ~",
  Math.round(n * (a.gt + b.gt + c.gt) / 3), "ms gen,",
  Math.round(n * (a.mt + b.mt + c.mt) / 3), "ms mesh");
