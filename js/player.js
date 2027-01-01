/* MINE — player physics (AABB vs voxels), input state and voxel raycast. */
window.MC = window.MC || {};
(function (MC) {
  "use strict";

  const HALF = 0.3, HEIGHT = 1.8, EYE = 1.62;
  const GRAVITY = 26, JUMP = 8.6, TERMINAL = 46;
  const BOB = 0.055;              // T-18: camera bob amplitude, in blocks
  // NF-07: a slab is a half block and nobody wants to jump over one. NF-30 moved
  // the stepping into the body; this is the player's reach, not a law of physics.
  const STEP_UP = 0.6;
  // NF-31: two forgiveness windows, both in game seconds. The sim runs on a fixed
  // step (NF-24), so they are the same length on every machine and every frame
  // rate, which is the whole reason they are measured in seconds and not frames.
  const COYOTE = 0.1;           // a jump pressed just after the ground went away
  const JUMP_BUFFER = 0.15;     // a jump pressed just before the ground comes back
  const CLIMB_UP = 3.4;
  // NF-33. BUOYANCY is set so that 0.9 of a standing body under water balances
  // GRAVITY: 29 * 0.9 = 26.1, and 0.9 of 1.8 is 1.62, which is where the eye is.
  const BUOYANCY = 29, WATER_DRAG = 1.2, SWIM_UP = 4.2, SWIM_DOWN = 3;
  const SURFACE_HOP = 5.2, SWIM_HEIGHT = 1.2, CURRENT = 2.4, AIR_SECONDS = 25;         // NF-32: how fast a ladder pulls you, blocks/s
  // NF-34: the landing band. Under LAND_MIN blocks/s nothing is heard; LAND_FULL is a
  // full-power thud. Under this gravity (26) a fall of one block arrives at about 7.2,
  // so the floor sits just above that: stepping off a kerb is not an impact. Four
  // blocks arrives at ~14.4, which is where a landing is worth wincing at.
  const LAND_MIN = 8, LAND_FULL = 14;

  function Player(world, spawn) {
    this.world = world;
    // NF-30: the physics lives in MC.Body. A player is one body - 0.6 wide, 1.8
    // tall, steps over a 0.6 lip - and the position, velocity and flags below are
    // aliases onto it, because the camera, the streaming disc and every gate in
    // test/ read player.pos and write player.vel. Moving the physics must not
    // mean rewriting all of that.
    this.body = new MC.Body(world, { half: HALF, height: HEIGHT, stepHeight: STEP_UP });
    this.body.pos = [spawn.x, spawn.y, spawn.z];
    this.body.vel = [0, 0, 0];
    this.yaw = 0.6; this.pitch = -0.15;
    this.fly = false;
    this.sneak = false; this.sprint = false;
    this.current = null;          // the Flow instance, set by the game: water that moves
    this.air = 1; this.drowning = false;   // NF-33 breath
    // NF-18: being alive. The arithmetic is js/health.js; the player decides what
    // is true about its head and its landing, and this is the one health that
    // belongs to the player. Creatures keep their own hit points (js/entities.js).
    this.health = new MC.Health();
    // Creative is a property of the mode the world is run in (js/game.js
    // setMode), and it is the difference between an appetite and a decoration.
    this.creative = false;
    // NF-52: the appetite. Optional by construction - a page that loads player.js
    // without js/food.js still runs, it just never gets hungry.
    this.hunger = MC.Food ? new MC.Food() : null;
    // F-19: set by game.js when W is tapped twice inside MC.SPRINT_TAP_MS. Ctrl is
    // still accepted, but Ctrl+W closes tabs in most browsers before the page ever
    // sees the chord, so it cannot be the only way to sprint.
    this.sprintTapped = false;
    // NF-17: the other sprint route, for a hand that cannot hold two keys. The game
    // latches it on a press of the sprint action; the player only reads it.
    this.sprintLatch = false;
    // T-18: camera bob, driven by the settings panel (G.bob).
    this.bob = true; this.bobPhase = 0; this.bobAmp = 0;
    this.keys = Object.create(null);
    this.lastSpace = 0;
    this.eye = [spawn.x, spawn.y + EYE, spawn.z];
    // Footstep cadence (Tier 3 Stage 1). The plan triggered a step when the
    // block under foot *changed*; that plays one click per material border and
    // silence on a long walk, so steps are distance-based instead: one per
    // stride, on the material actually under foot. `lastBlock` is kept for the
    // material change cue (a softer click when you walk off grass onto stone).
    this.lastBlock = 0;
    this.stride = 0;
    this.steps = 0;
    // NF-31: the two forgiveness windows, and whether space was held last tick so
    // a fresh press can be told from a held key.
    this.coyote = 0; this.jumpBuffer = 0; this.spaceWas = false;
  }

  // Where the player's position, velocity and grounded/wet flags live now: on the
  // body. These aliases exist so nothing else has to change - game.js teleports
  // with player.pos = [...], the gates park the player with player.vel = [0,0,0],
  // and both keep working because the write lands on the body.
  for (const f of ["pos", "vel", "onGround", "inWater"])
    Object.defineProperty(Player.prototype, f, {
      get: function () { return this.body[f]; },
      set: function (v) { this.body[f] = v; },
      configurable: true
    });

  Player.prototype.dirVec = function () {
    const cp = Math.cos(this.pitch);
    return [-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp];
  };

  // NF-27: same vector, written into a caller-owned array. The aim raycast runs
  // this every frame and threw the array away a microsecond later.
  Player.prototype.dirVecInto = function (out) {
    const cp = Math.cos(this.pitch);
    out[0] = -Math.sin(this.yaw) * cp; out[1] = Math.sin(this.pitch); out[2] = -Math.cos(this.yaw) * cp;
    return out;
  };

  // Let go of everything. Losing pointer lock (Esc, or clicking the menu) never
  // delivers a keyup for the key you were holding, so without this the player is
  // still walking the moment the mouse comes back.
  Player.prototype.releaseKeys = function () {
    const k = this.keys;
    for (const key of ["w", "a", "s", "d", "space", "shift", "ctrl"]) k[key] = false;
  };

  // NF-31: the ledge probe. Sneaking already stops at a lip inside the body; this
  // is the same question for anything else that asks - a creature deciding not to
  // walk off a cliff, or a gate that wants to know where the floor ends.
  Player.prototype.atLedge = function (dx, dz) {
    const p = this.pos;
    return this.body.overEdge(p[0] + (dx || 0), p[1], p[2] + (dz || 0));
  };

  Player.prototype.update = function (dt) {
    const k = this.keys, w = this.world, b = this.body, p = b.pos;
    b.checkLiquid();
    // NF-33: the swim stance belongs to the water. Walking out of a pool has to
    // stand the body back up - but only where there is room, or a player swimming
    // under a low ceiling would be grown into the rock.
    if (b.height !== HEIGHT && !this.inWater) {
      b.height = HEIGHT;
      if (b.boxHits(b.pos[0], b.pos[1], b.pos[2])) b.height = SWIM_HEIGHT;
    }

    let fx = 0, fz = 0;
    if (k.w) fz += 1; if (k.s) fz -= 1;
    if (k.d) fx += 1; if (k.a) fx -= 1;
    const len = Math.hypot(fx, fz) || 1;
    fx /= len; fz /= len;
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    // Forward is (-sin, -cos); camera-right is that a quarter turn round, (cos, -sin).
    // The old strafe term used +fx*sin, which pointed right only at yaw 0 and π and
    // walked backwards at yaw π/4.
    let wx = (fz * -sin + fx * cos), wz = (fz * -cos - fx * sin);
    const wl = Math.hypot(wx, wz);
    if (wl > 0) { wx /= wl; wz /= wl; }

    this.sneak = !!k.shift && !this.fly;
    this.sprint = (k.ctrl || this.sprintTapped || this.sprintLatch) && !this.sneak;

    // NF-31: keep the two windows ticking. onGround here is last tick's answer,
    // which is what coyote time wants: the ground left a moment ago.
    if (this.onGround) this.coyote = COYOTE;
    else if (this.coyote > 0) this.coyote -= dt;
    if (this.jumpBuffer > 0) this.jumpBuffer -= dt;
    if (k.space && !this.spaceWas) this.jumpBuffer = JUMP_BUFFER;
    this.spaceWas = !!k.space;
    let speed = this.fly ? (this.sprint ? 22 : 11) : this.sneak ? 1.7 : this.sprint ? 6.4 : 4.3;
    if (this.inWater && !this.fly) speed *= 0.62;

    // NF-32: footing. The model is "steer toward the walking speed", so taking
    // grip away is the same as taking time away: on ice (slippery 0.85) it takes
    // most of a second longer to reach that speed, and the same longer to stop.
    const mat = this.onGround && this.body.ground ? MC.BLOCKS[this.body.ground] : null;
    const grip = mat && mat.slippery ? 1 - mat.slippery * 0.85 : 1;
    const accel = (this.onGround || this.fly ? 12 : 4.5) * grip;
    this.vel[0] += (wx * speed - this.vel[0]) * Math.min(1, accel * dt);
    this.vel[2] += (wz * speed - this.vel[2]) * Math.min(1, accel * dt);

    if (this.fly) {
      let up = 0;
      if (k.space) up += 1;
      if (k.shift) up -= 1;
      this.vel[1] += (up * speed - this.vel[1]) * Math.min(1, 12 * dt);
    } else if (this.inWater) {
      // NF-33: water holds you up in proportion to how much of you is under it.
      // BUOYANCY * 0.9 is GRAVITY, and 0.9 of a 1.8 body is 1.62 - the eye - so a
      // body left alone in a pool comes to rest with its eyes at the surface. Drag
      // is quadratic in the immersed part, which is what makes it settle there
      // instead of bobbing for half a minute.
      const b = this.body;
      b.fluidRead();
      this.vel[1] -= GRAVITY * dt;                  // weight does not just vanish
      b.applyFluid(dt, BUOYANCY, WATER_DRAG);
      // At the surface, space is a hop out rather than a swim up: the difference is
      // whether the water line is anywhere near the top of the body.
      const atSurface = b.fluidTop - b.pos[1] > b.height * 0.85;
      if (k.space) this.vel[1] = Math.max(this.vel[1], atSurface ? SURFACE_HOP : SWIM_UP);
      else if (k.shift) this.vel[1] = Math.min(this.vel[1], -SWIM_DOWN);
      // A current. The sheet runs away from its source - the level rises in the
      // direction of travel - and it drags whatever is floating in it along.
      if (this.current) {
        const strength = this.current.pushAt(b.world,
          Math.floor(b.pos[0]), Math.floor(b.pos[1]), Math.floor(b.pos[2]), CUR);
        if (strength > 0) {
          this.vel[0] += CUR[0] * CURRENT * strength * dt;
          this.vel[2] += CUR[1] * CURRENT * strength * dt;
        }
      }
      // Swimming: sprinting while mostly under lays the body down to 1.2, which is
      // how you get through a one-block gap. Standing back up waits for room -
      // growing into a ceiling would leave the body inside it.
      const want = this.sprint && b.immersion > 0.6 ? SWIM_HEIGHT : HEIGHT;
      if (b.height !== want) {
        const was = b.height;
        b.height = want;
        if (b.boxHits(b.pos[0], b.pos[1], b.pos[2])) b.height = was;
      }
    } else if (this.body.climb) {
      // NF-32: a ladder holds you. No gravity while the box is inside one, space
      // climbs, shift goes down, letting go is a controlled slide rather than a
      // fall. Swimming wins if you are both - water is the bigger fact.
      if (k.space) this.vel[1] = CLIMB_UP;
      else if (k.shift) this.vel[1] = -CLIMB_UP * 0.75;
      else {
        // Letting go: whatever upward motion is left bleeds off in a fifth of a
        // second, then a steady 2.2 blocks/s slide. Clamping to 0 instead would
        // glue the player to the ladder, which is not what a hand on a rung does.
        this.vel[1] = Math.max(-2.2, Math.min(0, this.vel[1] - 8 * dt));
      }
    } else {
      this.vel[1] -= GRAVITY * dt;
      if (this.vel[1] < -TERMINAL) this.vel[1] = -TERMINAL;
      // A held key jumps as soon as the feet are down (that is how it always
      // worked), a tapped one has to still be inside the buffer when they are.
      if ((k.space || this.jumpBuffer > 0) && this.coyote > 0) {
        this.vel[1] = JUMP;
        this.coyote = 0; this.jumpBuffer = 0;
        this.onGround = false;
        this._jumped = true;                  // NF-52: a jump is charged flat, not per second
      }
    }

    // The body resolves the move: down first, then the two horizontal axes, in
    // sub-steps, with the sneak-at-a-lip rule inside it.
    b.fly = this.fly;
    b.sneak = this.sneak;
    b.move(dt);
    this.footstep(dt);
    this.impactSense();

    // NF-52: moving costs. Sprinting is where it actually comes from; standing in a
    // field costs almost nothing. A jump is charged once, not as a rate, because a
    // player holding space on the ground jumps six times a second and that would be
    // a hunger rule about frame rate.
    if (this.hunger && !this.creative)
    {
      const spd = Math.abs(this.vel[0]) + Math.abs(this.vel[2]);
      const moving = !this.fly && spd > 0.5;
      this.hunger.update(dt, { moving: moving, sprint: this.sprint && moving, inWater: this.inWater }, this.health);
      if (this._jumped) { this.hunger.spend(MC.HUNGER.JUMP); this._jumped = false; }
    }

    if (p[1] < -8) { const s = w.spawn(); p[0] = s.x; p[1] = s.y; p[2] = s.z; this.vel = [0, 0, 0]; }

    this.eye[0] = p[0];
    this.eye[1] = p[1] + (this.sneak ? EYE - 0.35 : EYE);
    this.eye[2] = p[2];
    // NF-33: the breath meter reads the eye, not the feet. Head in a stream and you
    // are drowning; feet in it and you are fine. NF-18 gave the meter something to
    // do at zero: js/health.js decides how often that hurts.
    {
      const w = this.body.world;
      const ex = Math.floor(this.eye[0]), ey = Math.floor(this.eye[1]), ez = Math.floor(this.eye[2]);
      const eid = w.get(ex, ey, ez);
      const eb = eid && MC.BLOCKS[eid];
      if (eb && eb.liquid) this.air = Math.max(0, this.air - dt / AIR_SECONDS);
      else this.air = Math.min(1, this.air + dt * 2.5);
      this.drowning = this.air <= 0;
      // Head inside a solid cell: not drowning, suffocating. A wall you pressed
      // your face into is a different rule with a different rate.
      this.suffocating = !!eb && !eb.liquid && eb.solid && !this.fly;
      this.health.tick(dt, { drowning: this.drowning, suffocating: this.suffocating });
    }

    // T-18: camera bob - the eye rises and falls about once per stride. It is a
    // setting rather than a constant because a moving camera is not to everyone's
    // taste; the amplitude fades in over ~0.2 s of walking and back out on
    // stopping, so a standing player's eye is exactly where their feet say it is.
    const spd = Math.abs(this.vel[0]) + Math.abs(this.vel[2]);
    if (this.bob && this.onGround && !this.inWater && spd > 0.5) {
      this.bobPhase += spd * dt * 1.6;
      this.bobAmp = Math.min(1, this.bobAmp + dt * 5);
    } else {
      this.bobAmp = Math.max(0, this.bobAmp - dt * 5);
    }
    this.eye[1] += this.bob ? Math.sin(this.bobPhase) * BOB * this.bobAmp : 0;
  };

  // One click per stride while walking on something. Flying, swimming and
  // standing still make no footsteps; sprinting is louder, sneaking is quieter.
  // The audio module is a no-op without an AudioContext, so this is free in
  // tests — and `steps` is counted regardless so they can assert the cadence.
  Player.prototype.footstep = function (dt) {
    const p = this.pos;
    if (!this.onGround || this.fly || this.inWater) { this.stride = 0; return; }
    const under = this.world.get(Math.floor(p[0]), Math.floor(p[1] - 0.1), Math.floor(p[2]));
    if (under) this.lastBlock = under;                 // the block being stood on
    const moving = Math.hypot(this.vel[0], this.vel[2]);
    if (moving < 0.5) { this.stride = 0; return; }
    this.stride += moving * dt;
    const len = this.sneak ? 1.35 : this.sprint ? 2.6 : 2.0;
    if (this.stride < len) return;
    this.stride = 0;
    this.steps++;
    if (MC.audio) MC.audio.playFootstep(this.lastBlock, this.sneak ? 0.35 : this.sprint ? 1.25 : 1);
  };

  // NF-31: the 320 ms double tap that toggles flight. It is a tap detector and nothing
  // more - the caller decides what counts as a tap (a held key repeats, and a repeat is
  // not a tap) and which modes may fly (creative only, as on the F key).
  Player.prototype.spacePressed = function (now) {
    if (now - this.lastSpace < 320) this.fly = !this.fly;
    this.lastSpace = now;
  };

  // Amanatides & Woo voxel traversal
  const RFACE = [0, 0, 0];      // scratch for the face normal, see below
  // The neighbour reader a connection shape needs, bound through module-level
  // slots rather than a closure per cell - the aim raycast runs this every frame.
  let CW = null, CX = 0, CY = 0, CZ = 0;
  const CUR = [0, 0];              // the current's push, reused
  const atCell = (dx, dy, dz) => CW.get(CX + dx, CY + dy, CZ + dz);

  // The shape of the cell a ray has entered, intersected properly. The voxel walk
  // finds the cell; for a cube that is the whole answer, but a fence post leaves
  // gaps and a pair of stairs has two halves at different heights, so the face the
  // ray actually touched - and therefore where a placement lands - has to come from
  // the boxes. A ray that goes through the gap beside a post keeps walking: the
  // fence is there, but not where the ray went.
  function shapeHit(world, id, meta, x, y, z, ox, oy, oz, dx, dy, dz, tEnter, maxDist) {
    CW = world; CX = x; CY = y; CZ = z;
    let best = Infinity, ba = -1, bs = 0;
    MC.forEachBox(id, meta, atCell, function (bx0, by0, bz0, bx1, by1, bz1) {
      let tmin = -Infinity, tmax = Infinity, ax = -1, sgn = 0;
      for (let a = 0; a < 3; a++) {
        const o = a === 0 ? ox : a === 1 ? oy : oz;
        const d = a === 0 ? dx : a === 1 ? dy : dz;
        const lo = (a === 0 ? x + bx0 : a === 1 ? y + by0 : z + bz0);
        const hi = (a === 0 ? x + bx1 : a === 1 ? y + by1 : z + bz1);
        if (d === 0) { if (o < lo || o > hi) return; continue; }
        let e0 = (lo - o) / d, e1 = (hi - o) / d;
        if (e0 > e1) { const q = e0; e0 = e1; e1 = q; }
        if (e0 > tmin) { tmin = e0; ax = a; sgn = d > 0 ? -1 : 1; }
        if (e1 < tmax) tmax = e1;
      }
      if (tmax < tEnter || tmin > maxDist || ax < 0) return;
      const th = tmin > tEnter ? tmin : tEnter;      // grazing the cell boundary
      if (th < best) { best = th; ba = ax; bs = sgn; }
    });
    if (ba < 0) return null;
    const n = [0, 0, 0];
    n[ba] = bs;
    return { t: best, normal: n };
  }

  MC.raycast = function (world, ox, oy, oz, dx, dy, dz, maxDist) {
    let x = Math.floor(ox), y = Math.floor(oy), z = Math.floor(oz);
    const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1;
    const adx = Math.abs(dx), ady = Math.abs(dy), adz = Math.abs(dz);
    const dtx = adx > 0 ? 1 / adx : Infinity;
    const dty = ady > 0 ? 1 / ady : Infinity;
    const dtz = adz > 0 ? 1 / adz : Infinity;
    let tx = adx > 0 ? ((sx > 0 ? x + 1 - ox : ox - x) ) * dtx : Infinity;
    let ty = ady > 0 ? ((sy > 0 ? y + 1 - oy : oy - y) ) * dty : Infinity;
    let tz = adz > 0 ? ((sz > 0 ? z + 1 - oz : oz - z) ) * dtz : Infinity;
    // NF-27: the face normal is one array written in place, not a fresh one per
    // step - a ray that walks 60 cells used to allocate 60 arrays on its way out.
    // The hit copies it, so a caller can hold two hits without them aliasing.
    const face = RFACE;
    face[0] = 0; face[1] = 0; face[2] = 0;
    let t = 0;
    for (let i = 0; i < 200; i++) {
      const id = world.get(x, y, z);
      if (id && !MC.BLOCKS[id].liquid) {
        if (!MC.hasShape(id)) return { x, y, z, normal: [face[0], face[1], face[2]], dist: t };
        const s = shapeHit(world, id, world.metaAt(x, y, z), x, y, z,
                           ox, oy, oz, dx, dy, dz, t, maxDist);
        if (s) return { x, y, z, normal: s.normal, dist: s.t };
        // The ray crossed the cell without touching any of its geometry.
      }
      if (tx <= ty && tx <= tz) {
        t = tx; x += sx; tx += dtx; face[0] = -sx; face[1] = 0; face[2] = 0;
      } else if (ty <= tz) {
        t = ty; y += sy; ty += dty; face[0] = 0; face[1] = -sy; face[2] = 0;
      } else {
        t = tz; z += sz; tz += dtz; face[0] = 0; face[1] = 0; face[2] = -sz;
      }
      if (t > maxDist) break;
    }
    return null;
  };

  MC.Player = Player;
  // NF-34: what the last landing did to the player. `body.landed` is the speed a fall
  // was stopped at and describes only the move that just happened, so this reads it in
  // the same tick. The sound plays here (the player already owns its footsteps); the
  // dust is spawned in game.js, which owns the particle list. `impact` is null for a
  // landing too soft to hear - shuffling off a step is not an impact.
  Player.prototype.impactSense = function () {
    this.impact = null;
    const land = this.body.landed;
    if (this.fly || land < LAND_MIN) return;
    // NF-18: the same landing the sound and the dust are read from. Falling is
    // measured by the speed it was stopped at, because that is all a body knows
    // when it hits; js/health.js turns it back into the height it came from.
    if (!this.creative) this.health.land(land);
    const p = this.pos;
    const cx = Math.floor(p[0]), cz = Math.floor(p[2]);
    const below = Math.floor(p[1] - 0.1);
    const id = this.world.get(cx, below, cz);
    const power = Math.min(1, land / LAND_FULL);
    this.impact = { x: cx, y: Math.floor(p[1]), z: cz, below: below, id: id, power: power };
    if (MC.audio) MC.audio.playLand(id || MC.BY_NAME.Stone, power);
  };

  MC.PLAYER = { HALF, HEIGHT, EYE, STEP_UP, COYOTE, JUMP_BUFFER, CLIMB_UP,
                LAND_MIN, LAND_FULL, BUOYANCY, WATER_DRAG, SWIM_UP, SURFACE_HOP,
                SWIM_HEIGHT, AIR_SECONDS };
})(window.MC);
