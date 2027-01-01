// NF-19 / NF-52: what you are carrying.
//
// The palette (NF-05) answers "what can I put down". This answers "how many do I
// have", which is a different question and needs its own model: a palette entry is
// a block id with no quantity, an inventory slot is a block id and a count.
//
// Deliberately not here: item entities lying on the ground (that wants NF-42 bodies
// plus a pickup radius, and it is a separate increment), and tools (NF-53). An item
// is a block id for now, because every placeable thing in this game already is one.
(function () {
  "use strict";

  const CAP = 36;         // four rows of nine; the hotbar is the first row
  const STACK = 64;

  // A slot is {id, n} or null. Keeping it an object rather than two parallel arrays
  // means a slot can be moved, swapped and compared as one thing, which is what a
  // drag-and-drop UI will want later.
  function Inv(opts) {
    const o = opts || {};
    this.cap = o.cap || CAP;
    this.stack = o.stack || STACK;
    this.slots = new Array(this.cap).fill(null);
    if (o.from) this.load(o.from);
  }

  // The one place a slot is written. A count of zero is not a slot with zero in it,
  // it is no slot at all - otherwise every "do I have any" test has to remember to
  // look at two things.
  function put(inv, i, id, n) {
    inv.slots[i] = n > 0 ? { id: id, n: Math.min(n, inv.stack) } : null;
    return inv.slots[i] ? inv.slots[i].n - n : n - inv.slots[i].n;   // leftover
  }

  Inv.prototype.find = function (id) {
    for (let i = 0; i < this.cap; i++) {
      const s = this.slots[i];
      if (s && s.id === id && s.n < this.stack) return i;
    }
    return -1;
  };

  // add(id, n) -> how much did NOT fit. Returning the remainder rather than a
  // boolean is what lets a caller decide whether a spill becomes a dropped item
  // later, without this module knowing about the ground.
  Inv.prototype.add = function (id, n) {
    if (!id || !(n > 0)) return n || 0;
    let left = n;
    for (let i = 0; i < this.cap && left > 0; i++) {
      const s = this.slots[i];
      if (!s || s.id !== id) continue;
      const room = this.stack - s.n;
      if (room <= 0) continue;
      const take = Math.min(room, left);
      s.n += take; left -= take;
    }
    for (let i = 0; i < this.cap && left > 0; i++) {
      if (this.slots[i]) continue;
      const take = Math.min(this.stack, left);
      this.slots[i] = { id: id, n: take }; left -= take;
    }
    return left;
  };

  // take(id, n) -> how much was actually removed. A partial take is normal: placing
  // the last one in the stack should place it, not fail.
  Inv.prototype.take = function (id, n) {
    let got = 0;
    for (let i = 0; i < this.cap && got < n; i++) {
      const s = this.slots[i];
      if (!s || s.id !== id) continue;
      const take = Math.min(s.n, n - got);
      s.n -= take; got += take;
      if (s.n <= 0) this.slots[i] = null;
    }
    return got;
  };

  Inv.prototype.count = function (id) {
    let n = 0;
    for (let i = 0; i < this.cap; i++) { const s = this.slots[i]; if (s && s.id === id) n += s.n; }
    return n;
  };

  Inv.prototype.total = function () {
    let n = 0;
    for (let i = 0; i < this.cap; i++) if (this.slots[i]) n += this.slots[i].n;
    return n;
  };

  Inv.prototype.clear = function () { this.slots.fill(null); };

  // What goes into the save: only the slots that hold something, as pairs. A world
  // with an empty pack saves nothing extra at all.
  Inv.prototype.toRecord = function () {
    const out = [];
    for (let i = 0; i < this.cap; i++) {
      const s = this.slots[i];
      if (s) out.push([s.id, s.n]);
    }
    return out.length ? out : null;
  };

  Inv.prototype.load = function (rec) {
    this.slots.fill(null);
    if (!Array.isArray(rec)) return this;
    for (const e of rec) {
      if (!Array.isArray(e)) continue;
      this.add(e[0], e[1]);
    }
    return this;
  };

  // A hand-edited or half-migrated record must not be able to put a block that does
  // not exist, or a negative count, into the game.
  function cleanInventory(v) {
    if (!Array.isArray(v)) return null;
    const out = [];
    for (const e of v) {
      if (!Array.isArray(e)) continue;
      const id = e[0] | 0, n = e[1] | 0;
      if (!MC.BLOCKS[id] || n <= 0) continue;
      out.push([id, Math.min(n, STACK)]);
      if (out.length >= CAP) break;
    }
    return out.length ? out : null;
  }

  // What breaking a block gives back. The registry says so where the answer is not
  // the block itself: a grass top is not soil, leaves crumble rather than drop, and
  // a ripe crop is food. Everything else returns itself, which is the common case and
  // the one a player expects (break stone, get stone).
  MC.blockDrop = function (id, meta) {
    const b = MC.BLOCKS[id];
    if (!b) return 0;
    if (b.drop !== undefined) return b.drop;
    return id;
  };

  // ---------------------------------------------------------------------------
  // NF-55: chests. A chest is a pack that lives in the world instead of on you.
  // There is no reason to invent a second container: MC.Inv already knows about
  // stacks, caps and what a save record may contain, so a chest is a record keyed
  // to a cell and an Inv view over it - the same shape js/smelting.js chose.
  // ---------------------------------------------------------------------------

  const CHEST_CAP = 64;                    // chests per world, not per chunk

  function chestKey(x, y, z) { return x + "," + y + "," + z; }

  // A chest's contents are validated exactly like the pack's, so a hand edited
  // save cannot smuggle in a block that does not exist.
  function cleanChests(v) {
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    const out = {};
    let n = 0;
    for (const k of Object.keys(v)) {
      if (!/^-?\d+,-?\d+,-?\d+$/.test(k)) continue;
      const pack = cleanInventory(v[k]);
      if (!pack) continue;
      out[k] = pack;
      if (++n >= CHEST_CAP) break;
    }
    return n ? out : null;
  }

  function chestAt(world, x, y, z)
  {
    const m = world.meta && world.meta.chests;
    return m ? m[chestKey(x, y, z)] || null : null;
  }

  // A view, not a copy: `save` writes it back. Emptying a chest removes the record,
  // so a world with no chests pays no bytes for the feature.
  function chestInv(world, x, y, z)
  {
    const view = new Inv({ cap: CAP, stack: STACK });
    view.load(chestAt(world, x, y, z));
    view.key = chestKey(x, y, z);
    return view;
  }

  function chestSave(world, x, y, z, inv)
  {
    if (!world.meta) world.meta = {};
    const rec = inv.toRecord();
    if (rec) { if (!world.meta.chests) world.meta.chests = {}; world.meta.chests[chestKey(x, y, z)] = rec; }
    else if (world.meta.chests) delete world.meta.chests[chestKey(x, y, z)];
    return rec;
  }

  // Breaking a chest moves its contents into the pack, or refuses and moves nothing.
  // There are no item entities to scatter them on the ground yet, and a chest that
  // silently deletes 40 blocks of cobblestone because your pack was full would be a
  // worse rule than one that says no.
  function chestBreak(world, x, y, z, pack)
  {
    const rec = chestAt(world, x, y, z);
    if (!rec) return { ok: true, moved: 0 };
    if (!pack) return { ok: false, reason: "no pack to put it in", left: rec };
    // Try it on a copy first: a transfer that half-fails must not half-happen.
    const trial = new Inv({ cap: pack.cap, stack: pack.stack });
    trial.load(pack.toRecord());
    let left = 0;
    for (const e of rec) left += trial.add(e[0], e[1]);
    if (left) return { ok: false, reason: "your pack is full", left: left };
    // The trial already holds the answer, so the pack takes its slots rather than
    // running add again: a second pass could fail for a reason the trial did not see.
    pack.slots = trial.slots.slice();
    if (world.meta && world.meta.chests) delete world.meta.chests[chestKey(x, y, z)];
    return { ok: true, moved: rec.reduce((a, e) => a + e[1], 0) };
  }

  MC.Inv = Inv;
  MC.cleanInventory = cleanInventory;
  MC.INV_CAP = CAP;
  MC.STACK = STACK;
  MC.CHEST_CAP = CHEST_CAP;
  MC.cleanChests = cleanChests;
  MC.chestAt = chestAt;
  MC.chestInv = chestInv;
  MC.chestSave = chestSave;
  MC.chestBreak = chestBreak;
})();
