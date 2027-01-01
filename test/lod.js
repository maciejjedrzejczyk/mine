// NF-29: the distant-terrain mesher. node test/lod.js
//
// A coarse section is the same 16x16x16 box in the world built from bigger cells.
// What has to stay true while the triangles go away: the vertex layout, the section
// ranges the renderer uploads per section, the world extent the mesh covers, the
// light on its faces, and the air masks NF-26 floods over.
const fs = require("fs"), path = require("path"), vm = require("vm");
const fakeCanvas = { width: 0, height: 0, getContext: () => ({
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(256) }), imageSmoothingEnabled: true }) };
const sandbox = { console, setTimeout, document: { createElement: () => fakeCanvas }, localStorage: {} };
sandbox.window = sandbox; vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "textures.js", "noise.js", "gen-core.js", "clock.js", "weather.js","world.js", "light.js", "shapes.js", "mesher.js"])
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), sandbox, { filename: f });
const MC = sandbox.MC;
const D = MC.DIMS, CS = D.CS, H = D.H;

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

function tris(b) { return b.op.i.length / 3 + b.wa.i.length / 3 + b.gl.i.length / 3; }
function verts(b) { return (b.op.v.length + b.wa.v.length + b.gl.v.length) / MC.mesh.VSTRIDE; }

// ---- a scene with a known shape: rock to y=20, one pool, one glass block ----
const w = new MC.World(1, false);
for (const [cx, cz] of [[0, 0], [1, 0], [0, 1], [1, 1]])
  for (let y = 0; y <= 20; y++)
    for (let z = cz * CS; z < cz * CS + CS; z++)
      for (let x = cx * CS; x < cx * CS + CS; x++)
        w.setRaw(x, y, z, y === 20 ? MC.BY_NAME.Grass : MC.BY_NAME.Stone);
// A pool two cells deep and a glass cube four cells wide: a single block is not
// sampled at all once a cell is four blocks across, and that is correct - it is
// what "distant" means. These are big enough to still be there at 4x.
for (let x = 4; x <= 7; x++) for (let z = 4; z <= 7; z++)
  for (let y = 21; y <= 22; y++) w.setRaw(x, y, z, MC.BY_NAME.Water);
for (let x = 8; x <= 11; x++) for (let z = 8; z <= 11; z++)
  for (let y = 21; y <= 24; y++) w.setRaw(x, y, z, MC.BY_NAME.Glass);

const fine = MC.mesh.build(w, 0, 0);
const c2 = MC.mesh.lod(w, 0, 0, 2);
const c4 = MC.mesh.lod(w, 0, 0, 4);

check("lv 1 falls through to the ordinary mesher",
  MC.mesh.lod(w, 0, 0, 1).op.i.length === fine.op.i.length,
  tris(fine) + " triangles either way");
check("coarser means fewer triangles, and monotonically",
  tris(c2) < tris(fine) && tris(c4) < tris(c2),
  tris(fine) + " -> " + tris(c2) + " at 2x -> " + tris(c4) + " at 4x");
check("a 4x section is a fraction of the fine one, not a rounding error",
  tris(c4) <= tris(fine) * 0.5,
  tris(c4) + " of " + tris(fine) + " = " + Math.round(tris(c4) / tris(fine) * 100) + "%");

// ---- the mesh still covers the same ground ----
function extent(exp) {
  let lo = Infinity, hi = -Infinity;
  for (const k of ["op", "wa", "gl"]) {
    const v = exp[k].v;
    for (let q = 1; q < v.length; q += 6) { if (v[q] < lo) lo = v[q]; if (v[q] > hi) hi = v[q]; }
  }
  return [lo, hi];
}
const ef = extent(MC.mesh.expand(fine, 0, 0)), e2 = extent(MC.mesh.expand(c2, 0, 0)), e4 = extent(MC.mesh.expand(c4, 0, 0));
check("the coarse mesh reaches the same height as the fine one, within one cell",
  Math.abs(e2[1] - ef[1]) <= 2 && Math.abs(e4[1] - ef[1]) <= 4 && e2[0] === ef[0],
  "y " + ef[0] + ".." + ef[1] + " fine, " + e2[0] + ".." + e2[1] + " at 2x, " + e4[0] + ".." + e4[1] + " at 4x");

// ---- positions land on the coarse grid, and the scale is what the shader needs ----
const x2 = MC.mesh.expand(c2, 0, 0);
let offGrid = 0, n2 = 0;
for (const k of ["op", "wa", "gl"]) {
  const v = x2[k].v;
  for (let q = 0; q < v.length; q += 6) {
    n2++;
    if (Math.abs(v[q] * 2 - Math.round(v[q] * 2)) > 1e-4 ||
        Math.abs(v[q + 1] * 2 - Math.round(v[q + 1] * 2)) > 1e-4 ||
        Math.abs(v[q + 2] * 2 - Math.round(v[q + 2] * 2)) > 1e-4) offGrid++;
  }
}
check("every coarse vertex sits on the 2-block grid it claims to",
  offGrid === 0 && n2 > 100, n2 + " vertices, " + offGrid + " off the grid");
check("the build says how coarse it is, and a fine build does not",
  c2.scale === 2 && c4.scale === 4 && fine.scale === undefined,
  "scale " + c2.scale + " / " + c4.scale + " / (none)");

// ---- section ranges: the renderer uploads and draws by them, unchanged ----
function ranges(bk, sc) {
  const v = bk.v, w16 = new Uint16Array(v.buffer, v.byteOffset, v.length / 2);
  let bad = 0, seen = 0;
  for (let s = 0; s < 4; s++) {
    for (let q = bk.secV[s]; q < bk.secV[s + 1]; q++) {
      seen++;
      const y = w16[q * 6 + 1] * sc / 256;      // section-relative, coarse units
      if (y < -0.001 || y > 16.001) bad++;
    }
    if (bk.secV[s] > bk.secV[s + 1] || bk.secI[s] > bk.secI[s + 1]) bad++;
  }
  if (bk.secV[0] !== 0 || bk.secV[4] !== v.length / MC.mesh.VSTRIDE) bad++;
  return [bad, seen];
}
let bad = 0, seen = 0;
for (const k of ["op", "wa", "gl"]) {
  const r2 = ranges(c2[k], 2), r4 = ranges(c4[k], 4);
  bad += r2[0] + r4[0]; seen += r2[1] + r4[1];
}
check("the four sections still tile the chunk, in both coarse builds",
  bad === 0 && seen > 200, seen + " vertices checked, " + bad + " outside their section");

// ---- the buckets survive: water and glass are still their own passes ----
check("water and glass keep their own buckets at distance",
  c2.wa.i.length > 0 && c2.gl.i.length > 0 && c4.wa.i.length > 0,
  "2x: " + c2.wa.i.length / 3 + " water tris, " + c2.gl.i.length / 3 + " glass; " +
  "4x: " + c4.wa.i.length / 3 + " water");

// ---- light still comes from the field, not from a constant ----
w.setRaw(8, 21, 8, MC.BY_NAME.Torch);
const lit2 = MC.mesh.lod(w, 0, 0, 2);
let maxL = 0;
for (const k of ["op", "wa", "gl"]) {
  const v = lit2[k].v;
  for (let q = 8; q < v.length; q += MC.mesh.VSTRIDE) {
    if (v[q] > maxL) maxL = v[q];
    if (v[q + 1] > maxL) maxL = v[q + 1];
  }
}
check("a torch shows up in a coarse mesh", maxL >= 12, "brightest light byte " + maxL + "/15");

// ---- NF-26's masks still line up across a chunk border ----
const sA = MC.mesh.lod(w, 0, 0, 2).stats, sB = MC.mesh.lod(w, 1, 0, 2).stats;
check("coarse sections report air on the faces that face open sky",
  (sA[1].airFace & 2) !== 0 && (sA[1].airFace & 32) !== 0,
  "centre section airFace " + sA[1].airFace.toString(2));
check("two coarse neighbours agree about the air on the face they share",
  MC.mesh.linked(sA[1].mask, 8, sB[1].mask, 0),
  "chunk (0,0) +x against chunk (1,0) -x, section 1");
// Section 1 is y 16..31. Rock stops at y=20, so of the eight 2-tall layers in this
// section only the two whose centre cell is rock count: 2 x 8 x 8.
check("the coarse opaque count counts coarse cells, not blocks",
  sA[1].opaque === 2 * 8 * 8, sA[1].opaque + " coarse cells solid in section 1 of a 2x build");

// ---- generated terrain: the real win, measured on a real chunk ----
const wg = new MC.World(2, true);
wg.ensure(0, 0);
const gf = MC.mesh.build(wg, 0, 0), g2 = MC.mesh.lod(wg, 0, 0, 2), g4 = MC.mesh.lod(wg, 0, 0, 4);
check("generated terrain loses most of its triangles at 4x",
  tris(g4) < tris(gf) * 0.5 && tris(g2) < tris(gf),
  "seed " + wg.seed + ": " + tris(gf) + " -> " + tris(g2) + " -> " + tris(g4) +
  " tris (" + Math.round(tris(g4) / tris(gf) * 100) + "% at 4x)");
check("and the coarse mesh is smaller in bytes, not just in triangles",
  verts(g4) * MC.mesh.VSTRIDE < verts(gf) * MC.mesh.VSTRIDE,
  verts(gf) + " -> " + verts(g4) + " vertices");

report();
