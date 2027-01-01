/* MINE — light: two propagated fields per chunk, skylight and block light.

   Until now "light" was a heuristic: js/world.js skyAt() walked up a column and
   counted up to 15 opaque cells, so a cave mouth was as dark as a sealed box and
   a torch did nothing — which is why the mesher had to invent MINSKY to keep
   tunnels readable. This is the real thing: a flood fill cached on the chunk
   revision exactly like opMap (js/world.js).

   The model is Minecraft's, because it is the one players already reason about:

     * skylight enters a column from the ceiling at 15 and descends losing the
       cell's opacity (air 0, water 3, solid rock 15), so a column of air under
       open sky stays 15 all the way down;
     * spreading sideways costs max(1, opacity) — air costs 1, which is why light
       bends around a corner, and why a 14-light lamp reaches exactly 13 cells;
     * an emitting block sets its own cell to its level and spreads from there.

   Why a 3x3 window of chunks rather than one chunk: every step costs at least 1
   and the ceiling is 15, so light can only reach a cell from within 15 cells of
   it. A chunk is 16 wide, so every source that can matter for a chunk is inside
   its eight neighbours — recomputing the nine together is exact, needs no seeds
   from further out, and is not wasteful: all nine come out valid, and meshing
   walks a disc, so the next chunk's window is nearly always already warm.
*/
window.MC = window.MC || {};
(function (MC) {
  "use strict";

  // Loaded after js/world.js and js/blocks.js. The chunk geometry and the block
  // helpers are copied into locals because these loops run a few hundred thousand
  // times per relight.
  const D = MC.DIMS, CS = D.CS, H = D.H, MASK = D.MASK;
  const CS2 = CS * CS, MAXL = 15;
  const W = CS * 3, WM = W - 1;         // the window, 48 x 48 in plan

  // A cell inside the window is one integer: three 6-bit fields (48 fits in 6
  // bits, H = 64 fits in 6), so 18 bits total, and the chunk slot falls straight
  // out of the high bits. Same slot numbering as the mesher's neighbour arrays:
  // k = ox + 3*oz with ox/oz running 0..2 over the window.
  const cellOf = (x, y, z) => x | (z << 6) | (y << 12);

  // Bucket queue. A cell at level L only ever lights cells below L, so draining
  // the buckets 15 -> 1 in order is a breadth-first search with no priority
  // queue. Within a level the order does not matter, so each bucket is a stack.
  function Buckets() {
    this.b = [];
    for (let i = 0; i <= MAXL; i++) this.b.push([]);
    this.top = 0;
  }
  Buckets.prototype.push = function (cell, level) {
    this.b[level].push(cell);
    if (level > this.top) this.top = level;
  };
  Buckets.prototype.next = function () {           // highest non-empty bucket, or -1
    while (this.top > 0 && this.b[this.top].length === 0) this.top--;
    const q = this.b[this.top];
    return q.length ? q.pop() : -1;
  };
  Buckets.prototype.clear = function () {
    for (let i = 0; i <= MAXL; i++) this.b[i].length = 0;
    this.top = 0;
  };

  // One queue per channel, reused: these arrays are the only allocation this file
  // makes, and they are empty between relights.
  const SKYQ = new Buckets(), BLKQ = new Buckets();

  // Flat id -> opacity and id -> emission tables. A table read costs the same as
  // the opMap read and costs no memory per chunk, which a second 16 KB map would.
  // `opacity` defaults to 15 for an opaque cube and 0 for anything the light sees
  // through, so js/blocks.js only has to name the exceptions (water, ice, leaves).
  function buildTables() {
    const B = MC.BLOCKS, max = MC.BLOCKS_MAX || 255;
    const op = new Uint8Array(max + 1), em = new Uint8Array(max + 1);
    for (let id = 1; id <= max; id++) {
      const b = B[id];
      if (!b) continue;
      op[id] = b.opacity === undefined ? (MC.isOpaque(id) ? 15 : 0) : b.opacity;
      em[id] = b.light || 0;
    }
    MC.OPACITY = op;
    MC.EMISSION = em;
  }

  const Light = {
    // The tables come out of the registry, so anything that swaps blocks in has
    // to rebuild them. js/blocks.js loads first everywhere, so relight() calling
    // this once is enough for the ordinary path.
    rebuild: buildTables,

    // Make sure the field for the 3x3 window around (cx,cz) is current. The guard
    // is nine map lookups and two numbers each, so calling it per face is fine.
    ensure: function (world, cx, cz) {
      let stale = false;
      for (let oz = -1; oz <= 1 && !stale; oz++)
        for (let ox = -1; ox <= 1 && !stale; ox++) {
          const c = world.chunkAt(cx + ox, cz + oz);
          if (c && (!c.lightOk || c.lightRev !== c.rev)) stale = true;
        }
      if (stale) this.relight(world, cx, cz);
    },

    // Rebuild the fields for the nine chunks around (cx,cz). Current chunks are
    // kept and used as seeds; only the stale ones are rebuilt.
    relight: function (world, cx, cz) {
      Light.relights++;
      if (!MC.OPACITY) buildTables();
      const OP = MC.OPACITY, EM = MC.EMISSION;

      // A chunk that is still current keeps its field and is NOT recomputed: it
      // only has to hand its border values over as seeds. Without this, walking a
      // disc recomputed the same nine chunks over and over - nine times the work
      // per chunk, which is what put the generation worker behind the queue.
      const ch = new Array(9), sky = new Array(9), blk = new Array(9), valid = new Array(9);
      for (let oz = 0; oz < 3; oz++) for (let ox = 0; ox < 3; ox++) {
        const c = world.chunkAt(cx + ox - 1, cz + oz - 1);
        const k = ox + 3 * oz;
        ch[k] = c || null;
        sky[k] = blk[k] = null;
        valid[k] = false;
        if (!c) continue;                       // an unloaded cell is air: all zero
        if (!c.sky) c.sky = new Uint8Array(CS2 * H);
        if (!c.blk) c.blk = new Uint8Array(CS2 * H);
        sky[k] = c.sky; blk[k] = c.blk;
        if (c.lightOk && c.lightRev === c.rev) { valid[k] = true; continue; }
        c.sky.fill(0); c.blk.fill(0);
      }

      SKYQ.clear(); BLKQ.clear();

      // ---- skylight: straight down each column, losing the cell's opacity ----
      // Only stale chunks get seeded. A valid neighbour's lit border is picked up
      // by the boundary pass below instead.
      for (let wz2 = 0; wz2 < W; wz2++)
        for (let wx2 = 0; wx2 < W; wx2++) {
          const k = (wx2 >> 4) + 3 * (wz2 >> 4);
          if (valid[k] || !ch[k]) continue;
          Light.columns++;
          seedColumn(SKYQ, ch[k], sky[k], OP, wx2 & MASK, wz2 & MASK, wx2, wz2);
        }

      // ---- block light: every emitter in the window starts a fire ----
      for (let k = 0; k < 9; k++) {
        const cd = ch[k];
        if (!cd || valid[k]) continue;
        const f = blk[k], ox = k % 3, oz = (k / 3) | 0;
        for (let y = 0; y < H; y++)
          for (let lz = 0; lz < CS; lz++)
            for (let lx = 0; lx < CS; lx++) {
              const ni = lx + CS * (lz + CS * y);
              const src = EM[cd.data[ni]];
              if (!src || src <= f[ni]) continue;
              f[ni] = src;
              BLKQ.push((ox * CS + lx) | ((oz * CS + lz) << 6) | (y << 12), src);
            }
      }

      // ---- light crossing into the stale cells from the current ones ----
      // A stale cell on a face takes the brightest value its loaded neighbours can
      // offer, minus what entering it costs. That is the whole of the outside
      // world's influence: every step costs at least 1 and the cap is 15, so a
      // source more than 15 cells away cannot reach this chunk at all.
      for (let k = 0; k < 9; k++) {
        if (valid[k] || !ch[k]) continue;
        const ox = k % 3, oz = (k / 3) | 0;
        for (let d = 0; d < 4; d++) {
          const nx = d === 0 ? ox - 1 : d === 1 ? ox + 1 : ox;
          const nz = d === 2 ? oz - 1 : d === 3 ? oz + 1 : oz;
          if (nx < 0 || nx > 2 || nz < 0 || nz > 2) continue;
          const nk = nx + 3 * nz;
          if (!ch[nk]) continue;
          const bx = ox * CS, bz = oz * CS;
          const px = d === 0 ? bx : d === 1 ? bx + CS - 1 : bx;
          const pz = d === 2 ? bz : d === 3 ? bz + CS - 1 : bz;
          const dx = d === 0 ? -1 : d === 1 ? 1 : 0;
          const dz = d === 2 ? -1 : d === 3 ? 1 : 0;
          for (let a = 0; a < CS; a++) {
            const wx2 = d === 2 ? bx + a : px, wz2 = d === 2 ? pz : bz + a;
            for (let y = 0; y < H; y++) {
              const li = (wx2 & MASK) + CS * ((wz2 & MASK) + CS * y);
              const o = OP[ch[k].data[li]];
              if (o >= MAXL) continue;          // rock: light never enters it
              const cost = o > 1 ? o : 1;
              const nli = ((wx2 + dx) & MASK) + CS * (((wz2 + dz) & MASK) + CS * y);
              const s = sky[nk][nli] - cost;
              if (s > sky[k][li]) { sky[k][li] = s; SKYQ.push(cellOf(wx2, y, wz2), s); }
              const b = blk[nk][nli] - cost;
              if (b > blk[k][li]) { blk[k][li] = b; BLKQ.push(cellOf(wx2, y, wz2), b); }
            }
          }
        }
      }

      // ---- spread ----
      // A current chunk's interior was already expanded when it was computed, so
      // it is not queued. If a seed below raises one of its cells, that cell goes
      // back in the queue and the spread re-runs from it.
      spread(SKYQ, sky, ch, OP);
      for (let k = 0; k < 9; k++) {
        if (!valid[k] || !ch[k]) continue;
        const f = sky[k], bx = (k % 3) * CS, bz = ((k / 3) | 0) * CS;
        for (let y = 0; y < H; y++)
          for (let lz = 0; lz < CS; lz++)
            for (let lx = 0; lx < CS; lx++) {
              const li = lx + CS * (lz + CS * y);
              if (f[li]) SKYQ.push(cellOf(bx + lx, y, bz + lz), f[li]);
            }
      }
      spread(BLKQ, blk, ch, OP);
      for (let k = 0; k < 9; k++) {
        if (!valid[k] || !ch[k]) continue;
        const f = blk[k], bx = (k % 3) * CS, bz = ((k / 3) | 0) * CS;
        for (let y = 0; y < H; y++)
          for (let lz = 0; lz < CS; lz++)
            for (let lx = 0; lx < CS; lx++) {
              const li = lx + CS * (lz + CS * y);
              if (f[li]) BLKQ.push(cellOf(bx + lx, y, bz + lz), f[li]);
            }
      }

      // Mark the nine current. js/world.js clears lightOk on the chunk an edit
      // touched and on its eight neighbours, which is exactly the set a 15-level
      // source can reach, so this cache cannot go stale by more than a relight.
      for (let k = 0; k < 9; k++) {
        const c = ch[k];
        if (!c) continue;
        c.lightRev = c.rev; c.lightOk = 1;
      }
    },

    // 0..15 at a world cell, both fields combined the way the vertex attribute
    // combines them until Tier 5.4 gives sky and block light separate channels:
    // whichever is brighter wins.
    levelAt: function (world, x, y, z) {
      if (y < 0) return 0;                      // below the world: no light at all
      if (y >= H) return MAXL;                  // above the ceiling: open sky
      const cx = x >> 4, cz = z >> 4;
      const c = world.chunkAt(cx, cz);
      if (!c) return MAXL;                      // nothing loaded is open sky
      this.ensure(world, cx, cz);
      const li = (x & MASK) + CS * ((z & MASK) + CS * y);
      const s = c.sky[li], b = c.blk[li];
      return s > b ? s : b;
    },

    skyAt: function (world, x, y, z) {
      if (y < 0) return 0;
      if (y >= H) return MAXL;
      const cx = x >> 4, cz = z >> 4;
      const c = world.chunkAt(cx, cz);
      if (!c) return MAXL;
      this.ensure(world, cx, cz);
      return c.sky[(x & MASK) + CS * ((z & MASK) + CS * y)];
    },

    blockAt: function (world, x, y, z) {
      if (y < 0 || y >= H) return 0;
      const cx = x >> 4, cz = z >> 4;
      const c = world.chunkAt(cx, cz);
      if (!c) return 0;
      this.ensure(world, cx, cz);
      return c.blk[(x & MASK) + CS * ((z & MASK) + CS * y)];
    }
  };

  // Breadth-first over the window. A step into a cell costs max(1, its opacity),
  // so air always costs exactly 1 and rock (15) is never entered at all.
  function spread(q, field, ch, OP) {
    let cell;
    while ((cell = q.next()) >= 0) {
      const x = cell & 63, z = (cell >> 6) & 63, y = cell >> 12;
      const k = (x >> 4) + 3 * (z >> 4);
      const cd = ch[k];
      if (!cd) continue;
      const f = field[k];
      const li = (x & MASK) + CS * ((z & MASK) + CS * y);
      const lv = f[li];
      if (lv <= 1) continue;                    // one more step would land on 0
      // Six neighbours, inlined: a helper returning coordinates would allocate
      // per call and this runs a few hundred thousand times per relight.
      for (let d = 0; d < 6; d++) {
        let nx = x, nz = z, ny = y;
        if (d === 0) nx--; else if (d === 1) nx++;
        else if (d === 2) ny--; else if (d === 3) ny++;
        else if (d === 4) nz--; else nz++;
        if (nx < 0 || nx > WM || nz < 0 || nz > WM || ny < 0 || ny >= H) continue;
        const nk = (nx >> 4) + 3 * (nz >> 4);
        const ncd = ch[nk];
        if (!ncd) continue;                     // unloaded cell: treat as a wall
        const nf = field[nk];
        const nli = (nx & MASK) + CS * ((nz & MASK) + CS * ny);
        const o = OP[ncd.data[nli]];
        const nl = lv - (o > 1 ? o : 1);
        // Only ever upwards: a cell already at least this bright has been expanded
        // already, so re-queueing it would loop. This is also what lets a light
        // source keep the brighter of its own level and the light falling on it.
        if (nl <= 0 || nf[nli] >= nl) continue;
        nf[nli] = nl;
        q.push(cellOf(nx, ny, nz), nl);
      }
    }
  }

  // One column of skylight, straight down from the ceiling. Split out because
  // relight() calls it 48x48 times and an inlined copy would bury the model.
  function seedColumn(q, cd, f, OP, lx, lz, wx2, wz2) {
    const base = lx + CS * lz;
    let lv = MAXL;
    for (let y = H - 1; y >= 0; y--) {
      lv -= OP[cd.data[base + CS2 * y]];
      if (lv <= 0) break;                       // opacity never goes back down
      const li = base + CS2 * y;
      f[li] = lv;
      q.push(cellOf(wx2, y, wz2), lv);
    }
  }

  // For the gates: how many times the fields were actually rebuilt, so a test can
  // say "ten reads, one relight" instead of trusting the cache to be there.
  // `columns` counts the sky columns seeded, which is the honest measure of how
  // much work a relight did: a whole window is 48x48, one fresh chunk is 16x16.
  Light.debugReset = function () { Light.relights = 0; Light.columns = 0; };
  Light.relights = 0;
  Light.columns = 0;

  MC.Light = Light;
})(window.MC);
