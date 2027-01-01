/* MINE — entities: a body, a small state machine, and a chunk to belong to (NF-42).
 *
 * new-features.md asks for "an entity is a Body plus {type, health, ai, anim,
 * despawnTimer}", and that is what an entity is here. What this file adds is the
 * part a streaming world forces: an entity belongs to the chunk under its feet,
 * and it only ticks while that chunk is loaded. `World.get` answers 0 for a chunk
 * that is not in memory (js/world.js:170), so a creature left ticking over an
 * unloaded chunk would walk on a floor that is not there and fall into a world
 * that is not there either. Chunk ownership is what keeps that honest, and it is
 * also what makes "reload the chunk, get the animal back" a testable claim.
 *
 * NF-42 shipped the frame plus two placeholder types - a walker that walks without
 * clipping into rock, and a sitter that stays exactly where it was put - and the
 * gates still rest on those two. NF-44 put animals in the frame: five species with
 * a body, a model, a voice, a herd and a state machine that scores itself every
 * decision, and the A* in js/path.js behind the states that know where they are
 * going.
 *
 * What the state machine is not: a planner. new-features.md asks for "a small
 * utility-based state machine ... the highest score wins, with a hysteresis margin
 * so the animal does not flicker between states", and that is what this is. Every
 * state is a score function and a step function; the scores are read off the same
 * stimuli (distance to the player, whether it was just hurt, whether the player is
 * holding its food, whether a flock-mate is nearby), and the margin is one constant.
 */
window.MC = window.MC || {};
(function (MC) {
  "use strict";

  // The player's numbers (js/player.js:7). Same ground, same fall: an entity that
  // fell differently from the player would read as a different game.
  const GRAVITY = 26, TERMINAL = 46;

  // The type table. NF-43 will add the animals to this; nothing else has to change.
  //   half/height  the body box, anchored at the feet like every other Body
  //   step         what it steps over instead of stopping at (NF-30/NF-31)
  //   speed        blocks per second the AI drives it at
  //   ai           the state machine's start state
  //   persistent   survives a chunk unload by being stored in the slot record
  //   aquatic      buoyant in water instead of weighted down by it
  const TYPES = {
    walker:  { label: "walker",  half: 0.4,  height: 1.0, step: 0.6, speed: 2.2,
               hp: 6, ai: "walk",  persistent: false, aquatic: false },
    sitter:  { label: "sitter",  half: 0.35, height: 0.7, step: 0.4, speed: 0.0,
               hp: 4, ai: "idle",  persistent: true,  aquatic: false },
    floater: { label: "floater", half: 0.3,  height: 0.6, step: 0.0, speed: 1.4,
               hp: 3, ai: "swim",  persistent: false, aquatic: true },

    // NF-44. The five that the plains gate can actually see; the fox, wolf, fish
    // and birds in new-features.md's table need taming, water life and flocks of
    // boids, which are their own increments.
    //   model     the row in MC.MODELS (js/models.js) that draws it
    //   flock     how many of its own kind it wants within FLOCK_DIST
    //   flee      the distance at which the player becomes a threat
    //   voice     the key in MC.audio's voice table (js/audio.js)
    //   herd      how a chunk generates it: min..max of this type per chunk, and
    //             the biomes that count (world.biomeAt(x,z).name)
    //   food      what makes it follow the player (see ctx.food)
    sheep:   { label: "sheep",  model: "sheep",   half: 0.45, height: 1.10, step: 0.6, wool: true,
               speed: 1.9, hp: 8,  ai: "graze", persistent: false, aquatic: false,
               flock: 6, flee: 8,  voice: "sheep",   herd: { min: 2, max: 4,
               biomes: ["plains", "mountain"] }, food: "wheat" },
    cow:     { label: "cow",    model: "cow",     half: 0.60, height: 1.50, step: 0.6,
               speed: 1.5, hp: 14, ai: "wander", persistent: false, aquatic: false,
               flock: 4, flee: 10, voice: "cow",    herd: { min: 1, max: 3,
               biomes: ["plains"] }, food: "wheat" },
    pig:     { label: "pig",    model: "pig",     half: 0.45, height: 0.95, step: 0.5,
               speed: 1.8, hp: 8,  ai: "wander", persistent: false, aquatic: false,
               flock: 3, flee: 9,  voice: "pig",    herd: { min: 1, max: 3,
               biomes: ["plains", "taiga"] }, food: "carrot" },
    chicken: { label: "chicken", model: "chicken", half: 0.28, height: 0.70, step: 0.35,
               speed: 1.6, hp: 4,  ai: "wander", persistent: false, aquatic: false,
               flock: 5, flee: 7,  voice: "chicken", herd: { min: 2, max: 4,
               biomes: ["plains"] }, food: "wheat", flutter: 0.35 },
    rabbit:  { label: "rabbit", model: "rabbit",  half: 0.22, height: 0.50, step: 0.45,
               speed: 2.8, hp: 3,  ai: "wander", persistent: false, aquatic: false,
               flock: 2, flee: 12, voice: "rabbit",  herd: { min: 1, max: 2,
               biomes: ["plains", "taiga", "desert"] }, food: "carrot" },

    // NF-45: water life. An aquatic type's whole box has to be liquid, so these
    // exist only inside a lake or a sea and cannot be stranded by walking - a cell
    // that is not water refuses the move. `deep` is the least water a column needs
    // before it is worth a fish: one cell of puddle is not a habitat.
    fish:    { label: "fish", model: "fish",  half: 0.18, height: 0.34, step: 0.0,
               speed: 1.7, hp: 3, ai: "swim", persistent: false, aquatic: true,
               flock: 6, flee: 5, voice: "fish", herd: { min: 3, max: 6,
               biomes: ["plains", "taiga", "desert", "mountain"] }, deep: 2 },
    squid:   { label: "squid", model: "squid", half: 0.30, height: 0.55, step: 0.0,
               speed: 1.1, hp: 6, ai: "swim", persistent: false, aquatic: true,
               flock: 0, flee: 7, voice: "squid", herd: { min: 1, max: 2,
               biomes: ["plains", "taiga", "mountain"] }, deep: 3 },

    // NF-55: a thing on the ground. An item drop is an entity, not a second
    // framework — it gets the same Body (so it falls exactly the way the player
    // does), the same chunk ownership (so it waits in the slot record while its
    // chunk is out of range) and the same save record. What it does not get is the
    // state machine: an item has no wants.
    //   inert    tick() runs dropStep() for it instead of decide()
    //   drop     what the save record's slots 4/5 mean: the block id and the count,
    //            not health and a name
    //   half/height  the cube js/models.js draws is exactly this box, which is what
    //            test/geom.js checks
    item:    { label: "item", half: 0.16, height: 0.32, step: 0.0, speed: 0.0,
               hp: 1, ai: "drop", persistent: true, aquatic: false,
               drop: true, inert: true }
  };

  // The state machine (NF-44). A state wins by score; the animal already in a state
  // gets HYSTERESIS added to its own score, which is the whole reason a sheep at
  // exactly the flee radius does not spend its life stuttering between grazing and
  // running. TURN is how far a heading may swing per decision - an animal that can
  // reverse in one frame reads as a robot.
  const HYSTERESIS = 0.3;
  const TURN = 1.3;
  const FLOCK_DIST = 12;      // how far away a flock-mate still counts
  const PATH_BUDGET = 2;      // new-features.md: at most 2 searches per tick
  const PATH_RETRY = 1.2;     // seconds before an animal asks for the same path again
  const PANIC_SECONDS = 3;
  // NF-44b: the husbandry numbers. A fed animal is willing to breed for FEED_SECONDS,
  // then has to be fed again; a pair that bred waits BREED_SECONDS before the next
  // attempt, so a pen of sheep produces a lamb every couple of minutes rather than
  // every frame. A baby takes one in-game day (the clock, not wall time) to grow up.
  const FEED_SECONDS = 45, BREED_SECONDS = 120, GROW_DAYS = 1;
  const GRAZE_SECONDS = 30;      // one mouthful per animal per half minute
  const BREED_RANGE = 6;         // the pair has to be able to find each other
  const BREED_CHUNK_CAP = 6;     // per chunk, so a pen cannot exceed the world cap
  const BABY_SCALE = 0.6;
  // NF-48: husbandry tools. A leashed animal can be at most LEASH_LEN from whatever
  // it is tied to - the player, or a fence post - and that distance is measured to
  // the anchor, not to where the animal thinks it should be.
  const LEASH_LEN = 6;
  const SHEAR_MIN = 1, SHEAR_MAX = 3;
  const VOICE_MIN = 4, VOICE_MAX_S = 9;   // a herd bleats, it does not chorus

  // NF-55: things that come out of the world and lie on the ground until you pick
  // them up. new-features.md asks for "a broken block spawns an item entity that
  // spins and bobs on the ground, merges with identical drops within 0.5 blocks,
  // is picked up within 1.5 blocks, and despawns after 5 minutes".
  //   ITEM_CAP   its own cap, so litter cannot starve the herd and a herd cannot
  //              starve the litter. Both count against the same list, but a quarry
  //              full of cobble should not be why no sheep loaded.
  //   MAGNET/PICK  1.5 is the spec's radius, and it is where the drop starts coming
  //              toward you; PICK_DIST is where it lands in your pack. One radius
  //              that both grabs and takes would mean an item is either three
  //              metres away or in your pocket, with nothing in between.
  //   PICKUP_SECONDS  ten ticks, like the original. Without it a block broken four
  //              blocks away is in your pack in the same frame it left the world,
  //              and the drop you are supposed to be able to watch land never does.
  const ITEM_CAP = 48;
  const MERGE_DIST = 0.5;
  const MAGNET_DIST = 1.5;
  const PICK_DIST = 0.45;
  const PICKUP_SECONDS = 0.5;
  const ITEM_TTL = 300;         // five minutes of the decision clock, from the spec
  const ITEM_MAGNET = 30;       // how hard the player pulls, blocks/s^2
  const ITEM_MAGNET_MAX = 5.5;  // and how fast that pull is allowed to get
  const ITEM_DRAG = 7, ITEM_DRAG_AIR = 1.2;   // per second, once it is thrown
  const ITEM_POP = 2.2;         // the little hop a break gives its drop
  const ITEM_SPIN = 1.9;        // rad/s, for js/renderer.js
  const ITEM_BOB = 0.035;       // blocks, the bob on top of the ground

  // How many entities a quality preset keeps near the player (new-features.md:
  // Low 8, Medium 16, High 32). Past the cap a spawn is refused rather than
  // evicting something: an animal that vanishes because another one arrived is
  // worse than one that never arrived.
  const CAPS = { low: 8, medium: 16, high: 32, ultra: 32 };

  const AI_HZ = 20;        // decisions per second, from the NF-24 accumulator
  const FAR_HZ = 4;        // beyond FAR_DIST: thinking slows down, animation stops
  const FAR_DIST = 64;
  const DESPAWN_DIST = 96; // a wild entity this far from the player is let go
  const AI_STEP = 1 / AI_HZ, FAR_STEP = 1 / FAR_HZ;

  const keyOf = (cx, cz) => cx + "," + cz;
  const D_CS = () => (MC.DIMS && MC.DIMS.CS) || 16;
  const SH = () => (MC.DIMS && MC.DIMS.SH) || 4;

  // A slot record's `entities` field is data, and data can be hand-edited or
  // written by a version that no longer exists. Anything malformed is dropped
  // whole rather than half-trusted. Returns null when there is nothing to keep,
  // so the save path can leave the field out entirely.
  function cleanEntities(v) {
    if (!Array.isArray(v)) return null;
    const out = [];
    for (let i = 0; i < v.length && out.length < 256; i++) {
      const e = v[i];
      // [type, x, y, z, health, name] - an array, not an object, because a world
      // with a penned herd saves this on every edit and bytes are the currency.
      if (!Array.isArray(e) || e.length < 4) continue;
      const t = TYPES[e[0]];
      if (!t) continue;
      const x = +e[1], y = +e[2], z = +e[3];
      if (!isFinite(x) || !isFinite(y) || !isFinite(z)) continue;
      // An item record is ["item", x, y, z, block id, count, age]. The coordinates
      // are floored, not rounded, because reconcile() puts a stored thing back at
      // the centre of the cell it names: rounding 12.5 up to 13 and then restoring
      // at 13.5 would walk a drop half a block further away on every save.
      if (t.drop) {
        const bid = +e[4], cnt = Math.floor(+e[5]);
        if (!MC.BLOCKS || !MC.BLOCKS[bid]) continue;
        if (!isFinite(cnt) || cnt < 1) continue;
        const age = e.length > 6 && isFinite(+e[6]) ? Math.max(0, +e[6]) : 0;
        out.push([e[0], Math.floor(x), Math.floor(y), Math.floor(z), bid,
                  Math.min(cnt, 999), Math.round(age)]);
        continue;
      }
      const hp = e.length > 4 && isFinite(+e[4]) ? MC.clamp(+e[4], 0, t.hp) : t.hp;
      const name = e.length > 5 && typeof e[5] === "string" ? e[5].slice(0, 24) : "";
      // The seventh slot is new with NF-44b, so a save written before it existed
      // still reads: length 6 means an adult.
      const baby = e.length > 6 ? !!e[6] : false;
      // Slots 7 and 8 are new with NF-48 (what the animal is tied to, and whether
      // it has been shorn). A record without them reads as untied and unshorn.
      let leash = null;
      if (e.length > 7 && e[7] === "p") leash = "p";
      else if (e.length > 7 && Array.isArray(e[7]) && e[7].length === 3 &&
               e[7].every(v => isFinite(+v))) leash = e[7].map(v => Math.round(+v));
      const shorn = e.length > 8 ? !!e[8] : false;
      out.push([e[0], Math.round(x), Math.round(y), Math.round(z), hp, name, baby, leash, shorn]);
    }
    return out.length ? out : null;
  }

  function EntityManager(world, opts) {
    opts = opts || {};
    this.world = world;
    this.list = [];
    // "cx,cz" -> stored records waiting for their chunk to come back.
    this.stored = Object.create(null);
    // Populating a world is a policy, not part of the frame: the entity manager's
    // own tests should not find animals in it that they did not ask for. The game
    // turns this on (js/game.js adoptWorld), the node suites pass herds: true when
    // they are testing herds.
    this.herds = !!opts.herds;
    // Herd requests waiting for their chunk to have terrain in it. Not saved.
    this.pending = Object.create(null);
    this.voiceCool = 0;
    this.cap = opts.cap > 0 ? opts.cap : CAPS.high;
    // Items get their own ceiling and their own stack size. The stack has to match
    // the inventory's (js/inventory.js, 64) or a merged pile on the ground would be
    // one entity that does not fit in one slot.
    this.itemCap = opts.itemCap > 0 ? opts.itemCap : ITEM_CAP;
    this.stack = opts.stack > 0 ? opts.stack : 64;
    // What a pickup does is the game's business — the manager does not know what an
    // inventory is. Returning false means "there is no room", and the drop stays.
    this.onPickup = opts.onPickup || function () { return true; };
    this.rng = opts.rng || Math.random;
    this.now = 0;                 // game seconds, advanced by tick()
    this.aiAcc = 0;
    this.farAcc = 0;
    this.playerPos = null;
    this.food = null;
    this.pathBudget = PATH_BUDGET;
    this.searches = 0;        // lifetime A* searches, for the gate
    this.nextId = 1;
    this.dirty = true;
    this.lastReason = "";
    this.onSpawn = opts.onSpawn || function () {};
    this.onRemove = opts.onRemove || function () {};
    this.stats = { spawned: 0, despawned: 0, stored: 0, refused: 0, restored: 0,
                   ejected: 0, trapped: 0, grazed: 0, bred: 0, grew: 0, givenUp: 0,
                   sheared: 0, dropped: 0, picked: 0, merged: 0, decayed: 0, refusedDrop: 0,
                   takenBack: 0 };
  }

  EntityManager.prototype.typeOf = function (name) { return TYPES[name] || null; };
  EntityManager.prototype.count = function () { return this.list.length; };

  // The two ceilings in NF-55's terms: animals and drops share `list`, but each is
  // counted against its own cap.
  EntityManager.prototype.dropCount = function () {
    let n = 0; for (let i = 0; i < this.list.length; i++) if (this.list[i].t.drop) n++;
    return n;
  };
  EntityManager.prototype.creatureCount = function () {
    let n = 0; for (let i = 0; i < this.list.length; i++) if (!this.list[i].t.drop) n++;
    return n;
  };

  // The save seam. The World does not know what an entity is, so the manager keeps
  // `world.meta.entities` current whenever the population changed, and the slot
  // record (js/world.js slotRecord) just cleans what it finds there.
  EntityManager.prototype.flush = function () {
    if (!this.dirty) return false;
    this.dirty = false;
    const rec = this.record();
    this.world.syncMeta();
    if (rec) this.world.meta.entities = rec;
    else delete this.world.meta.entities;
    return true;
  };

  // The cell the feet stand in, and the chunk the entity belongs to.
  EntityManager.prototype.chunkOf = function (e) {
    const sh = SH();
    return [Math.floor(e.body.pos[0]) >> sh, Math.floor(e.body.pos[2]) >> sh];
  };

  // Can a body of this type stand with its feet at (x, y, z)? Two rules, both
  // cheap: the cell under the feet has to be solid (or water, for an aquatic
  // type), and the cells the box occupies have to be free. This is what the
  // "no entity ends up inside a solid voxel" gate rests on, so it is one function
  // used by both the spawn path and the gate.
  EntityManager.prototype.canStandAt = function (type, x, y, z) {
    const t = TYPES[type], w = this.world, h = t.half, EPS = 1e-3;
    // NaN has to be refused by name. A NaN coordinate survives World.get (NaN & 15
    // is 0, so it silently reads cell 0 of chunk 0,0), and every box loop below is
    // `for (let i = NaN; i <= NaN; i++)`, which runs zero times - so a NaN position
    // passes every check and the entity lands nowhere. Same class of bug as the
    // fractional minimap index (NF-15).
    if (!isFinite(x) || !isFinite(y) || !isFinite(z)) return false;
    if (y < 0 || y + t.height >= (MC.DIMS && MC.DIMS.H ? MC.DIMS.H : 64)) return false;
    const below = w.get(Math.floor(x), y - 1, Math.floor(z));
    // An item has no floor rule. A drop is allowed to hang in the air — it is
    // falling, and js/body.js will land it a frame later — so refusing a break
    // because the block below the hole happened to be air would delete an item.
    if (t.drop) { /* the box test below is the whole rule */ }
    else if (t.aquatic) { if (!MC.isLiquid(below) && !MC.isSolid(below)) return false; }
    else if (!MC.isSolid(below)) return false;
    const x0 = Math.floor(x - h), x1 = Math.ceil(x + h + EPS) - 1;
    const z0 = Math.floor(z - h), z1 = Math.ceil(z + h + EPS) - 1;
    const y1 = Math.ceil(y + t.height - EPS) - 1;
    // A body that straddles a chunk line needs both sides to exist. World.get reads
    // air for a chunk that is not loaded, so a cow at x = 15.5 with only chunk
    // (0,0) generated passes every test below - and then the neighbour generates a
    // hillside, or a tree trunk, straight through it. That is how a generated animal
    // ends up inside rock, and walking cannot fix it: boxHits refuses every direction.
    const CS = (MC.DIMS && MC.DIMS.CS) || 16;
    for (let cz = Math.floor(z0 / CS); cz <= Math.floor(z1 / CS); cz++)
      for (let cx = Math.floor(x0 / CS); cx <= Math.floor(x1 / CS); cx++)
        if (!w.chunkAt(cx, cz)) { this.lastReason = "unloaded ground"; return false; }
    for (let yy = y; yy <= y1; yy++)
      for (let zz = z0; zz <= z1; zz++)
        for (let xx = x0; xx <= x1; xx++) {
          const id = w.get(xx, yy, zz);
          if (MC.isSolid(id)) return false;
          // Air used to be allowed here, which let an aquatic animal settle into
          // the air pocket above a lake and sit there. Water life means water.
          if (t.aquatic && !MC.isLiquid(id)) return false;
        }
    return true;
  };

  // Put a body of `type` on the surface of column (x, z). Returns the feet height,
  // or -1 if the column has nowhere to stand.
  EntityManager.prototype.surfaceY = function (type, x, z) {
    const t = TYPES[type], w = this.world, H = (MC.DIMS && MC.DIMS.H) || 64;
    if (t.aquatic) return this.waterY(type, x, z);
    const top = w.topAt(Math.floor(x), Math.floor(z));
    if (top < 0) return -1;
    for (let y = top + 1; y < Math.min(top + 4, H - 2); y++)
      if (this.canStandAt(type, x, y, z)) return y;
    return -1;
  };

  // The water equivalent of surfaceY: a feet cell under the surface with `deep`
  // cells of water below it, so a fish starts where it can actually swim. A column
  // that is one cell of puddle, or water with an air pocket over it, returns -1.
  EntityManager.prototype.waterY = function (type, x, z) {
    const t = TYPES[type], w = this.world;
    // topAt is the topmost SOLID voxel, which for a lake is its floor - so the scan
    // has to start above it. Twelve cells is more than any lake in this generator
    // gets, and it keeps the scan off the top of the world.
    const top = w.topAt(Math.floor(x), Math.floor(z));
    if (top < 0) return -1;
    const need = t.deep || 2;
    for (let y = Math.min(((MC.DIMS && MC.DIMS.H) || 64) - 2, top + 12); y >= need; y--) {
      if (!MC.isLiquid(w.get(Math.floor(x), y, Math.floor(z)))) continue;
      let d = 0;
      while (d < need && MC.isLiquid(w.get(Math.floor(x), y - d, Math.floor(z)))) d++;
      if (d < need) continue;
      for (let yy = y; yy >= y - need; yy--)
        if (this.canStandAt(type, x, yy, z)) return yy;
    }
    return -1;
  };

  // NF-42 asserted that a spawn never starts inside rock. This keeps that true over
  // time. A block placed into an animal (NF-04), a sand column that fell around one
  // (NF-35), or a slope that settled (NF-35) can all leave a body overlapping a
  // solid cell - and a body inside a wall cannot walk out, because boxHits refuses
  // every direction it tries.
  // The box that matters is the body's, not the species': a lamb is 0.6 of an adult,
  // and testing a lamb with adult dimensions reports it inside the pen wall when its
  // own box is clear of it (and eject would lift it for no reason).
  EntityManager.prototype.insideSolid = function (type, x, y, z, half, height) {
    const t = TYPES[type], w = this.world, h = half || t.half;
    const hh = height || t.height;
    for (let yy = Math.floor(y); yy <= Math.ceil(y + hh - 0.001) - 1; yy++)
      for (let xx = Math.floor(x - h); xx <= Math.ceil(x + h - 0.001) - 1; xx++)
        for (let zz = Math.floor(z - h); zz <= Math.ceil(z + h - 0.001) - 1; zz++)
          if (MC.isSolid(w.get(xx, yy, zz))) return [xx, yy, zz];
    return null;
  };

  // Lift it to the first clear cell above. If there is none - the player put a slab
  // over its head and stone under its feet - it stays where it is and is counted:
  // teleporting a sealed animal through a floor would be worse than leaving it.
  EntityManager.prototype.eject = function (e) {
    const b = e.body;
    if (!this.insideSolid(e.type, b.pos[0], b.pos[1], b.pos[2], b.half, b.height)) return false;
    const top = Math.min(Math.ceil(b.pos[1]) + 4, ((MC.DIMS && MC.DIMS.H) || 64) - 1);
    for (let y = Math.ceil(b.pos[1]); y < top; y++) {
      if (this.canStandAt(e.type, b.pos[0], y, b.pos[2])) {
        b.pos[1] = y; b.vel[1] = 0; b.onGround = true;
        this.stats.ejected++;
        return true;
      }
    }
    this.stats.trapped++;
    return false;
  };

  EntityManager.prototype.spawn = function (type, x, y, z, opts) {
    opts = opts || {};
    const t = TYPES[type];
    if (!t) { this.lastReason = "unknown type"; this.stats.refused++; return null; }
    // Two ceilings over one list: animals under `cap`, drops under `itemCap`.
    // Counting them together would let a mined field crowd out the sheep.
    const cap = t.drop ? this.itemCap : this.cap;
    if ((t.drop ? this.dropCount() : this.creatureCount()) >= cap) {
      this.lastReason = "cap " + cap; this.stats.refused++;
      if (t.drop) this.stats.refusedDrop++;
      return null;
    }
    if (!isFinite(x) || !isFinite(y) || !isFinite(z)) {
      this.lastReason = "not a position"; this.stats.refused++; return null;
    }
    if (opts.settle !== false && !t.drop) {
      const sy = this.surfaceY(type, x, z);
      if (sy < 0) { this.lastReason = "no floor"; this.stats.refused++; return null; }
      y = sy;
    }
    if (!this.canStandAt(type, x, y, z)) {
      this.lastReason = "solid"; this.stats.refused++; return null;
    }
    // A baby is the same species with a smaller body, not a different type: the
    // model, the voice and the AI all stay, and growUp() puts the real numbers back
    // when the clock says a day has passed.
    const sc = opts.baby ? BABY_SCALE : 1;
    const body = new MC.Body(this.world, {
      half: t.half * sc, height: t.height * sc, stepHeight: t.step,
      footSample: Math.min(0.2, t.height * sc * 0.3), headSample: t.height * sc * 0.7
    });
    body.pos = [x, y, z];
    const e = {
      id: this.nextId++,
      type: type, t: t, label: t.label,
      body: body,
      health: opts.health > 0 ? Math.min(opts.health, t.hp) : t.hp,
      ai: opts.ai || t.ai,
      state: opts.leash ? "leash" : stateFor(opts.ai || t.ai, t),
      // NF-44 behaviour state. `path` is the A* result it is following, pathI the
      // cell it is heading for, pathT when it last searched (the retry timer).
      path: null, pathI: 0, pathT: 0,
      panicT: 0, grazeT: 0,
      // NF-44b husbandry. fedT counts down from FEED_SECONDS after a feed and is what
      // lets a pair breed; breedT is the cooldown after they do; bornDay is the world
      // clock at spawn, which is what "grows over one in-game day" is measured in.
      // The cooldown starts random so a flock does not take its first mouthful in
      // the same tick it loaded, which would strip a field the moment a chunk did.
      fedT: 0, breedT: 0, grazeCool: this.rng() * GRAZE_SECONDS, baby: !!opts.baby,
      shorn: !!opts.shorn,
      // NF-48. shorn is a fact about the animal (a shorn sheep is drawn bare and
      // regrows when it next eats); leash is what it is tied to - the player, or a
      // fence cell - and having one makes the animal the player's, so it persists.
      leash: opts.leash === "p" ? "player" : (opts.leash || null),
      bornDay: this.world.clock ? this.world.clock.day : 0,
      voiceT: this.rng() * VOICE_MAX_S,
      // NF-43 draws from this, and only from this: there is no animation state to
      // save, so a loaded animal cannot come back mid-stride out of sync with
      // anything. speed/headYaw/headPitch are recomputed every tick.
      // `offset` is what keeps a herd out of lockstep. It is a constant, so the
      // phase stays "seconds since spawn" and a gate can still assert that an
      // animal beyond the draw distance has not animated at all.
      anim: { phase: 0, offset: this.rng() * 6.283, stride: 0, moving: false, speed: 0,
              headYaw: 0, headPitch: 0, hurt: 0, fallen: 0 },
      despawnTimer: opts.despawnTimer !== undefined ? opts.despawnTimer : 0,
      // NF-55: what an item is. `item` is the payload (a block id and a count) and
      // `age` is seconds since it came out of the world, which is what the pickup
      // delay and the five-minute clock are both measured in. It rides the save
      // record, so a drop does not get a fresh life every time its chunk reloads.
      item: t.drop ? { id: opts.id > 0 ? opts.id : 0, n: opts.n > 0 ? opts.n : 1 } : null,
      age: opts.age > 0 ? opts.age : 0,
      pickFailT: -1,            // when the pack last refused this drop, this.now
      persistent: opts.persistent !== undefined ? !!opts.persistent : t.persistent,
      name: opts.name || "",
      heading: opts.heading !== undefined ? opts.heading : this.rng() * Math.PI * 2,
      think: 0,
      home: [x, y, z],
      chunk: this.chunkOf({ body: body })
    };
    this.list.push(e);
    this.stats.spawned++;
    this.dirty = true;
    this.onSpawn(e);
    return e;
  };

  // ---- NF-55: things that lie on the ground --------------------------------
  //
  // A drop is an entity of the `item` type, which buys the whole frame for free:
  // the same Body and the same gravity as the player, chunk ownership (so a drop
  // whose chunk goes out of range is stored in the slot record and comes back with
  // it), the save record, and the cap discipline. What it buys itself is no state
  // machine — an item does not decide anything. `dropStep` is its whole behaviour:
  // age, merge, come toward the player, get picked up, expire.
  //
  // The rule that decides what happens when the world is full of items: the drop is
  // refused, and js/game.js puts it in the pack instead. An item that quietly
  // vanished because forty-eight other items were already lying there would be the
  // worst possible failure mode for a feature whose entire job is "you get what you
  // broke back".

  // The nearest identical drop close enough to merge with. `stack` is the inventory's
  // stack size, so a merged pile is always one slot's worth.
  EntityManager.prototype.findDrop = function (id, x, y, z) {
    let best = null, bd = MERGE_DIST * MERGE_DIST;
    for (let i = 0; i < this.list.length; i++) {
      const o = this.list[i];
      if (!o.item || o.item.id !== id || o.item.n >= this.stack) continue;
      const p = o.body.pos, dx = p[0] - x, dy = p[1] - y, dz = p[2] - z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 <= bd) { bd = d2; best = o; }
    }
    return best;
  };

  // NF-55: take one of this block back off the ground, the one closest to (x, y, z)
  // and within `r`. js/game.js needs it for undo: the block went back into the world,
  // so the thing that came out of it has to leave the game rather than lie down beside
  // it. An item on the ground is one walk away from the pack, so leaving it there is
  // the same as minting the resource. A pile of five gives up one and stays four.
  EntityManager.prototype.takeNear = function (id, x, y, z, r) {
    const rr = r > 0 ? r : MERGE_DIST;
    let best = null, bd = rr * rr;
    for (let i = 0; i < this.list.length; i++) {
      const o = this.list[i];
      if (!o.item || o.item.id !== id) continue;
      const p = o.body.pos, dx = p[0] - x, dy = p[1] - y, dz = p[2] - z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 <= bd) { bd = d2; best = o; }
    }
    if (!best) return 0;
    if (--best.item.n <= 0) this.remove(best, "taken back");
    this.stats.takenBack++;
    this.dirty = true;
    return 1;
  };

  // Put `n` of block `id` on the ground at (x, y, z). Returns the entity, or null
  // when it could not be placed (not a block, no room under the item cap, no ground
  // loaded under it) — the caller decides what to do with an item the world will not
  // hold, and js/game.js gives it to the player.
  EntityManager.prototype.drop = function (id, n, x, y, z, opts) {
    opts = opts || {};
    n = Math.floor(n);
    if (!isFinite(n) || n < 1) n = 1;
    if (!MC.BLOCKS || !MC.BLOCKS[id]) { this.lastReason = "not a block"; this.stats.refused++; return null; }
    const near = this.findDrop(id, x, y, z);
    if (near && near.item.n + n <= this.stack) {
      near.item.n += n;
      this.stats.merged++;
      this.dirty = true;
      return near;
    }
    const e = this.spawn("item", x, y, z, { settle: false, id: id, n: n, age: opts.age });
    if (!e) return null;
    // A restored drop lies exactly where the record said it lay. A fresh one gets a
    // hop and a nudge, because a block that came out of a wall and landed perfectly
    // still reads as a decal, and the pop is what makes it a thing.
    if (opts.pop !== false) {
      const a = this.rng() * Math.PI * 2, s = 0.5 + this.rng() * 0.5;
      e.body.vel[0] = Math.cos(a) * s;
      e.body.vel[1] = ITEM_POP + this.rng() * 0.6;
      e.body.vel[2] = Math.sin(a) * s;
    }
    this.stats.dropped++;
    this.dirty = true;
    return e;
  };

  // The physics an item adds on top of the shared Body step: air and ground drag, so
  // a tossed drop comes to rest instead of skating, and buoyancy, so a drop in water
  // floats at the surface instead of lying on the bottom of a lake.
  EntityManager.prototype.dropPhysics = function (e, dt) {
    const b = e.body;
    const k = Math.max(0, 1 - (b.onGround ? ITEM_DRAG : ITEM_DRAG_AIR) * dt);
    b.vel[0] *= k; b.vel[2] *= k;
    if (b.inWater) {
      // Buoyancy has to beat gravity or "floats" is a lie: 40 against the 26 that
      // js/body.js pulls with, capped so it rises at a walk rather than a rocket.
      // It settles at the surface on its own, because the cell that decides
      // inWater is the one under its feet: once the feet clear the water the push
      // stops, and the drop bobs there.
      b.vel[1] = Math.min(b.vel[1] + 40 * dt, 2.2);
      const wk = Math.max(0, 1 - 3.5 * dt);
      b.vel[0] *= wk; b.vel[2] *= wk;
    } else if (b.onGround && b.vel[1] < 0) b.vel[1] = 0;
  };

  // One item's whole behaviour, at the same 20 Hz beat the animals decide on.
  EntityManager.prototype.dropStep = function (e) {
    const b = e.body, p = this.playerPos;
    e.age += AI_STEP;
    // A block placed into a drop (NF-04) would otherwise seal it in rock forever:
    // a body inside a wall cannot move, and js/body.js refuses every direction.
    if (this.eject(e)) return;
    if (e.age >= ITEM_TTL) { this.remove(e, "expired"); this.stats.decayed++; this.dirty = true; return; }
    if (p) {
      // The clock on the pickup is not a delay for its own sake. It is what lets a
      // drop land, and so what makes "break a block and watch it" possible at all.
      const ready = e.age >= PICKUP_SECONDS && this.now - e.pickFailT > 1.0;
      const dx = p[0] - b.pos[0], dy = p[1] + 0.9 - (b.pos[1] + b.height * 0.5), dz = p[2] - b.pos[2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (ready && d <= PICK_DIST) {
        if (this.onPickup(e) !== false) {
          this.stats.picked++;
          this.remove(e, "picked up");
          this.dirty = true;
          return;
        }
        // No room in the pack. Let it fall back rather than hover at the player's
        // belt for as long as the pack stays full.
        e.pickFailT = this.now;
      } else if (ready && d < MAGNET_DIST && d > 1e-4) {
        const a = ITEM_MAGNET * AI_STEP;
        b.vel[0] += (dx / d) * a; b.vel[1] += (dy / d) * a; b.vel[2] += (dz / d) * a;
        const sp = Math.sqrt(b.vel[0] * b.vel[0] + b.vel[2] * b.vel[2]);
        if (sp > ITEM_MAGNET_MAX) { b.vel[0] *= ITEM_MAGNET_MAX / sp; b.vel[2] *= ITEM_MAGNET_MAX / sp; }
        if (b.vel[1] > ITEM_MAGNET_MAX) b.vel[1] = ITEM_MAGNET_MAX;
      }
    }
    // Identical drops that end up touching become one stack. This is what keeps a
    // mined field at a handful of entities instead of a hundred.
    for (let i = 0; i < this.list.length; i++) {
      const o = this.list[i];
      if (o === e || !o.item || o.item.id !== e.item.id) continue;
      const q = o.body.pos, dx = q[0] - b.pos[0], dy = q[1] - b.pos[1], dz = q[2] - b.pos[2];
      if (dx * dx + dy * dy + dz * dz > MERGE_DIST * MERGE_DIST) continue;
      if (o.item.n + e.item.n > this.stack) continue;
      o.item.n += e.item.n;
      this.stats.merged++;
      this.remove(e, "merged");
      this.dirty = true;
      return;
    }
  };

  // NF-49 owns the rules of damage (fall damage, drowning, what a sword does).
  // What NF-44 owns is what damage does to behaviour: an animal that gets hit runs,
  // and it keeps running for PANIC_SECONDS even after the player is gone, which is
  // the difference between a mob and a piñata.
  EntityManager.prototype.hurt = function (e, amount, fromPos) {
    if (!e || e.dead) return false;
    e.health = Math.max(0, e.health - (amount > 0 ? amount : 1));
    e.anim.hurt = 1;
    e.panicT = PANIC_SECONDS;
    e.path = null;
    if (fromPos)
      e.heading = Math.atan2(-(e.body.pos[2] - fromPos[2]), e.body.pos[0] - fromPos[0]);
    if (e.health <= 0) e.dead = true;
    this.dirty = true;
    return true;
  };

  // Feeding. NF-52 owns the inventory, so the caller says what the player is
  // holding; this only decides whether this animal wants it. Feeding is what starts
  // breeding, which is the difference between a pen and a pasture.
  // NF-48: shearing. Only a type with wool can be shorn, a shorn sheep cannot be
  // shorn again until it has eaten its coat back, and the yield is 1-3 as
  // new-features.md asks for. What happens to the wool - the player's palette, an
  // inventory, a crafting grid - is the game's business, not the animal's.
  EntityManager.prototype.shear = function (e) {
    if (!e || e.dead || !e.t.wool || e.baby) { this.lastReason = e && e.baby ? "a young one has no wool" : "nothing to shear"; return 0; }
    if (e.shorn) { this.lastReason = "already shorn"; return 0; }
    e.shorn = true;
    this.stats.sheared++;
    this.dirty = true;
    const n = SHEAR_MIN + ((this.rng() * (SHEAR_MAX - SHEAR_MIN + 1)) | 0);
    e.woolT = 0;
    return n;
  };

  // Tie an animal to the player, or to a fence cell. A leashed animal is persistent:
  // it is the player's, so it waits for its chunk and comes back with its rope.
  EntityManager.prototype.lead = function (e, anchor) {
    if (!e || e.dead) { this.lastReason = "nothing to lead"; return false; }
    e.leash = anchor === null ? null : (anchor === "player" ? "player" :
      [Math.floor(anchor[0]), Math.floor(anchor[1]), Math.floor(anchor[2])]);
    if (e.leash) e.persistent = true;
    e.state = e.leash ? "leash" : stateFor(e.ai, e.t);
    this.dirty = true;
    return true;
  };

  EntityManager.prototype.unlead = function (e) {
    return this.lead(e, null);
  };

  // A name is what makes an animal persistent in the save, which is the whole point
  // of a name tag: it is the player's from then on.
  EntityManager.prototype.name = function (e, label) {
    if (!e) return false;
    e.name = typeof MC.cleanWaypointName === "function" ? MC.cleanWaypointName(label) : String(label || "");
    e.persistent = true;
    this.dirty = true;
    return e.name;
  };

  EntityManager.prototype.feed = function (e, food) {
    if (!e || e.dead || !food || !e.t.food || food !== e.t.food) return false;
    if (e.baby) return false;              // a lamb does not eat you out of wheat
    if (e.breedT > 0) return false;        // already bred this cycle
    e.fedT = FEED_SECONDS;
    e.anim.hurt = 0;                       // it is not hurt, and the flash is shared
    this.dirty = true;
    return true;
  };

  // How many of one species stand on a chunk. Breeding is capped per chunk so a pen
  // cannot grow past the world cap on its own tile.
  EntityManager.prototype.perChunk = function (cx, cz, type) {
    let n = 0;
    for (const e of this.list)
      if (e.chunk && e.chunk[0] === cx && e.chunk[1] === cz && (!type || e.type === type)) n++;
    return n;
  };

  // Pairs that are both fed, both adult, both off cooldown and within BREED_RANGE
  // produce one baby between them. Runs on the far cadence (4 Hz), which is plenty
  // for an event that happens once every two minutes.
  EntityManager.prototype.breedPass = function () {
    let born = 0;
    const R2 = BREED_RANGE * BREED_RANGE;
    for (let i = 0; i < this.list.length; i++)
    {
      const a = this.list[i];
      if (a.baby || a.dead || !a.fedT || a.breedT > 0) continue;
      for (let j = i + 1; j < this.list.length; j++)
      {
        const b = this.list[j];
        if (b.baby || b.dead || b.type !== a.type || !b.fedT || b.breedT > 0) continue;
        const dx = a.body.pos[0] - b.body.pos[0], dz = a.body.pos[2] - b.body.pos[2];
        if (dx * dx + dz * dz > R2) continue;
        if (this.list.length >= this.cap) { this.lastReason = "cap " + this.cap; break; }
        if (this.perChunk(a.chunk[0], a.chunk[1], a.type) >= BREED_CHUNK_CAP)
        { this.lastReason = "chunk cap"; break; }
        const p = [(a.body.pos[0] + b.body.pos[0]) * 0.5, 0,
                   (a.body.pos[2] + b.body.pos[2]) * 0.5];
        const baby = this.spawn(a.type, p[0], p[1], p[2], {
          baby: true, persistent: a.persistent && b.persistent
        });
        if (!baby) break;
        a.fedT = 0; b.fedT = 0;
        a.breedT = BREED_SECONDS; b.breedT = BREED_SECONDS;
        this.stats.bred++;
        born++;
        break;                      // one partner per parent per pass
      }
    }
    return born;
  };

  // A baby grows up when the world clock says a day has passed since it was born.
  // The body gets bigger as it does, and a lamb that grew up with its back against
  // the pen wall would otherwise end up standing inside it - the adult box overlaps
  // cells the lamb box did not, boxHits then refuses every direction, and eject
  // cannot help because there is no standable cell within reach. So growing up is
  // conditional on having room, and a lamb with no room stays a lamb and tries again
  // the next day.
  EntityManager.prototype.growUp = function (e) {
    if (!e.baby) return false;
    const t = e.t, b = e.body;
    const oldHalf = b.half, oldHeight = b.height;
    const oldFoot = b.footSample, oldHead = b.headSample;
    const set = function (sc) {
      b.half = t.half * sc; b.height = t.height * sc;
      b.footSample = Math.min(0.2, t.height * sc * 0.3);
      b.headSample = t.height * sc * 0.7;
    };
    const p = b.pos;
    set(1);
    let spot = null;
    if (this.canStandAt(e.type, p[0], p[1], p[2])) spot = [p[0], p[1], p[2]];
    else
    {
      outer:
      for (let dz = -1; dz <= 1 && !spot; dz++)
        for (let dx = -1; dx <= 1; dx++)
          for (let dy = 0; dy <= 3; dy++)
          {
            const nx = p[0] + dx * 0.5, ny = p[1] + dy, nz = p[2] + dz * 0.5;
            if (this.canStandAt(e.type, nx, ny, nz)) { spot = [nx, ny, nz]; break outer; }
          }
    }
    if (!spot) { set(0); e.baby = true; b.half = oldHalf; b.height = oldHeight;
                 b.footSample = oldFoot; b.headSample = oldHead; return false; }
    e.baby = false;
    b.pos = [spot[0], spot[1], spot[2]];
    b.vel[1] = 0;
    this.dirty = true;
    return true;
  };

  EntityManager.prototype.remove = function (e, why) {
    const i = this.list.indexOf(e);
    if (i < 0) return false;
    this.list.splice(i, 1);
    this.stats.despawned++;
    this.dirty = true;
    this.onRemove(e, why || "");
    return true;
  };

  EntityManager.prototype.clear = function () {
    this.list.length = 0;
    this.stored = Object.create(null);
    this.pending = Object.create(null);
    this.dirty = true;
  };

  // The chunk seam. A chunk going out of range takes its wild entities with it and
  // writes the persistent ones to `stored`, which is what the slot record holds.
  EntityManager.prototype.onChunkUnload = function (cx, cz) {
    const k = keyOf(cx, cz);
    for (let i = this.list.length - 1; i >= 0; i--) {
      const e = this.list[i];
      const c = this.chunkOf(e);
      if (c[0] !== cx || c[1] !== cz) continue;
      if (e.persistent) {
        (this.stored[k] || (this.stored[k] = [])).push(this.recordOf(e));
        this.stats.stored++;
      }
      this.remove(e, "chunk");
    }
    this.dirty = true;
  };

  // A chunk coming back is the fast path. The real guarantee is reconcile(): a
  // chunk is allocated before its voxels are filled (alloc fires onChunkLoaded,
  // the generator fills it afterwards), so an animal restored at the wrong moment
  // has nowhere to stand - and an animal that failed to land must not be thrown
  // away with the record that held it.
  EntityManager.prototype.onChunkLoad = function (cx, cz) {
    this.queueHerds(cx, cz);
    return this.reconcile();
  };

  // ---- where animals come from (NF-44) --------------------------------------
  //
  // new-features.md: "at chunk generation, animals spawn in herds by biome. While
  // the game runs, they respawn slowly on grass under sky light, with weights from
  // the NF-41 table. Animals that are not persistent despawn when out of range."
  //
  // A herd request is parked in `pending`, not spawned on the spot, for the same
  // reason a restored one is: alloc fires onChunkLoaded before the generator has
  // filled the chunk, so at that instant there is no floor to stand on. reconcile()
  // - which runs at the far cadence - is what actually lands them. `pending` is
  // deliberately NOT part of the save record: a herd is a fact about the world as
  // it is generated, not a fact the player placed, and only persistent animals
  // belong in the slot.
  EntityManager.prototype.queueHerds = function (cx, cz) {
    if (!this.herds) return 0;
    const k = keyOf(cx, cz);
    if (this.pending[k] || this.stored[k]) return 0;
    const w = this.world;
    const bio = w.biomeAt(cx * D_CS() + 8, cz * D_CS() + 8);
    const name = bio && bio.name ? bio.name : "";
    const kinds = [];
    for (const type in TYPES) {
      const t = TYPES[type];
      if (!t.herd) continue;
      if (t.herd.biomes.indexOf(name) < 0) continue;
      kinds.push(type);
    }
    if (!kinds.length) return 0;
    // Deterministic per chunk: the same seed and the same chunk always ask for the
    // same herd, whichever order the chunks arrive in. Same discipline as stampTrees.
    let r = ((this.world.seed >>> 0) ^ ((cx * 73856093) ^ (cz * 19349663))) >>> 0;
    const rnd = () => { r = (r * 1103515245 + 12345) & 0x7fffffff; return r / 0x7fffffff; };
    const type = kinds[(rnd() * kinds.length) | 0];
    const t = TYPES[type];
    const n = t.herd.min + ((rnd() * (t.herd.max - t.herd.min + 1)) | 0);
    const arr = [];
    for (let i = 0; i < n; i++) {
      arr.push([type, cx * D_CS() + ((rnd() * D_CS()) | 0), 0, cz * D_CS() + ((rnd() * D_CS()) | 0),
                TYPES[type].hp, ""]);
    }
    this.pending[k] = arr;
    return n;
  };

  // The world may already be full of chunks before anything is listening: a
  // synchronously constructed World generates its starting region in the
  // constructor, before adoptWorld has wired the chunk hooks. Without this pass the
  // ground the player starts on is the one place in the world with no animals.
  EntityManager.prototype.prime = function () {
    let n = 0;
    for (let i = 0; i < this.world.active.length; i++) {
      const c = this.world.active[i];
      n += this.queueHerds(c.x, c.z);
    }
    return this.reconcile() + n;
  };

  // One respawn attempt, called at the far cadence. Deliberately one: a world that
  // repopulates faster than the player can walk is a world with a population
  // problem, and the cap is the real limit.
  EntityManager.prototype.respawn = function (playerPos) {
    if (!this.herds || !playerPos || this.list.length >= this.cap) return 0;
    const w = this.world, sh = SH();
    const a = this.rng() * Math.PI * 2, d = 20 + this.rng() * 24;
    const x = Math.floor(playerPos[0] + Math.cos(a) * d), z = Math.floor(playerPos[2] + Math.sin(a) * d);
    if (!w.chunkAt(x >> sh, z >> sh)) return 0;
    const bio = w.biomeAt(x, z), name = bio && bio.name ? bio.name : "";
    const day = w.clock ? w.clock.day : 0, time = w.clock ? w.clock.time : 0.3;
    let best = null, bestW = 0;
    for (const type in TYPES) {
      const t = TYPES[type];
      if (!t.herd || t.herd.biomes.indexOf(name) < 0) continue;
      const kind = type === "chicken" ? "bird" : type === "rabbit" ? "burrow" : "herd";
      const wt = (typeof MC.spawnWeight === "function" ? MC.spawnWeight(kind, day, time) : 1) * this.rng();
      if (wt > bestW) { bestW = wt; best = type; }
    }
    if (!best) return 0;
    const y = this.surfaceY(best, x, z);
    if (y < 0) return 0;
    if (TYPES[best].aquatic) return this.spawn(best, x + 0.5, y, z + 0.5) ? 1 : 0;
    if (MC.Light.skyAt(w, x, y, z) < 8) return 0;   // "on grass under sky light"
    if (w.get(x, y - 1, z) !== MC.BY_NAME.Grass) return 0;
    return this.spawn(best, x + 0.5, y, z + 0.5) ? 1 : 0;
  };

  // A voice, spatialised by where the animal is relative to where the player is
  // looking. The audio module owns the shape of the sound; this owns whether it is
  // worth making at all, which is why the cooldown lives here.
  EntityManager.prototype.speak = function (e, playerPos) {
    if (!e.t.voice || !playerPos || e.dead) return false;
    if (this.voiceCool > 0) return false;
    const dx = e.body.pos[0] - playerPos[0], dz = e.body.pos[2] - playerPos[2];
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > 32) return false;
    this.voiceCool = 0.7;
    if (typeof MC.audio === "undefined" || !MC.audio.playVoice) return false;
    // Pan from the player's facing: the animal's offset rotated into the camera's
    // frame, so a sheep behind the player's left shoulder comes out of the left.
    const yaw = playerPos[3] !== undefined ? playerPos[3] : 0;
    const ch = Math.cos(yaw), sh = Math.sin(yaw);
    const right = dx * ch - dz * sh;
    return MC.audio.playVoice(e.t.voice, d, MC.clamp(right / 16, -1, 1));
  };

  EntityManager.prototype.neighboursLoaded = function (cx, cz) {
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++)
        if (!this.world.chunkAt(cx + dx, cz + dz)) return false;
    return true;
  };

  EntityManager.prototype.reconcile = function () {
    let made = 0;
    for (const k in this.pending) {
      const parts = k.split(","), cx = +parts[0], cz = +parts[1];
      if (!this.world.chunkAt(cx, cz)) continue;
      const arr = this.pending[k], left = [];
      for (let i = 0; i < arr.length; i++) {
        const r = arr[i];
        if (this.spawn(r[0], r[1] + 0.5, r[2], r[3] + 0.5)) this.stats.spawned && made++;
        else left.push(r);
      }
      // A herd request is a hope, not a promise: a fish queued for a chunk that
      // turns out to have no lake in it can never spawn, and retrying it on every
      // pass forever is a slow leak of work. What makes this safe to drop is that
      // the answer is stable once the chunk is generated - so the rule is about the
      // chunk, not about how many times we tried, which would make the population
      // depend on the order the chunks arrived in. Two reasons are transient and
      // keep the request: the neighbour a straddling body needs is not loaded yet,
      // and the world is at its cap. (Persistent animals in `stored` are never
      // dropped: those are the player's, and they wait however long it takes.)
      if (left.length) {
        const c = this.world.chunkAt(cx, cz);
        const transient = /^cap /.test(this.lastReason || "");
        // "Stable" means the ground cannot change its mind: the chunk is generated
        // and every neighbour around it is loaded, so a body straddling the line has
        // been measured against real terrain. Before that, a failure says nothing.
        if (c && c.gen && this.neighboursLoaded(cx, cz) && !transient) {
          delete this.pending[k]; this.stats.givenUp += left.length;
        } else this.pending[k] = left;
      } else delete this.pending[k];
    }
    for (const k in this.stored) {
      const parts = k.split(","), cx = +parts[0], cz = +parts[1];
      if (!this.world.chunkAt(cx, cz)) continue;
      const arr = this.stored[k], left = [];
      for (let i = 0; i < arr.length; i++) {
        const r = arr[i];
        // A drop comes back through drop(), not spawn(): it has no floor rule, its
        // payload is a block id and a count, and it must not be popped into the air
        // again just because the chunk reloaded.
        if (TYPES[r[0]] && TYPES[r[0]].drop) {
          if (this.drop(r[4], r[5], r[1] + 0.5, r[2], r[3] + 0.5, { age: r[6], pop: false })) {
            made++; this.stats.restored++;
          } else left.push(r);
          continue;
        }
        const extra = { leash: r[7], shorn: !!r[8] };
        if (this.spawn(r[0], r[1] + 0.5, r[2], r[3] + 0.5,
                       Object.assign({ health: r[4], name: r[5], settle: false }, extra)) ||
            this.spawn(r[0], r[1] + 0.5, r[2], r[3] + 0.5,
                       Object.assign({ health: r[4], name: r[5] }, extra))) {
          made++; this.stats.restored++;
        } else left.push(r);
      }
      if (left.length) this.stored[k] = left; else delete this.stored[k];
    }
    if (made) this.dirty = true;
    return made;
  };

  EntityManager.prototype.recordOf = function (e) {
    const p = e.body.pos;
    if (e.t.drop)
      return [e.type, Math.floor(p[0]), Math.floor(p[1]), Math.floor(p[2]),
              e.item.id, e.item.n, Math.round(e.age)];
    const lz = e.leash === "player" ? "p" : (e.leash ? [e.leash[0], e.leash[1], e.leash[2]] : null);
    return [e.type, Math.floor(p[0]), Math.floor(p[1]), Math.floor(p[2]),
            e.health, e.name || "", e.baby ? 1 : 0, lz, e.shorn ? 1 : 0];
  };

  // What goes into the slot record: every persistent entity, alive or waiting for
  // its chunk. null when there are none, so a world with no penned animals saves
  // exactly the bytes it saved before this existed.
  EntityManager.prototype.record = function () {
    const out = [];
    for (const e of this.list) if (e.persistent) out.push(this.recordOf(e));
    for (const k in this.stored) {
      const arr = this.stored[k];
      for (let i = 0; i < arr.length; i++) out.push(arr[i]);
    }
    return out.length ? out : null;
  };

  // What comes out of one. Everything is parked in `stored`, so nothing ticks
  // before its chunk is actually loaded.
  EntityManager.prototype.restore = function (v) {
    const arr = cleanEntities(v);
    this.stored = Object.create(null);
    if (!arr) return 0;
    let n = 0;
    for (let i = 0; i < arr.length; i++) {
      const r = arr[i], sh = SH();
      const k = keyOf(Math.floor(r[1]) >> sh, Math.floor(r[3]) >> sh);
      (this.stored[k] || (this.stored[k] = [])).push(r);
      n++;
    }
    this.dirty = true;
    return n;
  };

  // ---- the state machine (NF-44) -------------------------------------------
  //
  // Each state is a score and a step. Scores are read off one ctx object built
  // per decision (distance to the player, whether it is holding the animal's
  // food, whether a flock-mate is close, whether the animal was just hurt), so
  // adding a state in NF-45/46 means adding a row, not threading conditions
  // through a switch.

  const STATES = {
    // NF-55: an item's only state. It is here so `state` names something real for
    // the item type; the work itself is dropStep(), which tick() calls directly
    // because an inert type never runs the scorer. `inert` keeps it out of the
    // scoring for animals, where a zero would let it win by default.
    drop: {
      inert: true,
      score: function () { return 0; },
      step: function (m, e) { m.dropStep(e); }
    },
    idle: {
      score: function () { return 0.3; },
      step: function (m, e) { m.halt(e); }
    },
    wander: {
      score: function () { return 0.5; },
      step: function (m, e, c) { m.wanderStep(e, c); }
    },
    // A sheep with grass under its feet stands still and eats. The eating itself
    // (grass to dirt, wool regrowing) is NF-44b; this is the posture.
    graze: {
      score: function (e, c) { return c.grass ? 0.72 : 0.1; },
      step: function (m, e, c) {
        e.grazeT += AI_STEP;
        // Grazing is not standing in a statue yard: it drifts a step every couple
        // of seconds, in the direction it is already facing, which is what makes a
        // flock of sheep creep across a field.
        if (e.grazeT > 2.4) { e.grazeT = 0; m.walk(e, e.heading, 0.45); }
        else m.halt(e);
        // A mouthful: the grass under its feet becomes dirt, through world.set so
        // the change lands in the save and in the undo stack like any other edit.
        // Cooldown per animal, or a flock would strip a field in a minute.
        // It has to be eating for a moment before the cell gives out, and then it
        // moves on: one mouthful per animal per GRAZE_SECONDS.
        // new-features.md's gate for the shears: "a sheared sheep drops 1-3 wool and
      // regrows its wool after grazing". The bite is the regrowth, so the two
      // husbandry features are linked rather than two separate timers.
      if (e.shorn && e.grazeT > 1.2) { e.shorn = false; m.stats.grewWool = (m.stats.grewWool || 0) + 1; }
      if (e.grazeCool <= 0 && e.grazeT > 1.2) {
          const p = e.body.pos, gx = Math.floor(p[0]), gz = Math.floor(p[2]);
          const gy = Math.floor(p[1]) - 1, G = MC.BY_NAME && MC.BY_NAME.Grass;
          if (G && m.world.get(gx, gy, gz) === G)
          {
            m.world.set(gx, gy, gz, MC.BY_NAME.Dirt);
            e.grazeCool = GRAZE_SECONDS;
            m.stats.grazed++;
          }
        }
      }
    },
    flee: {
      // Steep in distance and anchored above the grazing score: a sheep with grass
      // under its feet is comfortable, and the margin has to be beaten by something
      // that means it. At the edge of the flee radius this scores 0.6 and loses to
      // grazing; at three blocks it scores 1.6 and does not. That gap is where the
      // hysteresis lives.
      score: function (e, c) {
        if (!c.player || c.pd > e.t.flee) return 0;
        // A player holding its food is not a threat. Without this the cow walks up
        // to the wheat, crosses into the flee radius, runs back out of it, and
        // spends the rest of the session bouncing between the two states.
        if (c.food && c.food === e.t.food) return 0;
        return 0.6 + 1.6 * (1 - c.pd / e.t.flee);
      },
      step: function (m, e, c) {
        // Run directly away, no path: an animal that path-plans around a fence
        // while a player is next to it walks into the fence and dies. The ledge
        // guard in walk() is what stops it running off a cliff instead.
        // Away from the player: the direction is (body - player), and the heading
        // convention is vel = (cos h, -sin h), so h = atan2(-dz, dx). Getting the
        // sign of one of these two terms wrong sends the animal straight at you.
        const b = e.body;
        m.walk(e, Math.atan2(-(b.pos[2] - c.pz), b.pos[0] - c.px), 1.35);
      }
    },
    panic: {
      score: function (e) { return e.panicT > 0 ? 1.5 : 0; },
      step: function (m, e) {
        e.panicT = Math.max(0, e.panicT - AI_STEP);
        m.walk(e, e.heading, 1.5);
      }
    },
    // new-features.md: a cow "follows a held wheat item". There is no inventory
    // yet (NF-52), so "held" is the block the palette has selected - Wheat0..3 is
    // a block, and that is the only food the game can actually hold.
    // NF-48: an animal that is tied to something. The score is not a preference -
    // anything with a leash is in this state, because the alternative is a sheep
    // wandering off its own rope.
    leash: {
      score: function (e) { return e.leash ? 2 : 0; },
      step: function (m, e, c) {
        const a = e.leash === "player" ? [c.px, 0, c.pz] : e.leash;
        const p = e.body.pos;
        const dx = a[0] - p[0], dz = a[2] - p[2];
        const d = Math.hypot(dx, dz);
        // A rope that has gone taut pulls: an animal cannot keep up with a player
        // who walks faster than it (a pig manages 1.8 blocks a second, the player
        // 4.5), so without a pull the pair just stretches apart and the animal is
        // left behind holding an empty leash. The further behind it is, the harder
        // it is dragged, up to three times its own pace.
        if (d > LEASH_LEN) {
          const pull = Math.min(e.t.speed * 3, (d - LEASH_LEN * 0.6) * 3.5);
          m.walk(e, Math.atan2(-dz, dx), pull / e.t.speed);
          return;
        }
        if (d > LEASH_LEN * 0.6) { m.seek(e, a[0], a[2], false); return; }
        // Inside the rope: keep some distance from the post so a tied animal does
        // not stand on the fence it is tied to, and otherwise stand still.
        if (d < LEASH_LEN * 0.3 && m.rng() < 0.4) m.walk(e, e.heading + Math.PI * 0.5, 0.35);
        else m.halt(e);
      }
    },
    follow: {
      score: function (e, c) {
        if (!c.player || !c.food || !e.t.food || c.food !== e.t.food) return 0;
        return c.pd < 20 ? 1.05 : 0;
      },
      step: function (m, e, c) { m.seek(e, c.px, c.pz, true); }
    },
    // The NF-42 floater's state, kept as a state so the aquatic types NF-45 builds
    // on have somewhere to live. `land: true` marks the states a body that cannot
    // stand on anything must not be scored for.
    swim: {
      aquatic: true,
      score: function () { return 0.8; },
      step: function (m, e) {
        // m, not this: a state's step is called as STATES[name].step(manager, e, c),
        // so `this` inside it is the state table entry, which has no rng.
        e.think -= AI_STEP;
        if (e.think <= 0) { e.think = 1.5 + m.rng() * 3; e.heading = m.rng() * Math.PI * 2; }
        const b = e.body, p = b.pos, w = m.world;
        let want = e.heading;
        // A school is one rule, not four: steer toward the nearest fish of the same
        // kind, unless it is already on top of you. Separation is the same vector
        // reversed, which is why a school packs without welding itself together.
        if (e.t.flock) {
          const mate = m.schoolMate(e, FLOCK_DIST);
          if (mate) {
            const dx = mate.body.pos[0] - p[0], dz = mate.body.pos[2] - p[2];
            const d = Math.sqrt(dx * dx + dz * dz);
            want = d < 1.0 ? Math.atan2(dz, dx) : Math.atan2(-dz, dx);
          }
        }
        m.walk(e, want);
        // The surface is a ceiling and the floor is a floor. Both are checked a
        // decision ahead, because a body that has already broken the surface cannot
        // swim back down - it lies in an air pocket until eject notices.
        const over = w.get(Math.floor(p[0]), Math.floor(p[1] + b.height), Math.floor(p[2]));
        const under = w.get(Math.floor(p[0]), Math.floor(p[1] - 0.35), Math.floor(p[2]));
        if (!MC.isLiquid(over)) b.vel[1] = -e.t.speed * 0.6;
        else if (!MC.isLiquid(under)) b.vel[1] = e.t.speed * 0.45;
        else b.vel[1] = (m.rng() - 0.5) * e.t.speed * 0.3;
      }
    }
  };

  // NF-42 called the wander state "walk". The alias keeps every existing type row,
  // gate and save record working without touching them.
  const STATE_ALIAS = { walk: "wander" };
  function stateFor(name, t) {
    const n = STATE_ALIAS[name] || name;
    const st = STATES[n];
    if (!st) return t && t.aquatic ? "swim" : "wander";
    if (st.aquatic && !(t && t.aquatic)) return "wander";
    if (!st.aquatic && t && t.aquatic) return "swim";
    return n;
  }

  // The scores a state is chosen from. Built once per decision, cheap.
  EntityManager.prototype.context = function (e, playerPos, food) {
    const b = e.body, c = { player: !!playerPos, food: food || null, grass: false,
                             pd: 1e9, px: 0, pz: 0, flock: 0 };
    if (playerPos) {
      c.px = playerPos[0]; c.pz = playerPos[2];
      const dx = c.px - b.pos[0], dz = c.pz - b.pos[2];
      c.pd = Math.sqrt(dx * dx + dz * dz);
    }
    const gy = Math.floor(b.pos[1]) - 1;
    c.grass = this.world.get(Math.floor(b.pos[0]), gy, Math.floor(b.pos[2])) === MC.BY_NAME.Grass;
    for (let i = 0; i < this.list.length && c.flock < e.t.flock; i++) {
      const o = this.list[i];
      if (o === e || o.type !== e.type) continue;
      const dx = o.body.pos[0] - b.pos[0], dz = o.body.pos[2] - b.pos[2];
      if (dx * dx + dz * dz < FLOCK_DIST * FLOCK_DIST) c.flock++;
    }
    return c;
  };

  // Highest score wins, with the margin. Returns the state it settled on so the
  // gate can assert that the hysteresis is real.
  EntityManager.prototype.pickState = function (e, c) {
    let best = e.state, bestScore = -1e9;
    for (const name in STATES) {
      const st = STATES[name];
      if (!!st.aquatic !== !!e.t.aquatic) continue;
      if (!!st.inert !== !!e.t.inert) continue;
      if (name === "graze" && e.t.ai !== "graze") continue;
      let sc = st.score(e, c);
      if (name === e.state) sc += HYSTERESIS;
      if (sc > bestScore) { bestScore = sc; best = name; }
    }
    return best;
  };

  EntityManager.prototype.halt = function (e) {
    e.body.vel[0] = 0; e.body.vel[2] = 0; e.path = null;
  };

  // Turn toward `want`, then walk. The two things that end a walk are unchanged
  // from NF-42: a wall (move() reports what stopped the body) and the edge of a
  // ledge (overEdge, probed ahead because it only fires once no corner has ground).
  // The nearest same-type animal, for schooling. Linear over the list on purpose:
  // the list is capped at 32, and a spatial index for that would cost more than it
  // saves. Returns null when nobody is in range.
  EntityManager.prototype.schoolMate = function (e, range) {
    let best = null, bestD = range * range;
    for (let i = 0; i < this.list.length; i++) {
      const o = this.list[i];
      if (o === e || o.type !== e.type || o.dead) continue;
      const dx = o.body.pos[0] - e.body.pos[0], dz = o.body.pos[2] - e.body.pos[2];
      const d = dx * dx + dz * dz;
      if (d < bestD) { bestD = d; best = o; }
    }
    return best;
  };

  EntityManager.prototype.walk = function (e, want, gain) {
    const t = e.t, b = e.body;
    let d = want - e.heading;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    e.heading += MC.clamp(d, -TURN, TURN);
    if (b.stopped & 1 || b.stopped & 4) e.heading += Math.PI * (this.rng() < 0.5 ? 0.5 : -0.5);
    const look = t.speed * AI_STEP + t.half;
    const ax = b.pos[0] + Math.cos(e.heading) * look;
    const az = b.pos[2] - Math.sin(e.heading) * look;
    // The ledge probe is a land rule: an animal in water has no ground under it
    // until the floor, so every cell reads as the edge of a cliff and a fish would
    // turn on the spot forever.
    if (b.onGround && !t.aquatic && b.overEdge(ax, b.pos[1], az)) {
      e.heading += Math.PI * 0.75;
      e.think = Math.max(e.think, 0.3);
    }
    const sp = t.speed * (gain === undefined ? 1 : gain);
    b.vel[0] = Math.cos(e.heading) * sp;
    b.vel[2] = -Math.sin(e.heading) * sp;
  };

  // The NF-42 wander: a new heading every 1.5-4.5 s, plus a pull toward the herd.
  EntityManager.prototype.wanderStep = function (e, c) {
    e.think -= AI_STEP;
    if (e.think <= 0) {
      e.think = 1.5 + this.rng() * 3;
      e.heading = this.rng() * Math.PI * 2;
      // A lone animal drifts back toward the flock; a full one is free to wander.
      if (c.flock < e.t.flock && e.home) {
        const hx = e.home[0], hz = e.home[2];
        const dx = hx - e.body.pos[0], dz = hz - e.body.pos[2];
        if (dx * dx + dz * dz > 16 * 16) e.heading = Math.atan2(-dz, dx) + (this.rng() - 0.5);
      }
    }
    this.walk(e, e.heading);
  };

  // Move toward a cell, using a path when one is worth computing. The budget is
  // per AI tick, which is what new-features.md's "at most 2 searches per tick"
  // means: 2 searches per 20 Hz decision, not 120 per second.
  EntityManager.prototype.seek = function (e, tx, tz, allowPath) {
    const b = e.body;
    if (e.path && e.path.length) {
      const cell = e.path[e.pathI];
      const cx = cell[0] + 0.5, cz = cell[2] + 0.5;
      const dx = cx - b.pos[0], dz = cz - b.pos[2];
      if (dx * dx + dz * dz < 0.4) {
        e.pathI++;
        if (e.pathI >= e.path.length) { e.path = null; e.pathT = this.now; return this.halt(e); }
      }
      if (e.path) return this.walk(e, Math.atan2(-(cz - b.pos[2]), cx - b.pos[0]));
    }
    if (allowPath && this.pathBudget > 0 && (!e.pathT || this.now - e.pathT > PATH_RETRY)) {
      this.pathBudget--;
      this.searchesTick++;
      this.searches++;
      e.pathT = this.now;
      const r = MC.pathFind(this.world, e.t, [b.pos[0], b.pos[1], b.pos[2]], [tx, b.pos[1], tz]);
      if (r && r.path.length) { e.path = r.path; e.pathI = 0; return this.seek(e, tx, tz, true); }
      e.path = null;   // no path: steer, which is the fallback the spec names
    }
    return this.walk(e, Math.atan2(-(tz - b.pos[2]), tx - b.pos[0]));
  };

  // One AI decision.
  EntityManager.prototype.decide = function (e) {
    if (e.dead) { this.halt(e); return; }
    // The check rides the decision cadence (20 Hz near, 4 Hz far) rather than the
    // 60 Hz physics step: it is a box test over the body, and a block does not move
    // between two decisions.
    if (this.eject(e)) return;
    const c = this.context(e, this.playerPos, this.food);
    const next = this.pickState(e, c);
    if (next !== e.state) { e.state = next; e.path = null; if (next !== "graze") e.grazeT = 0; }
    STATES[e.state].step(this, e, c);
  };

  // dt is the fixed sim step (NF-24), playerPos may be null (a headless world).
  EntityManager.prototype.tick = function (dt, playerPos, food) {
    const w = this.world, sh = SH();
    this.now += dt;
    this.playerPos = playerPos || null;
    this.food = food || null;
    // Physics every frame, for entities whose chunk is in memory. An entity whose
    // chunk is not loaded is left exactly where it is: it cannot collide with
    // voxels that do not exist, and moving it into the void is worse than pausing.
    for (let i = 0; i < this.list.length; i++) {
      const e = this.list[i], b = e.body;
      const cx = Math.floor(b.pos[0]) >> sh, cz = Math.floor(b.pos[2]) >> sh;
      e.chunk = [cx, cz];
      if (!w.chunkAt(cx, cz)) continue;
      b.checkLiquid();
      if (e.t.aquatic) b.applyFluid(dt, 29, 1.2);
      else b.applyGravity(dt, GRAVITY, TERMINAL);
      if (e.t.drop) this.dropPhysics(e, dt);
      b.move(dt);
    }
    // Decisions at 20 Hz, and 4 Hz beyond FAR_DIST.
    this.aiAcc += dt;
    while (this.aiAcc >= AI_STEP) {
      this.aiAcc -= AI_STEP;
      this.pathBudget = PATH_BUDGET;
      // Husbandry timers ride the same 20 Hz beat as the decisions.
      for (const e of this.list)
      {
        if (e.panicT > 0) e.panicT = Math.max(0, e.panicT - AI_STEP);
        if (e.fedT > 0) e.fedT = Math.max(0, e.fedT - AI_STEP);
        if (e.breedT > 0) e.breedT = Math.max(0, e.breedT - AI_STEP);
        if (e.grazeCool > 0) e.grazeCool = Math.max(0, e.grazeCool - AI_STEP);
        if (e.baby)
        {
          const day = this.world.clock ? this.world.clock.day : 0;
          if (day >= e.bornDay + GROW_DAYS && this.growUp(e)) this.stats.grew++;
        }
      }
      this.breedAcc = (this.breedAcc || 0) + AI_STEP;
      if (this.breedAcc >= FAR_STEP) { this.breedAcc = 0; this.breedPass(); }
      this.searchesTick = 0;
      for (let i = 0; i < this.list.length; i++) {
        const e = this.list[i];
        if (e.t.inert) continue;      // drops have their own pass, just below
        if (playerPos) {
          const dx = e.body.pos[0] - playerPos[0], dz = e.body.pos[2] - playerPos[2];
          if (dx * dx + dz * dz > FAR_DIST * FAR_DIST) continue;
        }
        if (!w.chunkAt(e.chunk[0], e.chunk[1])) continue;
        this.decide(e);
      }
      // NF-55: the drops' beat. Backwards, because a drop can take itself out of
      // the list (picked up, merged, expired) and a forward loop would step over
      // whatever slid into the hole it left.
      for (let i = this.list.length - 1; i >= 0; i--) {
        const e = this.list[i];
        if (!e.t.inert) continue;
        if (!w.chunkAt(e.chunk[0], e.chunk[1])) continue;
        this.dropStep(e);
      }
    }
    this.farAcc += dt;
    while (this.farAcc >= FAR_STEP) {
      this.farAcc -= FAR_STEP;
      for (let i = 0; i < this.list.length; i++) {
        const e = this.list[i];
        if (!playerPos) continue;
        const dx = e.body.pos[0] - playerPos[0], dz = e.body.pos[2] - playerPos[2];
        if (dx * dx + dz * dz <= FAR_DIST * FAR_DIST) continue;
        if (!w.chunkAt(e.chunk[0], e.chunk[1])) continue;
        this.decide(e);
      }
      // A herd waiting for its chunk gets another try at the far cadence, which is
      // often enough that it lands the frame after the terrain does.
      this.reconcile();
      this.respawn(playerPos);
    }
    // Animation is only advanced for things close enough to be drawn (NF-43).
    for (let i = 0; i < this.list.length; i++) {
      const e = this.list[i], b = e.body, a = e.anim;
      const near = !playerPos ||
        (b.pos[0] - playerPos[0]) * (b.pos[0] - playerPos[0]) +
        (b.pos[2] - playerPos[2]) * (b.pos[2] - playerPos[2]) <= FAR_DIST * FAR_DIST;
      a.speed = Math.sqrt(b.vel[0] * b.vel[0] + b.vel[2] * b.vel[2]);
      a.moving = a.speed > 0.05;
      // A drop has no walk cycle, no head and no voice. What it has is a spin, and
      // js/renderer.js reads it off the same phase number, which is why the item
      // pass and the animal pass share one animation record.
      if (e.t.inert) { if (near) a.phase += dt * ITEM_SPIN; continue; }
      // A standstill is not a statue: the phase keeps running at the idle rate so
      // an animal breathes and its tail flicks. js/models.js scales the leg swing
      // by speed, so the walk cycle is what carries the difference between
      // standing and moving - which is the whole reason phase is one number.
      if (near) a.phase += dt * (1.6 + a.speed * 3.2);
      if (a.hurt) a.hurt = Math.max(0, a.hurt - dt * 1.4);
      if (this.voiceCool > 0) this.voiceCool = Math.max(0, this.voiceCool - dt);
      if (near && playerPos && e.t.voice) {
        e.voiceT -= dt;
        if (e.voiceT <= 0) {
          e.voiceT = VOICE_MIN + this.rng() * (VOICE_MAX_S - VOICE_MIN);
          this.speak(e, playerPos);
        }
      }
      // NF-49 owns damage; what this increment owns is what damage looks like.
      if (e.health <= 0) { e.dead = true; b.vel[0] = b.vel[1] = b.vel[2] = 0; }
      if (e.dead) a.fallen = Math.min(1, (a.fallen || 0) + dt * 1.6);
      // The head turns toward the player before the body does, which is what makes
      // an animal read as aware. Model space faces +x, so the vector to the player
      // is read through the heading: along it, and across it.
      if (near && playerPos && !e.dead) {
        const dx = playerPos[0] - b.pos[0], dz = playerPos[2] - b.pos[2];
        const d = Math.sqrt(dx * dx + dz * dz);
        if (d > 0.4 && d < 24) {
          const ch = Math.cos(e.heading), sh = Math.sin(e.heading);
          const fx = dx * ch - dz * sh, fz = dx * sh + dz * ch;
          a.headYaw = MC.clamp(Math.atan2(-fz, fx), -1.1, 1.1);
          const dy = playerPos[1] + 1.0 - (b.pos[1] + b.height * 0.8);
          a.headPitch = MC.clamp(Math.atan2(dy, Math.max(0.4, d)), -0.5, 0.5);
        } else { a.headYaw = 0; a.headPitch = 0; }
      }
    }
    // Wild things far enough away to be forgotten.
    if (playerPos) {
      const dd = DESPAWN_DIST * DESPAWN_DIST;
      for (let i = this.list.length - 1; i >= 0; i--) {
        const e = this.list[i];
        if (e.persistent || e.t.inert) continue;   // a drop waits out its TTL, not the herd's distance rule
        const dx = e.body.pos[0] - playerPos[0], dz = e.body.pos[2] - playerPos[2];
        if (dx * dx + dz * dz > dd) this.remove(e, "distance");
      }
    }
    this.flush();
  };

  MC.ENTITY_TYPES = TYPES;
  MC.ENTITY_STATES = STATES;
  MC.ENTITY_HYSTERESIS = HYSTERESIS;
  MC.ENTITY_TURN = TURN;
  MC.ENTITY_PANIC_SECONDS = PANIC_SECONDS;
  MC.ENTITY_FEED_SECONDS = FEED_SECONDS;
  MC.ENTITY_LEASH_LEN = LEASH_LEN;
  MC.ENTITY_SHEAR_MIN = SHEAR_MIN;
  MC.ENTITY_SHEAR_MAX = SHEAR_MAX;
  MC.ENTITY_BREED_SECONDS = BREED_SECONDS;
  MC.ENTITY_BREED_CHUNK_CAP = BREED_CHUNK_CAP;
  MC.ENTITY_BABY_SCALE = BABY_SCALE;
  MC.ENTITY_GROW_DAYS = GROW_DAYS;
  MC.ENTITY_GRAZE_SECONDS = GRAZE_SECONDS;
  MC.PATH_BUDGET_PER_TICK = PATH_BUDGET;
  MC.ENTITY_CAPS = CAPS;
  MC.ENTITY_GRAVITY = GRAVITY;
  MC.FAR_ENTITY_DIST = FAR_DIST;
  MC.ENTITY_DESPAWN_DIST = DESPAWN_DIST;
  // NF-55: the item numbers, for the gates and for js/renderer.js.
  MC.ENTITY_ITEM_CAP = ITEM_CAP;
  MC.ENTITY_MERGE_DIST = MERGE_DIST;
  MC.ENTITY_MAGNET_DIST = MAGNET_DIST;
  MC.ENTITY_PICK_DIST = PICK_DIST;
  MC.ENTITY_PICKUP_SECONDS = PICKUP_SECONDS;
  MC.ENTITY_ITEM_TTL = ITEM_TTL;
  MC.ENTITY_ITEM_SPIN = ITEM_SPIN;
  MC.ENTITY_ITEM_BOB = ITEM_BOB;
  MC.cleanEntities = cleanEntities;
  MC.EntityManager = EntityManager;
})(window.MC);
