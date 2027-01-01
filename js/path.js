/* MINE — walking paths (NF-44).
 *
 * new-features.md asks for "A* on the walkable voxel grid, capped at 256 nodes and
 * 24 blocks, and amortised so that at most 2 searches run per tick. Animals fall
 * back to steering when no path is found." All four of those clauses are load
 * bearing, so they are constants here rather than arguments a caller can forget:
 *
 *   MAX_NODES  256 expanded cells. An animal in front of a wall spends 256 nodes,
 *              gives up, and steers - which is the behaviour the gate checks.
 *   MAX_DIST   24 blocks of path. Longer than that and the world will have changed
 *              before the animal gets there anyway.
 *   MAX_DROP / MAX_RISE
 *              how far a step may fall or climb. Rise is the body's own step height
 *              (NF-30), so a sheep and a rabbit disagree about what is climbable and
 *              that disagreement comes from the same table the physics uses.
 *
 * The grid is cells the *feet* stand in, which is the same convention as MC.Body:
 * an entity's position is its feet, and a cell is walkable when something solid is
 * under it (or water, for an aquatic body) and the box above it is clear.
 *
 * It is a module rather than a method on EntityManager because it is pure: it reads
 * the world and returns cells. That is what makes "the path goes around the wall"
 * a node test with no browser in it.
 */
window.MC = window.MC || {};
(function (MC) {
  "use strict";

  const MAX_NODES = 256;
  const MAX_DIST = 24;
  const MAX_DROP = 3;      // new-features.md: animals avoid cliffs higher than 3
  const MAX_RISE = 1;      // a climb the body cannot step over is a wall, not a step
  const DIAG = Math.SQRT2;

  const H = () => (MC.DIMS && MC.DIMS.H) || 64;
  // x,z are bounded by the world the caller owns; packing keeps the open set a
  // Map of numbers instead of strings, which is most of the difference between a
  // 256-node search that costs microseconds and one that costs milliseconds.
  const SPAN = 4096, BASE = SPAN * 2;
  function key(x, y, z) { return ((x + SPAN) * BASE + (z + SPAN)) * 128 + y; }
  function unkey(k) {
    const y = k % 128, rest = (k - y) / 128;
    const z = rest % BASE - SPAN, x = ((rest - (z + SPAN)) / BASE) - SPAN;
    return [x, y, z];
  }

  // Can a body of this shape stand with its feet at (x, y, z)?
  function standable(world, spec, x, y, z) {
    if (!isFinite(x) || !isFinite(y) || !isFinite(z)) return false;
    const h = spec.half, HGT = H();
    // The grid is cells, but a body is a box, and a box standing in the middle of a
    // cell that is 0.9 wide stays inside that cell. Testing the box at the cell's
    // corner instead - which is what the integer (x, z) means - makes a 0.9-wide
    // animal overlap four cells and refuse every doorway in the game.
    const px = x + 0.5, pz = z + 0.5;
    if (y < 1 || y + spec.height >= HGT) return false;
    // A land body needs ground under its feet. An aquatic body needs to be *in*
    // water - the feet cell itself - which is what keeps a fish path from ever
    // stepping onto the beach.
    if (spec.aquatic) { if (!MC.isLiquid(world.get(x, y, z))) return false; }
    else if (!MC.isSolid(world.get(x, y - 1, z))) return false;
    const EPS = 1e-3;
    const x0 = Math.floor(px - h), x1 = Math.ceil(px + h + EPS) - 1;
    const z0 = Math.floor(pz - h), z1 = Math.ceil(pz + h + EPS) - 1;
    const y1 = Math.ceil(y + spec.height - EPS) - 1;
    for (let yy = y; yy <= y1; yy++)
      for (let zz = z0; zz <= z1; zz++)
        for (let xx = x0; xx <= x1; xx++) {
          const id = world.get(xx, yy, zz);
          if (MC.isSolid(id)) return false;
          if (spec.aquatic && !MC.isLiquid(id) && id !== 0) return false;
        }
    return true;
  }

  // The walkable cell in column (x, z) closest to `y`, within the drop/rise the
  // body could actually manage from a cell at y. Returns -1 when the column is a
  // wall or a cliff from where the walker stands.
  function stepCell(world, spec, x, z, y) {
    const rise = Math.max(MAX_RISE, spec.step || 0);
    for (let dy = rise; dy >= -MAX_DROP; dy--) {
      const yy = y + dy;
      if (standable(world, spec, x, yy, z)) return yy;
    }
    return -1;
  }

  // A lava cell is not water: an animal will not walk into it, and the block table
  // has no lava yet, so this is a hook rather than a rule - but the path must not
  // become lava-proof by accident when NF-57 adds the block.
  function harmful(world, x, y, z) {
    const id = world.get(x, y, z);
    return id === MC.BY_NAME.Lava;
  }

  // A four-slot binary heap. With a 256-node cap a heap is not about asymptotics,
  // it is about not sorting an array on every pop.
  function Heap() { this.a = []; }
  Heap.prototype.push = function (item) {
    const a = this.a; a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].f <= a[i].f) break;
      const t = a[p]; a[p] = a[i]; a[i] = t; i = p;
    }
  };
  Heap.prototype.pop = function () {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l].f < a[m].f) m = l;
        if (r < a.length && a[r].f < a[m].f) m = r;
        if (m === i) break;
        const t = a[m]; a[m] = a[i]; a[i] = t; i = m;
      }
    }
    return top;
  };

  /*
   * pathFind(world, spec, from, to, opts) -> { path, nodes, reached, cost } | null
   *   spec  { half, height, step, aquatic }
   *   from/to  [x, y, z] feet positions (floats are floored to cells)
   *   opts  { maxNodes, maxDist }
   * The path is the list of cells after `from`, ending at the reached cell. It is
   * null when there is no path at all, and reached is false when the search ran out
   * of nodes - the caller treats both the same way (steer), but the gate wants to
   * know which one happened.
   */
  MC.pathFind = function (world, spec, from, to, opts) {
    opts = opts || {};
    if (!from || !to) return null;
    const maxNodes = opts.maxNodes > 0 ? Math.min(opts.maxNodes, MAX_NODES) : MAX_NODES;
    const maxDist = opts.maxDist > 0 ? Math.min(opts.maxDist, MAX_DIST) : MAX_DIST;
    const sx = Math.floor(from[0]), sy = Math.floor(from[1]), sz = Math.floor(from[2]);
    const tx = Math.floor(to[0]), ty = Math.floor(to[1]), tz = Math.floor(to[2]);
    if (!standable(world, spec, sx, sy, sz)) {
      // The animal is not in a cell the grid recognises (mid-air, or sunk). A path
      // from there is a lie, so say no and let the caller steer.
      return null;
    }
    const dx0 = tx - sx, dz0 = tz - sz;
    if (Math.abs(dx0) > maxDist || Math.abs(dz0) > maxDist) return null;

    // The caller says "the cell the player is standing in", which is not always a
    // cell this body could stand in - the player is on a ledge, the target is in a
    // pond, the target is three blocks up a cliff. Snap the goal to the nearest
    // standable cell of the target column, and if the column has none at all,
    // reaching the column at any height counts.
    let goalY = -1;
    for (let dy = 6; dy >= -6 && goalY < 0; dy--)
      if (standable(world, spec, tx, ty + dy, tz)) goalY = ty + dy;

    const h = (x, z) => Math.sqrt((x - tx) * (x - tx) + (z - tz) * (z - tz));
    const open = new Heap();
    const g = new Map(), came = new Map();
    const start = key(sx, sy, sz);
    g.set(start, 0);
    open.push({ x: sx, y: sy, z: sz, k: start, f: h(sx, sz) });
    let nodes = 0, best = start, bestH = h(sx, sz), reached = false, endK = start;

    while (open.a.length && nodes < maxNodes) {
      const cur = open.pop();
      nodes++;
      const ch = h(cur.x, cur.z);
      if (ch < bestH) { bestH = ch; best = key(cur.x, cur.y, cur.z); }
      if (cur.x === tx && cur.z === tz && (goalY < 0 || Math.abs(cur.y - goalY) <= 1)) {
        reached = true; endK = cur.k; break;
      }
      const cg = g.get(cur.k);
      for (let d = 0; d < 4; d++) {
        const nx = cur.x + (d === 0 ? 1 : d === 1 ? -1 : 0);
        const nz = cur.z + (d === 2 ? 1 : d === 3 ? -1 : 0);
        if (Math.abs(nx - tx) > maxDist || Math.abs(nz - tz) > maxDist) continue;
        const ny = stepCell(world, spec, nx, nz, cur.y);
        if (ny < 0) continue;
        if (harmful(world, nx, ny, nz) || harmful(world, nx, ny + 1, nz)) continue;
        const nk = key(nx, ny, nz);
        // Cost: flat 1, climbing dearer, falling slightly dearer than flat. A sheep
        // that can step over a slab and a rabbit that cannot get different paths out
        // of the same table.
        const dy = ny - cur.y;
        const stepCost = dy > 0 ? 1 + dy * 0.8 : dy < 0 ? 1 - dy * 0.15 : 1;
        const ng = cg + stepCost;
        const old = g.get(nk);
        if (old !== undefined && old <= ng) continue;
        g.set(nk, ng);
        came.set(nk, cur.k);
        open.push({ x: nx, y: ny, z: nz, k: nk, f: ng + h(nx, nz) });
      }
    }

    const tail = reached ? endK : best;
    const path = [];
    let k = tail, guard = 0;
    while (k !== undefined && k !== start && guard++ < maxNodes + 8) {
      path.push(unkey(k));
      k = came.get(k);
    }
    path.reverse();
    if (!path.length) return null;
    return { path: path, nodes: nodes, reached: reached, cost: g.get(tail) || 0 };
  };

  MC.PATH = { MAX_NODES: MAX_NODES, MAX_DIST: MAX_DIST, MAX_DROP: MAX_DROP,
              MAX_RISE: MAX_RISE, DIAG: DIAG };
  MC.pathStandable = function (world, spec, x, y, z) { return standable(world, spec, x, y, z); };
})(window.MC);
