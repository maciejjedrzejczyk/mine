// js/fall.js
// NF-35: sand and gravel that lose support fall. Not as a cell sliding one step at
// a time - as a js/body.js body, the same thing the player is. That is what makes the
// landing correct for free: a falling block stops on a slab at half height, hangs on
// a fence's full height, and never tunnels through a corner, because the body module
// already resolved all of that for the player sixty times a second.
//
// Two rules keep this affordable and replayable:
//   - Nothing is looked at until an edit makes it interesting. A generated world
//     full of sand over caves does not decide to fall down when you load it; a block
//     wakes when the cell under it changes, or when it is placed.
//   - The work is bounded. A fixed number of cells is checked per step and a fixed
//     number of bodies can be in the air at once, so a cliff collapsing next to you
//     cannot stall the frame - it just takes a few more steps to finish.
//
// Every cell it touches goes through World.set, so a collapse lands in the save and
// in the undo stack like any other edit.
(function (MC) {
  const GRAVITY = 26;         // js/player.js's constant: a block falls like the player
  const TERM = 46;            // ditto
  const MAX_AGE = 900;        // 15 s of sim: a block that has not landed is stuck, put it down

  function Fall(opts) {
    const o = opts || {};
    // Cells checked per step, whether they fall or not. Waking a column of sand
    // costs one entry each, and a step that finds them supported costs nothing else.
    this.budget = o.budget || 128;
    // Bodies in the air at once. Past this a woken block stays where it is and is
    // counted, rather than the queue growing without bound.
    this.maxActive = o.maxActive || 64;
    this.queue = [];
    this.inq = new Set();
    this.bodies = [];         // { body, id, meta, x, y, z } - x,y,z is where it came from
    // The other half of "it is a world edit like any other": called with every cell
    // this changed, so the caller can put it in the undo stack. js/game.js does, and
    // because the stack merges edits in one chunk within a second of game time, a
    // collapse joins the break that caused it and one Ctrl+Z rewinds both.
    this.onEdit = o.onEdit || null;
    // Called with (id, meta, x, y, z) when a block comes down on something that is
    // not solid but is not empty either - a torch, a carpet, a crop. The block does
    // not crush it: it breaks into an item, the way the spec asks, and the caller
    // decides what an item is (js/game.js drops one on the ground). With no hook the
    // block is simply lost, which is still better than deleting the torch.
    this.onBreak = o.onBreak || null;
    this.stats = { scheduled: 0, dropped: 0, started: 0, landed: 0, cancelled: 0, broke: 0,
                   steps: 0 };
  }

  function key(x, y, z) { return x + "," + y + "," + z; }

  // Does something solid hold this cell up? Water does not: sand sinks through it.
  Fall.prototype.supported = function (world, x, y, z) {
    const b = MC.BLOCKS[world.get(x, y - 1, z)];
    return !!(b && b.solid);
  };

  Fall.prototype.wake = function (world, x, y, z) {
    const id = world.get(x, y, z);
    const b = MC.BLOCKS[id];
    if (!b || !b.falls) return false;
    const k = key(x, y, z);
    if (this.inq.has(k)) return false;
    if (this.queue.length >= 4096) { this.stats.dropped++; return false; }
    this.queue.push([x, y, z]);
    this.inq.add(k);
    this.stats.scheduled++;
    return true;
  };

  Fall.prototype.pending = function () { return this.queue.length + this.bodies.length; };
  Fall.prototype.clear = function () {
    this.queue.length = 0; this.inq.clear(); this.bodies.length = 0;
  };

  // One cell's worth of deciding. Returns true if the block left the world and
  // became a body.
  Fall.prototype.launch = function (world, x, y, z) {
    const id = world.get(x, y, z);
    const b = MC.BLOCKS[id];
    if (!b || !b.falls || this.supported(world, x, y, z)) return false;
    if (this.bodies.length >= this.maxActive) { this.stats.dropped++; return false; }
    const meta = world.metaAt(x, y, z);
    // The block is out of the world while it is in the air. That is what makes the
    // fall visible, what lets the player walk under it, and what puts both ends of
    // the move in the edit log.
    const out = world.get(x, y, z);
    world.set(x, y, z, 0, 0);
    if (this.onEdit) this.onEdit(x, y, z, out, 0, meta, 0);
    // Whatever was sitting on top of it now has nothing under it either.
    this.wake(world, x, y + 1, z);
    const body = new MC.Body(world, { half: 0.5, height: 1.0, stepHeight: 0 });
    body.pos = [x + 0.5, y, z + 0.5];
    body.vel = [0, 0, 0];
    this.bodies.push({ body: body, id: id, meta: meta, x: x, y: y, z: z, age: 0 });
    this.stats.started++;
    return true;
  };

  // Where a body at rest sits: the cell immediately above whatever is holding it up.
  // A body stopped by a full block has its bottom at that block's top face, so the
  // cell above is ceil of the bottom edge; a body stopped by a half slab has its
  // bottom half a cell into the slab's cell, and ceil puts the block in the cell
  // above the slab, which is where a block on a slab belongs.
  function restCell(body) { return Math.ceil(body.pos[1] - 0.02); }

  // One step of falling blocks. dt is the sim's fixed step, so the motion replays
  // identically however the frame rate behaves. Returns the cells blocks landed in,
  // which the caller may need to push an entity out of.
  Fall.prototype.step = function (world, dt) {
    if (!world || (!this.queue.length && !this.bodies.length)) return null;
    this.stats.steps++;
    let done = 0;
    while (this.queue.length && done < this.budget) {
      const c = this.queue.shift();
      this.inq.delete(key(c[0], c[1], c[2]));
      done++;
      this.launch(world, c[0], c[1], c[2]);
    }
    if (!this.bodies.length) return null;
    const landed = [];
    for (let i = this.bodies.length - 1; i >= 0; i--) {
      const f = this.bodies[i];
      if (!world.chunkAt(f.x >> MC.DIMS.SH, f.z >> MC.DIMS.SH)) {
        // The chunk it belongs to was unloaded under it. Checked every step, not only
        // at rest: a body over an unloaded chunk reads air below it and would fall
        // for the full fifteen seconds. Put the block back where it started, straight
        // into the edit log - recordEdit reads the generated value from its own
        // snapshot, so this needs no chunk - and the launch's "this cell is now air"
        // is cancelled rather than lost. The next load of the chunk paints it back.
        world.recordEdit(f.x, f.y, f.z, f.id, f.meta);
        if (this.onEdit) this.onEdit(f.x, f.y, f.z, 0, f.id, 0, f.meta);
        this.stats.cancelled++;
        this.bodies.splice(i, 1);
        continue;
      }
      f.body.checkLiquid();
      f.body.applyGravity(dt, GRAVITY, TERM);
      f.body.move(dt);
      f.age++;
      // "At rest" is measured, not assumed: on the ground, and unable to go another
      // two hundredths down. A body stopped by a sub-step is left a little above the
      // surface - gravity pulls the rest of the way in shrinking steps, so calling the
      // first blocked step rest would drop the block a few centimetres short of the
      // floor and it would land one cell too high.
      const b = f.body;
      const rest = b.onGround && b.boxHits(b.pos[0], b.pos[1] - 0.02, b.pos[2]);
      if (!rest && f.age < MAX_AGE) continue;
      const ly = restCell(f.body);
      const into = world.get(f.x, ly, f.z);
      const ib = MC.BLOCKS[into];
      if (into && ib && !ib.solid && !ib.liquid) {
        // Landed on a torch, a carpet, a stalk of wheat: that stays, and the block
        // breaks into an item. No edit: the cell it landed in did not change, and the
        // cell it left was recorded when it took off.
        if (this.onBreak) this.onBreak(f.id, f.meta, f.x, ly, f.z);
        this.bodies.splice(i, 1);
        this.stats.broke++;
        continue;
      }
      const intoMeta = world.metaAt(f.x, ly, f.z);
      world.set(f.x, ly, f.z, f.id, f.meta);
      if (this.onEdit) this.onEdit(f.x, ly, f.z, into, f.id, intoMeta, f.meta);
      // A block that lands in water pushes the water out of the way. What water
      // should really do about it is NF-33's question, not this one's.
      this.wake(world, f.x, ly + 1, f.z);
      this.bodies.splice(i, 1);
      this.stats.landed++;
      landed.push({ x: f.x, y: ly, z: f.z, id: f.id });
    }
    return landed.length ? landed : null;
  };

  // Run until nothing is moving, with a ceiling so a test cannot hang.
  Fall.prototype.drain = function (world, dt, maxSteps) {
    let guard = maxSteps || 2000, out = [];
    while ((this.queue.length || this.bodies.length) && guard-- > 0) {
      const l = this.step(world, dt);
      if (l) out = out.concat(l);
    }
    return out;
  };

  MC.Fall = Fall;
  MC.FALL = { GRAVITY: GRAVITY, TERM: TERM, MAX_AGE: MAX_AGE };
})(window.MC);
