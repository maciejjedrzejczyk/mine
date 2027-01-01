/* MINE — a moving AABB in the voxel grid (NF-30).
 *
 * This is the player's physics lifted out of player.js and given a name. Nothing
 * here is new behaviour: the sub-step size, the y -> x -> z order, the step-up
 * retry and the sneak-at-a-lip rule are all moved as they were. The reason to
 * extract it is that everything after this tier wants a body that is not the
 * player - falling sand (NF-35) and creatures (NF-42) are the same box against
 * the same voxels - and a box that lives inside Player cannot be reused.
 *
 * The box is anchored at its bottom centre: pos is the feet, height is how tall
 * it is, half is the half-width in x and z.
 */
window.MC = window.MC || {};
(function (MC) {
  "use strict";

  const SUBSTEP = 0.2;        // the largest move tried in one go
  const EPS = 1e-4;
  // A landing slower than this is just arriving, not arriving hard. Without it a
  // body resting on a bed would be re-bounced by its own gravity every tick.
  const BOUNCE_MIN = 2.0;

  function Body(world, opts) {
    opts = opts || {};
    this.world = world;
    this.pos = [0, 0, 0];     // bottom centre
    this.vel = [0, 0, 0];
    this.half = opts.half !== undefined ? opts.half : 0.3;
    this.height = opts.height !== undefined ? opts.height : 1.8;
    // NF-31: how tall an obstacle the body steps over instead of stopping at.
    // 0 keeps the old behaviour exactly - a lip is a wall.
    this.stepHeight = opts.stepHeight || 0;
    this.onGround = false;
    this.inWater = false;
    this.fly = false;
    this.sneak = false;
    // What the last move did to the body, for the things that react to it:
    // NF-34's landing thud reads `landed`, NF-32's materials will too.
    this.landed = 0;          // speed at which a fall was stopped, 0 if none
    this.hitCeiling = false;
    this.stopped = 0;         // bitmask: 1 = x blocked, 2 = y, 4 = z
    this.bounced = 0;         // speed a surface gave back, NF-32
    // NF-32: what is under the feet, and for how long. Kept as fields rather than
    // a cell array because move() runs this every tick.
    this.ground = 0; this.gx = 0; this.gy = 0; this.gz = 0; this.groundTime = 0;
    this.climb = false;
    // Where a body counts as being in water. The player samples the legs and the
    // chest; a creature that is 0.6 tall samples its own two points.
    this.footSample = opts.footSample !== undefined ? opts.footSample : 0.2;
    this.headSample = opts.headSample !== undefined ? opts.headSample : 1.2;
  }

  // NF-07: a shaped block collides with its boxes, not with its cell. The
  // neighbour reader a connection shape needs (a fence grows arms towards the
  // fences beside it) is bound through these three module-level slots instead of
  // a closure per cell, because this runs a few hundred times a frame.
  let CW = null, CX = 0, CY = 0, CZ = 0;
  const atCell = (dx, dy, dz) => CW.get(CX + dx, CY + dy, CZ + dz);

  Body.prototype.boxHits = function (px, py, pz) {
    const w = this.world, h = this.half, top = py + this.height - EPS;
    // A box whose edge lands exactly on a cell boundary does not occupy that cell.
    // ceil-1 rather than floor for the upper edges: with floor, a body as wide as a
    // cell (a falling block, NF-35; later an entity) has its box touching the cell to
    // the +x/+z side and can never move at all. The shaped path below already tests
    // this correctly with strict inequalities; this makes the plain-solid path agree.
    const x0 = Math.floor(px - h), x1 = Math.ceil(px + h) - 1;
    const y0 = Math.floor(py), y1 = Math.ceil(top) - 1;
    const z0 = Math.floor(pz - h), z1 = Math.ceil(pz + h) - 1;
    for (let y = y0; y <= y1; y++)
      for (let z = z0; z <= z1; z++)
        for (let x = x0; x <= x1; x++) {
          const id = w.get(x, y, z);
          if (!MC.isSolid(id)) continue;
          if (!MC.hasShape(id)) return true;
          CW = w; CX = x; CY = y; CZ = z;
          const lx0 = px - h - x, lx1 = px + h - x;
          const ly0 = py - y, ly1 = top - y;
          const lz0 = pz - h - z, lz1 = pz + h - z;
          let hit = false;
          MC.forEachBox(id, w.metaAt(x, y, z), atCell, function (bx0, by0, bz0, bx1, by1, bz1) {
            if (hit) return;
            if (lx1 > bx0 && lx0 < bx1 && ly1 > by0 && ly0 < by1 && lz1 > bz0 && lz0 < bz1) hit = true;
          });
          if (hit) return true;
        }
    return false;
  };

  // True when the footprint at (px, py, pz) has nothing solid under any of its
  // four corners. Probed 0.05 below the feet so the block being stood on counts
  // as support but a lip level with the feet does not.
  Body.prototype.overEdge = function (px, py, pz) {
    const w = this.world, y = Math.floor(py - 0.05), h = this.half;
    for (let i = 0; i < 4; i++) {
      const cx = Math.floor(px + (i & 1 ? h : -h));
      const cz = Math.floor(pz + (i & 2 ? h : -h));
      if (MC.isSolid(w.get(cx, y, cz))) return false;
    }
    return true;
  };

  // How high an obstacle this body may step over. The body has a reach
  // (stepHeight); the block decides whether it can be stepped onto at all - the
  // shape registry's step field (NF-07) says a slab is a 0.55 step and a fence is
  // not a step. The smaller of the two wins, so the registry can overrule a body
  // that could physically get up there.
  Body.prototype.stepFor = function (id, meta) {
    if (!MC.isSolid(id)) return 0;
    const s = MC.hasShape(id) ? MC.stepUp(id, meta) : this.stepHeight;
    return Math.min(this.stepHeight, s);
  };

  // The tallest step demanded by whatever is in the way at this position.
  Body.prototype.maxStepAt = function (px, py, pz) {
    const w = this.world, h = this.half, top = py + this.height - EPS;
    let best = 0;
    for (let y = Math.floor(py); y <= Math.floor(top); y++)
      for (let z = Math.floor(pz - h); z <= Math.floor(pz + h); z++)
        for (let x = Math.floor(px - h); x <= Math.floor(px + h); x++) {
          const id = w.get(x, y, z);
          if (MC.isSolid(id)) {
            const s = this.stepFor(id, w.metaAt(x, y, z));
            if (s > best) best = s;
          }
        }
    return best;
  };

  // A slab is a half-block, and nobody wants to jump over a half-block. When a
  // horizontal move is stopped, try to get over it: raise the body by at most the
  // step the obstacle asks for, take the step, then settle back down onto
  // whatever stops the fall. A full cube asks for nothing, so this never turns a
  // wall into a staircase, and the first test means it never pushes the body into
  // a ceiling. Only while on the ground: a mid-air bump is still a bump.
  Body.prototype.tryStepUp = function (axis, step) {
    if (axis === 1 || !this.onGround || this.fly || this.stepHeight <= 0) return false;
    const sx = this.pos[0], sy = this.pos[1], sz = this.pos[2];
    const nx = axis === 0 ? sx + step : sx, nz = axis === 2 ? sz + step : sz;
    const reach = this.maxStepAt(nx, sy, nz);
    if (reach <= 0) return false;
    for (let lift = 0.05; lift <= reach + 1e-6; lift += 0.05) {
      if (this.boxHits(sx, sy + lift, sz)) continue;      // no room to stand up there
      this.pos[1] = sy + lift;
      this.pos[axis] += step;
      if (!this.boxHits(this.pos[0], this.pos[1], this.pos[2])) {
        let h = lift;
        while (h > 0.02 && !this.boxHits(this.pos[0], this.pos[1] - 0.02, this.pos[2])) {
          this.pos[1] -= 0.02; h -= 0.02;
        }
        this.onGround = true;
        return true;
      }
      this.pos[axis] -= step;
      this.pos[1] = sy;
    }
    return false;
  };

  // Move along one axis in sub-steps, and stop on the first cell that does not
  // fit. Returns true when the move was blocked.
  Body.prototype.moveAxis = function (axis, d) {
    let left = Math.abs(d);
    const sign = d < 0 ? -1 : 1;
    while (left > 1e-6) {
      const step = Math.min(left, SUBSTEP) * sign;
      this.pos[axis] += step;
      if (this.boxHits(this.pos[0], this.pos[1], this.pos[2])) {
        this.pos[axis] -= step;
        if (this.tryStepUp(axis, step)) { left -= Math.abs(step); continue; }
        this.stopped |= 1 << axis;
        if (axis === 1) {
          if (sign < 0) { this.landed = -this.vel[1]; this.onGround = true; }
          else this.hitCeiling = true;
        }
        this.vel[axis] = 0;
        return true;
      }
      left -= Math.abs(step);
    }
    return false;
  };

  // Is the body in liquid? Two samples up the box, so standing in knee-deep
  // water and being fully under it are both "in", and a surface film at the feet
  // is not.
  // NF-33: how much of this body is under water, and where the surface is.
  // The line water stops at is not the top of the cell. js/mesher.js draws a
  // source at 0.86 of its cell and a thin sheet lower still (0.86 - level * 0.09),
  // and a column of water reads as full, so buoyancy has to use the same line the
  // player can see or a body floats a tenth of a block above the water it is in.
  Body.prototype.fluidRead = function () {
    const p = this.pos, h = this.half, w = this.world;
    const x0 = Math.floor(p[0] - h), x1 = Math.ceil(p[0] + h) - 1;
    const z0 = Math.floor(p[2] - h), z1 = Math.ceil(p[2] + h) - 1;
    const y0 = Math.floor(p[1]), y1 = Math.floor(p[1] + this.height);
    let top = -Infinity, any = false;
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        for (let y = y0; y <= y1; y++) {
          const id = w.get(x, y, z);
          const b = id && MC.BLOCKS[id];
          if (!b || !b.liquid) continue;
          const lv = w.metaAt(x, y, z) & 7;
          const surf = w.get(x, y + 1, z) === id ? y + 1 : y + 0.86 - lv * 0.09;
          if (surf > top) top = surf;
          any = true;
        }
      }
    }
    if (!any) { this.fluidTop = 0; this.immersion = 0; return 0; }
    this.fluidTop = top;
    this.immersion = Math.max(0, Math.min(1, (top - p[1]) / this.height));
    return this.immersion;
  };

  // Buoyancy is proportional to the immersed part and drag is quadratic in it,
  // which is what makes a body settle at a level instead of bobbing for a minute.
  // Gravity stays with the caller: in water it is buoyancy that cancels it, and
  // out of water there is nothing to cancel.
  Body.prototype.applyFluid = function (dt, buoy, drag) {
    const f = this.immersion;
    if (f <= 0) return 0;
    this.vel[1] += buoy * f * dt;
    for (let a = 0; a < 3; a++) {
      const v = this.vel[a];
      if (!v) continue;
      const d = Math.min(Math.abs(v), drag * f * v * v * dt);
      this.vel[a] = v - Math.sign(v) * d;
    }
    return f;
  };

  Body.prototype.checkLiquid = function () {
    const w = this.world, p = this.pos;
    const feet = w.get(Math.floor(p[0]), Math.floor(p[1] + this.footSample), Math.floor(p[2]));
    const head = w.get(Math.floor(p[0]), Math.floor(p[1] + this.headSample), Math.floor(p[2]));
    this.inWater = !!(MC.BLOCKS[feet] && MC.BLOCKS[feet].liquid ||
                      MC.BLOCKS[head] && MC.BLOCKS[head].liquid);
    return this.inWater;
  };

  // NF-32: what the body is standing on - the cell under its feet, what it is
  // made of, and how long the feet have been on that same cell. The four corners
  // are probed, not the centre, because a body straddling two materials stands on
  // both; the first solid one wins, which is arbitrary but at least deterministic.
  // No allocation here: the cell lives in three fields, not an array.
  Body.prototype.scanGround = function () {
    const w = this.world, p = this.pos, h = this.half;
    let id = 0, gx = 0, gz = 0, y = 0;
    // Two levels, not one. A body falling fast is stopped a sub-step above the
    // surface and settles over the next few ticks, so the feet can legitimately
    // be 0.2 in the air with the floor directly under them - probing one cell
    // below the feet reported "nothing" for the whole of a hard landing, which is
    // exactly the moment a bed needs to be noticed.
    for (let depth = 0; depth < 2 && !id; depth++) {
      y = Math.floor(p[1] - 0.05) - depth;
      for (let i = 0; i < 4 && !id; i++) {
        const cx = Math.floor(p[0] + (i & 1 ? h : -h));
        const cz = Math.floor(p[2] + (i & 2 ? h : -h));
        const v = w.get(cx, y, cz);
        if (v) { id = v; gx = cx; gz = cz; }
      }
    }
    const same = id !== 0 && id === this.ground && gx === this.gx &&
      y === this.gy && gz === this.gz;
    this.groundTime = same && this.onGround ? this.groundTime + this.lastDt : 0;
    this.ground = id; this.gx = gx; this.gy = y; this.gz = gz;
  };

  // A ladder is not solid - you walk into it - but it holds you. Any sticky cell
  // the box overlaps is a climb surface.
  Body.prototype.scanClimb = function () {
    const w = this.world, p = this.pos, h = this.half;
    this.climb = false;
    for (let y = Math.floor(p[1]); y <= Math.floor(p[1] + this.height - EPS) && !this.climb; y++)
      for (let z = Math.floor(p[2] - h); z <= Math.floor(p[2] + h) && !this.climb; z++)
        for (let x = Math.floor(p[0] - h); x <= Math.floor(p[0] + h); x++) {
          const b = MC.BLOCKS[w.get(x, y, z)];
          if (b && b.sticky) { this.climb = true; break; }
        }
    return this.climb;
  };

  // NF-32: "this surface gives way after being stood on". The body only times it;
  // what it means - farmland back to dirt, ice to water - is the world's business,
  // because the edit has to go through world.set to reach the save and the undo
  // stack. Returns the cell, or null while the timer has not run.
  Body.prototype.groundCrumble = function () {
    const b = MC.BLOCKS[this.ground];
    if (!b || !b.crumble || !this.onGround || this.groundTime < b.crumble) return null;
    CRUMBLE_CELL[0] = this.gx; CRUMBLE_CELL[1] = this.gy; CRUMBLE_CELL[2] = this.gz;
    return CRUMBLE_CELL;
  };
  const CRUMBLE_CELL = [0, 0, 0];

  // Gravity is not the body's business - a flying player and a falling block of
  // sand want different things from it - but "fall like an ordinary object" is
  // common enough to be worth one helper.
  Body.prototype.applyGravity = function (dt, g, terminal) {
    if (this.fly) return;
    g = g || 26; terminal = terminal || 46;
    this.vel[1] -= g * dt;
    if (this.vel[1] < -terminal) this.vel[1] = -terminal;
  };

  // One step of resolution. Vertical first, so a fall knows it landed before the
  // horizontal moves ask it to step up onto something; then x, then z. Doing it
  // in any other order lets a diagonal move into a wall shove the body up a
  // step it should have been stopped by.
  Body.prototype.move = function (dt) {
    const p = this.pos;
    this.lastDt = dt;
    this.onGround = false;
    this.hitCeiling = false;
    this.landed = 0;
    this.bounced = 0;
    this.stopped = 0;
    this.moveAxis(1, this.vel[1] * dt);
    // Standing on something without having just landed on it: the body is inside
    // the block's skin by less than a sub-step, so the fall never collided.
    if (this.vel[1] <= 0 && this.boxHits(p[0], p[1] - 0.06, p[2])) this.onGround = true;
    this.scanGround();
    this.scanClimb();
    // NF-32: a bed or a wool block takes the landing and gives some of it back.
    // Below BOUNCE_MIN there is nothing to give back, and a body that is simply
    // standing there must not be made to jitter.
    const mat = this.ground ? MC.BLOCKS[this.ground] : null;
    if (mat && mat.bouncy && this.landed > BOUNCE_MIN) {
      this.vel[1] = this.landed * mat.bouncy;
      this.bounced = this.vel[1];
      this.onGround = false;
    }
    // Sneaking stops at the lip. Each axis is judged on its own, so a sneak-walk
    // into a wall still slides along the wall instead of sticking to it.
    const lip = this.sneak && this.onGround;
    if (lip && this.overEdge(p[0] + this.vel[0] * dt, p[1], p[2])) this.vel[0] = 0;
    if (lip && this.overEdge(p[0], p[1], p[2] + this.vel[2] * dt)) this.vel[2] = 0;
    this.moveAxis(0, this.vel[0] * dt);
    this.moveAxis(2, this.vel[2] * dt);
  };

  MC.Body = Body;
  MC.BODY = { SUBSTEP, BOUNCE_MIN };
})(window.MC);
