// NF-06: the block registry and the texture atlas agree with each other.
//   node test/blocks.js
//
// The registry and the atlas are two lists that have to stay in step by hand: a tile
// index that points past the atlas, at a crack stage, or at a tile nobody painted all
// render as *something*, which is exactly the kind of bug a player reports as
// "the purple block". So this suite builds the real atlas - the same paint() the
// browser runs, into a fake canvas that actually keeps the pixels - and checks the
// registry against the pixels.
const fs = require("fs"), path = require("path"), vm = require("vm");

// A canvas that stores what putImageData is given, so textures.avg() and the blank
// tile scan below read real pixels instead of zeros.
let buf = null, bufW = 0, bufH = 0;
const ctx2d = {
  imageSmoothingEnabled: true,
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  putImageData(img) { buf = img.data; bufW = img.width; bufH = img.height; },
  getImageData(x, y, w, h) {
    const out = new Uint8ClampedArray(w * h * 4);
    if (!buf) return { data: out };
    for (let r = 0; r < h; r++) {
      const src = ((y + r) * bufW + x) * 4;
      out.set(buf.subarray(src, src + w * 4), r * w * 4);
    }
    return { data: out };
  }
};
const sandbox = {
  console, setTimeout,
  document: { createElement: () => ({ width: 0, height: 0, getContext: () => ctx2d }) },
  localStorage: {}
};
sandbox.window = sandbox; vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "textures.js", "shapes.js"])
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), sandbox, { filename: f });
const MC = sandbox.MC;
const T = MC.textures;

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

T.build();
const GRID = T.GRID, TS = T.TS, LAST = GRID * GRID;
const CRACK0 = T.CRACK_FIRST, CRACKN = T.CRACK_FIRST + T.CRACK_STAGES - 1;

// ---- the atlas itself ----
check("the atlas is a square GRID x GRID of 16px tiles",
  T.SIZE === GRID * TS && TS === 16, GRID + "x" + GRID + " at " + T.SIZE + "px");
check("the crack band stays contiguous inside the atlas",
  CRACK0 >= 0 && CRACKN < LAST, "tiles " + CRACK0 + "-" + CRACKN + " of 0-" + (LAST - 1));

// A tile is blank if every pixel is identical: an unpainted slot is all zeros, and a
// flat colour would be a mistake worth seeing too.
function tileStats(t) {
  const d = ctx2d.getImageData((t % GRID) * TS, ((t / GRID) | 0) * TS, TS, TS).data;
  let same = true, clear = 0, opaque = 0, sum = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i] !== d[0] || d[i + 1] !== d[1] || d[i + 2] !== d[2] || d[i + 3] !== d[3]) same = false;
    if (d[i + 3] < 8) clear++;
    if (d[i + 3] > 250) opaque++;
    sum += d[i] + d[i + 1] + d[i + 2];
  }
  return { blank: same, clear, opaque, n: d.length / 4, mean: sum / (3 * (d.length / 4)) };
}

// Every tile up to the last one anything references must be painted: a hole in the
// middle means a tile index was skipped, and the next block added will land on it.
let highest = CRACKN;
for (const b of MC.BLOCKS) if (b) highest = Math.max(highest, b.top, b.side, b.bottom);
const blanks = [];
for (let t = 0; t <= highest; t++) if (tileStats(t).blank) blanks.push(t);
check("no blank tile below the highest one in use", blanks.length === 0,
  "tiles 0-" + highest + " painted, blanks: " + (blanks.length ? blanks.join(",") : "none"));
check("the tiles past the registry stay free",
  tileStats(highest + 1).blank && tileStats(LAST - 1).blank,
  (LAST - 1 - highest) + " free tiles after " + highest);

// ---- the registry against the atlas ----
const bad = [], crackUsed = [];
for (const b of MC.BLOCKS) {
  if (!b) continue;
  for (const face of ["top", "side", "bottom"]) {
    const t = b[face];
    if (!(Number.isInteger(t) && t >= 0 && t < LAST)) bad.push(b.name + "." + face + "=" + t);
    else if (t >= CRACK0 && t <= CRACKN) crackUsed.push(b.name + "." + face + "=" + t);
    else if (tileStats(t).blank) bad.push(b.name + "." + face + " points at blank tile " + t);
  }
}
check("every face of every block points at a painted tile inside the atlas",
  bad.length === 0, bad.length ? bad.join(" ") : MC.BLOCKS.filter(Boolean).length + " blocks checked");
check("no block wears a crack stage as a face", crackUsed.length === 0,
  crackUsed.length ? crackUsed.join(" ") : "crack tiles " + CRACK0 + "-" + CRACKN + " are overlay only");

// Two blocks may share a tile on purpose - grass and snow both show dirt on their
// underside, a bookshelf is planks with books - but two blocks with the same three
// faces are one block drawn twice.
const triple = {}, shared = {};
for (const b of MC.BLOCKS) {
  if (!b) continue;
  const key = b.top + "," + b.side + "," + b.bottom;
  if (triple[key]) bad.push(triple[key] + " and " + b.name + " are identical (" + key + ")");
  else triple[key] = b.name;
  for (const t of [b.top, b.side, b.bottom]) (shared[t] = shared[t] || []).push(b.name);
}
const dupTriples = bad.filter(s => s.includes("identical"));
check("no two blocks render identically", dupTriples.length === 0,
  dupTriples.length ? dupTriples.join(" | ") : MC.BLOCKS.filter(Boolean).length + " distinct face sets");
// A shared tile is only allowed for the material a block is built from. Tile 2 is
// dirt (Dirt, Grass underside, Snow underside, Farmland sides) and tile 8 is planks
// (Planks, Bookshelf top/bottom). Anything else sharing a tile is an accident.
const ALLOWED = { 2: ["Dirt", "Grass", "Snow", "Farmland"], 8: ["Planks", "Bookshelf"] };
const unexpected = [];
for (const t in shared) {
  const names = [...new Set(shared[t])];
  if (names.length < 2) continue;
  const ok = ALLOWED[t] && names.every(n => ALLOWED[t].includes(n));
  if (!ok) unexpected.push("tile " + t + ": " + names.join("/"));
}
check("a tile is only shared by a block and the material it is made of",
  unexpected.length === 0, unexpected.length ? unexpected.join(" | ") : "tile 2 dirt, tile 8 planks");

// ---- ids ----
const ids = MC.BLOCKS.map((b, i) => (b ? i : -1)).filter(i => i > 0);
check("ids are dense from 1 with no holes", ids.length === MC.BLOCKS.length - 1 && ids[0] === 1 &&
  ids.every((v, i) => v === i + 1), "1-" + ids[ids.length - 1] + " (" + ids.length + " blocks)");
// NF-07 opened the band it reserved: 42-46 are slab, stairs, fence, wall and
// carpet. The band still matters - a block that is not a cube must be added at
// the end, because saves store ids - so the rule is now "everything at or past
// MC.SHAPED_FIRST has a shape", and the next free id is the end of the registry.
const unshaped = [];
for (let i = MC.SHAPED_FIRST; i < MC.BLOCKS.length; i++)
  if (!MC.hasShape(i)) unshaped.push(MC.BLOCKS[i] ? MC.BLOCKS[i].name : i);
check("every block in the shaped band has a shape", unshaped.length === 0,
  MC.SHAPED_FIRST + "-" + (MC.BLOCKS.length - 1) + " shaped" +
  (unshaped.length ? ", missing: " + unshaped.join(",") : "; next free id " + MC.BLOCKS.length));
// The other direction: a shape that names an id nobody registered would be dead
// code that still costs a lookup in the mesher's inner loop.
const ghost = Object.keys(MC.SHAPES).map(Number).filter(id => !MC.BLOCKS[id]);
check("the shape registry only names registered blocks", ghost.length === 0,
  Object.keys(MC.SHAPES).length + " shaped ids" + (ghost.length ? ", unknown: " + ghost.join(",") : ""));
// A box outside 0..1 pokes out of its cell into the neighbour's, and the mesher's
// neighbour tests and the collision boxes both assume a shape stays home.
const badBox = [];
function scanBoxes(id, where, boxes) {
  for (const b of boxes) {
    const list = Array.isArray(b[0]) ? b : [b];
    for (const q of list) {
      if (q.length !== 6) { badBox.push(id + "." + where + " has " + q.length + " numbers"); continue; }
      for (let k = 0; k < 3; k++)
        if (!(q[k] >= 0 && q[k] <= 1 && q[k + 3] > q[k] && q[k + 3] <= 1))
          badBox.push(id + "." + where + " box [" + q.join(",") + "]");
    }
  }
}
for (const id of Object.keys(MC.SHAPES).map(Number)) {
  const s = MC.SHAPES[id];
  scanBoxes(id, "meta", s.meta.filter(Boolean));
}
check("every shape box stays inside its cell", badBox.length === 0,
  badBox.length ? badBox.join(" | ") : "all boxes within 0..1 and increasing");
// The blocks that used to be cubes pretending to be something else (a torch was a
// full invisible cube you could not aim at properly) are shaped now, and they must
// stay things you can walk through.
const retro = [32, 33, 35, 36, 37, 38].filter(id => !MC.hasShape(id));
check("torch, ladder and wheat are shaped rather than invisible cubes", retro.length === 0,
  "32, 33, 35-38" + (retro.length ? " still cubes: " + retro.join(",") : ""));
check("a shaped block that is solid fills less than its cell", [42, 43, 44, 45, 46].every(id =>
  MC.isSolid(id) && !MC.shapeFills(id, 0)),
  "slab/stairs/fence/wall/carpet are solid but do not fill the cell");
check("a cube block still fills its cell", MC.shapeFills(MC.BY_NAME.Stone, 0) &&
  MC.shapeFills(MC.BY_NAME.Dirt, 3), "meta cannot turn a cube into a partial");
check("BY_NAME round-trips every block",
  MC.BLOCKS.filter(Boolean).every(b => MC.BY_NAME[b.name] === b.id),
  Object.keys(MC.BY_NAME).length + " names");

// ---- hardness and break time ----
const byHard = MC.BLOCKS.filter(Boolean).slice().sort((a, b) => a.hardness - b.hardness);
let mono = true;
for (let i = 1; i < byHard.length; i++) {
  if (MC.breakTime(byHard[i].id) < MC.breakTime(byHard[i - 1].id) - 1e-9) mono = false;
}
check("breakTime never falls as hardness rises", mono,
  "fastest " + byHard[0].name + " " + MC.breakTime(byHard[0].id) + "s, slowest breakable " +
  byHard.filter(b => isFinite(b.hardness)).pop().name + " " + MC.breakTime(byHard.filter(b => isFinite(b.hardness)).pop().id) + "s");
check("only bedrock is unbreakable",
  MC.BLOCKS.filter(b => b && !isFinite(b.hardness)).map(b => b.name).join() === "Bedrock",
  "breakTime(Bedrock) = " + MC.breakTime(MC.BY_NAME.Bedrock));
check("every breakable block takes a sane amount of held aim",
  MC.BLOCKS.filter(Boolean).every(b => isFinite(b.hardness) ? b.hardness >= 0.05 && b.hardness <= 5 : true),
  "range " + Math.min(...MC.BLOCKS.filter(b => b && isFinite(b.hardness)).map(b => b.hardness)) +
  "-" + Math.max(...MC.BLOCKS.filter(b => b && isFinite(b.hardness)).map(b => b.hardness)) + "s");

// ---- the new blocks behave like what they claim to be ----
const B = MC.BY_NAME;
check("ores and stone are opaque, so neighbours stop drawing faces against them",
  [B.CoalOre, B.IronOre, B.Cobblestone, B.MossyStone, B.Ice].every(id => MC.isOpaque(id) && MC.hidesFace(id)),
  "isOpaque + hidesFace for coal/iron/cobble/mossy/ice");
check("a torch is not solid and does not hide faces",
  !MC.isSolid(B.Torch) && !MC.hidesFace(B.Torch) && MC.BLOCKS[B.Torch].cutout === true,
  "torch: solid false, cutout true, hidesFace false");
check("wheat is a breakable, walk-through cutout",
  [B.Wheat0, B.Wheat3].every(id => !MC.isSolid(id) && !MC.hidesFace(id) && MC.breakTime(id) < 0.2),
  "Wheat0..3 cutout, hardness " + MC.BLOCKS[B.Wheat0].hardness + "s");
check("wool is solid and takes the same time as planks",
  [B.WoolWhite, B.WoolBlack].every(id => MC.isSolid(id) && MC.breakTime(id) === MC.breakTime(B.Planks)),
  "8 wool colours, hardness " + MC.BLOCKS[B.WoolWhite].hardness + "s");
check("the cutout tiles really have holes and the opaque ones do not",
  tileStats(MC.BLOCKS[B.Torch].side).clear > 100 &&
  tileStats(MC.BLOCKS[B.WoolRed].side).opaque === 256 &&
  tileStats(MC.BLOCKS[B.Ice].side).opaque === 256,
  "torch tile " + MC.BLOCKS[B.Torch].side + " has " + tileStats(46).clear +
  " transparent px of 256; wool and ice are fully opaque");
check("farmland shows furrows on top and dirt on the side",
  MC.BLOCKS[B.Farmland].top !== MC.BLOCKS[B.Farmland].side &&
  MC.BLOCKS[B.Farmland].side === MC.BLOCKS[B.Dirt].top,
  "top " + MC.BLOCKS[B.Farmland].top + ", side " + MC.BLOCKS[B.Farmland].side + " (dirt)");
check("the furnace front is not its body",
  MC.BLOCKS[B.Furnace].side !== MC.BLOCKS[B.Furnace].top,
  "front " + MC.BLOCKS[B.Furnace].side + ", body " + MC.BLOCKS[B.Furnace].top);

// ---- the helpers must survive the bigger registry ----
check("an id past the end of the registry is treated as air",
  MC.isSolid(MC.BLOCKS.length + 5) === false && MC.breakTime(MC.BLOCKS.length + 5) === Infinity &&
  MC.hidesFace(MC.BLOCKS.length + 5) === false,
  "id " + (MC.BLOCKS.length + 5) + " -> not solid, unbreakable, hides nothing");
check("air still hides nothing and is not solid",
  MC.isSolid(MC.AIR) === false && MC.hidesFace(MC.AIR) === false, "MC.AIR = " + MC.AIR);

report();
