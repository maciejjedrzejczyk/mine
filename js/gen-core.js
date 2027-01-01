/* MINE - the generation core: the recipe that turns (seed, sea, x, z) into voxels.

   NF-01 moved it out of js/world.js so a worker can `importScripts` this one file
   against a small self.MC shim and produce byte-identical chunks. It therefore
   touches nothing but MC.noise, MC.hash2, MC.clamp, MC.smoothstep and MC.BY_NAME:
   no DOM, no storage, no renderer, no Date.

   The functions are written as methods and called with `this` set to whatever
   provides `seed`, `sea` and `colRec` - a World on the main thread, a two-field
   object in the worker. The bodies are byte for byte what js/world.js used to
   hold, and test/gen-parity.html is what keeps that promise: worker bytes must
   equal main-thread bytes for the same seeds. */
window.MC = window.MC || {};
(function (MC) {
  "use strict";

  const G = MC.gen = {};

  // The chunk shape. js/world.js asserts these still match its own on load, so the
  // two files cannot drift apart silently.
  const SH = 4, CS = 1 << SH, MASK = CS - 1, H = 64;
  G.SH = SH; G.CS = CS; G.MASK = MASK; G.H = H;

  const B = MC.BY_NAME;

  const RELIEF = 3.2;      // how hilly: 1 = gentle, 3.2 = the old map's punch
  const RAW_MEDIAN = 0.43; // measured centre of the relief fbm (it is NOT 0.5)
  const CONTINENT = 12;    // ocean/lake mask depth; 0 disables the mask

  // ---- biomes (Tier 3 Stage 4, D4) ----
  // Four biomes, chosen from two low-frequency noise fields (moisture, D4 as
  // written; temperature) plus the column's own relief. Every input is a pure
  // function of (x, z, seed), so a chunk generates identically whatever else is
  // loaded — the same rule the rest of generation obeys.
  const PLAINS = 0, DESERT = 1, TAIGA = 2, MOUNTAIN = 3;
  const BIO_NAME = ["plains", "desert", "taiga", "mountain"];
  // D4 asked for 1/128 moisture, but that is one feature per map: at 1/128 the
  // whole 128-column world lands in a single biome and a screenshot shows no
  // variety at all. 1/72 keeps the map smooth (a biome is a region you walk
  // through, not per-column noise) while putting three or four of them in view.
  const MOIST_FREQ = 1 / 72;    // D4: the moisture map, low frequency
  const TEMP_FREQ = 1 / 96;     // a second, slower map: hot ground / cold ground
  // Band edges of the three climate ramps. They are wide on purpose: a ramp that
  // saturates over a third of the noise range gives borders that fade over tens
  // of columns instead of snapping. test/biome.js measures the resulting census;
  // the target is roughly 40% plains / 13% desert / 22% taiga / 20% mountain.
  const DRY_LO = 0.44, DRY_HI = 0.58;   // m <= DRY_LO: dry;      m >= DRY_HI: not dry
  const WET_LO = 0.46, WET_HI = 0.70;   // m >= WET_HI: wet;      m <= WET_LO: not wet
  const HOT_LO = 0.34, HOT_HI = 0.62;   // temperature ramps
  const ALPINE = 44;   // snowline: the value the pre-biome code already used
  const ROCKY = 42;    // bare rock between here and the snowline
  const MOUNT_FLOOR = 40, MOUNT_RISE = 10;  // where the mountain biome starts, and how fast
  const MOUNT_WET = 0.7;   // how much wetness talks the mountain down (wet high ground = taiga)
  const TAIGA_ALT = 0.6;   // how much altitude thins the taiga
  const INLAND_LO = 0.44, INLAND_HI = 0.58;  // continent mask: dry inland vs. lakeside
  const TREE_P = 0.011;    // oak density (the pre-biome constant)
  const SPRUCE_P = 0.020;  // taiga is a forest: denser than plains
  const CACTUS_P = 0.004;  // a desert cactus roughly every 250 columns
  const BLEND = 0.12;      // R5: how far apart two weights may be and still dither
  const DITHER_CELL = 4;   // the dither is decided per 4x4 columns, not per column

  // Continuous biome weights for a column. They are continuous because they are
  // smoothsteps of smooth noise — that is what makes the borders fade instead of
  // stepping (R5). The hard choice (which biome this column *is*) is made from
  // them, and inside the band where two weights are close the choice is dithered
  // per column, so a desert does not end along a straight line of sand.
  G.biomeFromNoise = function (x, z, p) {
    const s = this.seed, n = MC.noise, SEA = this.sea, hgt = p.h;
    const m = n.fbm2(x, z, s + 200, 3, MOIST_FREQ);      // D4: the moisture map
    const t = n.fbm2(x, z, s + 307, 3, TEMP_FREQ);       // temperature
    const dry = MC.smoothstep(MC.clamp((DRY_HI - m) / (DRY_HI - DRY_LO), 0, 1));
    const wet = MC.smoothstep(MC.clamp((m - WET_LO) / (WET_HI - WET_LO), 0, 1));
    const hot = MC.smoothstep(MC.clamp((t - HOT_LO) / (HOT_HI - HOT_LO), 0, 1));
    // how far this column sits from the coast/lake edge, off the continent mask
    // the height already used — free, and it puts deserts inland and spruce by
    // the water instead of inventing a third noise field for the same job.
    const inland = MC.smoothstep(MC.clamp((p.c - INLAND_LO) / (INLAND_HI - INLAND_LO), 0, 1));
    const alpine = hgt >= ALPINE;
    // how mountainous / how lowland this column is, both continuous. Wet high
    // ground stays taiga (spruce on the slopes); dry high ground is the mountain.
    const mount = MC.smoothstep(MC.clamp((hgt - MOUNT_FLOOR) / MOUNT_RISE, 0, 1)) * (1 - wet * MOUNT_WET);
    const low = MC.smoothstep(MC.clamp((ALPINE - 4 - hgt) / 10, 0, 1));
    const beach = hgt <= SEA + 2;
    // desert wants heat and dry ground; taiga wants wet ground; both lose to
    // altitude, and a beach is sand whatever the climate says
    const wDesert = beach ? 0 : dry * (0.6 + 0.4 * hot) * (0.75 + 0.25 * inland) * low * (1 - mount);
    const wTaiga = beach ? 0 : wet * (1 - mount * TAIGA_ALT);
    const wMount = mount;
    const wPlains = Math.max(0, 1 - Math.max(wDesert, wTaiga, wMount));
    const W = [[wPlains, PLAINS], [wDesert, DESERT], [wTaiga, TAIGA], [wMount, MOUNTAIN]];
    W.sort((a, b) => b[0] - a[0]);
    let id = W[0][1];
    // R5: where the top two weights are within BLEND of each other the choice is
    // dithered, so a biome border is a speckled band rather than a hard iso-line
    // of the noise field. It is decided per DITHER_CELL x DITHER_CELL block of
    // columns: per-column dithering shreds the border into confetti (measured:
    // 68 biome changes per 400-column line against 44 at cell 4).
    if (W[0][0] - W[1][0] < BLEND &&
        MC.hash2(Math.floor(x / DITHER_CELL), Math.floor(z / DITHER_CELL), s + 411) < 0.5) id = W[1][1];
    const b = {
      id: id, name: BIO_NAME[id], m: m, t: t, h: hgt, alpine: alpine,
      top: B.Grass, sub: B.Dirt, tree: 0, leaf: 0, treeP: 0
    };
    if (alpine) { b.top = B.Snow; b.sub = B.Stone; }            // snow cap, no trees
    else if (id === DESERT) { b.top = B.Sand; b.sub = B.Sand; b.tree = B.Cactus; b.treeP = CACTUS_P; }
    else if (id === TAIGA) { b.tree = B.Spruce; b.leaf = B.SpruceLeaves; b.treeP = SPRUCE_P * MC.clamp((ALPINE - hgt) / 12, 0, 1); }
    else if (id === MOUNTAIN) {
      b.top = hgt >= ROCKY ? B.Stone : B.Grass;
      b.sub = hgt >= ROCKY ? B.Stone : B.Dirt;
      b.tree = B.Spruce; b.leaf = B.SpruceLeaves;
      b.treeP = TREE_P * 0.6 * MC.clamp((ROCKY - hgt) / 6, 0, 1);   // thin out with height
    } else { b.tree = B.Wood; b.leaf = B.Leaves; b.treeP = TREE_P; }
    if (beach) b.treeP = 0;
    return b;
  };

  // Surface height and the continent mask that shaped it, in one pass: the biome
  // reads the mask, and recomputing it there would add a fourth noise field per
  // column for a value this function already had. The height is byte-for-byte the
  // pre-biome recipe — biomes paint the land, they do not reshape it.
  G.heightParts = function (x, z) {
    const s = this.seed, n = MC.noise;
    const raw = n.fbm2(x, z, s, 4, 1 / 96) * 0.62 +
                n.fbm2(x, z, s + 7, 3, 1 / 30) * 0.28 +
                n.fbm2(x, z, s + 31, 2, 1 / 13) * 0.10;
    const t = MC.clamp((raw - RAW_MEDIAN) * RELIEF + 0.5, 0, 1);
    let h = 8 + t * 42, c = 0.5;
    if (CONTINENT > 0) {
      c = n.fbm2(x, z, s + 101, 3, 1 / 256);
      h -= MC.smoothstep(MC.clamp((0.50 - c) * 3, 0, 1)) * CONTINENT;
    }
    return { h: MC.clamp(Math.round(h), 1, H - 14), c: c };
  };

  G.heightFromNoise = function (x, z) { return this.heightParts(x, z).h; };

  // Memoised column record: height + biome (terrain fill, trees, topAt fallback,
  // spawn). One cache for both, so the biome can never disagree with the height
  // it was derived from, and dropColCache has one thing to invalidate.
  G.colRec = function (x, z) {
    const k = x + "," + z;
    let r = this.colCache.get(k);
    if (r === undefined) {
      const p = this.heightParts(x, z);
      r = { h: p.h, bio: this.biomeFromNoise(x, z, p) };
      if (this.colCache.size > 262144) this.colCache.clear();   // safety net
      this.colCache.set(k, r);
    }
    return r;
  };

  G.colHeight = function (x, z) { return this.colRec(x, z).h; };


  // The biome of a column: { id, name, top, sub, tree, leaf, treeP, alpine, m, t }
  G.biomeAt = function (x, z) { return this.colRec(x, z).bio; };

  // NF-13: one ambience id per biome. A table keyed off the biome the terrain
  // already chose for this column, deliberately not a second noise read: the
  // sound has to change where the biome changes, and any independent measurement
  // would drift to a different border. The order matches BIO_NAME, and
  // test/biome.js asserts the two stay the same length with no id repeated.
  const BIO_AMBIENCE = ["meadow", "drywind", "forest", "highwind"];
  MC.ambienceFor = function (bio) {
    let id = bio && typeof bio === "object" ? bio.id : bio;
    if (typeof id === "string") id = BIO_NAME.indexOf(id);
    return id >= 0 && id < BIO_AMBIENCE.length ? BIO_AMBIENCE[id] : null;
  };
  G.dropColCache = function (cx, cz) {
    for (let z = cz * CS; z < cz * CS + CS; z++)
      for (let x = cx * CS; x < cx * CS + CS; x++) this.colCache.delete(x + "," + z);
  };


  G.ambienceAt = function (x, z) { return MC.ambienceFor(this.biomeAt(x, z).id); };

  // NF-38: is this column cold enough to wear snow this season? The biome record
  // already carries the raw temperature and the column record its height, so this
  // is a cache hit rather than a fourth noise field.
  G.frozenAt = function (x, z, day) {
    const r = this.colRec(x, z);
    return MC.frozen(r.bio.t, r.h, day, r.bio.m);
  };

  // Biome id and name for a column — the readout the biome harness uses.
  MC.BIOMES = { PLAINS, DESERT, TAIGA, MOUNTAIN, names: BIO_NAME, ALPINE, MOUNT_FLOOR,
    ROCKY, DRY_LO, DRY_HI, WET_LO, WET_HI, MOIST_FREQ };

  // The terrain pass, a pure function of (c.cx, c.cz, seed). Split out of
  // generateChunk so compactEdits can ask "what would this voxel be if the
  // player had never touched it?" without duplicating the recipe.
  // The palette comes from the column's biome (D4); the shape of the land does
  // not, which is why the pre-biome screenshots still line up column for column.
  G.fillChunkData = function (c) {
    const s = this.seed, nz = MC.noise, SEA = this.sea;
    const x0 = c.cx * CS, z0 = c.cz * CS;
    for (let lz = 0; lz < CS; lz++) {
      for (let lx = 0; lx < CS; lx++) {
        const x = x0 + lx, z = z0 + lz;
        const rec = this.colRec(x, z), hgt = rec.h, bio = rec.bio;
        const beach = hgt <= SEA + 2;
        const col = lx + CS * lz;
        for (let y = 0; y < hgt; y++) {
          let id = B.Stone;
          if (y === 0) id = B.Bedrock;
          else if (y === hgt - 1) id = beach ? B.Sand : bio.top;
          else if (y >= hgt - 4) id = beach ? B.Sand : bio.sub;
          // caves: small pockets, never breaching the surface crust
          if (y > 3 && y < hgt - 4 && nz.fbm3(x * 0.11, y * 0.16, z * 0.11, s + 5, 2) > 0.68) id = 0;
          if (id) c.data[col + CS * CS * y] = id;
        }
        for (let y = hgt; y < SEA; y++) c.data[col + CS * CS * y] = B.Water;
      }
    }
    this.stampTrees(c);
  };

  // Trees reach 2 cells past the trunk in x/z and up to 6 cells up, so a chunk
  // that only considered its own trunk cells would clip them. Walk the 3x3
  // chunk neighbourhood in a fixed order (ascending cx, then cz, then z, then x)
  // and stamp only the cells that fall inside this chunk. Deterministic because
  // the order is fixed and every gate is a pure function of (x, z, seed) — note
  // the surface check uses colRec, never voxel data (R5).
  // What grows (oak / spruce / cactus / nothing) is the biome's decision: the
  // trunk height, the canopy shape and the block ids all come off the record.
  G.stampTrees = function (c) {
    const s = this.seed, SEA = this.sea;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const bx = (c.cx + ox) * CS, bz = (c.cz + oz) * CS;
        for (let lz = 0; lz < CS; lz++) {
          for (let lx = 0; lx < CS; lx++) {
            const x = bx + lx, z = bz + lz;
            const rec = this.colRec(x, z), hgt = rec.h, bio = rec.bio;
            if (!bio.treeP || hgt <= SEA + 2) continue;   // beach / no-tree biome
            if (MC.hash2(x, z, s + 91) > bio.treeP) continue;
            if (bio.tree === B.Cactus) { this.stampCactus(c, x, hgt, z, s); continue; }
            // spruce is taller and narrower than an oak (D4)
            const spruce = bio.tree === B.Spruce;
            const trunk = (spruce ? 6 : 4) + ((MC.hash2(x, z, s + 17) * (spruce ? 4 : 3)) | 0);
            const topY = hgt - 1 + trunk;
            if (topY + 3 >= H) continue;
            for (let y = hgt; y <= topY; y++) this.stamp(c, x, y, z, bio.tree, false);
            if (spruce) {
              // two tiers of needles: a wide skirt low, a cap on top
              for (let dy = -3; dy <= 0; dy++) {
                const rad = dy <= -3 ? 1 : dy === -2 ? 2 : dy === -1 ? 2 : 1;
                for (let dz = -rad; dz <= rad; dz++) {
                  for (let dx = -rad; dx <= rad; dx++) {
                    if (Math.abs(dx) + Math.abs(dz) > rad) continue;
                    this.stamp(c, x + dx, topY + dy, z + dz, bio.leaf, true);
                  }
                }
              }
              this.stamp(c, x, topY + 1, z, bio.leaf, true);
            } else {
              for (let dy = -2; dy <= 2; dy++) {
                for (let dz = -2; dz <= 2; dz++) {
                  for (let dx = -2; dx <= 2; dx++) {
                    const r = Math.abs(dx) + Math.abs(dy + 1) * 0.9 + Math.abs(dz);
                    if (r > 2.9) continue;
                    this.stamp(c, x + dx, topY + dy, z + dz, bio.leaf, true);
                  }
                }
              }
              this.stamp(c, x, topY + 1, z, bio.leaf, true);
            }
          }
        }
      }
    }
  };

  // A desert cactus: 1-3 cells of green column, no canopy. It is stamped through
  // the same 3x3 walk as the trees, so a cactus that straddles a chunk border is
  // written identically whichever side generated first.
  G.stampCactus = function (c, x, hgt, z, s) {
    const n = 1 + ((MC.hash2(x, z, s + 23) * 3) | 0);
    for (let i = 0; i < n; i++) this.stamp(c, x, hgt + i, z, B.Cactus, false);
  };

  // write into `c` only if (x,y,z) belongs to it; `onlyAir` keeps the old
  // "leaves never overwrite" rule
  G.stamp = function (c, x, y, z, id, onlyAir) {
    if (y < 0 || y >= H) return;
    if ((x >> SH) !== c.cx || (z >> SH) !== c.cz) return;
    const i = (x & MASK) + CS * ((z & MASK) + CS * y);
    if (onlyAir && c.data[i]) return;
    c.data[i] = id;
  };


  // The sea level, in one place, because the worker has to derive it from the seed
  // exactly the way World does or the two paths disagree about where the water is.
  G.seaFor = function (seed) { return MC.clamp(18 + (seed % 7), 8, 34); };

  // What generation needs from whatever hosts it: `seed`, `sea`, and a `colCache`
  // Map. js/world.js attaches these to World.prototype; js/gen-worker.js attaches
  // them to a plain object with no map of chunks, no edits and no renderer. Keeping
  // the list in one place is what stops the two hosts from quietly diverging.
  G.methods = ["heightParts", "heightFromNoise", "colRec", "colHeight", "biomeAt",
    "biomeFromNoise", "dropColCache", "ambienceAt", "frozenAt", "fillChunkData", "stampTrees",
    "stampCactus", "stamp"];
  G.attach = function (target) { for (const m of G.methods) target[m] = G[m]; return target; };

  // A host with nothing but the column cache - which is all a chunk needs.
  G.host = function (seed) {
    const h = { seed: seed >>> 0, colCache: new Map() };
    h.sea = G.seaFor(h.seed);
    return G.attach(h);
  };

  // Generate one chunk's voxels into a fresh buffer. This is the unit the worker
  // answers with, and the buffer is transferable on the way back.
  G.genChunkData = function (host, cx, cz) {
    const c = { cx: cx, cz: cz, data: new Uint8Array(CS * CS * H) };
    host.fillChunkData(c);
    return c.data;
  };

})(window.MC);
