// NF-38: seasons, temperature, snow. node test/season.js
//
// The rule the whole feature rests on: a season changes how a chunk is DRAWN, never
// what is stored in it. A world saved in July loads as a July world; the winter is
// in the calendar, not in the voxels.
const fs = require("fs"), path = require("path"), vm = require("vm");
const fakeCanvas = { width: 0, height: 0, getContext: () => ({
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(256) }), imageSmoothingEnabled: true }) };
const sandbox = { console, setTimeout, document: { createElement: () => fakeCanvas }, localStorage: {} };
sandbox.window = sandbox; vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "textures.js", "noise.js", "gen-core.js", "clock.js", "weather.js",
                 "world.js", "light.js", "shapes.js", "mesher.js"])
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
const SPRING = 0, SUMMER = 8, AUTUMN = 16, WINTER = 24;

// ---- the temperature model ----
// Cold is only half of it: dry ground sheds snow, so a desert stays bare whatever
// the temperature map says about it. (The map and the biome choice are separate
// weights - some desert columns sit in the cold half of the map by construction.)
check("a wet, cold column is the only kind that wears snow",
  MC.snowCover(0.30, 22, WINTER, 0.70) >= 0.5 && MC.snowCover(0.30, 22, WINTER, 0.40) < 0.5,
  "wet " + MC.snowCover(0.30, 22, WINTER, 0.70).toFixed(2) +
  " dry " + MC.snowCover(0.30, 22, WINTER, 0.40).toFixed(2));
check("a desert column never freezes, in any season",
  [SPRING, SUMMER, AUTUMN, WINTER].every(d => !MC.frozen(0.30, 22, d, 0.40)),
  [SPRING, SUMMER, AUTUMN, WINTER].map(d => MC.snowCover(0.30, 22, d, 0.40).toFixed(2)).join(" "));
check("taiga goes white in winter and green in summer",
  MC.frozen(0.36, 30, WINTER, 0.70) && !MC.frozen(0.36, 30, SUMMER, 0.70),
  "cover winter " + MC.snowCover(0.36, 30, WINTER, 0.70).toFixed(2) +
  " summer " + MC.snowCover(0.36, 30, SUMMER, 0.70).toFixed(2));
check("plains freeze in winter and thaw in spring",
  MC.frozen(0.50, 22, WINTER, 0.62) && !MC.frozen(0.50, 22, SPRING, 0.62),
  "cover winter " + MC.snowCover(0.50, 22, WINTER, 0.62).toFixed(2) +
  " spring " + MC.snowCover(0.50, 22, SPRING, 0.62).toFixed(2));
check("high ground is colder than the lowland it stands on",
  MC.seasonTemp(0.55, 52, SUMMER) < MC.seasonTemp(0.55, 20, SUMMER) - 0.3,
  "at 52 " + MC.seasonTemp(0.55, 52, SUMMER).toFixed(2) +
  ", at 20 " + MC.seasonTemp(0.55, 20, SUMMER).toFixed(2));
check("autumn is colder than summer and warmer than winter",
  MC.seasonTemp(0.5, 22, SUMMER) > MC.seasonTemp(0.5, 22, AUTUMN) &&
  MC.seasonTemp(0.5, 22, AUTUMN) > MC.seasonTemp(0.5, 22, WINTER),
  [SPRING, SUMMER, AUTUMN, WINTER].map(d => MC.seasonTemp(0.5, 22, d).toFixed(2)).join(" "));

// ---- the colour table ----
const tints = [0, 8, 16, 24].map(d => MC.seasonTint(d));
check("every season has a colour for grass, oak and spruce",
  tints.every(t => t && t.grass && t.leaves && t.spruce) &&
  tints.every(t => [t.grass, t.leaves, t.spruce].every(c => c.every(v => v > 0 && v <= 1))),
  "grass " + tints.map(t => t.grass.join("/")).join(" "));
check("autumn oak goes red and winter oak goes grey",
  tints[2].leaves[0] > tints[2].leaves[1] && tints[2].leaves[1] > tints[2].leaves[2] &&
  Math.abs(tints[3].leaves[0] - tints[3].leaves[2]) < 0.1,
  "autumn " + tints[2].leaves.join(",") + " winter " + tints[3].leaves.join(","));
check("spruce keeps its green through the winter",
  tints[3].spruce[1] > tints[3].spruce[0] && tints[3].spruce[1] >= tints[3].spruce[2],
  "winter spruce " + tints[3].spruce.join(","));
check("winter grass is the least green of the four",
  [0, 1, 2].every(i => tints[i].grass[1] > tints[3].grass[1]),
  "green " + tints.map(t => t.grass[1].toFixed(2)).join(" "));

// ---- the mesher paints exposed tops with snow ----
// A hand-built world, and frozenAt pinned, so the routing is tested on its own and
// not against wherever the biome map happens to put a cold column this week.
function flat() {
  const w = new MC.World(2, false);
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) {
    w.ensure(cx, cz);
    w.fillChunk(cx, cz, B.Stone);
    for (let x = 0; x < D.CS; x++) for (let z = 0; z < D.CS; z++)
      for (let y = 10; y < D.H; y++) w.setRaw(x, y, z, 0);
  }
  for (let x = 0; x < D.CS; x++) for (let z = 0; z < D.CS; z++) w.setRaw(x, 9, z, B.Grass);
  return w;
}
const GRID = MC.textures.GRID;
// A face's UVs cover one tile, so the tile is the lowest corner of the range -
// "lowest", not "the first vertex's", because some faces flip their V.
function tileOfQuad(v, q) {
  let tu = 99, tv = 99;
  for (let k = 0; k < 4; k++) {
    const t = (q + k) * 6;
    tu = Math.min(tu, Math.floor(v[t + 3] * GRID + 0.05));
    tv = Math.min(tv, Math.floor(v[t + 4] * GRID + 0.05));
  }
  return tu + tv * GRID;
}
const SNOW_TILE = MC.BLOCKS[B.Snow].top, ICE_TILE = MC.BLOCKS[B.Ice].top;

const warm = flat();
warm.clock.day = WINTER;
warm.frozenAt = () => false;
const warmM = MC.mesh.expand(MC.mesh.build(warm, 0, 0), 0, 0);
const cold = flat();
cold.clock.day = WINTER;
cold.frozenAt = () => true;
const coldM = MC.mesh.expand(MC.mesh.build(cold, 0, 0), 0, 0);

// A face is four vertices in a row; a horizontal face has all four at the same
// height, which is what separates a top face from the sides of the same block.
function quads(m, bucket) {
  const v = m[bucket].v, out = [];
  for (let q = 0; q + 3 < v.length / 6; q += 4) {
    const y = v[q * 6 + 1];
    let flat = true;
    for (let k = 1; k < 4; k++) if (Math.abs(v[(q + k) * 6 + 1] - y) > 1e-6) flat = false;
    out.push({ y: y, flat: flat, tile: tileOfQuad(v, q) });
  }
  return out;
}
function topTiles(m, bucket, y) {
  return quads(m, bucket).filter(q => q.flat && Math.abs(q.y - y) < 1e-6).map(q => q.tile);
}
const warmTop = topTiles(warmM, "op", 10), coldTop = topTiles(coldM, "op", 10);

// The day the snow is decided for is the one the game says (world.frostDay), not
// the World's own clock. The generation worker's World has a clock that never
// ticks, so reading the clock there meshed every chunk for day 0 - spring - and a
// season lock was ignored on the main thread too. frozenAt is pinned to "is this
// winter?" so only the day routing is under test.
{
  const asked = [];
  const w = flat();
  w.clock.day = 0;                              // what a worker's World always says
  w.frozenAt = (x, z, day) => { asked.push(day); return MC.seasonIndex(day) === 3; };
  w.frostDay = WINTER;
  const top = topTiles(MC.mesh.expand(MC.mesh.build(w, 0, 0), 0, 0), "op", 10);
  check("the mesher snows for world.frostDay, not for the World's own clock",
    top.length > 0 && top.every(t => t === SNOW_TILE) && asked.length && asked.every(d => d === WINTER),
    "frostDay " + WINTER + ", clock day 0 | days asked " + [...new Set(asked)].join(",") +
    " | tiles " + [...new Set(top)].join(","));
  delete w.frostDay;
  asked.length = 0;
  w.dirtyAll();
  const top2 = topTiles(MC.mesh.expand(MC.mesh.build(w, 0, 0), 0, 0), "op", 10);
  check("and without frostDay it falls back to the clock",
    top2.length > 0 && top2.every(t => t === MC.BLOCKS[B.Grass].top) && asked.every(d => d === 0),
    "days asked " + [...new Set(asked)].join(","));
}
check("a frozen column's exposed top face is drawn with the snow tile",
  coldTop.length > 0 && coldTop.every(t => t === SNOW_TILE),
  coldTop.length + " top faces, tiles " + [...new Set(coldTop)].join(","));
check("and a warm one keeps the tile the block asked for",
  warmTop.length > 0 && warmTop.every(t => t === MC.BLOCKS[B.Grass].top),
  warmTop.length + " faces, tiles " + [...new Set(warmTop)].join(","));

// A face the sky cannot see does not get a layer.
const roof = flat();
roof.clock.day = WINTER;
roof.frozenAt = () => true;
for (let x = 0; x < D.CS; x += 2) for (let z = 0; z < D.CS; z += 2) roof.setRaw(x, 10, z, B.Stone);
const roofM = MC.mesh.expand(MC.mesh.build(roof, 0, 0), 0, 0);
const roofTops = topTiles(roofM, "op", 10);
const roofSnow = roofTops.filter(t => t === SNOW_TILE).length;
const roofGrass = roofTops.filter(t => t !== SNOW_TILE).length;
// Half the grid got a block on it. A covered face is not drawn at all - that is
// what a solid neighbour means - so it cannot be snowed either: 256 tops become
// 192, and every one of those is snow.
check("a roofed-over top face is not drawn, and so never wears snow",
  roofSnow === 192 && roofGrass === 0 && coldTop.length === 256,
  coldTop.length + " tops bare sky, " + roofSnow + " with a roof over every other cell");

// Water: the surface reads as ice, and only the surface.
const pool = flat();
pool.clock.day = WINTER;
pool.frozenAt = () => true;
for (let x = 4; x < 12; x++) for (let z = 4; z < 12; z++) {
  pool.setRaw(x, 10, z, 0);
  pool.setRaw(x, 11, z, B.Water);
}
const poolM = MC.mesh.expand(MC.mesh.build(pool, 0, 0), 0, 0);
{
  // The surface of a source sits at 11.86; the sides run from 11 up to it and are
  // not flat, so they are not mistaken for it.
  const surf = quads(poolM, "wa").filter(q => q.flat && q.y > 11.5);
  const sides = quads(poolM, "wa").filter(q => !q.flat);
  const ice = surf.filter(q => q.tile === ICE_TILE).length;
  const sideWater = sides.filter(q => q.tile === MC.BLOCKS[B.Water].side).length;
  check("a frozen column's water surface is drawn as ice, its sides stay water",
    surf.length === 64 && ice === 64 && sides.length > 0 && sideWater === sides.length,
    ice + " ice surfaces of " + surf.length + ", " + sideWater + "/" + sides.length + " sides still water");
}

// ---- the store does not move ----
function checksum(w) {
  let h = 0;
  for (const c of w.map.values()) {
    if (!c.data) continue;
    for (let i = 0; i < c.data.length; i++) h = (h * 31 + c.data[i]) >>> 0;
  }
  return h;
}
// A chunk the model says is cold, so the comparison is about the mesh and not
// about whether this seed happens to have a cold column at (0,0).
// A cold chunk that the generator has NOT already covered in snow blocks - the
// mountains above the snowline wear snow in July, which would make the comparison
// below meaningless.
let snowChunk = null;
outer:
for (let cz = -6; cz <= 6 && !snowChunk; cz++)
  for (let cx = -6; cx <= 6; cx++) {
    const probe = new MC.World(4242, true);
    if (probe.frozenAt(cx * 16 + 8, cz * 16 + 8, WINTER) && probe.colRec(cx * 16 + 8, cz * 16 + 8).h < 30) {
      snowChunk = [cx, cz];
      break outer;
    }
  }

const gen = new MC.World(4242, true);
for (let cz = -6; cz <= 6; cz++) for (let cx = -6; cx <= 6; cx++) gen.ensure(cx, cz);
gen.clock.day = SPRING;
const springSum = checksum(gen);
const springMesh = MC.mesh.expand(MC.mesh.build(gen, snowChunk[0], snowChunk[1]), snowChunk[0], snowChunk[1]);
gen.clock.day = WINTER;
const winterSum = checksum(gen);
const winterMesh = MC.mesh.expand(MC.mesh.build(gen, snowChunk[0], snowChunk[1]), snowChunk[0], snowChunk[1]);
check("the voxels of every chunk are identical in spring and in winter",
  springSum === winterSum, "checksum " + springSum + " both seasons");
function snowFaces(m) {
  let n = 0;
  for (const q of quads(m, "op")) if (q.tile === SNOW_TILE) n++;
  return n;
}
const sNow = snowFaces(springMesh), wNow = snowFaces(winterMesh);
// The generator already puts snow blocks above the snowline, so the claim is not
// "winter introduces the tile" but "winter covers a lot more of the chunk with it".
check("and the mesh is not: winter snows over far more of the chunk than spring",
  wNow > sNow + 100, "spring " + sNow + " snow faces -> winter " + wNow + " at chunk " + snowChunk.join(",") + " (" + gen.colRec(snowChunk[0] * 16 + 8, snowChunk[1] * 16 + 8).bio.name + ")");

// A real generated world: cold columns in winter, and the desert stays bare.
let frozen = 0, thawed = 0, desertFrozen = 0, desert = 0;
for (let z = -60; z < 60; z += 3) for (let x = -60; x < 60; x += 3) {
  const r = gen.colRec(x, z);
  if (gen.frozenAt(x, z, WINTER)) frozen++; else thawed++;
  if (r.bio.name === "desert") { desert++; if (gen.frozenAt(x, z, WINTER)) desertFrozen++; }
}
check("a winter world has both snow and bare ground",
  frozen > 200 && thawed > 200, frozen + " snowed, " + thawed + " bare of " + (frozen + thawed));
check("no desert column is snowed in winter",
  desert > 0 && desertFrozen === 0, desertFrozen + " of " + desert + " desert columns");

const gen2 = new MC.World(4242, true);
let same = true;
for (let z = -40; z < 40; z += 5) for (let x = -40; x < 40; x += 5)
  if (gen.frozenAt(x, z, WINTER) !== gen2.frozenAt(x, z, WINTER)) same = false;
check("the same seed freezes the same columns", same, "80x80 columns sampled");

// dirtyAll is what a season change uses to ask for a rebuild.
gen.dirtyAll();
let dirty = 0;
for (const c of gen.map.values()) if (c.dirty) dirty++;
check("dirtyAll asks every loaded chunk for a rebuild",
  dirty === gen.map.size && dirty > 100, dirty + " of " + gen.map.size + " chunks");

report();
