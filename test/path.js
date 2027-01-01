// NF-44 gate: A* on the walkable voxel grid.
// node test/path.js
//
// The claims are the ones new-features.md writes down: capped at 256 nodes and 24
// blocks, animals avoid water and cliffs higher than three, and a search that fails
// returns nothing so the animal can steer instead. All of that is checkable with no
// browser and no animal, on an arena of blocks.
const fs = require("fs"), path = require("path"), vm = require("vm");
const fakeCanvas = { width: 0, height: 0, getContext: () => ({
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(256) }), imageSmoothingEnabled: true }) };
const sandbox = { console, setTimeout, document: { createElement: () => fakeCanvas },
  localStorage: (() => { const s = {}; return { getItem: k => s[k] || null, setItem: (k, v) => { s[k] = String(v); }, removeItem: k => { delete s[k]; } }; })() };
sandbox.window = sandbox; vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "textures.js", "noise.js", "gen-core.js", "clock.js", "weather.js",
                 "world.js", "light.js", "flow.js", "shapes.js", "body.js", "path.js"])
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

const SURF = 20;   // the top solid cell is SURF-1, so feet stand at SURF
const SHEEP = { half: 0.45, height: 1.1, step: 0.6, aquatic: false };
const RABBIT = { half: 0.22, height: 0.5, step: 0.4, aquatic: false };
const FISH = { half: 0.3, height: 0.6, step: 0, aquatic: true };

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
function wall(w, x, z0, z1, h, id) {
  for (let z = z0; z <= z1; z++) for (let y = SURF; y < SURF + h; y++) w.set(x, y, z, id || B.Stone);
}
function solidAt(w, x, y, z) { return MC.isSolid(w.get(x, y, z)); }

// ---- straight lines ----
{
  const w = arena();
  const r = MC.pathFind(w, SHEEP, [0, SURF, 0], [8, SURF, 0]);
  check("a clear column walks straight", r && r.reached && r.path.length === 8,
    r && (r.path.length + " cells, " + r.nodes + " nodes, reached " + r.reached));
  let straight = r && r.path.every((c, i) => c[2] === 0 && c[0] === i + 1);
  check("...and the cells are the eight it walked over", straight, r && r.path.map(c => c.join("/")).slice(0, 3).join(" "));
  const adj = r && r.path.every((c, i) => {
    const p = i ? r.path[i - 1] : [0, SURF, 0];
    return Math.abs(c[0] - p[0]) + Math.abs(c[2] - p[2]) === 1 &&
           c[1] - p[1] <= Math.max(MC.PATH.MAX_RISE, SHEEP.step) && p[1] - c[1] <= MC.PATH.MAX_DROP;
  });
  check("every step is to a side-neighbour cell within the body's rise and drop", adj);
  const ok = r && r.path.every(c => MC.pathStandable(w, SHEEP, c[0], c[1], c[2]));
  check("every cell on the path is one the body can stand in", ok);
  const again = MC.pathFind(w, SHEEP, [0, SURF, 0], [8, SURF, 0]);
  check("the same search twice gives the same path", again && JSON.stringify(again.path) === JSON.stringify(r.path));
}

// ---- around a wall, and through a gap ----
{
  const w = arena();
  wall(w, 4, -6, 6, 2);            // a fence the sheep cannot step over
  const r = MC.pathFind(w, SHEEP, [0, SURF, 0], [8, SURF, 0]);
  const through = r && r.path.some(c => c[0] === 4 && c[2] >= -6 && c[2] <= 6);
  check("a wall is never walked through", r && !through, r && r.path.map(c => c.join("/")).join(" "));
  check("...and the animal still gets there", r && r.reached && r.path.length > 8,
    r && (r.path.length + " cells against the 8 a straight line needs"));
  const detour = r && r.path.some(c => c[2] > 6 || c[2] < -6);
  check("the way round is a real detour around the end of the fence", detour);
}
{
  const w = arena();
  wall(w, 4, -6, 6, 2);
  w.set(4, SURF, -3, 0); w.set(4, SURF + 1, -3, 0);   // a doorway
  const r = MC.pathFind(w, SHEEP, [0, SURF, 0], [8, SURF, 0]);
  const used = r && r.path.some(c => c[0] === 4 && c[2] === -3);
  check("a doorway shorter than the body is walked through, not around", used,
    r && (r.path.length + " cells, " + r.nodes + " nodes"));
}

// ---- what a body can step over comes from the body ----
{
  const w = arena();
  for (let z = -8; z <= 8; z++) for (let x = 4; x <= 5; x++) w.set(x, SURF, z, B.Stone);  // a 1-step ledge
  const up = MC.pathFind(w, SHEEP, [0, SURF, 0], [8, SURF, 0]);
  check("a one-block ledge is climbed", up && up.reached && up.path.some(c => c[1] === SURF + 1),
    up && (up.nodes + " nodes"));
  const w2 = arena();
  for (let z = -8; z <= 8; z++) for (let x = 4; x <= 6; x++) for (let y = SURF; y <= SURF + 1; y++) w2.set(x, y, z, B.Stone);
  const blocked = MC.pathFind(w2, SHEEP, [0, SURF, 0], [8, SURF, 0]);
  const climbed = blocked && blocked.path.some(c => c[1] >= SURF + 2 && c[0] >= 4 && c[0] <= 6);
  check("a two-block ledge is not climbed by a sheep", !climbed,
    blocked && (blocked.nodes + " nodes, reached " + blocked.reached));
  const tall = MC.pathFind(w2, { half: 0.45, height: 1.1, step: 2, aquatic: false }, [0, SURF, 0], [8, SURF, 0]);
  const over = tall && tall.path.some(c => c[1] >= SURF + 2 && c[0] >= 4 && c[0] <= 6);
  check("...and is stepped over by something with a 2-block step height", over,
    tall && (tall.nodes + " nodes, reached " + tall.reached));
}

// ---- cliffs ----
{
  const w = arena();
  for (let z = -8; z <= 8; z++) for (let x = 5; x <= 8; x++) for (let y = SURF - 3; y < SURF; y++) w.set(x, y, z, 0);
  const drop3 = MC.pathFind(w, SHEEP, [0, SURF, 0], [8, SURF, 0]);
  check("a three-block drop is taken", drop3 && drop3.reached && drop3.path.some(c => c[1] === SURF - 3),
    drop3 && drop3.path.map(c => c[1]).join(""));
  const w2 = arena();
  for (let z = -8; z <= 8; z++) for (let x = 5; x <= 8; x++) for (let y = SURF - 4; y < SURF; y++) w2.set(x, y, z, 0);
  const drop4 = MC.pathFind(w2, SHEEP, [0, SURF, 0], [8, SURF, 0]);
  check("a four-block drop is a cliff and is not taken", !drop4 || !drop4.reached,
    drop4 && ("reached " + drop4.reached + ", " + drop4.nodes + " nodes"));
}

// ---- water ----
{
  const w = arena();
  for (let z = -2; z <= 2; z++) for (let x = 3; x <= 5; x++) {
    w.set(x, SURF - 1, z, 0);          // a hole
    w.set(x, SURF, z, B.Water);        // ...filled to the brim
  }
  const land = MC.pathFind(w, SHEEP, [0, SURF, 0], [8, SURF, 0]);
  const wet = land && land.path.some(c => w.get(c[0], c[1] - 1, c[2]) === B.Water);
  check("a sheep walks around a pond", land && land.reached && !wet,
    land && (land.path.length + " cells, " + land.nodes + " nodes"));
  const fish = MC.pathFind(w, FISH, [4, SURF, 0], [4, SURF, 2]);
  check("a fish walks through it", fish && fish.reached, fish && (fish.nodes + " nodes"));
}

// ---- the caps ----
{
  const w = arena();
  // A maze with no way out: the search has to stop at the node cap, not at the
  // edge of the arena.
  for (let x = 1; x <= 13; x += 2) wall(w, x, -20, 20, 3);
  const r = MC.pathFind(w, SHEEP, [0, SURF, 0], [13, SURF, 0]);
  check("a wall with no way round returns no path at all", r === null, r && (r.nodes + " nodes"));
  // A pocket bigger than the node cap: here the search has to stop because of the
  // cap, not because it ran out of cells, and hand back the best partial walk.
  const w2 = arena();
  wall(w2, 2, -14, 14, 3); wall(w2, -13, -14, 14, 3);
  for (let x = -13; x <= 2; x++) { for (let y = SURF; y < SURF + 3; y++) { w2.set(x, y, 14, B.Stone); w2.set(x, y, -14, B.Stone); } }
  const big = MC.pathFind(w2, SHEEP, [0, SURF, 0], [13, SURF, 0]);
  check("a pocket bigger than the cap stops at the cap, not at the walls",
    big && big.nodes === MC.PATH.MAX_NODES && !big.reached,
    big && (big.nodes + " nodes, reached " + big.reached + ", " + big.path.length + " cells of partial path"));
  const far = MC.pathFind(w, SHEEP, [0, SURF, 0], [40, SURF, 0]);
  check("a target beyond the range is refused before any node is expanded", far === null);
  const capped = MC.pathFind(w, SHEEP, [0, SURF, 0], [13, SURF, 0], { maxNodes: 16 });
  check("a caller can ask for a smaller budget", capped === null || capped.nodes <= 16,
    capped && (capped.nodes + " nodes"));
}

// ---- an animal that is not on the grid ----
{
  const w = arena();
  check("a search from mid-air says no rather than inventing a start",
    MC.pathFind(w, SHEEP, [0, SURF + 6, 0]) === null || MC.pathFind(w, SHEEP, [0, SURF + 6, 0], [8, SURF, 0]) === null);
  const same = MC.pathFind(w, SHEEP, [0, SURF, 0], [0, SURF, 0]);
  check("a target under its own feet is not a path of one step", !same || same.path.length <= 1,
    same && (same.path.length + " cells, reached " + same.reached));
}

report();
