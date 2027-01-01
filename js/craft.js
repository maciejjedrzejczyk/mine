// NF-20: crafting. A 2x2 grid, shapeless, and a table of what it accepts.
//
// Shapeless because a 2x2 grid cannot express a shaped recipe honestly - there is no
// third row for a handle, and a player rotating a plank-and-coal torch into a
// different corner should not get a different answer. So a recipe is a multiset of
// inputs, and the grid is matched against the table by counting.
//
// Every input and output here is a block that already exists in js/blocks.js. There
// is no item registry yet, and inventing one just to make a stick would be a second
// model of "a thing you can hold" next to the one js/inventory.js already is.
(function () {
  "use strict";

  const GRID = 4;               // 2x2

  // id + count, in the order a player would read them. `want` is what the grid must
  // contain; `give` is what comes out.
  function R(want, give, n) { return { want: want, out: give, n: n || 1 }; }
  function I(name, count) { return { id: MC.BY_NAME[name], name: name, count: count || 1 }; }

  const RECIPES = [
    R([I("Wood")], MC.BY_NAME.Planks, 4),
    R([I("Spruce")], MC.BY_NAME.Planks, 4),
    R([I("Planks", 4)], MC.BY_NAME.Chest, 1),
    R([I("Cobblestone", 8)], MC.BY_NAME.Furnace, 1),
    R([I("Cobblestone", 4)], MC.BY_NAME.Brick, 1),
    R([I("Cobblestone", 3)], MC.BY_NAME.Wall, 6),
    R([I("Planks", 3)], MC.BY_NAME.Stairs, 4),
    // Two planks, two sections of fence. Four planks is already spoken for: the
    // table must not contain two recipes with the same input, or one of them is dead.
    R([I("Planks", 2)], MC.BY_NAME.Fence, 2),
    R([I("WoolWhite", 2)], MC.BY_NAME.Carpet, 3),
    R([I("Planks"), I("CoalOre")], MC.BY_NAME.Torch, 4)
  ];

  // A grid is a list of block ids, blanks as 0. Two grids match the same recipe
  // whichever order they are filled in, and a grid with an extra item in it is a
  // different recipe - not a subset of one.
  function keyOf(ids) {
    const c = {};
    for (const id of ids) if (id) c[id] = (c[id] || 0) + 1;
    return Object.keys(c).map(k => k + "x" + c[k]).sort().join(",");
  }

  // The recipe's `want` carries counts, the grid is one entry per piece, so the
  // table has to be expanded to the same shape before it can be compared.
  function wantIds(r) {
    const a = [];
    for (const w of r.want) for (let k = 0; k < w.count; k++) a.push(w.id);
    return a;
  }

  function match(ids) {
    const key = keyOf(ids);
    if (!key) return null;
    for (const r of RECIPES) if (keyOf(wantIds(r)) === key) return r;
    return null;
  }

  // What the pack could make right now, in table order. The UI lists this; the gate
  // asserts it.
  function craftable(inv) {
    const out = [];
    for (const r of RECIPES)
    {
      let ok = true;
      for (const w of r.want) if (inv.count(w.id) < w.count) { ok = false; break; }
      if (ok) out.push(r);
    }
    return out;
  }

  // craft(inv, ids) takes the grid as the player left it: it checks the pack has the
  // pieces, removes them, and puts the result back. It never produces half a recipe -
  // the inputs are verified before anything is taken.
  function craft(inv, ids)
  {
    const r = match(ids);
    if (!r) return { ok: false, reason: "that is not a recipe" };
    for (const w of r.want) if (inv.count(w.id) < w.count)
      return { ok: false, reason: "not enough " + w.name };
    // The grid is a declaration of intent, not a source of items: if it holds one
    // plank and the recipe wants two, the pack still has to cover it.
    const used = {};
    for (const id of ids) if (id) used[id] = (used[id] || 0) + 1;
    for (const w of r.want)
    {
      const need = Math.max(w.count, used[w.id] || 0);
      inv.take(w.id, need);
    }
    const left = inv.add(r.out, r.n);
    return { ok: true, out: r.out, n: r.n - left, leftover: left };
  }

  MC.CRAFT = { GRID: GRID, RECIPES: RECIPES, match: match, craft: craft, craftable: craftable, keyOf: keyOf };
  MC.craftMatch = match;
  MC.craft = craft;
  MC.craftable = craftable;
})();
