// NF-10 gate: water that moves. node test/flow.js
//
// The model being pinned: a cell of water carries a level in its metadata, it
// falls before it spreads, it spreads one level thinner per cell, it stops at
// seven, and it drains when whatever fed it goes away. Plus the bounds: a step
// looks at a fixed number of cells, the queue has a ceiling, and the whole thing
// is deterministic and saved like any other edit.
const fs = require("fs"), path = require("path"), vm = require("vm");
const fakeCanvas = { width: 0, height: 0, getContext: () => ({
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(256) }), imageSmoothingEnabled: true }) };
const sandbox = { console, setTimeout, document: { createElement: () => fakeCanvas },
  localStorage: (() => { const s = {}; return { getItem: k => s[k] || null, setItem: (k, v) => { s[k] = v; }, removeItem: k => { delete s[k]; } }; })() };
sandbox.window = sandbox; vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "textures.js", "noise.js", "gen-core.js", "clock.js", "weather.js","world.js", "light.js", "flow.js", "shapes.js", "mesher.js"])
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

// A flat rock arena: 3x3 chunks of stone up to y=9, air above. Everything the
// gate does is at y=10 and below, so generation never gets in the way.
function arena() {
  const w = new MC.World(2, false);
  for (let cx = -1; cx <= 1; cx++)
    for (let cz = -1; cz <= 1; cz++) {
      w.ensure(cx, cz);
      w.fillChunk(cx, cz, B.Stone);
      for (let x = 0; x < D.CS; x++)
        for (let z = 0; z < D.CS; z++)
          for (let y = 10; y < D.H; y++) w.setRaw(cx * D.CS + x, y, cz * D.CS + z, 0);
    }
  return w;
}
const FLOOR = 9;                    // the top of the rock
const SURF = FLOOR + 1;             // where a sheet of water sits

// ---------------------------------------------------------------- the spread
{
  const w = arena(), f = new MC.Flow({});
  w.set(8, SURF, 8, B.Water, 0);
  f.schedule(8, SURF, 8);
  f.drain(w);
  const at = (x, z) => w.get(8 + x, SURF, 8 + z);
  const lv = (x, z) => w.metaAt(8 + x, SURF, 8 + z) & 7;
  let far = 0, levels = [];
  for (let d = 1; d <= 9; d++) { if (at(d, 0) === B.Water) far = d; }
  for (let d = 0; d <= 8; d++) levels.push(at(d, 0) === B.Water ? lv(d, 0) : "-");
  check("a source on flat rock wets seven cells out and no further",
    far === 7 && at(8, 0) === 0, "wet to " + far + " cells | " + at(7, 0) + " at 7, " + at(8, 0) + " at 8");
  check("each cell is one level thinner than the one before it",
    levels.join(",") === "0,1,2,3,4,5,6,7,-", levels.join(","));
  check("the sheet is square along the axes, and the far corner is out of reach",
    at(0, 7) === B.Water && at(-7, 0) === B.Water && at(3, 3) === B.Water && at(7, 7) === 0,
    "+z " + at(0, 7) + " | -x " + at(-7, 0) + " | (3,3) " + at(3, 3) + " | (7,7) " + at(7, 7));
  check("a spread cell is water with its level in the metadata",
    at(3, 0) === B.Water && lv(3, 0) === 3, "id " + at(3, 0) + " | meta " + lv(3, 0));
}

// ------------------------------------------------------------------ falling
{
  const w = arena(), f = new MC.Flow({});
  // A shaft down from the surface into a channel carved in the rock, and a source
  // at the top. The rock around the channel has to be carved too, or "it spread at
  // the bottom" is a check against a wall.
  for (let y = SURF - 3; y <= SURF; y++) w.set(8, y, 8, 0);
  for (let x = 4; x <= 12; x++) { w.set(x, SURF - 3, 8, 0); w.set(x, SURF - 3, 7, 0); w.set(x, SURF - 3, 9, 0); }
  w.set(8, SURF, 8, B.Water, 0);
  f.schedule(8, SURF, 8);
  f.drain(w);
  const col = [];
  for (let y = SURF; y >= SURF - 3; y--) col.push(w.get(8, y, 8) === B.Water ? (w.metaAt(8, y, 8) & 7) : ".");
  check("water falls before it spreads", col.join(" ") === "0 0 0 0", "levels down the shaft: " + col.join(" "));
  const pool = w.get(8, SURF - 3, 8) === B.Water && w.get(6, SURF - 3, 8) === B.Water;
  check("it spreads out again along the channel at the bottom", pool,
    "floor cell " + w.get(8, SURF - 3, 8) + " | two along the channel " + w.get(6, SURF - 3, 8));
}

// ------------------------------------------------------------------- walls
{
  const w = arena(), f = new MC.Flow({});
  w.set(8, SURF, 8, B.Water, 0);
  for (let d = 1; d <= 4; d++) { w.set(8 + d, SURF, 8, B.Stone); w.set(8 - d, SURF, 8, B.Stone); }
  f.schedule(8, SURF, 8);
  f.drain(w);
  check("a wall of stone stops the sheet",
    w.get(12, SURF, 8) === B.Stone && w.get(4, SURF, 8) === B.Stone &&
    w.get(8, SURF, 12) === B.Water,
    "+x " + w.get(12, SURF, 8) + " | -x " + w.get(4, SURF, 8) + " | +z " + w.get(8, SURF, 12));
}

// ---------------------------------------------------------------- draining
{
  const w = arena(), f = new MC.Flow({});
  w.set(8, SURF, 8, B.Water, 0);
  f.schedule(8, SURF, 8);
  f.drain(w);
  const wet = (() => { let n = 0; for (let x = 0; x <= 16; x++) for (let z = 0; z <= 16; z++) if (w.get(x, SURF, z) === B.Water) n++; return n; })();
  w.set(8, SURF, 8, 0);                    // take the source away
  f.schedule(8, SURF, 8);
  for (let x = 1; x <= 15; x++) for (let z = 1; z <= 15; z++) f.schedule(x, SURF, z);
  f.drain(w);
  let left = 0;
  for (let x = 0; x <= 16; x++) for (let z = 0; z <= 16; z++) if (w.get(x, SURF, z) === B.Water) left++;
  check("take the source away and the sheet drains", wet > 100 && left === 0,
    wet + " cells wet | " + left + " left after the source went");
}

// ------------------------------------------------------------------ bounds
{
  const w = arena(), f = new MC.Flow({ budget: 4 });
  w.set(8, SURF, 8, B.Water, 0);
  f.schedule(8, SURF, 8);
  const a = f.step(w), b = f.step(w);
  check("one step looks at the budget and no more",
    f.stats.processed <= 8 && f.pending() > 0, "processed " + f.stats.processed + " | " + f.pending() + " still queued");
  f.drain(w);
  check("the spill finishes once the queue drains",
    f.pending() === 0 && w.get(15, SURF, 8) === B.Water, "pending " + f.pending());

  const g = new MC.Flow({ maxQueue: 8 });
  for (let i = 0; i < 40; i++) g.schedule(i, SURF, 0);
  check("a queue nobody watches is capped, and says so",
    g.pending() === 8 && g.stats.dropped === 32, "queued " + g.pending() + " | dropped " + g.stats.dropped);
}

// ------------------------------------------------------- saved like any edit
{
  const w = arena(), f = new MC.Flow({});
  w.set(8, SURF, 8, B.Water, 0);
  f.schedule(8, SURF, 8);
  f.drain(w);
  const edits = w.edits;                       // [x, y, z, id] (+ meta as a 5th)
  check("a spill is recorded in the world's edit log", edits.length > 50, edits.length + " stored edits");
  check("the flowed cell is in the stored edits with its level",
    edits.some(e => e[0] === 11 && e[1] === SURF && e[2] === 8 && e[3] === B.Water && e[4] === 3),
    "cell 11," + SURF + ",8 should be Water level 3 in " + edits.length + " edits");
}

// ------------------------------------------------------- the mesher sees it
{
  const w = arena(), f = new MC.Flow({});
  w.set(8, SURF, 8, B.Water, 0);
  f.schedule(8, SURF, 8);
  f.drain(w);
  const b = MC.mesh.expand(MC.mesh.build(w, 0, 0), 0, 0);
  const v = b.wa.v;                       // expand hands back {v, i} per bucket
  // Every water vertex above the floor: the top faces and the tops of side faces.
  // A cell's own face and its neighbour's share an edge, so picking a cell by
  // coordinate range catches the wrong sheet; the set of heights is unambiguous.
  let hi = -1, lo = 1e9;
  for (let q = 0; q < v.length; q += 6) {
    if (v[q + 1] > SURF + 0.001) { hi = Math.max(hi, v[q + 1]); lo = Math.min(lo, v[q + 1]); }
  }
  const srcTop = SURF + 0.86, thinTop = SURF + 0.86 - 7 * 0.09;
  check("a source surface sits where it always did", Math.abs(hi - srcTop) < 1 / 512,
    "top " + hi.toFixed(4) + " (expect " + srcTop.toFixed(4) + ", on the 1/256 grid)");
  check("the thinnest cell at the edge of the sheet is a film",
    Math.abs(lo - thinTop) < 1 / 512, "lowest face above the floor " + lo.toFixed(4) +
    " (expect " + thinTop.toFixed(4) + ")");
}

// ------------------------------------------------------------ determinism
{
  function spill() {
    const w = arena(), f = new MC.Flow({});
    w.set(8, SURF, 8, B.Water, 0);
    f.schedule(8, SURF, 8);
    f.drain(w);
    let sum = 0;
    for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++)
      sum = (sum * 31 + w.get(x, SURF, z) * 7 + (w.metaAt(x, SURF, z) & 7)) | 0;
    return sum;
  }
  const a = spill(), b = spill();
  check("the same spill replays the same way", a === b, "checksum " + a + " vs " + b);
}

report();
