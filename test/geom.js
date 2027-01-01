// geometry sanity: winding, UV orientation, water surface. node test/geom.js
const fs = require("fs"), path = require("path"), vm = require("vm");
const fakeCanvas = { width: 0, height: 0, getContext: () => ({
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(256) }), imageSmoothingEnabled: true }) };
const sandbox = { console, setTimeout, document: { createElement: () => fakeCanvas }, localStorage: {} };
sandbox.window = sandbox; vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "textures.js", "noise.js", "gen-core.js", "clock.js", "weather.js","world.js", "light.js", "shapes.js", "mesher.js", "body.js", "health.js", "player.js", "fall.js", "path.js", "audio.js", "entities.js", "models.js"])
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), sandbox, { filename: f });
const MC = sandbox.MC;

// T-01 / F-10: as in smoke.js — a FAIL that does not change the exit code is a
// FAIL nobody sees. Every verdict goes through check(), and report() decides the
// exit code.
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

// flat world: solid grass at y=0..2, water at y=3 (one layer), glass block
// Chunk (0,0) plus the +x/+z neighbours it used to have in the finite map. The
// -x/-z side stays empty, exactly as the old out-of-bounds reads behaved.
const w = new MC.World(1, false);   // nothing generated: the scene below is all there is
for (const [cx, cz] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
  w.fillChunk(cx, cz, 0);
  for (let y = 0; y <= 2; y++)
    for (let z = cz * 16; z < cz * 16 + 16; z++)
      for (let x = cx * 16; x < cx * 16 + 16; x++)
        w.setRaw(x, y, z, y === 2 ? MC.BY_NAME.Grass : MC.BY_NAME.Stone);
}
w.setRaw(5, 3, 5, MC.BY_NAME.Water);
w.setRaw(5, 4, 5, MC.BY_NAME.Glass);

const b = MC.mesh.expand(MC.mesh.build(w, 0, 0), 0, 0);
const cross = (a, c) => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]];
const sub = (a, c) => [a[0] - c[0], a[1] - c[1], a[2] - c[2]];
const normals = {};
let sideUV = [];
for (const key of ["op", "wa", "gl"]) {
  const v = b[key].v, i = b[key].i;
  for (let k = 0; k < i.length; k += 3) {
    const p = n => [v[i[k + n] * 6], v[i[k + n] * 6 + 1], v[i[k + n] * 6 + 2]];
    const uv = n => [v[i[k + n] * 6 + 3], v[i[k + n] * 6 + 4]];
    const nrm = cross(sub(p(1), p(0)), sub(p(2), p(0)));
    const L = Math.hypot(...nrm);
    const u = nrm.map(c => c / L);
    const bucket = key === "wa" ? "water" : key === "gl" ? "glass" : "solid";
    const tag = bucket + " " + u.map(c => Math.round(c)).join(",");
    normals[tag] = (normals[tag] || 0) + 1;
    if (key === "op") {
      // grass side faces: highest-Y vertex must have the smaller texture v
      let hi = -1, lo = 9;
      for (let n = 0; n < 3; n++) { if (p(n)[1] > 2.9) hi = Math.max(hi, uv(n)[1]); if (p(n)[1] < 2.1) lo = Math.min(lo, uv(n)[1]); }
      if (Math.abs(u[1]) < 0.5 && hi >= 0 && lo < 9) sideUV.push([+hi.toFixed(3), +lo.toFixed(3)]);
    }
  }
}
console.log("triangle normals (outward expected):");
for (const k in normals) console.log("  ", k, normals[k]);
check("triangle normals point outward", Object.keys(normals).every(k => normals[k] > 0),
  Object.entries(normals).map(([k, v]) => k + " " + v.toFixed(3)).join(" "));
check("side-face v at the top is above v at the bottom", sideUV.length > 0 && sideUV.every(([h, l]) => h < l),
  JSON.stringify(sideUV.slice(0, 4)));
const water = b.wa.v;
let minY = 9, maxY = -9;
for (let k = 0; k < water.length; k += 6) { minY = Math.min(minY, water[k + 1]); maxY = Math.max(maxY, water[k + 1]); }
// NF-25 put positions on a 1/256-of-a-cell grid (three u16 per vertex), so the
// water surface at 0.86 lands on 220/256 = 0.859375. Half a step of that grid is
// the tightest tolerance that is not a lie about the format.
const Q = 1 / 512;
check("water y extent is 3.00 -> 3.86", Math.abs(minY - 3) < Q && Math.abs(maxY - 3.86) < Q,
  minY.toFixed(4) + " -> " + maxY.toFixed(4));

// ---- T-20 (F-18): a water surface with air over it is emitted twice ----
// A diver looking up used to see straight through the surface. The mesher now adds
// a reversed quad for the top face, but only where the cell above is air: with a
// solid over the water, that solid is what you would see from below anyway.
{
  const mk = lid => {
    const w2 = new MC.World(7, false);
    w2.fillChunk(0, 0, 0);
    for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
      w2.setRaw(x, 0, z, MC.BY_NAME.Stone);
      w2.setRaw(x, 1, z, MC.BY_NAME.Water);
      if (lid) w2.setRaw(x, 2, z, MC.BY_NAME.Stone);
    }
    const bb = MC.mesh.expand(MC.mesh.build(w2, 0, 0), 0, 0), v = bb.wa.v, ii = bb.wa.i;
    let up = 0, down = 0;
    for (let k = 0; k < ii.length; k += 3) {
      const p = n => [v[ii[k + n] * 6], v[ii[k + n] * 6 + 1], v[ii[k + n] * 6 + 2]];
      const nrm = cross(sub(p(1), p(0)), sub(p(2), p(0)));
      if (nrm[1] > 0.5) up++; else if (nrm[1] < -0.5) down++;
    }
    return { up, down };
  };
  const air = mk(false), lid = mk(true);
  check("a water top face with air above is emitted from both sides",
    air.up === lid.up && air.down === lid.down + air.up,
    "air above: up " + air.up + " down " + air.down + " | solid above: up " + lid.up +
    " down " + lid.down + " (the extra " + (air.down - lid.down) + " down-facing triangles are the flips)");
}
const ao = new Set();
for (const key of ["op"]) for (let k = 0; k < b[key].v.length; k += 6) ao.add(+b[key].v[k + 5].toFixed(3));
check("AO produces several distinct light values", ao.size >= 3, [...ao].sort((a, c) => a - c).join(","));
// A black opaque vertex means the mesher multiplied the vertex light by 0 — the
// whole world renders as silhouettes when that happens.
let black = 0, litMax = 0;
for (const key of ["op"]) for (let k = 5; k < b[key].v.length; k += 6) { if (b[key].v[k] < 0.05) black++; litMax = Math.max(litMax, b[key].v[k]); }
check("no black faces and at least one fully lit", black === 0 && litMax > 0.9,
  "black verts " + black + " | max light " + litMax.toFixed(3));
// The mesher maps UVs as (tile + inset) / GRID on BOTH axes, so the atlas must
// stay a GRID x GRID square. A taller atlas stretches every v and samples the
// tile below (striped, wrong textures).
{
  const A = MC.textures, cv = A.build();
  check("atlas is " + A.GRID + "x" + A.GRID + " of " + A.TS + "px tiles",
    cv.width === A.TS * A.GRID && cv.height === A.TS * A.GRID,
    cv.width + "x" + cv.height + " for a " + A.GRID + "x" + A.GRID + " atlas of " + A.TS + "px");
}

// ---- chunk-local indexing: the same scene in two chunks must mesh identically ----
{
  const w2 = new MC.World(5, false);
  // four identical columns of chunks so (0,0) and (1,0) see the same neighbourhood
  for (const cx of [-1, 0, 1, 2]) {
    w2.fillChunk(cx, 0, 0);
    for (let y = 0; y <= 1; y++) for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++)
      w2.setRaw(cx * 16 + x, y, z, MC.BY_NAME.Stone);
    w2.setRaw(cx * 16 + 3, 2, 4, MC.BY_NAME.Grass);
    w2.setRaw(cx * 16 + 3, 2, 5, MC.BY_NAME.Water);
    w2.setRaw(cx * 16 + 7, 2, 7, MC.BY_NAME.Glass);
  }
  const b0 = MC.mesh.expand(MC.mesh.build(w2, 0, 0), 0, 0), b1 = MC.mesh.expand(MC.mesh.build(w2, 1, 0), 1, 0);
  let same = true, nv = 0;
  for (const k of ["op", "wa", "gl"]) {
    if (b0[k].v.length !== b1[k].v.length || b0[k].i.length !== b1[k].i.length) { same = false; break; }
    for (let i = 0; i < b0[k].v.length; i += 6) {
      if (b0[k].v[i] + 16 !== b1[k].v[i] || b0[k].v[i + 1] !== b1[k].v[i + 1] ||
          b0[k].v[i + 2] !== b1[k].v[i + 2] || b0[k].v[i + 3] !== b1[k].v[i + 3] ||
          b0[k].v[i + 4] !== b1[k].v[i + 4] || b0[k].v[i + 5] !== b1[k].v[i + 5]) { same = false; break; }
    }
    nv += b0[k].v.length / 6;
  }
  check("chunk-local indexing: identical mesh at x+16", same, nv + " verts");
}

// ---- frustum culling ----
const view = MC.mat.translate(-70, -30, -70);            // yaw 0, pitch 0 -> looking towards -Z
const vp = MC.mat.mul(MC.mat.perspective(1.22, 1.6, 0.06, 260), view);
const planes = MC.frustumPlanes(vp);
const vis = (cx, cz) => MC.boxVisible(planes, cx * 16, 0, cz * 16, cx * 16 + 16, 64, cz * 16 + 16);
const cases = [[4, 0, true], [4, 4, true], [3, 1, true], [4, 7, false], [0, 4, false], [7, 7, false], [0, 7, false]];
const bad = cases.filter(([cx, cz, exp]) => vis(cx, cz) !== exp);
check("frustum culling keeps the 3 in front and drops the 4 behind", bad.length === 0,
  bad.length ? bad.map(([cx, cz, exp]) => cx + "," + cz + " got " + vis(cx, cz) + " expected " + exp).join(" ")
     : cases.map(([cx, cz]) => cx + "," + cz).join(" "));

// ---- fog (T-08 / F-06) ----
// MC.fogFactor is the JS mirror of the shader's fog. The point of the task: the
// fog must be essentially total at the last ring that is meshed, or the world
// ends in a lit silhouette and chunks pop in visibly.
{
  const CS = MC.DIMS.CS;
  const bad = [], seen = [];
  for (const R of [3, 8, 12]) for (const sun of [0, 0.5, 1]) {
    const env = MC.fogFor(R, sun, 1, false);
    const d = (R - 0.5) * CS;                       // the last ring that meshes
    // alt 60 is the worst case: the height haze is at full strength up there.
    const f = MC.fogFactor(d, 60, env);
    if (f < 0.98 || !(env.fogNear < env.fogFar && env.fogFar <= d &&
                      env.farPlane > env.fogFar && env.farPlane <= 2 * env.fogFar))
      bad.push("R" + R + " sun" + sun + " f=" + f.toFixed(3) + " " + JSON.stringify(env));
    if (R === 8) seen.push("sun" + sun + " f@" + d + "=" + f.toFixed(3));
  }
  check("fog >= 0.98 at the last meshed ring, R3/8/12 x sun 0/.5/1", bad.length === 0,
    bad.length ? bad.join(" ") : seen.join(" "));

  // the haze may soften the fog inside the band, but it must not hold it back at
  // the boundary, and the fog must not be total too early either
  const env = MC.fogFor(8, 1, 1, false);
  const edge = (8 - 0.5) * CS;
  check("height haze cannot thin the fog at the boundary",
    Math.abs(MC.fogFactor(edge, 60, env) - MC.fogFactor(edge, 0, env)) < 1e-9,
    "high " + MC.fogFactor(edge, 60, env).toFixed(4) + " vs low " + MC.fogFactor(edge, 0, env).toFixed(4));
  check("fog is still clear just past fogNear",
    MC.fogFactor(env.fogNear, 8, env) < 0.02 && MC.fogFactor(env.fogNear + 8, 8, env) < 0.15,
    "near=" + env.fogNear.toFixed(1) + " f@near+8=" + MC.fogFactor(env.fogNear + 8, 8, env).toFixed(3));
  console.log("fog R8 day:", "near=" + env.fogNear.toFixed(1), "far=" + env.fogFar.toFixed(1),
    "f@60=" + MC.fogFactor(60, 8, env).toFixed(2), "f@far=" + MC.fogFactor(env.fogFar, 8, env).toFixed(3));
}

// ---- NF-26: the per-section facts the renderer culls with ----
// The renderer floods out from the section the camera is standing in, along any
// face that both sides have air on. So the fact it needs is exact and simple:
// does this section have a cell that light gets through anywhere on this face?
{
  const ws = new MC.World(2, false);
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) ws.fillChunk(cx, cz, MC.BY_NAME.Stone);
  let st = MC.mesh.build(ws, 0, 0).stats;
  check("rock solid up to every face reports air on none of them",
    st.every(s => s.airFace === 0),
    "masks " + st.map(s => s.airFace).join(",") + " (0 = no face holds a cell light gets through)");
  check("the opaque count is the cells that block light",
    st[0].opaque === 4096 && st[1].opaque === 4096, "solid " + st[0].opaque + " of 4096");
  check("rock with no light in it reports no light",
    st[0].maxL === 0 && st[1].maxL === 0, "max light " + st.map(s => s.maxL).join(","));
  // a cavity that never reaches a face: from outside the section, nothing changed
  for (let x = 4; x <= 11; x++) for (let z = 4; z <= 11; z++) for (let y = 18; y <= 26; y++) ws.setRaw(x, y, z, 0);
  st = MC.mesh.build(ws, 0, 0).stats;
  check("a cavity buried inside the section leaves every face as it was",
    st[1].airFace === 0 && st[1].opaque === 4096 - 8 * 8 * 9,
    "mask " + st[1].airFace + " | opaque " + st[1].opaque + " of 4096");
  // a shaft that crosses the face between two chunks: air on that face on both sides
  for (let x = 15; x <= 17; x++) for (let y = 16; y <= 31; y++) ws.setRaw(x, y, 8, 0);
  st = MC.mesh.build(ws, 0, 0).stats;
  const side = MC.mesh.build(ws, 1, 0).stats;
  check("air that crosses a face shows on that face, on both sides of it",
    (st[1].airFace & 2) !== 0 && (side[1].airFace & 1) !== 0 && (st[1].airFace & 1) === 0,
    "section 1 mask " + st[1].airFace + " (bit 1 is +x) | neighbour " + side[1].airFace + " (bit 0 is -x)");
  ws.setRaw(8, 20, 8, MC.BY_NAME.Torch);
  st = MC.mesh.build(ws, 0, 0).stats;
  check("a torch inside the cavity shows up in the section's light",
    st[1].maxL >= 12 && st[0].maxL === 0,
    "cavity section max light " + st[1].maxL + ", the floor below stays " + st[0].maxL);
  // The mask says WHERE on the face the open cells are, and that is the part the
  // renderer needs: air on both sides of a face only matters where the two cells
  // are the same cell. Bit (a*16 + b) of face f lives at word (a*16+b)>>5, and the
  // shaft is at z=8 (a=8) from y=16 up (b=0) in section 1.
  const bit = 1 << ((8 * 16) & 31), word = (8 * 16) >> 5;
  check("the mask puts the air at the cell it is really at, on both sides",
    (st[1].mask[8 + word] & bit) !== 0 && (side[1].mask[0 + word] & bit) !== 0 &&
    MC.mesh.linked(st[1].mask, 8, side[1].mask, 0),
    "face +x word " + word + " bit " + bit + " of section 1 and face -x of its neighbour");
  // Air on both sides that does not line up must not connect the two sections.
  const wq = new MC.World(2, false);
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) wq.fillChunk(cx, cz, MC.BY_NAME.Stone);
  wq.setRaw(15, 20, 8, 0); wq.setRaw(16, 20, 9, 0);
  const qa = MC.mesh.build(wq, 0, 0).stats[1], qb = MC.mesh.build(wq, 1, 0).stats[1];
  check("air on both sides of a face still does not connect unless the cells line up",
    qa.airFace === 2 && qb.airFace === 1 && !MC.mesh.linked(qa.mask, 8, qb.mask, 0),
    "centre face " + qa.airFace + " | neighbour face " + qb.airFace + " (one at z=8, the other at z=9)");
}

// ---------------------------------------------------------------- NF-43 models
// The spec's gate for creature rendering is the same winding check the terrain
// passes, run over every box of every model. A model is data, so this is the only
// thing standing between a typo in js/models.js and an animal inside out.
{
  const FN = ["+x", "-x", "+y", "-y", "+z", "-z"];
  const normals = [
    [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]
  ];
  for (const type of MC.modelTypes()) {
    const mesh = MC.modelMesh(type);
    const counts = {};
    let bad = 0, degenerate = 0, worst = Infinity;
    for (let t = 0; t < mesh.m; t += 3) {
      const p = [0, 1, 2].map(k => {
        const o = mesh.i[t + k] * MC.MODEL_VSTRIDE;
        return [mesh.v[o], mesh.v[o + 1], mesh.v[o + 2]];
      });
      const nrm = cross(sub(p[1], p[0]), sub(p[2], p[0]));
      // Two triangles per face, six faces per part: the face table index is half
      // the triangle index within the part.
      const fi = ((((t / 3) | 0) >> 1) % 6);
      const dot = nrm[0] * normals[fi][0] + nrm[1] * normals[fi][1] + nrm[2] * normals[fi][2];
      counts[FN[fi]] = (counts[FN[fi]] || 0) + dot;
      const area = 0.5 * Math.sqrt(nrm[0] * nrm[0] + nrm[1] * nrm[1] + nrm[2] * nrm[2]);
      if (dot <= 0) bad++;
      if (area < 1e-6) degenerate++;
      worst = Math.min(worst, area);
    }
    check(type + " model: every box face is wound outward",
      bad === 0 && Object.keys(counts).length === 6,
      Object.entries(counts).map(([k, v]) => k + " " + v.toFixed(3)).join(" "));
    check(type + " model: no degenerate triangles", degenerate === 0,
      "smallest face " + worst.toFixed(4) + " sq units");
    check(type + " model: 24 vertices per part, cached",
      mesh.n === mesh.parts * 24 && MC.modelMesh(type) === mesh,
      mesh.parts + " parts, " + mesh.n + " verts, " + (mesh.m / 3) + " tris");

    // UVs must stay inside the tile they were given, inset by a half pixel. A UV
    // that drifts a whole pixel is not a bug you can see in a screenshot until two
    // animals share a tile and one of them grows a patch of its neighbour's hide.
    let uvBad = 0, firstBad = null;
    for (let vi = 0; vi < mesh.n; vi++) {
      const o = vi * MC.MODEL_VSTRIDE, u = mesh.v[o + 3], v = mesh.v[o + 4];
      const part = mesh.v[o + 6] | 0;
      const tile = MC.CTILES[MC.MODELS[type].parts[part].tile];
      const lo = (tile % 4) / 4, hi = lo + 1 / 4;
      const vlo = ((tile / 4) | 0) / 4, vhi = vlo + 1 / 4;
      if (u < lo || u > hi || v < vlo || v > vhi) {
        uvBad++;
        if (!firstBad) firstBad = "part " + part + " uv " + u.toFixed(3) + "," + v.toFixed(3);
      }
    }
    check(type + " model: every uv stays inside its own tile", uvBad === 0,
      firstBad || "all " + mesh.n + " corners inside their 16x16 patch");

    // A pivot typo shows up as geometry in the next chunk over. These are the loose
    // bounds - they catch a runaway number, not a bad fit; the fit against each
    // species' physics box is checked per species below.
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity,
        minZ = Infinity, maxZ = -Infinity;
    for (let vi = 0; vi < mesh.n; vi++) {
      const o = vi * MC.MODEL_VSTRIDE;
      minX = Math.min(minX, mesh.v[o]); maxX = Math.max(maxX, mesh.v[o]);
      minY = Math.min(minY, mesh.v[o + 1]); maxY = Math.max(maxY, mesh.v[o + 1]);
      minZ = Math.min(minZ, mesh.v[o + 2]); maxZ = Math.max(maxZ, mesh.v[o + 2]);
    }
    check(type + " model: no part runs away from the animal",
      minY >= -0.02 && maxY <= 2.0 && Math.abs(minZ) <= 1.0 && Math.abs(maxZ) <= 1.0 &&
      minX >= -1.2 && maxX <= 1.6,
      "x " + minX.toFixed(2) + ".." + maxX.toFixed(2) + " y " + minY.toFixed(2) + ".." +
      maxY.toFixed(2) + " z " + minZ.toFixed(2) + ".." + maxZ.toFixed(2));
  }
  check("a model may not outgrow the shader's part array",
    MC.modelTypes().every(t => MC.modelMesh(t).parts <= MC.MODEL_PART_MAX),
    MC.modelTypes().map(t => t + " " + MC.modelMesh(t).parts + "/" + MC.MODEL_PART_MAX).join(" "));

  // The animation is a matrix per part; if a part ever stopped being transformed
  // the animal would be a statue with a moving shadow. Walk cycle at four phases,
  // and the legs must actually move.
  const out = new Float32Array(16 * MC.MODEL_PART_MAX);
  const legAt = MC.MODELS.walker.parts.findIndex(p => p.name === "legFL");
  const seen = {};
  for (const ph of [0, 0.8, 1.6, 2.4]) {
    MC.modelAnim("walker", { heading: 0, anim: { phase: ph, offset: 0, speed: 2.2,
      headYaw: 0, headPitch: 0, hurt: 0, fallen: 0, moving: true } }, out);
    const k = legAt * 16;
    seen[ph] = out[k] + "," + out[k + 1];       // legFL: cos and sin of the swing
  }
  const vals = Object.values(seen);
  check("the walk cycle actually swings the legs",
    new Set(vals).size === vals.length, vals.join(" | "));
  const idle = new Float32Array(16 * MC.MODEL_PART_MAX);
  MC.modelAnim("walker", { heading: 0, anim: { phase: 1.6, offset: 0, speed: 0,
    headYaw: 0, headPitch: 0, hurt: 0, fallen: 0, moving: false } }, idle);
  check("standing still puts the legs back under the body",
    Math.abs(idle[legAt * 16 + 1]) < 1e-6 && Math.abs(idle[legAt * 16] - 1) < 1e-6,
    "sin " + idle[legAt * 16 + 1].toFixed(4));
  // Death is a roll about the animal's own long axis: the back tips sideways, the
  // height collapses to the body's depth, and nothing ends up under the floor.
  const mm = new Float32Array(16);
  MC.modelMatrix({ type: "walker", body: { pos: [0, 0, 0], height: 1 }, heading: 0,
    anim: { fallen: 1 } }, mm);
  const wm = MC.modelMesh("walker");
  let lo = Infinity, hi = -Infinity, fwd = 0;
  for (let vi = 0; vi < wm.n; vi++) {
    const o = vi * MC.MODEL_VSTRIDE;
    const y = mm[1] * wm.v[o] + mm[5] * wm.v[o + 1] + mm[9] * wm.v[o + 2] + mm[13];
    const x = mm[0] * wm.v[o] + mm[4] * wm.v[o + 1] + mm[8] * wm.v[o + 2] + mm[12];
    lo = Math.min(lo, y); hi = Math.max(hi, y); fwd = Math.max(fwd, Math.abs(x));
  }
  // NF-44: every species in the entity table has a model, and the model has to fit
  // the body the physics reserved for it. The convention, stated here because it is
  // a design decision and not a fact about boxes: the trunk sits inside the AABB,
  // the head and neck may reach forward past it (that is what grazing looks like),
  // and a crest - ears, horns, a comb - may stand up to a quarter block above the
  // collision height. What is not allowed is a body wider than its box, or a model
  // that floats above the floor or sinks through it.
  for (const type in MC.ENTITY_TYPES) {
    const t = MC.ENTITY_TYPES[type];
    if (!t.model) continue;
    const m = MC.modelMesh(t.model);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let vi = 0; vi < m.n; vi++) {
      const o = vi * MC.MODEL_VSTRIDE;
      x0 = Math.min(x0, m.v[o]); x1 = Math.max(x1, m.v[o]);
      y0 = Math.min(y0, m.v[o + 1]); y1 = Math.max(y1, m.v[o + 1]);
      z0 = Math.min(z0, m.v[o + 2]); z1 = Math.max(z1, m.v[o + 2]);
    }
    const wide = Math.max(Math.abs(z0), Math.abs(z1)) <= t.half + 0.05;
    const sunk = y0 >= -0.02, float = y1 <= t.height + 0.25, onFloor = y0 <= 0.02;
    const reach = x1 <= t.half + 0.6 && x0 >= -(t.half + 0.25);
    check(type + "'s model fits the body js/entities.js gave it",
      wide && sunk && float && onFloor && reach,
      "box half " + t.half + " height " + t.height + " | x " + x0.toFixed(2) + ".." + x1.toFixed(2) +
      " y " + y0.toFixed(2) + ".." + y1.toFixed(2) + " z " + z0.toFixed(2) + ".." + z1.toFixed(2));
  }

  check("a dead animal rolls onto its side instead of standing on nothing",
    hi - lo < 0.7 && lo > -0.02 && fwd > 0.7,
    "lying height " + (hi - lo).toFixed(2) + " (standing 0.80), lowest " +
    lo.toFixed(3) + ", reaches " + fwd.toFixed(2) + " along the ground");
}

report();
