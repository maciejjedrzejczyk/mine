// js/flow.js
// NF-10: water that moves. A cell of water is a cell plus a level in its metadata
// (0 = a source, 1..7 = thinner and thinner), and a step of flow is a bounded
// breadth-first pass over the cells that might have changed. Nothing here reaches
// into the world except through World.set, so a spill lands in the save like any
// other edit, and the queue is FIFO so the same spill replays the same way.
//
// The level is stored in chunk.meta (NF-02), which is why it costs nothing for a
// lake to stay byte-identical: every generated water cell is meta 0, and meta 0 is
// not written to disk.
(function (MC) {
  const MAX_LEVEL = 7;          // meta for water: 0 source, 7 is a film
  const SIDE = [[1, 0], [-1, 0], [0, 1], [0, -1]];

  function Flow(opts) {
    const o = opts || {};
    // Cells examined per step. A step is one fixed tick of the sim, so this is the
    // whole cost of water: a spill this big cannot slow the frame, it just takes
    // more ticks to finish.
    this.budget = o.budget || 256;
    // A queue longer than this is a spill nobody is watching; the rest is dropped
    // and counted rather than allowed to grow without bound.
    this.maxQueue = o.maxQueue || 4096;
    this.queue = [];
    this.inq = new Set();
    // NF-35's seam: called with every cell whose contents this changed, so the
    // caller can wake whatever else lives in the world around it. Flow stays
    // ignorant of falling blocks, light, or anything else.
    this.onChange = o.onChange || null;
    this.stats = { scheduled: 0, dropped: 0, processed: 0, placed: 0, removed: 0, steps: 0 };
  }

  Flow.prototype.MAX_LEVEL = MAX_LEVEL;

  // Keys are small strings. The budget is a few hundred cells a step, so the
  // allocation is noise; a numeric hash would have to survive negative chunk
  // coordinates and would be worth it only if this ran thousands of cells a tick.
  function key(x, y, z) { return x + "," + y + "," + z; }

  Flow.prototype.schedule = function (x, y, z) {
    const k = key(x, y, z);
    if (this.inq.has(k)) return false;
    if (this.queue.length >= this.maxQueue) { this.stats.dropped++; return false; }
    this.queue.push([x, y, z]);
    this.inq.add(k);
    this.stats.scheduled++;
    return true;
  };

  // Cells waiting to be looked at. Gates use this to know a spill has finished.
  Flow.prototype.pending = function () { return this.queue.length; };
  Flow.prototype.clear = function () { this.queue.length = 0; this.inq.clear(); };

  Flow.prototype.levelOf = function (world, x, y, z) {
    return world.metaAt(x, y, z) & MAX_LEVEL;
  };

  // Which way the sheet is running, for anything floating in it. The level rises
  // in the direction of travel - a source is 0 and the film at the far edge is 7 -
  // so the current points at the highest neighbour, and its strength is how much
  // higher that neighbour is. A still pool has no gradient and pushes nothing.
  const PDX = [1, -1, 0, 0], PDZ = [0, 0, 1, -1];

  Flow.prototype.pushAt = function (world, x, y, z, out) {
    const W = MC.BY_NAME.Water;
    if (!W || world.get(x, y, z) !== W) { out[0] = 0; out[1] = 0; return 0; }
    const lv = this.levelOf(world, x, y, z);
    let best = 0, bx = 0, bz = 0;
    for (let i = 0; i < 4; i++) {
      const dx = PDX[i], dz = PDZ[i];
      if (world.get(x + dx, y, z + dz) !== W) continue;
      const n = this.levelOf(world, x + dx, y, z + dz);
      if (n > lv && n - lv > best) { best = n - lv; bx = dx; bz = dz; }
    }
    out[0] = bx; out[1] = bz;
    return best;
  };

  // Is anything feeding this cell? A source feeds itself; water above feeds it;
  // a side neighbour with a strictly lower level feeds it. Levels only ever fall
  // away from a source, so that relation cannot cycle, which is what lets a
  // drained pool disappear instead of hanging in the air.
  Flow.prototype.fed = function (world, x, y, z, lv, W) {
    if (lv === 0) return true;
    if (world.get(x, y + 1, z) === W) return true;
    for (let i = 0; i < 4; i++) {
      const nx = x + SIDE[i][0], nz = z + SIDE[i][1];
      if (world.get(nx, y, nz) === W && this.levelOf(world, nx, y, nz) < lv) return true;
    }
    return false;
  };

  // One cell's worth of flow. Returns how many cells it changed.
  Flow.prototype.cell = function (world, x, y, z) {
    const W = MC.BY_NAME.Water;
    if (world.get(x, y, z) !== W) return 0;
    const lv = this.levelOf(world, x, y, z);
    let changed = 0;

    if (!this.fed(world, x, y, z, lv, W)) {
      world.set(x, y, z, 0);
      this.stats.removed++;
      changed++;
      // Whatever this cell fed has to notice, and whatever was next to it might
      // now have somewhere new to go.
      for (let i = 0; i < 4; i++) this.schedule(x + SIDE[i][0], y, z + SIDE[i][1]);
      this.schedule(x, y + 1, z);
      if (this.onChange) this.onChange(x, y, z);
      return changed;
    }

    // Down first. A column of water is full whatever fed it, which is why a
    // waterfall at the bottom of a cliff still spreads out at full strength.
    if (world.get(x, y - 1, z) === 0) {
      world.set(x, y - 1, z, W, 0);
      this.stats.placed++;
      this.schedule(x, y - 1, z);
      this.schedule(x, y - 1 - 1, z);
      if (this.onChange) this.onChange(x, y - 1, z);
      return changed + 1;
    }

    if (lv >= MAX_LEVEL) return 0;

    for (let i = 0; i < 4; i++) {
      const nx = x + SIDE[i][0], nz = z + SIDE[i][1];
      const nb = world.get(nx, y, nz);
      const nl = lv + 1;
      if (nb === 0) {
        world.set(nx, y, nz, W, nl);
        this.stats.placed++;
      } else if (nb === W && this.levelOf(world, nx, y, nz) > nl) {
        world.set(nx, y, nz, W, nl);      // closer to the source wins
      } else continue;
      this.schedule(nx, y, nz);
      if (this.onChange) this.onChange(nx, y, nz);
      changed++;
    }
    return changed;
  };

  // One bounded pass. Returns the number of cells changed.
  Flow.prototype.step = function (world) {
    if (!world || !this.queue.length) return 0;
    this.stats.steps++;
    let done = 0, changed = 0;
    while (this.queue.length && done < this.budget) {
      const c = this.queue.shift();
      this.inq.delete(key(c[0], c[1], c[2]));
      done++;
      this.stats.processed++;
      changed += this.cell(world, c[0], c[1], c[2]);
    }
    return changed;
  };

  // Run the queue dry, with a hard ceiling so a runaway cannot hang a test.
  Flow.prototype.drain = function (world, maxSteps) {
    let n = 0, guard = maxSteps || 200;
    while (this.queue.length && guard-- > 0) n += this.step(world);
    return n;
  };

  MC.Flow = Flow;
  MC.FLOW = { MAX_LEVEL: MAX_LEVEL };
})(window.MC);
