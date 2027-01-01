// NF-54: the furnace. A block that turns one thing into another over time.
//
// A furnace is state keyed to a cell, not an entity: it does not move, it does not
// tick at 60 Hz, and it has to survive an unload exactly as it was left. That is the
// same shape as js/flow.js's edit log - a small record per cell, written through the
// world so it lands in the save.
//
// Fuel is seconds, not items: one lump of coal ore buys twelve seconds of heat, four
// planks buy twenty-four. Burning is charged only while something is actually being
// smelted, so a furnace that is loaded and empty does not quietly eat your coal.
(function () {
  "use strict";

  // Seconds at the game's own clock. Sand fuses slowly; stone only needs to be
  // cooked out of the rubble it came from.
  const RECIPES = [
    { in: "Sand", out: "Glass", need: 6 },
    { in: "Cobblestone", out: "Stone", need: 4 },
    { in: "Stone", out: "Brick", need: 8 }
  ].map(r => ({ in: MC.BY_NAME[r.in], out: MC.BY_NAME[r.out], need: r.need,
                inName: r.in, outName: r.out }));

  // Seconds of heat per item. Wood burns long, planks are thin and go quickly.
  const FUEL = {
    CoalOre: 12, Wood: 10, Spruce: 10, Planks: 6, Ladder: 5, Bookshelf: 6,
    Log: 10, Leaves: 1, SpruceLeaves: 1, Fence: 4, Stairs: 4
  };

  function recipeFor(id) { for (const r of RECIPES) if (r.in === id) return r; return null; }
  function fuelFor(id) { const b = MC.BLOCKS[id]; return (b && FUEL[b.name]) || 0; }

  function key(x, y, z) { return x + "," + y + "," + z; }

  // The record is a plain object keyed by cell, so it survives JSON and the slot
  // cleaner without help. Anything that is not a furnace-shaped object is dropped.
  function cleanFurnaces(v)
  {
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    const out = {};
    let n = 0;
    for (const k of Object.keys(v))
    {
      const f = v[k];
      if (!f || typeof f !== "object") continue;
      const inId = f.in | 0, outId = f.out | 0;
      if (!inId && !outId) continue;
      if (!MC.BLOCKS[inId] || !MC.BLOCKS[outId]) continue;
      const ready = f.ready | 0;
      if (ready && !MC.BLOCKS[ready]) continue;
      // need is clamped first: a record that says -3 seconds would otherwise make the
      // done clamp below its own lower bound.
      const need = Math.max(0.1, +f.need || 1);
      out[k] = { in: inId, out: outId, need: need,
                 done: MC.clamp(+f.done || 0, 0, need),
                 burn: MC.clamp(+f.burn || 0, 0, 3600), ready: ready };
      n++;
      if (n >= 64) break;                 // a world with 64 furnaces is a factory
    }
    return n ? out : null;
  }

  function all(world) { return (world.meta && world.meta.furnaces) || null; }

  function get(world, x, y, z) { const a = all(world); return a ? a[key(x, y, z)] || null : null; }

  function put(world, x, y, z, f)
  {
    if (!world.meta) world.meta = {};
    if (!world.meta.furnaces) world.meta.furnaces = {};
    world.meta.furnaces[key(x, y, z)] = f;
    return f;
  }

  function drop(world, x, y, z)
  {
    const a = all(world);
    if (!a) return null;
    const f = a[key(x, y, z)] || null;
    delete a[key(x, y, z)];
    if (!Object.keys(a).length) delete world.meta.furnaces;
    return f;
  }

  // Load: the item goes in, and the recipe decides what is coming out. Refused if a
  // different job is already running - a furnace with half a pane of glass in it does
  // not silently start cooking a brick.
  function load(world, x, y, z, id)
  {
    const r = recipeFor(id);
    if (!r) return { ok: false, reason: "that will not smelt" };
    const f = get(world, x, y, z);
    if (f && f.ready) return { ok: false, reason: "the furnace is full - take the result first" };
    if (f && f.in) return { ok: false, reason: "the furnace is busy" };
    return { ok: true, furnace: put(world, x, y, z, { in: r.in, out: r.out, need: r.need, done: 0, burn: f ? f.burn : 0, ready: 0 }) };
  }

  function fuel(world, x, y, z, id)
  {
    const secs = fuelFor(id);
    if (!secs) return { ok: false, reason: "that will not burn" };
    const f = get(world, x, y, z) || put(world, x, y, z, { in: 0, out: 0, need: 1, done: 0, burn: 0, ready: 0 });
    f.burn = Math.min(3600, f.burn + secs);
    return { ok: true, furnace: f, seconds: secs };
  }

  // One step of every furnace. `onDone(outId, key)` is where the game puts the
  // result; it returns false when it cannot take it (a full pack), and then the
  // furnace holds the finished item in `ready` until someone comes back for it.
  // There are no item entities to drop it on, and making a furnace throw glass
  // through the air would be a feature nobody asked for.
  function tick(world, dt, onDone)
  {
    const a = all(world);
    if (!a) return 0;
    let made = 0;
    for (const k of Object.keys(a))
    {
      const f = a[k];
      if (f.ready || !f.in || !f.burn) continue;      // nothing to do, nothing burned
      const d = Math.min(dt, f.burn);
      f.burn -= d;
      f.done += d;
      if (f.done >= f.need)
      {
        const out = f.out;
        const taken = onDone ? onDone(out, k) : true;
        if (taken === false) { f.ready = out; f.in = 0; f.out = 0; f.done = 0; }
        else { f.in = 0; f.out = 0; f.done = 0; made++; }
      }
    }
    return made;
  }

  // Take what a finished furnace is holding.
  function take(world, x, y, z)
  {
    const f = get(world, x, y, z);
    if (!f || !f.ready) return 0;
    const out = f.ready;
    f.ready = 0;
    if (!f.in && !f.burn) drop(world, x, y, z);
    return out;
  }

  // A furnace that is broken should not lose what is inside it. The game calls this
  // from its edit hook and puts the pieces back in the pack.
  function spill(world, x, y, z)
  {
    const f = drop(world, x, y, z);
    if (!f) return null;
    return { in: f.in || 0, out: f.out || 0, ready: f.ready || 0, burn: f.burn || 0 };
  }

  MC.SMELT = RECIPES;
  MC.FUEL = FUEL;
  MC.smeltRecipeFor = recipeFor;
  MC.fuelSecondsFor = fuelFor;
  MC.cleanFurnaces = cleanFurnaces;
  MC.furnaceAt = get;
  MC.furnaceLoad = load;
  MC.furnaceFuel = fuel;
  MC.furnaceTick = tick;
  // Put a finished item back into a furnace that could not be emptied.
  function holdReady(world, x, y, z, out)
  {
    const f = get(world, x, y, z) || put(world, x, y, z, { in: 0, out: 0, need: 1, done: 0, burn: 0 });
    f.ready = out;
    return f;
  }

  MC.furnaceSpill = spill;
  MC.furnaceTake = take;
  MC.furnaceHoldReady = holdReady;
})();
