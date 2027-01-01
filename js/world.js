/* MINE — voxel world: per-chunk storage, terrain generation, saves. */
window.MC = window.MC || {};
(function (MC) {
  "use strict";

  // floor division + non-negative modulo: `x / CS | 0` and `x % CS` are wrong
  // for negative coordinates, which an infinite world is full of. CS is a power
  // of two, so `>> SH` and `& MASK` are the same floor-divide, only cheaper.
  const SH = 4, CS = 1 << SH, MASK = CS - 1;
  // A clock the budget can lean on in the browser and under Node alike.
  const perfNow = (typeof performance !== "undefined" && performance.now)
    ? () => performance.now() : () => Date.now();
  const CX = 8, CZ = 8;   // chunk grid -> 128 x 128 blocks (still finite in this stage)
  const H = 64;           // world height
  const SX = CX * CS, SZ = CZ * CS;

  const B = MC.BY_NAME;

  function fdiv(a, b) { return Math.floor(a / b); }
  function keyOf(cx, cz) { return cx + "," + cz; }

  // ---- world naming + metadata helpers (Tier 3 Stage 3, D3) ----
  const WORLD_NAME_MAX = 24;
  function cleanWorldName(s) {
    return String(s == null ? "" : s).replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, WORLD_NAME_MAX);
  }
  // The name an unnamed world falls back to. It is a function of the seed, so the
  // same terrain is called the same thing after a reload and in every harness —
  // "World " + Date.now() (as the plan sketched) would rename the world on every
  // load and make the display impossible to test.
  function defaultWorldName(seed) { return "World " + (seed >>> 0); }
  MC.WORLD_NAME_MAX = WORLD_NAME_MAX;
  MC.cleanWorldName = cleanWorldName;
  MC.defaultWorldName = defaultWorldName;

  // NF-16: a waypoint's name. Same cleaning as a world name, shorter cap, and a
  // blank one still gets something - a list of unnamed marks is not navigable.
  const WAYPOINT_NAME_MAX = 24;
  function cleanWaypointName(s) {
    const t = cleanWorldName(s).slice(0, WAYPOINT_NAME_MAX);
    return t || "waypoint";
  }

  // "2025-10-26 11:03" — fixed width, sorts, no locale table. 0 means "this world
  // predates metadata": saying unknown beats inventing a birthday.
  MC.formatWhen = function (ms) {
    ms = Number(ms);
    if (!(ms > 0)) return "unknown";
    const d = new Date(ms), p = n => (n < 10 ? "0" : "") + n;
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) +
           " " + p(d.getHours()) + ":" + p(d.getMinutes());
  };

  // A world seed is one 32-bit number. Typed seeds go through this: a run of
  // digits is that number, anything else is hashed with FNV-1a, so "hello" means
  // the same world every time it is typed (T-19). Empty means "roll one".
  MC.seedFromText = function (text) {
    const s = String(text == null ? "" : text).trim();
    if (!s) return (Math.random() * 1e9) | 0;
    if (/^-?\d+$/.test(s)) return parseInt(s, 10) >>> 0;
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  };

  // "1.2 KB". The size of a save is the length of its JSON, which is ASCII digits
  // and commas, so characters and bytes are the same thing here.
  MC.formatBytes = function (n) {
    n = Number(n);
    if (!(n >= 0)) return "unknown";
    if (n < 1024) return n + " B";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    return (n / 1048576).toFixed(2) + " MB";
  };

  // The metadata as it goes into a save: only the two facts the save body does
  // not already carry. seed is a top-level field and editCount is the length of
  // the edit list, so writing them twice would create two answers to one
  // question, and one of them would eventually be wrong (R4).
  function metaBody(w) {
    w.syncMeta();
    return { name: w.meta.name, created: w.meta.created, clock: clockBody(w) };
  }
  // NF-36: the clock in save shape. Four decimals on the day fraction is a tenth of
  // a second on a seven minute day, which is finer than anything on screen.
  function clockBody(w) {
    const c = w.clock || { day: 0, time: 0.28 };
    return { day: c.day | 0, time: Math.round((c.time - Math.floor(c.time)) * 1e4) / 1e4 };
  }
  // The inverse, for a record that may come from a pre-metadata browser.
  function applyMeta(w, m) {
    w.meta = {
      name: cleanWorldName(m && m.name) || defaultWorldName(w.seed),
      seed: w.seed,
      created: m && m.created > 0 ? Math.floor(m.created) : 0,
      editCount: w.editCount
    };
    applyClock(w, m && m.clock);
    return w.meta;
  }
  // A record with no clock keeps the default: a world saved before NF-36 comes back
  // at the same morning it was born in, which is what it looked like on screen too.
  function applyClock(w, c) {
    if (c && Number.isFinite(c.time)) w.clock = { day: c.day | 0, time: c.time };
    return w.clock;
  }
  // A clock read out of a file rather than out of a World: same shape, but the
  // numbers are somebody else's. Out-of-range is clamped, not refused - a world
  // whose file says day -4 or time 9 is still a world you want to open.
  function cleanClock(v) {
    if (!v || typeof v !== "object") return null;
    const t = Number(v.time);
    if (!Number.isFinite(t)) return null;
    const d = Number(v.day);
    return { day: Number.isFinite(d) ? Math.max(0, d | 0) : 0,
             time: Math.min(1 - 1e-4, Math.max(0, t - Math.floor(t))) };
  }

  function newChunk(cx, cz) {
    return {
      cx, cz,
      data: new Uint8Array(CS * CS * H),
      meta: null,                       // per-voxel byte, allocated on first setMeta (NF-02)
      dirty: true, gen: false, rev: 0,  // rev: bump on any write, caches key off it
      dseq: 0, meshSeq: 0,              // writes since creation / as of the last mesh (NF-01)
      // NF-25: geometry lives per 16-tall section, allocated by renderer.upload()
      // as [{y0, meshes:{op,wa,gl}}]. meshCount is how many of those have anything
      // to draw - the debug surface and the pending-ring check read it rather than
      // walking the array.
      sections: null, meshCount: 0
    };
  }

  function World(seed, eager) {
    this.seed = seed >>> 0;
    this.h = H;
    // sea level is a per-seed constant: anything derived from the height
    // distribution would make a chunk depend on the whole map (R6)
    this.sea = MC.gen.seaFor(this.seed);   // one definition: the worker derives it the same way
    this.map = new Map();               // "cx,cz" -> chunk
    this.active = [];                   // loaded chunks, in load order (renderer iterates this)
    this.edits = [];                    // [x, y, z, id] (+ meta as a 5th, NF-02)
    this.editCount = 0;
    // The same edits, indexed by chunk: "cx,cz" -> Map(chunk-local index -> id).
    // ensure() paints this onto freshly generated terrain, and it is never
    // consumed, so a chunk that is unloaded and regenerated comes back exactly
    // as the player left it. `edits` is what a save serialises; the two are kept
    // in step by set/loadEdits/compactEdits/clear (F-01 was them disagreeing).
    this._editIndex = new Map();
    this._editSeq = 0;                  // bumped by every recorded edit
    this._compactSeq = -1;              // where compactEdits last looked
    // "cx,cz" -> the chunk's *generated* bytes, kept only for chunks the player
    // has edited. set() uses it to tell a real change from a no-op, which is what
    // keeps save() from regenerating terrain (F-12).
    this._genSnap = new Map();
    this.colCache = new Map();          // "x,z" -> surface height
    this._lc = null;                    // last chunk touched by get()
    this.meta = null;                   // { name, seed, created, editCount } — D3
    // NF-36: the world's own clock. It lives here rather than in the game shell so
    // it saves with the world, survives a reload, and can be tested without a
    // renderer. `time` is a day fraction (0 = spring sunrise), `day` only ever
    // counts up. Seasons and the moon are derived from `day`, never stored.
    this.clock = { day: 0, time: 0.28 };
    this.newMeta();
    if (eager !== false) this.generate();   // Stage 3 makes streaming the default
  }

  World.prototype.keyOf = keyOf;
  World.prototype.fdiv = fdiv;

  World.prototype.chunkAt = function (cx, cz) { return this.map.get(keyOf(cx, cz)) || null; };

  // get a loaded chunk, allocating an empty one if missing (never generates)
  World.prototype.alloc = function (cx, cz) {
    const k = keyOf(cx, cz);
    let c = this.map.get(k);
    if (!c)
    {
      c = newChunk(cx, cz); this.map.set(k, c); this.active.push(c);
      // The one place a chunk comes into the world - generateChunk, adoptChunk
      // and fillChunk all come through here - so anything that wants to know a
      // region changed (the minimap repaints its cells) has one seam to hook.
      if (this.onChunkLoaded) this.onChunkLoaded(cx, cz);
    }
    return c;
  };

  // chunk-local voxel index for a world coordinate
  World.prototype.liOf = function (x, y, z) {
    return (x & MASK) + CS * ((z & MASK) + CS * y);
  };

  // side-effect free: an unloaded chunk reads as air, it is never generated here.
  // The chunk last hit is cached: the mesher walks x innermost, so nearly every
  // read is in the chunk already in hand (a Map lookup per voxel costs ~10x).
  World.prototype.get = function (x, y, z) {
    if (y < 0 || y >= H) return 0;
    const cx = x >> SH, cz = z >> SH;
    let c = this._lc;
    if (c === null || c.cx !== cx || c.cz !== cz) {
      c = this.map.get(cx + "," + cz) || null;
      this._lc = c;
    }
    if (!c) return 0;
    return c.data[(x & MASK) + CS * ((z & MASK) + CS * y)];
  };

  // only y is bounded now; x/z are unbounded (chunks come and go)
  World.prototype.inBounds = function (x, y, z) { return y >= 0 && y < H; };

  // What this cell would hold if its chunk were freshly generated. The snapshot is
  // built lazily - only for chunks the player has actually touched - and dropped
  // again by compactEdits once the chunk has no edits left, so the memory follows
  // the build, not the world (16 KB per edited chunk).
  World.prototype.genAt = function (x, y, z) {
    const cx = x >> SH, cz = z >> SH, k = cx + "," + cz;
    let g = this._genSnap.get(k);
    if (!g) { const s = scratchChunk(cx, cz); this.fillChunkData(s); g = s.data; this._genSnap.set(k, g); }
    return g[(x & MASK) + CS * ((z & MASK) + CS * y)];
  };

  // Returns true when the voxel actually changed. Out of bounds, a chunk that
  // could not be made, or writing the value that is already there all return
  // false, and the caller uses that to skip the sound, the particle burst and
  // the save it would otherwise schedule for nothing (F-16).
  //
  // `meta` is the per-voxel byte (NF-02). Leave it undefined to leave the cell's
  // meta alone; pass a number 0-255 to write it (0 clears it). A write that
  // changes only the meta is still a change, and it is recorded like any other
  // edit, so it survives a save and a chunk unload.
  World.prototype.set = function (x, y, z, id, meta, record) {
    if (!this.inBounds(x, y, z)) return false;
    const c = this.ensure(x >> SH, z >> SH);
    if (!c) return false;
    const i = (x & MASK) + CS * ((z & MASK) + CS * y);
    let changed = c.data[i] !== id;
    if (changed) c.data[i] = id;
    if (meta !== undefined && meta !== null) {
      const mt = (meta | 0) & 0xff;
      if (!c.meta) {
        if (mt !== 0) { c.meta = new Uint8Array(CS * CS * H); c.meta[i] = mt; changed = true; }
      } else if (c.meta[i] !== mt) { c.meta[i] = mt; changed = true; }
    }
    if (!changed) return false;
    c.rev++;
    this.dirtyLight(x >> SH, z >> SH);
    if (record !== false) this.recordEdit(x, y, z, id, c.meta ? c.meta[i] : 0);
    this.touch(x, z);
    return true;
  };

  // One place decides whether a cell is worth storing. An edit that lands on the
  // value the terrain already generates *and* carries no meta is not a change, so
  // it is not stored - and any stored edit for that cell goes with it. Deciding
  // that here, against a snapshot taken once per edited chunk, is what saves
  // compactEdits from regenerating every edited chunk on every save (F-12: 36
  // edited chunks used to cost 107 ms per save).
  World.prototype.recordEdit = function (x, y, z, id, meta) {
    const k = keyOf(x >> SH, z >> SH);
    const li = this.liOf(x, y, z);
    if (id === this.genAt(x, y, z) && !meta) {
      const m = this._editIndex.get(k);
      if (m && m.has(li)) {
        m.delete(li);
        this.edits = this.edits.filter(e => e[0] !== x || e[1] !== y || e[2] !== z);
        this.editCount = this.edits.length;
        this._editSeq++;
      }
    } else {
      this.edits.push(meta ? [x, y, z, id, meta] : [x, y, z, id]);
      this.editCount++; this._editSeq++;
      this._indexEdit(x, y, z, id, meta);
    }
    if (this.meta) this.meta.editCount = this.editCount;
  };

  // ---- per-voxel metadata (NF-02) ----
  // One byte per voxel, allocated per chunk on the first write, so a world that
  // never uses meta costs nothing at all. 0 means "no state", which is what
  // generated terrain has, and it is what a save leaves out: an edit is written
  // [li, id] when its meta is 0 and [li, id, meta] otherwise, so the save of a
  // world with no meta is byte-identical to the old format.
  World.prototype.metaAt = function (x, y, z) {
    if (!this.inBounds(x, y, z)) return 0;
    const c = this.map.get(keyOf(x >> SH, z >> SH));
    if (!c || !c.meta) return 0;
    return c.meta[(x & MASK) + CS * ((z & MASK) + CS * y)];
  };

  // Writing meta is an edit like any other: it bumps the chunk revision (which is
  // what invalidates the opaque-map and light caches), clears the light for the
  // 3x3 window and is recorded. Returns true when the byte actually changed.
  World.prototype.setMeta = function (x, y, z, m) {
    if (!this.inBounds(x, y, z)) return false;
    const c = this.ensure(x >> SH, z >> SH);
    if (!c) return false;
    const i = (x & MASK) + CS * ((z & MASK) + CS * y);
    const mt = (m | 0) & 0xff;
    if (!c.meta) {
      if (mt === 0) return false;      // an unallocated chunk already says 0
      c.meta = new Uint8Array(CS * CS * H);
    }
    if (c.meta[i] === mt) return false;
    c.meta[i] = mt;
    c.rev++;
    this.dirtyLight(x >> SH, z >> SH);
    this.recordEdit(x, y, z, c.data[i], mt);
    this.touch(x, z);
    return true;
  };

  // raw writer that bypasses the edit log (tests, harnesses, generation)
  World.prototype.setRaw = function (x, y, z, id) {
    if (y < 0 || y >= H) return;
    const c = this.alloc(x >> SH, z >> SH);
    c.data[(x & MASK) + CS * ((z & MASK) + CS * y)] = id; c.rev++;
    this.dirtyLight(x >> SH, z >> SH);
    c.dirty = true; c.dseq = (c.dseq | 0) + 1;
  };

  World.prototype.fillChunk = function (cx, cz, id) {
    const c = this.alloc(cx, cz);
    c.data.fill(id);
    c.dirty = true; c.rev++; c.dseq = (c.dseq | 0) + 1;
    this.dirtyLight(cx, cz);
    return c;
  };

  // mark the owning chunk (and, on a border, the touching neighbour) dirty
  World.prototype.touch = function (x, z) {
    const cx = x >> SH, cz = z >> SH;
    // dseq counts the writes a chunk's mesh has to catch up with. A mesh built from
    // an older dseq is stale: the generation worker's answer to a request sent
    // before an edit landed is one, and js/game.js throws those away instead of
    // drawing them (NF-01). dirtyAll() does not count - a season change asks for a
    // re-mesh of the same voxels, which the worker can do.
    const mark = (a, b) => { const c = this.map.get(a + "," + b); if (c) { c.dirty = true; c.dseq = (c.dseq | 0) + 1; } };
    mark(cx, cz);
    const lx = x & MASK, lz = z & MASK;
    const wx = lx === 0 ? -1 : lx === MASK ? 1 : 0;
    const wz = lz === 0 ? -1 : lz === MASK ? 1 : 0;
    if (wx) mark(cx + wx, cz);
    if (wz) mark(cx, cz + wz);
    // A voxel sitting on both borders touches the corner four chunks share. The
    // mesher reads ambient-occlusion corners two cells out, so the diagonal
    // chunk's faces change as well and it has to be re-meshed too (F-14).
    if (wx && wz) mark(cx + wx, cz + wz);
  };

  // topmost solid y inside the chunk holding (x,z); -1 if none / chunk absent
  World.prototype.scanTop = function (x, z) {
    const c = this.map.get((x >> SH) + "," + (z >> SH));
    if (!c) return -1;
    const lx = x & MASK, lz = z & MASK;
    for (let y = H - 1; y >= 0; y--) {
      const id = c.data[lx + CS * (lz + CS * y)];
      if (id && MC.isSolid(id)) return y;
    }
    return -1;
  };

  // ---- generation ----------------------------------------------------------
  // The recipe itself lives in js/gen-core.js, so a worker can importScripts that
  // one file and generate the same bytes (NF-01). These are literally the same
  // function objects: generation only ever needed `seed`, `sea` and `colRec`, and a
  // World provides all three, so `this` is the whole interface. The synchronous
  // path stays the default - it is what file:// uses, and what every existing test
  // exercises.
  if (!MC.gen) throw new Error("js/gen-core.js must load before js/world.js");
  if (MC.gen.CS !== CS || MC.gen.H !== H) {
    throw new Error("js/gen-core.js and js/world.js disagree about the chunk shape");
  }
  MC.gen.attach(World.prototype);

  // A chunk must come out byte-identical
  // whether it is the first one generated or the hundredth, and whatever else is
  // loaded. That rules out anything derived from a global pass (the old lo/hi
  // relief normalisation, the sea level taken from the height distribution, the
  // edge falloff that only existed to make the finite map an island). ----

  // The biome of a column: { id, name, top, sub, tree, leaf, treeP, alpine, m, t }
  // NF-38: a season change alters how a chunk is meshed (snow on exposed tops),
  // not what is stored in it. Mark everything for a rebuild and let the streamer's
  // own budget spread the work.
  World.prototype.dirtyAll = function () {
    for (const k of this.map.keys()) { const c = this.map.get(k); if (c) c.dirty = true; }
  };

  World.prototype.biomeAt = function (x, z) { return this.colRec(x, z).bio; };

  // topmost solid voxel of a loaded column; falls back to the noise height when
  // the chunk is not loaded (so callers never force a generation)
  World.prototype.topAt = function (x, z) {
    const t = this.scanTop(x, z);
    return t >= 0 ? t : this.colHeight(x, z);
  };

  World.prototype.generateChunk = function (cx, cz) {
    const c = this.alloc(cx, cz);
    if (c.gen) return c;
    c.gen = true;
    this.fillChunkData(c);
    c.dirty = true;
    return c;
  };

  // NF-01: take a chunk the generation worker already filled. The bytes come from
  // the same generator (gen-core, same seed) with the edits we sent it already
  // painted, but the local edit list is still the authority, so applyEditsTo runs
  // again - it is idempotent, and it is what keeps a chunk adopted while an edit
  // was in flight correct.
  World.prototype.adoptChunk = function (cx, cz, bytes) {
    const c = this.alloc(cx, cz);
    if (c.data.length !== bytes.length) return null;   // different chunk shape: refuse, do not half-fill
    c.data.set(bytes);
    c.gen = true;
    c.dirty = true;
    this.applyEditsTo(c);
    return c;
  };

  // Sky light 0..1 in the cell (x,y,z): how much unbroken solid sits directly
  // above it. 0 blocks of cover = the cell sees the sky = full light; each block
  // of cover costs one level. Deliberately local and per-voxel — the previous
  // attempt stored one value per column and subtracted for every solid voxel in
  // it, so a 40-block hill came out at light 0 and the whole world rendered as
  // black silhouettes. Full light propagation (PLAN 2.1) is the real answer;
  // this is the cheap version that cannot black out an exposed face.
  // Light is cached per chunk (js/light.js), and the brightest source in the game
  // is level 15, which reaches 15 cells - less than the width of a chunk. So an
  // edit can only change the light inside its own chunk and the eight around it,
  // and that is exactly the set invalidated here. The next read rebuilds the 3x3
  // window in one pass.
  World.prototype.dirtyLight = function (cx, cz) {
    for (let oz = -1; oz <= 1; oz++)
      for (let ox = -1; ox <= 1; ox++) {
        const c = this.map.get(keyOf(cx + ox, cz + oz));
        if (c) c.lightOk = 0;
      }
  };

  // A 0/1 map of the chunk, because the mesher asks "is this opaque" hundreds of
  // thousands of times per chunk and isOpaque() on a block id costs a table walk
  // each time. Rebuilt when the chunk changes (c.rev), which is cheap next to a
  // mesh.
  World.prototype.opMap = function (c) {
    if (c.op && c.opRev === c.rev) return c.op;
    if (!c.op) c.op = new Uint8Array(CS * CS * H);
    // NF-07: "opaque" is a question about the cell, not just the block type. A
    // fence is solid but it does not fill its cell, so it must not hide a
    // neighbour's face, shade its ambient occlusion or read as a wall. The shape
    // registry answers that; the block type answers whether it could at all.
    const mt = c.meta;
    for (let i = 0; i < c.data.length; i++)
      c.op[i] = MC.opaqueAt(c.data[i], mt ? mt[i] : 0) ? 1 : 0;
    c.opRev = c.rev;
    return c.op;
  };

  // The sky field, 0..1, straight out of js/light.js (NF-08). This used to be a
  // heuristic - walk up the column and count up to 15 opaque cells - which could
  // not tell a cave mouth from a sealed box, lit nothing it could not see
  // straight up, and made a torch impossible. The field is exact, and it is the
  // same number the mesher shades with, so "can this cell see the sky" now means
  // one thing everywhere: the audio cave layer, the F3 readout and the geometry
  // all read this field.
  World.prototype.skyAt = function (x, y, z) {
    return MC.Light.skyAt(this, x, y, z) / 15;
  };

  // 0..15, whichever field is brighter. This is what a vertex is shaded with and
  // what F3 prints, so a player standing in the dark can read why.
  World.prototype.lightAt = function (x, y, z) { return MC.Light.levelAt(this, x, y, z); };
  World.prototype.blockLightAt = function (x, y, z) { return MC.Light.blockAt(this, x, y, z); };

  // Stage 2: still a fixed 8x8 map, but every chunk now generates on its own.
  // The grid is centred on the origin so that spawn(), which searches around
  // (0,0), lands inside the generated region — and every negative chunk coord is
  // exercised by the ordinary tests.
  World.prototype.generate = function () {
    for (let cz = -CZ / 2; cz < CZ / 2; cz++)
      for (let cx = -CX / 2; cx < CX / 2; cx++)
        this.generateChunk(cx, cz);
  };

  // ensure = "give me this chunk, generating it if needed" (side effects ok)
  World.prototype.ensure = function (cx, cz) {
    const k = cx + "," + cz;
    let c = this.map.get(k);
    if (!c) { c = this.alloc(cx, cz); this.generateChunk(cx, cz); }
    // Paint the player's edits for this chunk over whatever the generator made.
    // Not consumed: the index is the read view of `this.edits`, so a chunk that
    // is dropped and regenerated later is patched again (F-01).
    this.applyEditsTo(c);
    return c;
  };

  // Apply the edit index for one chunk. Idempotent: re-applying to a chunk that
  // already holds the edit leaves it clean.
  World.prototype.applyEditsTo = function (c) {
    const m = this._editIndex.get(keyOf(c.cx, c.cz));
    if (!m) return;
    for (const [li, v] of m) {
      const id = v & 0xff, mt = v >>> 8;      // _indexEdit packs the meta into the high byte
      if (c.data[li] !== id) { c.data[li] = id; c.rev++; c.dirty = true; }
      if (mt) {
        if (!c.meta) c.meta = new Uint8Array(CS * CS * H);
        if (c.meta[li] !== mt) { c.meta[li] = mt; c.rev++; c.dirty = true; }
      }
    }
    this.dirtyLight(c.cx, c.cz);   // the cells under these edits changed
  };

  // ---- streaming (D7, D8) ----
  // A chunk may only be meshed once all 9 cells around it exist: world.get reads
  // air for a missing chunk, which would draw a wall along the unload boundary
  // and corrupt AO (it samples diagonals too). So the generation disc is one
  // wider than the meshing disc.
  World.prototype.neighboursReady = function (cx, cz) {
    for (let oz = -1; oz <= 1; oz++)
      for (let ox = -1; ox <= 1; ox++)
        if (!this.map.has((cx + ox) + "," + (cz + oz))) return false;
    return true;
  };

  // Disc of chunks around the player, nearest first, cached while the centre and
  // R are unchanged. `mesh` marks the inner disc: generate out to R+1, mesh and
  // draw only within R.
  World.prototype.ring = function (pcx, pcz, R) {
    const k = pcx + "," + pcz + "," + R;
    if (this._ringKey === k) return this._ring;
    const out = [];
    const rg = R + 1.5, m2 = R * R;
    for (let cz = pcz - R - 1; cz <= pcz + R + 1; cz++) {
      for (let cx = pcx - R - 1; cx <= pcx + R + 1; cx++) {
        const dx = cx - pcx, dz = cz - pcz, d = dx * dx + dz * dz;
        if (d > rg * rg) continue;
        out.push({ cx, cz, d, mesh: d <= m2 });
      }
    }
    out.sort((a, b) => a.d - b.d);
    this._ringKey = k; this._ring = out;
    return out;
  };

  // Generate missing chunks, nearest first, until the frame's world budget - in
  // milliseconds - is spent. One chunk is never refused: a frame that could only
  // afford part of a generation still has to make progress. A fixed count was the
  // old model and it was wrong at both ends (F-13): 1 gen + 4 meshes is 9-16 ms of
  // work on a slow machine and leaves a fast one idle.
  World.prototype.stream = function (pcx, pcz, R, budgetMs) {
    const ring = this.ring(pcx, pcz, R);
    const t0 = perfNow();
    let made = 0;
    for (const e of ring) {
      if (this.map.has(e.cx + "," + e.cz)) continue;
      this.ensure(e.cx, e.cz);
      if (++made === 1) continue;              // the first one is always paid for
      if (perfNow() - t0 >= budgetMs) break;
    }
    this._streamMade = made;
    return ring;
  };

  // Drop everything further than Chebyshev `keep` from the player chunk. The
  // renderer must be told (onDrop) before the chunk disappears, or its VBOs leak.
  World.prototype.drop = function (c) {
    const k = keyOf(c.cx, c.cz);
    if (!this.map.has(k)) return false;
    if (this.onDrop) this.onDrop(c);
    this.map.delete(k);
    this.dropColCache(c.cx, c.cz);
    if (this._lc === c) this._lc = null;
    this._dead = true;
    return true;
  };

  World.prototype.unloadFar = function (pcx, pcz, keep) {
    let n = 0;
    for (const c of this.active)
      if (Math.abs(c.cx - pcx) > keep || Math.abs(c.cz - pcz) > keep)
        if (this.drop(c)) n++;
    if (this._dead) { this._dead = false; this.active = [...this.map.values()]; }
    return n;
  };

  World.prototype.clear = function () {
    for (const c of this.active) this.drop(c);
    this._dead = false; this.active = [];
    this.edits = []; this.editCount = 0;
    this._editIndex.clear();
    if (this.meta) this.meta.editCount = 0;
    this._editSeq++; this._compactSeq = -1;
    this._ringKey = null; this._ring = null;
  };

  World.prototype.loadedCount = function () { return this.map.size; };

  World.prototype.dirtyCount = function () {
    let n = 0;
    for (const c of this.active) if (c.dirty) n++;
    return n;
  };

  // ---- metadata on the world itself (D3) ----
  // meta.editCount mirrors the live counter (set/compactEdits/clear keep it in
  // step); syncMeta is what the save and the menu call so the two can never drift.
  World.prototype.newMeta = function (name, created) {
    if (created === undefined) created = Date.now();   // a world born now has today as its birthday
    this.meta = {
      name: cleanWorldName(name) || defaultWorldName(this.seed),
      seed: this.seed,
      created: created > 0 ? Math.floor(created) : 0,
      editCount: this.editCount
    };
    return this.meta;
  };
  World.prototype.syncMeta = function () {
    if (!this.meta) return this.newMeta();
    this.meta.seed = this.seed;
    this.meta.editCount = this.editCount;
    return this.meta;
  };
  World.prototype.setName = function (name) {
    this.syncMeta();
    this.meta.name = cleanWorldName(name) || defaultWorldName(this.seed);
    return this.meta.name;
  };
  // R re-rolls the terrain but it is still the same world: it keeps its name and
  // its birthday. Only the seed (a fact about the terrain) is replaced.
  World.prototype.carryMeta = function (m) {
    if (!m) return this.syncMeta();
    this.meta = {
      name: cleanWorldName(m.name) || defaultWorldName(this.seed),
      seed: this.seed,
      created: m.created > 0 ? m.created : 0,
      editCount: this.editCount
    };
    if (m.palette) this.meta.palette = m.palette;   // re-rolling the terrain keeps the bar
    // Waypoints are deliberately NOT carried. A palette is a fact about the
    // player; a waypoint is a fact about the terrain, and a re-roll replaces the
    // terrain - keeping the marks would leave pins stuck in a world that no
    // longer has those places. Entities are the same argument one level on: a
    // penned herd standing on ground that no longer exists.
    return this.meta;
  };

  // ---------- NF-16: waypoints ----------
  // A place the player marked, in world coordinates, with a name. They belong to
  // the world rather than to the browser, so they ride the slot record exactly
  // like the palette does: an optional field, dropped when malformed. The cap is
  // small on purpose - a list you have to scroll is a list you ignore.
  const WAYPOINT_MAX = 16;
  MC.WAYPOINT_MAX = WAYPOINT_MAX;
  MC.WAYPOINT_NAME_MAX = WAYPOINT_NAME_MAX;
  MC.cleanWaypointName = cleanWaypointName;

  World.prototype.waypoints = function () {
    this.syncMeta();
    if (!Array.isArray(this.meta.waypoints)) this.meta.waypoints = [];
    return this.meta.waypoints;
  };
  // The y is stored because the map of a world is not flat: a waypoint on a
  // cliff ledge should put you on that ledge, not on the ground under it.
  World.prototype.addWaypoint = function (name, x, y, z) {
    const list = this.waypoints();
    if (list.length >= WAYPOINT_MAX) return null;
    // Floored, not rounded: a mark names the cell you are standing in, and a
    // player at 0.5,-11.5 stands in cell 0,-12. Rounding would name the diagonal
    // neighbour instead.
    const wp = { name: cleanWaypointName(name), x: Math.floor(x), y: Math.floor(y),
                 z: Math.floor(z), at: Date.now() };
    list.push(wp);
    return wp;
  };
  World.prototype.removeWaypoint = function (i) {
    const list = this.waypoints();
    if (!(i >= 0 && i < list.length)) return false;
    list.splice(i, 1);
    return true;
  };
  World.prototype.renameWaypoint = function (i, name) {
    const list = this.waypoints();
    if (!(i >= 0 && i < list.length)) return false;
    list[i].name = cleanWaypointName(name);
    return true;
  };
  // Nearest waypoint to a point, for the HUD bearing. Horizontal distance only:
  // the thing you are looking for is a place on the map, not a height.
  World.prototype.nearestWaypoint = function (x, z) {
    const list = this.waypoints();
    let best = -1, bd = Infinity;
    for (let i = 0; i < list.length; i++) {
      const dx = list[i].x - x, dz = list[i].z - z, d = dx * dx + dz * dz;
      if (d < bd) { bd = d; best = i; }
    }
    return best < 0 ? null : { index: best, wp: list[best], dist: Math.sqrt(bd) };
  };

  // What a record may hold for `waypoints`: an array of whole-number positions
  // with names, capped. Anything else (a hand-edited JSON file, a record from a
  // build with different rules) is dropped rather than half-trusted.
  function cleanWaypoints(v) {
    if (!Array.isArray(v)) return null;
    const out = [];
    for (let i = 0; i < v.length && out.length < WAYPOINT_MAX; i++) {
      const w = v[i];
      if (!w || typeof w !== "object") continue;
      if (!Number.isFinite(w.x) || !Number.isFinite(w.y) || !Number.isFinite(w.z)) continue;
      out.push({ name: cleanWaypointName(w.name), x: Math.round(w.x), y: Math.round(w.y),
                 z: Math.round(w.z), at: Number.isFinite(w.at) ? w.at : 0 });
    }
    return out.length ? out : null;
  }

  // Edit compaction: reduces save size by dropping redundant edits.
  // First pass: keep only the last edit per (x,y,z) position — this handles
  // the common "break then place back" case where both edits are redundant.
  // Second pass: drop entries whose chunk data matches the edit id
  // (player placed a block that matches the terrain, or broke to air where
  // the terrain is already air).  Returns the count of dropped entries.
  // A throwaway chunk: same shape as a real one, never enters the map.
  function scratchChunk(cx, cz) {
    return {
      cx, cz, data: new Uint8Array(CS * CS * H), meta: null,
      dirty: false, gen: true, sections: null, meshCount: 0, top: null
    };
  }

  // Drop edits the generated terrain already provides (D1). The comparison must
  // be against FRESHLY GENERATED data, never against the live chunk: set() has
  // already written the edit into c.data, so comparing there matches every edit
  // and silently deletes the player's whole build (that was the bug).
  // Chunks that have been unloaded are generated into a scratch buffer rather
  // than skipped — an unloaded chunk is not a licence to lose the edit.
  // Cost: one terrain pass per edited chunk, so it is skipped when nothing has
  // changed since the last compaction.
  // Since F-12 the generated value is compared when the edit is *made* (set ->
  // genAt), so this only dedupes and forgets snapshots; a save never regenerates.
  // Edits loaded from an old save have no snapshot - they were filtered when they
  // were written, and are kept as they are.
  World.prototype.compactEdits = function () {
    if (this._compactSeq === this._editSeq) return 0;
    this._compactSeq = this._editSeq;
    // Last-edit-wins per position.
    const byPos = new Map();
    for (const e of this.edits) {
      byPos.set(e[0] + "," + e[1] + "," + e[2], e);
    }
    const compacted = [];
    const keep = new Set();
    for (const e of byPos.values()) {
      const cx = e[0] >> SH, cz = e[2] >> SH, k = cx + "," + cz;
      const g = this._genSnap.get(k);
      if (g) {
        const li = (e[0] & MASK) + CS * ((e[2] & MASK) + CS * e[1]);
        if (g[li] === e[3] && !(e[4] | 0)) continue;  // terrain already has it -> redundant
      }
      keep.add(k);
      compacted.push(e);
    }
    const dropped = this.edits.length - compacted.length;
    this.edits = compacted;
    this.editCount = this.edits.length;
    this._buildEditIndex();   // the index follows the list, or ensure() repaints a dropped edit
    for (const k of Array.from(this._genSnap.keys())) if (!keep.has(k)) this._genSnap.delete(k);
    if (this.meta) this.meta.editCount = this.editCount;
    return dropped;
  };

  // spawn: ring search around the origin, using colHeight so it never forces a
  // chain of chunk generations (R8). colHeight is the fill height, so the surface
  // block sits at h-1 and the feet go at h + 0.05 (the old code added 1.05 to the
  // top *voxel* index, which is the same number).
  World.prototype.spawn = function () {
    const SEA = this.sea;
    for (let r = 0; r < 24; r++) {
      for (let a = 0; a < 12; a++) {
        const ang = a / 12 * Math.PI * 2;
        const x = Math.round(Math.cos(ang) * r), z = Math.round(Math.sin(ang) * r);
        const h = this.colHeight(x, z);
        if (h > SEA + 3 && h < 44) return { x: x + 0.5, y: h + 0.05, z: z + 0.5 };
      }
    }
    return { x: 0.5, y: this.colHeight(0, 0) + 0.05, z: 0.5 };
  };

  // ---- persistence: seed + edit list keeps saves tiny ----
  // v3 format: { seed, edits: { "cx,cz": [[li, id], ...], ... } }
  // where li = lx + CS*(lz + CS*ly) — chunk-local voxel index
  const KEY_V2 = "mine.world.v2";
  const KEY_V3 = "mine.world.v3";

  // player edits grouped by chunk key — the v3 save body, { "cx,cz": [[li, id], ...] }
  // with a third element only where the voxel carries meta (NF-02), so a world with
  // no meta serialises exactly as it did before.
  // Compacts first: an edit the generated terrain already provides is not worth
  // a byte. Shared by the localStorage save, the old IndexedDB save and the slot
  // store below so all three write exactly the same shape.
  function editBuckets(w) {
    w.compactEdits();
    const edits = {};
    for (const e of w.edits) {
      const cx = e[0] >> SH, cz = e[2] >> SH;
      const k = cx + "," + cz;
      if (!edits[k]) edits[k] = [];
      const li = (e[0] & MASK) + CS * ((e[2] & MASK) + CS * e[1]);
      const mt = e[4] | 0;
      edits[k].push(mt ? [li, e[3], mt] : [li, e[3]]);
    }
    return edits;
  }

  // how many edits a v3 edit map holds
  function editCountOf(buckets) {
    let n = 0;
    for (const k of Object.keys(buckets || {})) n += buckets[k].length;
    return n;
  }

  // The inverse of editBuckets: a v3 edit map -> the flat [x, y, z, id] list, with
  // a fifth element where the save carried a meta byte.
  // li = lx + CS*(lz + CS*ly), so lx = li & 15, lz = (li >> 4) & 15, ly = li >> 8.
  function expandEdits(buckets) {
    const out = [];
    for (const k of Object.keys(buckets || {})) {
      const parts = k.split(",");
      const cx = Number(parts[0]), cz = Number(parts[1]);
      if (!isFinite(cx) || !isFinite(cz)) continue;
      for (const e of buckets[k]) {
        const li = e[0], id = e[1], mt = e.length > 2 ? (e[2] | 0) : 0;
        if (!(li >= 0 && li < CS * CS * H)) continue;
        const x = cx * CS + (li & MASK), y = li >> 8, z = cz * CS + ((li >> 4) & MASK);
        out.push(mt ? [x, y, z, id, mt] : [x, y, z, id]);
      }
    }
    return out;
  }

  // Load a save's edits. This is the only way edits enter a world from storage:
  // it fills both structures at once, so the list a save writes and the index
  // ensure() paints can never disagree (F-01: the save's edits went into a patch
  // map that the first ensure() consumed, and the next save wrote out only the
  // current session's edits, deleting the older ones).
  World.prototype.loadEdits = function (buckets) {
    this.edits = expandEdits(buckets);
    this.editCount = this.edits.length;
    this._buildEditIndex();
    this._editSeq++; this._compactSeq = -1;
    if (this.meta) this.meta.editCount = this.editCount;
    return this.editCount;
  };

  World.prototype._buildEditIndex = function () {
    this._editIndex = new Map();
    for (const e of this.edits) this._indexEdit(e[0], e[1], e[2], e[3], e[4] | 0);
  };

  // The value packs id and meta into one number (id | meta << 8), so a world that
  // uses no meta keeps the cheap Map(li -> id) it always had.
  World.prototype._indexEdit = function (x, y, z, id, meta) {
    const k = keyOf(x >> SH, z >> SH);
    let m = this._editIndex.get(k);
    if (!m) { m = new Map(); this._editIndex.set(k, m); }
    m.set(this.liOf(x, y, z), meta ? ((id & 0xff) | ((meta & 0xff) << 8)) : (id & 0xff));
  };

  MC.saveWorld = function (w) {
    try {
      const edits = editBuckets(w);                       // compacts first
      localStorage.setItem(KEY_V3, JSON.stringify({ seed: w.seed, edits, meta: metaBody(w) }));
      return true;
    } catch (e) { return false; }
  };

  MC.loadWorld = function () {
    let raw = null;
    try { raw = localStorage.getItem(KEY_V3); } catch (e) { return null; }
    if (raw) {
      try {
        const o = JSON.parse(raw);
        const w = new World(o.seed, false);
        w.loadEdits(o.edits);            // { "cx,cz": [[li, id], ...], ... }
        applyMeta(w, o.meta);       // a pre-metadata save comes back with created 0
        return w;
      } catch (e) { return null; }
    }
    // Migrate v2 → v3 (old finite-map saves)
    try { raw = localStorage.getItem(KEY_V2); } catch (e) { return null; }
    if (!raw) return null;
    try {
      const o = JSON.parse(raw);
      const w = new World(o.seed, false);
      const v3Edits = {};
      for (const e of o.edits) {
        const i = e[0], id = e[1];
        const y = (i / (SX * SZ)) | 0, rem = i - y * SX * SZ, z = (rem / SX) | 0, x = rem % SX;
        if (x < 0 || z < 0) continue;  // v2 could not address negative coords
        const cx = x >> SH, cz = z >> SH;
        const k = cx + "," + cz;
        if (!v3Edits[k]) v3Edits[k] = [];
        const li = (x & MASK) + CS * ((z & MASK) + CS * y);
        v3Edits[k].push([li, id]);
      }
      // Save as v3, remove v2
      w.loadEdits(v3Edits);
      applyMeta(w, o.meta);
      localStorage.setItem(KEY_V3, JSON.stringify({ seed: o.seed, edits: v3Edits, meta: metaBody(w) }));
      localStorage.removeItem(KEY_V2);
      return w;
    } catch (e) { return null; }
  };

  MC.clearSave = function () {
    try { localStorage.removeItem(KEY_V3); } catch (e) {}
    try { localStorage.removeItem(KEY_V2); } catch (e) {}
  };

  // The old single-slot IndexedDB wrapper (saveWorldIndexedDB and friends) used
  // to sit here. It is gone: the world slots below are the only async save path,
  // and one key per world is what IndexedDB is actually good at (F-15).

  const IDB_NAME = "mine-db";

  // =====================================================================
  // World slots (Tier 3 Stage 2, D2) — several named worlds in one browser.
  //
  // One key = one world, which is exactly what IndexedDB is good at, so a slot
  // record is the v3 save body plus its name: { name, seed, edits }. Everything
  // here is promise-based because IndexedDB is async; the localStorage fallback
  // resolves in a microtask so callers never have to care which backend they
  // are on (Node in test/smoke.js has no indexedDB and exercises the fallback).
  //
  // The old single-slot save (mine.world.v3) is left alone: MC.loadWorld still
  // works, the smoke/play gates still pass, and a slot-less browser migrates out
  // of it on first boot (importLegacySlot).
  // =====================================================================

  const SLOT_STORE = "slots";
  const SLOT_PTR = "mine.slot.v1";   // which slot this browser has open
  const SLOT_LS = "mine.slots.v1";   // fallback store: { name: record }
  const SLOT_MAX = 5;                // R3: keep well inside the IDB quota
  const SLOT_NAME_MAX = WORLD_NAME_MAX;
  const IDB_TIMEOUT = 2500;          // ms before a parked IDB request falls back
  const IDB_COOLDOWN = 15000;        // ms to stay on the fallback after a timeout

  MC.SLOT_MAX = SLOT_MAX;

  // A browser is allowed to park an IndexedDB request forever — private mode, a
  // blocked storage permission, a database that needs a version change another
  // tab is holding. Headless Chrome does it too. So every slot call races a
  // timer and drops to localStorage rather than hanging the menu (the game must
  // still boot and still save).
  function idbGuard(p, fallback) {
    return new Promise((res, rej) => {
      let settled = false;
      const t = setTimeout(() => {
        if (settled) return;
        settled = true;
        idbCoolUntil = Date.now() + IDB_COOLDOWN;   // do not stall on every later save
        try { Promise.resolve().then(fallback).then(res, rej); }
        catch (e) { rej(e); }
      }, IDB_TIMEOUT);
      p.then(v => { if (settled) return; settled = true; clearTimeout(t); res(v); },
                 e => { if (settled) return; settled = true; clearTimeout(t); rej(e); });
    });
  }

  // Which backend to use. "localStorage" can be forced (?slots=local) so the
  // browser harnesses run the same code path the fallback uses.
  let slotForced = null;
  let idbCoolUntil = 0;

  // Records this session wrote into IndexedDB. A parked request can drop the page
  // onto localStorage halfway through a session, and every read after that looks at
  // a store the worlds were never written to — the menu goes blank under the player.
  // The journal is replayed into the fallback store the moment the backend changes.
  // Deletes are journaled as null so a rename or delete cannot come back to life.
  let idbJournal = null;
  function journalPut(name, rec) { (idbJournal || (idbJournal = new Map())).set(name, rec); }
  function flushJournal() {
    if (!idbJournal) return false;
    const m = lsRead();
    idbJournal.forEach((rec, name) => { if (rec) m[name] = rec; else delete m[name]; });
    idbJournal = null;
    lsWrite(m);
    return true;
  }
  // Wrap a guard's fallback so it never reads a store the session left records in.
  function idbFallback(fn) { return () => { flushJournal(); return fn(); }; }

  MC.setSlotBackend = function (b) {
    b = String(b || "").toLowerCase();
    slotForced = (b === "indexeddb" || b === "idb") ? "indexedDB"
               : (b === "localstorage" || b === "local" || b === "ls") ? "localStorage" : null;
    return MC.slotBackend();
  };
  // The *effective* backend: a database that timed out recently is left alone for
  // a while, so one parked request cannot turn every later save into a 2.5 s wait.
  MC.slotBackend = function () {
    const b = slotForced ? slotForced
              : (!window.indexedDB || Date.now() < idbCoolUntil) ? "localStorage" : "indexedDB";
    if (b === "localStorage") flushJournal();   // leave no records behind in a database we are dropping
    return b;
  };
  function useIdb() { return MC.slotBackend() === "indexedDB"; }

  // "saves" (the old single blob) and "slots" live in one database; opening at
  // version 2 adds the second store without touching the first. The connection is
  // cached — a save happens after every edit, and opening a database is not free.
  let idbDB = null;
  function idbOpen() {
    if (idbDB) return Promise.resolve(idbDB);
    return new Promise((res, rej) => {
      let req;
      try { req = indexedDB.open(IDB_NAME, 2); }
      catch (e) { return rej(e); }
      req.onupgradeneeded = e => {
        const db = e.target.result;
        // Only the slot store is created. The old wrapper's "saves" store is not
        // recreated: a browser that has one keeps it, a fresh one never gets it,
        // and nothing reads it either way (F-15).
        if (!db.objectStoreNames.contains(SLOT_STORE)) db.createObjectStore(SLOT_STORE);
      };
      req.onsuccess = e => { idbDB = e.target.result; res(idbDB); };
      req.onerror = e => rej((e.target && e.target.error) || new Error("indexedDB open failed"));
    });
  }

  // Runs fn(store) in one transaction and resolves with fn's request result.
  function idbRun(mode, fn) {
    return idbOpen().then(db => new Promise((res, rej) => {
      let req;
      try {
        const tx = db.transaction([SLOT_STORE], mode);
        req = fn(tx.objectStore(SLOT_STORE));
        tx.oncomplete = () => res(req ? req.result : true);
        tx.onerror = tx.onabort = e => {
          // a dead or out-of-date connection must not be reused
          idbDB = null;
          try { db.close(); } catch (x) {}
          rej((e.target && e.target.error) || new Error("indexedDB transaction failed"));
        };
      } catch (e) { rej(e); }
    }));
  }

  function lsRead() {
    try { return JSON.parse(localStorage.getItem(SLOT_LS) || "{}") || {}; }
    catch (e) { return {}; }
  }
  function lsWrite(m) {
    try { localStorage.setItem(SLOT_LS, JSON.stringify(m)); return true; }
    catch (e) { return false; }   // R3: quota — the caller reports it
  }

  // A slot record is the v3 save body plus the world's own facts (D3): a name,
  // the seed, when it was created, and the edits. The edit count is not stored —
  // it is the length of the edit list.
  function slotRecord(name, w) {
    const edits = editBuckets(w);                       // editBuckets compacts
    w.syncMeta();
    const rec = { name: name, seed: w.seed, created: w.meta.created, edits: edits };
    // NF-05: the block bar belongs to the world, so it travels in the record. Only
    // written when it is not the default bar - a world that never changed its palette
    // saves exactly the bytes it saved before palettes existed.
    const pal = cleanPalette(w.meta.palette);
    if (pal) rec.palette = pal;
    // NF-36: the clock rides in the record. Unlike the palette it is written even
    // when untouched - it moves every second of play, so "unchanged" is not a state
    // it is ever really in.
    rec.clock = clockBody(w);
    // NF-16: like the palette, only written when there is something to write, so
    // a world with no marks saves exactly the bytes it saved before waypoints.
    const wps = cleanWaypoints(w.meta.waypoints);
    if (wps) rec.waypoints = wps;
    // NF-42: the animals that were penned, named or tamed. Same rule as the palette
    // and the marks - written only when there are any, so a world with nothing
    // persistent in it saves exactly the bytes it saved before entities existed.
    const ents = typeof MC.cleanEntities === "function" ? MC.cleanEntities(w.meta.entities) : null;
    if (ents) rec.entities = ents;
    // NF-52: the appetite. Written only when it is not full, for the same reason the
    // palette and the marks are: a world where nothing happened saves the same bytes.
    if (typeof w.meta.hunger === "number" && w.meta.hunger < 20) rec.hunger = Math.max(0, Math.round(w.meta.hunger * 100) / 100);
    // NF-19: the pack and the mode travel with the world. Both are omitted when they
    // are the default, so a world saved before this increment - or one nobody has
    // mined in - costs exactly the bytes it used to.
    if (Array.isArray(w.meta.inventory) && w.meta.inventory.length)
      rec.inventory = typeof MC.cleanInventory === "function" ? MC.cleanInventory(w.meta.inventory) : w.meta.inventory;
    if (w.meta.mode === "survival") rec.mode = "survival";
    // NF-54: a furnace keeps its job across an unload. Guarded the way the pack is -
    // world.js loads before smelting.js, so the cleaner may not exist yet.
    if (typeof MC.cleanFurnaces === "function")
    { const fz = MC.cleanFurnaces(w.meta.furnaces); if (fz) rec.furnaces = fz; }
    // NF-55: and the chests standing on it.
    if (typeof MC.cleanChests === "function")
    { const ch = MC.cleanChests(w.meta.chests); if (ch) rec.chests = ch; }
    return rec;
  }

  // Ids, not names: every other part of a record stores ids, and the registry keeps
  // its ids stable (js/blocks.js MC.SHAPED_FIRST). Anything the registry does not
  // know is dropped, and the bar is capped at nine pages.
  const PALETTE_MAX = 81;
  function cleanPalette(v) {
    if (!Array.isArray(v)) return null;
    const out = v.filter(id => Number.isInteger(id) && id > 0 && id < MC.BLOCKS.length)
      .slice(0, PALETTE_MAX);
    return out.length ? out : null;
  }

  // The write itself, for a record already in save shape. Needed by the legacy
  // import, which has the edits as a bucket map and never builds a World for them.
  function lsSaveRecord(name, rec) {
    const m = lsRead();
    m[name] = stamp(rec);
    return lsWrite(m);
  }
  function lsGetRecord(name) { return lsRead()[name] || null; }

  // Every write carries when it happened and how big the record is, so the world
  // picker can answer "when did I last save, and what is this costing me" without
  // reading the record back (T-19). bytes is measured before the field exists, so
  // it is the payload size plus a couple of characters of slack - an estimate, and
  // labelled as one in the UI.
  function stamp(rec) {
    rec.saved = Date.now();
    rec.bytes = JSON.stringify(rec).length;
    return rec;
  }

  function saveRecord(name, rec) {
    stamp(rec);
    if (!useIdb()) return Promise.resolve(lsSaveRecord(name, rec) ? rec.bytes : false);
    return idbGuard(idbRun("readwrite", s => s.put(rec, name)).then(() => { journalPut(name, rec); return rec.bytes; }),
                    idbFallback(() => lsSaveRecord(name, rec) ? rec.bytes : false));
  }

  function worldFromRecord(r) {
    const w = new World(r.seed >>> 0, false);
    w.loadEdits(r.edits || {});          // both the list and the per-chunk index
    applyMeta(w, { name: r.name || (r.meta && r.meta.name),
                   created: r.created !== undefined ? r.created : (r.meta && r.meta.created) });
    const pal = cleanPalette(r.palette);
    if (pal) w.meta.palette = pal;
    const wps = cleanWaypoints(r.waypoints);
    if (wps) w.meta.waypoints = wps;
    const ents = typeof MC.cleanEntities === "function" ? MC.cleanEntities(r.entities) : null;
    if (ents) w.meta.entities = ents;
    // NF-52: a number in the record, clamped into the bar. Anything else (a hand
    // edited file, an old save) leaves the player fed, which is what a world without
    // the field has always meant.
    if (typeof r.hunger === "number" && isFinite(r.hunger)) w.meta.hunger = Math.max(0, Math.min(20, r.hunger));
    if (Array.isArray(r.inventory))
      w.meta.inventory = typeof MC.cleanInventory === "function" ? MC.cleanInventory(r.inventory) : r.inventory;
    if (r.mode === "survival" || r.mode === "creative") w.meta.mode = r.mode;
    if (typeof MC.cleanFurnaces === "function")
    { const fz = MC.cleanFurnaces(r.furnaces); if (fz) w.meta.furnaces = fz; }
    if (typeof MC.cleanChests === "function")
    { const ch = MC.cleanChests(r.chests); if (ch) w.meta.chests = ch; }
    applyClock(w, r.clock);
    return w;
  }

  function lsList() {
    const m = lsRead();
    return Object.keys(m)
      .map(k => ({ name: k, seed: m[k] && m[k].seed, created: (m[k] && m[k].created) || 0,
                   saved: (m[k] && m[k].saved) || 0, bytes: (m[k] && m[k].bytes) || 0,
                   edits: editCountOf(m[k] && m[k].edits) }))
      .sort((a, b) => a.name < b.name ? -1 : 1);
  }

  // ---- the five slot primitives (all async, all safe to await) ----

  // [{ name, seed, created, saved, bytes, edits }] — the summary the menu lists.
  MC.getSlots = function () {
    if (!useIdb()) return Promise.resolve(lsList());
    return idbGuard(idbRun("readonly", s => s.getAll()).then(rows =>
      (rows || []).map(r => ({ name: String(r && r.name), seed: r && r.seed,
                               created: (r && r.created) || 0, saved: (r && r.saved) || 0,
                               bytes: (r && r.bytes) || 0, edits: editCountOf(r && r.edits) }))
        .filter(r => r.name)
        .sort((a, b) => a.name < b.name ? -1 : 1)), idbFallback(lsList));
  };

  MC.getSlotNames = function () { return MC.getSlots().then(l => l.map(s => s.name)); };

  MC.saveWorldSlot = function (name, w) {
    name = String(name == null ? "" : name).trim();
    if (!name || !w) return Promise.resolve(false);
    return saveRecord(name, slotRecord(name, w));
  };

  // Resolves with a World (nothing generated yet — edits are patched in as
  // chunks stream in) or null when the slot does not exist.
  MC.loadWorldSlot = function (name) {
    name = String(name == null ? "" : name).trim();
    if (!name) return Promise.resolve(null);
    if (!useIdb()) return Promise.resolve(lsLoadWorld(name));
    return idbGuard(
      idbRun("readonly", s => s.get(name)).then(r => (r && r.seed !== undefined) ? worldFromRecord(r) : null),
      idbFallback(() => lsLoadWorld(name)));
  };
  function lsLoadWorld(name) {
    const r = lsGetRecord(name);
    return r && r.seed !== undefined ? worldFromRecord(r) : null;
  }

  MC.deleteWorldSlot = function (name) {
    name = String(name == null ? "" : name).trim();
    if (!name) return Promise.resolve(false);
    if (!useIdb()) {
      const m = lsRead();
      if (!(name in m)) return Promise.resolve(false);
      delete m[name];
      return Promise.resolve(lsWrite(m));
    }
    return idbGuard(idbRun("readwrite", s => s.delete(name)).then(() => { journalPut(name, null); return true; }), idbFallback(() => {
      const m = lsRead();
      if (!(name in m)) return false;
      delete m[name];
      return lsWrite(m);
    }));
  };

  // Creates the record only — the caller owns the World object (it has to, it is
  // the one holding the renderer). Terrain comes from the seed, so an empty edit
  // map *is* a fresh generated world. Resolves { ok, reason, name, seed }:
  //   "exists" | "full" (R3) | "bad name" | "quota".
  MC.createWorldSlot = function (name, seed) {
    name = cleanWorldName(name);
    if (!name) return Promise.resolve({ ok: false, reason: "bad name" });
    seed = (seed === undefined || seed === null ? (Math.random() * 1e9) | 0 : seed) >>> 0;
    return MC.getSlots().then(list => {
      if (list.some(s => s.name === name)) return { ok: false, reason: "exists", name: name };
      if (list.length >= SLOT_MAX) return { ok: false, reason: "full", name: name, count: list.length };
      return MC.saveWorldSlot(name, new World(seed, false))
        .then(ok => ok ? { ok: true, name: name, seed: seed } : { ok: false, reason: "quota", name: name });
    });
  };

  // ---- renaming a slot (D3): the name is the record key, so a rename is a
  // read + write + delete. It refuses rather than corrupting: a name that is
  // empty, already taken, or unchanged does nothing at all. The open-slot pointer
  // moves with it, and the legacy mirror key is rewritten so the two stores
  // cannot disagree about what the world you are standing in is called.
  MC.renameWorldSlot = function (oldName, newName) {
    oldName = String(oldName == null ? "" : oldName).trim();
    newName = cleanWorldName(newName);
    if (!oldName) return Promise.resolve({ ok: false, reason: "bad name" });
    if (!newName) return Promise.resolve({ ok: false, reason: "bad name", name: oldName });
    if (newName === oldName) return Promise.resolve({ ok: true, name: oldName, renamed: false });
    return MC.getSlots().then(list => {
      if (!list.some(s => s.name === oldName)) return { ok: false, reason: "missing", name: oldName };
      if (list.some(s => s.name === newName)) return { ok: false, reason: "exists", name: newName };
      return loadRecord(oldName).then(rec => {
        if (!rec) return { ok: false, reason: "missing", name: oldName };
        rec.name = newName;
        return saveRecord(newName, rec).then(ok => ok ? MC.deleteWorldSlot(oldName).then(() => {
          if (MC.getCurrentSlot() === oldName) MC.setCurrentSlot(newName);
          try {
            const raw = localStorage.getItem(KEY_V3);
            if (raw) {
              const o = JSON.parse(raw);
              if (o && typeof o === "object") {
                o.meta = o.meta || {};
                if (o.seed === rec.seed) o.meta.name = newName;      // the mirror follows
                else if (!o.meta.name) o.meta.name = newName;        // a different world: keep it quiet
                localStorage.setItem(KEY_V3, JSON.stringify(o));
              }
            }
          } catch (e) {}          // the mirror is a convenience; the slot is the truth
          return { ok: true, name: newName, from: oldName, renamed: true };
        }) : { ok: false, reason: "quota", name: oldName });
      });
    });
  };

  // The raw record, for a rename: the bytes are copied under the new name, so the
  // edits never round-trip through a World (and `created` cannot drift).
  function loadRecord(name) {
    if (!useIdb()) return Promise.resolve(lsGetRecord(name));
    return idbGuard(idbRun("readonly", s => s.get(name)).then(r => (r && r.seed !== undefined) ? r : null),
                    idbFallback(() => lsGetRecord(name)));
  }

  // ---- which slot is open (sync: localStorage holds one short string) ----
  MC.getCurrentSlot = function () {
    try { return localStorage.getItem(SLOT_PTR) || null; } catch (e) { return null; }
  };
  MC.setCurrentSlot = function (name) {
    try {
      if (name) localStorage.setItem(SLOT_PTR, name); else localStorage.removeItem(SLOT_PTR);
      return true;
    } catch (e) { return false; }
  };

  // A browser that only ever used the single-slot save gets adopted into slot
  // "World 1" on first boot. The legacy key is left in place (a rollback to a
  // pre-slots build must still find the world, and it costs a few hundred bytes).
  function legacyRecord() {
    try {
      const raw = localStorage.getItem(KEY_V3);
      if (!raw) return null;
      const o = JSON.parse(raw);
      if (o === null || typeof o !== "object" || o.seed === undefined) return null;
      return { seed: o.seed >>> 0, edits: o.edits || {}, created: (o.meta && o.meta.created) || 0 };
    } catch (e) { return null; }
  }

  MC.importLegacySlot = function () {
    return MC.getSlots().then(list => {
      const rec = legacyRecord();
      if (!rec) return null;
      const same = list.find(s => s.seed === rec.seed);
      if (same) {
        MC.setCurrentSlot(same.name);
        return { name: same.name, world: worldFromRecord({ name: same.name, seed: rec.seed, edits: rec.edits, created: rec.created }), migrated: false };
      }
      let name = "World 1", n = 2;
      while (list.some(s => s.name === name)) name = "World " + (n++);
      if (list.length >= SLOT_MAX) {          // R3: no room. Open slot 0 with **its own**
        MC.setCurrentSlot(list[0].name);      // record: pairing this name with the
        const own = list[0];                  // legacy world's data would let the next
        return loadRecord(own.name).then(r => ({
          name: own.name,
          world: worldFromRecord(r || { name: own.name, seed: own.seed, edits: {}, created: own.created || 0 }),
          migrated: false,
          refused: "full"                     // the caller says so in the menu
        }));
      }
      rec.name = name;
      rec.created = rec.created || 0;      // a pre-metadata save: created stays unknown
      return saveRecord(name, rec).then(() => {
        MC.setCurrentSlot(name);
        return { name: name, world: worldFromRecord(rec), migrated: true };
      });
    });
  };

  // ---- NF-04: carry a world out of this browser, and one back in ------------
  //
  // A slot record is already plain JSON, so an export is that record minus the
  // fields storage adds to it: `saved` and `bytes` describe the copy sitting in
  // this browser, not the world. Import is the careful half. The file is text from
  // somewhere else, and a record that parses but holds nonsense - an edit index
  // past the end of a chunk, a block id with no block behind it - would be written
  // into the slot store and only go wrong when someone opens it, in a build that
  // has already told them the import worked. So the shape is checked completely
  // before anything is written, and the write always goes to a NEW slot: importing
  // never overwrites the world you are standing in.
  const EXPORT_MAX = 5 * 1024 * 1024;   // characters of JSON. The cap is on the text,
                                        // because text is what a browser can hand
                                        // over and what the quota is measured in;
                                        // 5 MB is already ~150k edits.
  MC.EXPORT_MAX = EXPORT_MAX;

  // The record as a string, ready for a download. Resolves { ok, name, seed, json,
  // bytes, edits }, or { ok: false, reason: "bad name" | "missing" }.
  MC.exportWorldSlot = function (name) {
    name = String(name == null ? "" : name).trim();
    if (!name) return Promise.resolve({ ok: false, reason: "bad name" });
    return loadRecord(name).then(rec => {
      if (!rec) return { ok: false, reason: "missing", name: name };
      const out = { name: rec.name || name, seed: rec.seed >>> 0,
                    created: rec.created || 0, edits: rec.edits || {} };
      // The three optional fields have to be listed here or a carried world loses
      // them: the block bar (NF-05), the clock (NF-36) and the marks (NF-16). The
      // first version of this function copied only the four core fields, so an
      // exported world arrived with its terrain and nothing else about it.
      if (rec.palette) out.palette = rec.palette;
      if (rec.clock) out.clock = rec.clock;
      if (rec.waypoints) out.waypoints = rec.waypoints;
      if (typeof rec.hunger === "number") out.hunger = rec.hunger;
      if (Array.isArray(rec.inventory)) out.inventory = rec.inventory;
      if (rec.mode === "survival") out.mode = rec.mode;
      const json = JSON.stringify(out);
      return { ok: true, name: out.name, seed: out.seed, json: json,
               bytes: json.length, edits: editCountOf(out.edits) };
    });
  };

  // Text in, validated record out. Pure - nothing is read from storage and nothing
  // is written - so the harness can feed it every shape of wrong and check the
  // answer without a database in the way.
  MC.parseWorldFile = function (text) {
    if (typeof text !== "string") return { ok: false, reason: "not text" };
    if (text.length > EXPORT_MAX) return { ok: false, reason: "too big", bytes: text.length };
    let raw;
    try { raw = JSON.parse(text); }
    catch (e) { return { ok: false, reason: "not JSON" }; }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "not a world" };
    const seed = Number(raw.seed);
    if (!Number.isFinite(seed)) return { ok: false, reason: "no seed" };
    const edits = raw.edits;
    if (!edits || typeof edits !== "object" || Array.isArray(edits)) return { ok: false, reason: "no edits" };
    const clean = {};
    let n = 0;
    for (const k of Object.keys(edits)) {
      // keys are "cx,cz" - the chunk the bucket belongs to (editBuckets, js/world.js:812)
      if (!/^-?\d+,-?\d+$/.test(k)) return { ok: false, reason: "bad chunk key", key: k };
      const list = edits[k];
      if (!Array.isArray(list)) return { ok: false, reason: "bad chunk", key: k };
      const keep = [];
      for (const e of list) {
        // [li, id], or [li, id, meta] where the voxel carries a meta byte (NF-02)
        if (!Array.isArray(e) || e.length < 2 || e.length > 3)
          return { ok: false, reason: "bad edit", key: k };
        const li = Number(e[0]), id = Number(e[1]);
        // li = lx + CS*(lz + CS*ly). Outside that range it names a cell no chunk
        // has, and expandEdits would hand world coordinates to a chunk that is
        // not the one the key claims.
        if (!Number.isInteger(li) || li < 0 || li >= CS * CS * H)
          return { ok: false, reason: "edit outside the world", key: k };
        if (!Number.isInteger(id) || id < 0 || id >= MC.BLOCKS.length)
          return { ok: false, reason: "unknown block", key: k, id: id };
        const mt = e.length > 2 ? Number(e[2]) : 0;
        if (!Number.isInteger(mt) || mt < 0 || mt > 255)
          return { ok: false, reason: "bad meta", key: k, meta: e[2] };
        keep.push(mt ? [li, id, mt] : [li, id]);
        n++;
      }
      clean[k] = keep;
    }
    const created = Number(raw.created);
    const rec = { name: cleanWorldName(raw.name), seed: seed >>> 0,
                  created: (Number.isFinite(created) && created > 0) ? created : 0,
                  edits: clean };
    // The optional fields, each validated by the same cleaner the save uses, so a
    // hand-edited file cannot smuggle a palette id or a mark with no coordinates
    // into the slot store. Absent or unreadable means absent, never half-kept.
    const pal = cleanPalette(raw.palette);
    if (pal) rec.palette = pal;
    const clk = cleanClock(raw.clock);
    if (clk) rec.clock = clk;
    const wps = cleanWaypoints(raw.waypoints);
    if (wps) rec.waypoints = wps;
    if (typeof raw.hunger === "number" && isFinite(raw.hunger)) rec.hunger = Math.max(0, Math.min(20, raw.hunger));
    if (Array.isArray(raw.inventory))
      rec.inventory = typeof MC.cleanInventory === "function" ? MC.cleanInventory(raw.inventory) : raw.inventory;
    if (raw.mode === "survival") rec.mode = "survival";
    return { ok: true, edits: n, rec: rec };
  };

  // The record goes in as it came - the bytes are copied, never round-tripped
  // through a World - which is what renameWorldSlot does too. The slot rules are
  // the ones createWorldSlot already enforces: the name is cleaned, a name that is
  // taken is not overwritten, and a fifth world is refused rather than quietly
  // evicting one. Resolves { ok, name, seed, edits, renamed } or { ok:false, reason }.
  MC.importWorldSlot = function (text) {
    const p = MC.parseWorldFile(text);
    if (!p.ok) return Promise.resolve(p);
    return MC.getSlots().then(list => {
      if (list.length >= SLOT_MAX) return { ok: false, reason: "full", count: list.length };
      const taken = {};
      list.forEach(s => { taken[s.name] = true; });
      const base = p.rec.name || MC.defaultWorldName(p.rec.seed);
      const stem = base.slice(0, WORLD_NAME_MAX - 5);   // room left for " 12"
      let name = base, n = 2;
      while (taken[name]) name = cleanWorldName(stem + " " + (n++));
      p.rec.name = name;
      return saveRecord(name, p.rec)
        .then(ok => ok ? { ok: true, name: name, seed: p.rec.seed, edits: p.edits,
                           renamed: name !== base }
                       : { ok: false, reason: "quota", name: name });
    }).catch(() => ({ ok: false, reason: "storage" }));
  };

  MC.World = World;
  MC.DIMS = { CS, CX, CZ, H, SH, MASK };
})(window.MC);
