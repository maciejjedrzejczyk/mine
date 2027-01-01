// NF-35 gate: sand and gravel that lose support.  node test/fall.js
//
// The interesting question here is not "does a block move down" - it is what
// "down" means when the thing under the block is a half slab, a fence post, a
// torch, or water. Those are answered by reusing js/body.js, so this suite checks
// the answers rather than the arithmetic.
const fs = require("fs"), path = require("path"), vm = require("vm");
const fakeCanvas = { width: 0, height: 0, getContext: () => ({
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(256) }), imageSmoothingEnabled: true }) };
const sandbox = { console, setTimeout, document: { createElement: () => fakeCanvas },
  localStorage: (() => { const s = {}; return { getItem: k => s[k] || null, setItem: (k, v) => { s[k] = String(v); }, removeItem: k => { delete s[k]; } }; })() };
sandbox.window = sandbox; vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "textures.js", "noise.js", "gen-core.js", "clock.js", "weather.js","world.js",
                 "light.js", "flow.js", "shapes.js", "mesher.js", "body.js", "health.js", "player.js", "fall.js"])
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

// 3x3 chunks of stone up to y=9, air above. FLOOR is the top solid cell, SURF the
// first air cell - everything is built at SURF and above so the floor is never in
// the way of what is being measured.
const FLOOR = 9, SURF = 10;
function arena() {
  const w = new MC.World(2, false);
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) {
    w.ensure(cx, cz);
    w.fillChunk(cx, cz, B.Stone);
  }
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++)
    for (let y = SURF; y < D.H; y++)
      for (let lz = 0; lz < D.CS; lz++) for (let lx = 0; lx < D.CS; lx++)
        w.setRaw(cx * D.CS + lx, y, cz * D.CS + lz, 0);
  return w;
}
function fresh(opts) { return { w: arena(), F: new MC.Fall(opts || {}) }; }

check("sand and gravel are the falling materials",
  MC.BLOCKS[B.Sand].falls === true && MC.BLOCKS[B.Gravel].falls === true &&
  !MC.BLOCKS[B.Stone].falls && !MC.BLOCKS[B.Dirt].falls,
  "Sand, Gravel fall; Stone, Dirt do not");

// ---- it falls, and it lands where the body says, not where the cell says ----
{
  const { w, F } = fresh();
  w.set(8, 12, 8, B.Sand);
  F.wake(w, 8, 12, 8);
  F.step(w, 1 / 60);
  check("a block in the air is out of the world",
    w.get(8, 12, 8) === 0 && F.pending() === 1,
    "cell 8,12,8 is " + w.get(8, 12, 8) + " with " + F.pending() + " in flight");
  F.drain(w, 1 / 60);
  check("and it lands on the floor below",
    w.get(8, 10, 8) === B.Sand && w.get(8, 11, 8) === 0 && w.get(8, 12, 8) === 0,
    "column reads " + [12, 11, 10].map(y => MC.BLOCKS[w.get(8, y, 8)] ? MC.BLOCKS[w.get(8, y, 8)].name : "air").join("/"));
}
{
  const { w, F } = fresh();
  w.set(8, 10, 8, B.Sand); w.set(8, 11, 8, B.Sand);
  F.wake(w, 8, 10, 8); F.wake(w, 8, 11, 8);
  F.drain(w, 1 / 60);
  check("a block with something solid under it does not move",
    w.get(8, 10, 8) === B.Sand && w.get(8, 11, 8) === B.Sand && F.stats.started === 0,
    F.stats.started + " blocks launched");
}

// ---- what counts as support ----
{
  const { w, F } = fresh();
  for (let y = 10; y <= 12; y++) w.set(8, y, 8, B.Water, 0);
  w.set(8, 13, 8, B.Sand);
  F.wake(w, 8, 13, 8); F.drain(w, 1 / 60);
  check("water does not hold a block up",
    w.get(8, 10, 8) === B.Sand && w.get(8, 11, 8) === B.Water,
    "floor cell " + (MC.BLOCKS[w.get(8, 10, 8)] || {}).name + ", one up " + (MC.BLOCKS[w.get(8, 11, 8)] || {}).name);
}
{
  // A torch does not hold a block up, and it is not crushed either: the block comes
  // down on the torch's cell and breaks into an item (spec NF-35), the torch stays.
  const broke = [];
  const { w, F } = fresh({ onBreak: (id, meta, x, y, z) => broke.push([id, x, y, z]) });
  w.set(8, 10, 8, B.Torch);
  w.set(8, 12, 8, B.Sand);
  F.wake(w, 8, 12, 8); F.drain(w, 1 / 60);
  check("a block landing on a torch breaks into an item, and the torch stays",
    w.get(8, 10, 8) === B.Torch && w.get(8, 11, 8) === 0 && w.get(8, 12, 8) === 0 &&
    broke.length === 1 && broke[0][0] === B.Sand && broke[0][2] === 10 && F.stats.broke === 1,
    "torch cell " + (MC.BLOCKS[w.get(8, 10, 8)] || { name: "air" }).name + " | items " + JSON.stringify(broke));
}
{
  // Water is not something to break on: the block displaces it, as before.
  const broke = [];
  const { w, F } = fresh({ onBreak: id => broke.push(id) });
  w.set(8, 10, 8, B.Water, 0);
  w.set(8, 12, 8, B.Gravel);
  F.wake(w, 8, 12, 8); F.drain(w, 1 / 60);
  check("a block landing in water takes the cell, and nothing breaks",
    w.get(8, 10, 8) === B.Gravel && broke.length === 0, "cell " + (MC.BLOCKS[w.get(8, 10, 8)] || {}).name);
}
{
  const { w, F } = fresh();
  w.set(8, 10, 8, B.Slab, 0);                 // the lower half of the cell
  w.set(8, 12, 8, B.Sand);
  F.wake(w, 8, 12, 8); F.drain(w, 1 / 60);
  check("a half slab holds it up, and the block lands above the slab",
    w.get(8, 10, 8) === B.Slab && w.get(8, 11, 8) === B.Sand,
    "slab still at 10, sand at " + [11, 12].filter(y => w.get(8, y, 8) === B.Sand).join(","));
}
{
  const { w, F } = fresh();
  w.set(8, 10, 8, B.Fence);
  w.set(8, 12, 8, B.Gravel);
  F.wake(w, 8, 12, 8); F.drain(w, 1 / 60);
  check("a fence post holds it at full height",
    w.get(8, 10, 8) === B.Fence && w.get(8, 11, 8) === B.Gravel,
    "gravel at " + [11, 12].filter(y => w.get(8, y, 8) === B.Gravel).join(","));
}
{
  const { w, F } = fresh();
  w.set(8, 11, 8, B.Slab, 1);                 // the upper half: nothing to stand on
  w.set(8, 12, 8, B.Sand);
  F.wake(w, 8, 12, 8); F.drain(w, 1 / 60);
  check("an upper half slab holds a block up at the cell above it",
    w.get(8, 11, 8) === B.Slab && w.get(8, 12, 8) === B.Sand && w.get(8, 10, 8) === 0,
    "slab at 11, sand at " + [10, 12].filter(y => w.get(8, y, 8) === B.Sand).join(","));
}

// ---- the cascade, and where it is recorded ----
{
  const { w, F } = fresh();
  for (let y = 10; y <= 12; y++) w.set(8, y, 8, B.Sand);
  w.setRaw(8, 9, 8, 0);                       // the floor under them goes away
  const before = w.edits.length;
  F.wake(w, 8, 10, 8); F.drain(w, 1 / 60);
  check("taking the floor out drops the whole column, one cell down",
    w.get(8, 9, 8) === B.Sand && w.get(8, 10, 8) === B.Sand && w.get(8, 11, 8) === B.Sand &&
    w.get(8, 12, 8) === 0,
    "column reads " + [9, 10, 11, 12].map(y => w.get(8, y, 8) === B.Sand ? "Sand" : "air").join("/"));
  check("and the fall is in the edit log like any other change",
    w.edits.length - before === 6,
    w.edits.length - before + " edits for 3 blocks (one out, one in each)");
}
{
  const { w, F } = fresh();
  w.set(8, 12, 8, B.Sand);
  F.wake(w, 8, 12, 8); F.drain(w, 1 / 60);
  const e = w.edits.slice(-2);
  check("the log carries the block back in, at the cell it landed in",
    e[0][3] === 0 && e[1][3] === B.Sand && e[1][1] === 10,
    JSON.stringify(e.map(x => [x[0], x[1], x[2], x[3]])));
}

{
  // Spec gate: a 5-high pillar with its base removed lands as 5 blocks, in order,
  // with nothing duplicated and nothing lost.
  const { w, F } = fresh();
  for (let y = 11; y <= 15; y++) w.set(8, y, 8, y % 2 ? B.Sand : B.Gravel);
  w.set(8, 10, 8, B.Dirt);
  w.set(8, 10, 8, 0);                         // the base goes
  F.wake(w, 8, 11, 8); F.drain(w, 1 / 60);
  const col = [10, 11, 12, 13, 14, 15, 16].map(y => w.get(8, y, 8));
  const want = [B.Sand, B.Gravel, B.Sand, B.Gravel, B.Sand, 0, 0];
  check("a 5-high pillar lands as 5 blocks, in order",
    col.every((v, i) => v === want[i]) && F.stats.landed === 5,
    "column 10..16 reads " + col.map(v => (MC.BLOCKS[v] || { name: "air" }).name).join("/"));
}

// ---- a chunk unloaded under a falling block ----
{
  const { w, F } = fresh();
  w.set(8, 30, 8, B.Sand);
  F.wake(w, 8, 30, 8);
  F.step(w, 1 / 60);
  check("the block is in the air", w.get(8, 30, 8) === 0 && F.bodies.length === 1, F.bodies.length + " in flight");
  w.drop(w.chunkAt(0, 0));
  F.step(w, 1 / 60);
  const kept = w.edits.filter(e => e[0] === 8 && e[1] === 30 && e[2] === 8);
  check("an unloaded chunk puts the block back where it started, in the edit log",
    F.bodies.length === 0 && F.stats.cancelled === 1 && kept.length && kept[kept.length - 1][3] === B.Sand,
    F.bodies.length + " in flight | edits for 8,30,8: " + JSON.stringify(kept));
  w.ensure(0, 0);
  check("and the next load of the chunk paints it back", w.get(8, 30, 8) === B.Sand,
    "8,30,8 is " + (MC.BLOCKS[w.get(8, 30, 8)] || { name: "air" }).name);
}

// ---- bounds ----
{
  const { w, F } = fresh({ maxActive: 8 });
  for (let x = 0; x < 16; x++) for (let z = 0; z < 8; z++) w.set(x, 20, z, B.Sand);
  for (let x = 0; x < 16; x++) for (let z = 0; z < 8; z++) F.wake(w, x, 20, z);
  F.step(w, 1 / 60);
  check("only a fixed number of blocks are in the air at once",
    F.bodies.length === 8 && F.stats.dropped === 128 - 8,
    F.bodies.length + " in flight, " + F.stats.dropped + " left where they were");
  F.clear();
}
{
  const { w, F } = fresh({ budget: 4 });
  for (let x = 0; x < 16; x++) w.set(x, 20, 0, B.Sand);
  for (let x = 0; x < 16; x++) F.wake(w, x, 20, 0);
  F.step(w, 1 / 60);
  check("one step looks at a bounded number of cells",
    F.queue.length === 12, 12 + " cells still waiting after a step of 4");
  F.clear();
}

// ---- nothing moves unless an edit asks ----
{
  const w = new MC.World(1, true);            // generated: sand over caves is common
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) w.ensure(cx, cz);
  const F = new MC.Fall({});
  let hanging = 0;
  for (let x = 0; x < 48; x++) for (let z = 0; z < 48; z++) for (let y = 11; y < 40; y++)
    if (MC.BLOCKS[w.get(x, y, z)] && MC.BLOCKS[w.get(x, y, z)].falls &&
        !(MC.BLOCKS[w.get(x, y - 1, z)] && MC.BLOCKS[w.get(x, y - 1, z)].solid)) hanging++;
  for (let i = 0; i < 10; i++) F.step(w, 1 / 60);
  check("a generated world does not decide to fall down when it loads",
    F.stats.started === 0 && F.stats.steps === 0,
    hanging + " blocks of sand hang over air in the first 48x48 columns, " + F.stats.started + " fell");
}

// ---- it replays ----
{
  function collapse() {
    const { w, F } = fresh();
    for (let x = 6; x <= 10; x++) for (let z = 6; z <= 10; z++) w.set(x, 14, z, B.Sand);
    for (let x = 6; x <= 10; x++) for (let z = 6; z <= 10; z++) w.setRaw(x, 13, z, 0);
    for (let x = 6; x <= 10; x++) for (let z = 6; z <= 10; z++) F.wake(w, x, 14, z);
    F.drain(w, 1 / 60);
    let sum = 0;
    for (let x = 6; x <= 10; x++) for (let z = 6; z <= 10; z++) for (let y = 10; y <= 14; y++)
      sum = (sum * 31 + w.get(x, y, z)) | 0;
    return sum;
  }
  const a = collapse(), b = collapse();
  check("the same collapse replays the same way", a === b, "checksum " + a + " vs " + b);
}

report();
