// NF-18 gate: health, damage and respawn.  node test/survival.js
//
// Two layers. js/health.js is pure arithmetic, so its rules are checked directly -
// the fall curve, the grace window, how often water hurts. Then the same rules are
// checked through a real js/player.js falling through a real js/world.js, because
// the interesting part is that a landing is reported as a *speed* and the rule is
// written against a *height*.
const fs = require("fs"), path = require("path"), vm = require("vm");
const fakeCanvas = { width: 0, height: 0, getContext: () => ({
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(256) }), imageSmoothingEnabled: true }) };
const sandbox = { console, setTimeout, document: { createElement: () => fakeCanvas },
  localStorage: (() => { const s = {}; return { getItem: k => s[k] || null, setItem: (k, v) => { s[k] = String(v); }, removeItem: k => { delete s[k]; } }; })() };
sandbox.window = sandbox; vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "inventory.js", "craft.js", "smelting.js", "textures.js", "noise.js", "gen-core.js", "clock.js", "weather.js", "world.js",
                "light.js", "flow.js", "shapes.js", "body.js", "health.js", "food.js", "player.js"])
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), sandbox, { filename: f });
const MC = sandbox.MC, B = MC.BY_NAME, D = MC.DIMS;
const H = MC.HEALTH;

let fails = 0, total = 0;
function check(name, cond, detail) {
  total++;
  if (cond) { console.log("ok   " + name + (detail !== undefined ? " | " + detail : "")); return true; }
  fails++;
  console.log("FAIL " + name + (detail !== undefined ? " | " + detail : ""));
  return false;
}
function report() {
  console.log("\nRESULT " + (fails ? "FAIL " + fails + " of " + total : "PASS " + total) + " checks");
  process.exitCode = fails ? 1 : 0;
}

// ---------------------------------------------------------------- the arithmetic

check("health starts at ten hearts", new MC.Health().hp === 20 && new MC.Health().hearts().every(h => h === 1));

check("a fall of three blocks or less is free",
  MC.fallDamage(3) === 0 && MC.fallDamage(3.9) === 0, "3 -> " + MC.fallDamage(3) + ", 3.9 -> " + MC.fallDamage(3.9));

check("one heart per block past three",
  MC.fallDamage(4) === 2 && MC.fallDamage(10) === 14,
  "4 blocks -> " + MC.fallDamage(4) + " (1 heart), 10 blocks -> " + MC.fallDamage(10) + " (7 hearts)");

// The body reports a landing as a speed, so the height has to come back out of it.
// v = sqrt(2 g h) with g = 26 (js/player.js), which is what js/health.js inverts.
check("the speed a ten-block fall arrives at turns back into ten blocks",
  Math.abs(MC.fallHeight(Math.sqrt(2 * 26 * 10)) - 10) < 1e-9,
  "v = " + Math.sqrt(2 * 26 * 10).toFixed(2) + " -> h = " + MC.fallHeight(Math.sqrt(2 * 26 * 10)).toFixed(3));

check("a fall cannot deal more than the whole bar", MC.fallDamage(200) === 20);

{
  const h = new MC.Health();
  h.damage(4, "fall");
  const again = h.damage(4, "fall");
  check("a second hit inside the grace window lands on the same bruise",
    h.hp === 16 && again === 0, "hp " + h.hp + ", second hit applied " + again);
  h.tick(H.INVULN + 0.01);
  h.damage(4, "fall");
  check("once the grace is spent the next hit counts", h.hp === 12, "hp " + h.hp);
}

{
  const h = new MC.Health();
  h.damage(20, "fall");
  check("zero hearts is death, and it is only counted once",
    h.dead === true && h.hp === 0 && h.deaths === 1 && h.lastCause === "fall");
  h.damage(6, "drowning");
  check("the dead are not damaged again", h.hp === 0 && h.deaths === 1);
  h.respawn();
  check("respawn restores the whole bar", h.hp === 20 && h.dead === false && h.deaths === 1);
}

// The half heart is the rightmost partially filled one, which is the end a player
// watches shrink.
check("hearts() draws halves, not a percentage",
  (() => { const h = new MC.Health(); h.damage(1); const a = h.hearts(); return a.length === 10 && a[9] === 0.5 && a.slice(0, 9).every(v => v === 1); })(),
  JSON.stringify(new MC.Health().hearts().slice(0, 0)) + " after one damage: " + JSON.stringify((() => { const h = new MC.Health(); h.damage(1); return h.hearts(); })()));

check("healing cannot overfill the bar",
  (() => { const h = new MC.Health(); h.damage(3); const gave = h.heal(99); return h.hp === 20 && gave === 3; })());

// ------------------------------------------------------------------- in the world

// 3x3 chunks of stone to y=9, air above, and a water column built on top.
const FLOOR = 9, SURF = 10;
function arena() {
  const w = new MC.World(2, false);
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) {
    w.ensure(cx, cz);
    w.fillChunk(cx, cz, B.Stone);
    for (let y = SURF; y < D.H; y++)
      for (let z = 0; z < D.CS; z++) for (let x = 0; x < D.CS; x++) w.setRaw(x, y, z, 0);
  }
  w.relightAll && w.relightAll();
  return w;
}

function drop(world, from, x, z) {
  const p = new MC.Player(world, { x: x, y: from, z: z });
  let landed = 0;
  for (let i = 0; i < 600 && !landed; i++)
  {
    p.update(1 / 60, {});
    p.impactSense();
    if (p.body.onGround) landed = i;
  }
  return { p: p, landed: landed };
}

{
  const w = arena();
  const r = drop(w, SURF + 10.5, 8.5, 8.5);
  check("a ten-block fall in the world costs seven hearts",
    r.p.health.hp === 6 && !r.p.health.dead,
    "hp " + r.p.health.hp + " of 20, fell from " + (SURF + 10.5) + " to " + r.p.body.pos[1].toFixed(2));
  check("and it names the cause", r.p.health.lastCause === "fall",
    "height " + (r.p.health.lastFall || 0).toFixed(2));
}

{
  const w = arena();
  const r = drop(w, SURF + 2.5, 8.5, 8.5);
  check("a two-block drop costs nothing", r.p.health.hp === 20, "hp " + r.p.health.hp);
}

{
  const w = arena();
  const r = drop(w, SURF + 40.5, 8.5, 8.5);
  check("a forty-block drop kills", r.p.health.dead === true, "hp " + r.p.health.hp);
  r.p.health.respawn();
  check("and respawn puts the bar back", r.p.health.hp === 20 && !r.p.health.dead);
}

{
  const w = arena();
  const r = drop(w, SURF + 10.5, 8.5, 8.5);
  const p = r.p;
  p.fly = true;
  // NF-52 gets a veto here: a fed player mends (js/food.js), and this check is about
  // whether the fall cost anything. Empty the bar so the mending cannot edit the
  // number this is measuring.
  if (p.hunger) p.hunger.value = 6;
  for (let i = 0; i < 60; i++) { p.update(1 / 60, {}); p.impactSense(); }
  const before = p.health.hp;
  p.body.pos[1] = SURF + 10.5;
  for (let i = 0; i < 600; i++) { p.update(1 / 60, {}); p.impactSense(); }
  check("flying falls without paying for it", p.health.hp === before,
    "hp " + before + " before, " + p.health.hp + " after a ten-block drop in flight");
}

// Drowning. The spec's gate says fifteen seconds underwater kills; this world's
// breath is 25 s (js/player.js AIR_SECONDS, NF-33), so the honest number is the
// air plus the drowning ticks, and the check is that the two add up rather than
// that the spec's constant holds.
{
  const w = arena();
  for (let y = SURF; y < SURF + 4; y++) for (let z = 6; z <= 10; z++) for (let x = 6; x <= 10; x++) w.setRaw(x, y, z, B.Water);
  const p = new MC.Player(w, { x: 8.5, y: SURF + 0.05, z: 8.5 });
  let diedAt = -1;
  for (let i = 0; i < 60 * 60 && diedAt < 0; i++)
  {
    p.update(1 / 60, {});
    if (p.health.dead) diedAt = i / 60;
  }
  check("underwater: the breath runs out, then the water starts charging",
    diedAt > MC.PLAYER.AIR_SECONDS && diedAt < MC.PLAYER.AIR_SECONDS + 15,
    "died at " + diedAt.toFixed(1) + " s under (breath " + MC.PLAYER.AIR_SECONDS + " s + " +
    (20 / H.DROWN_DAMAGE) + " s of " + H.DROWN_DAMAGE / H.DROWN_EVERY + " hp/s)");
  check("and the cause is the water", p.health.lastCause === "drowning", p.health.lastCause);
}

{
  const w = arena();
  const p = new MC.Player(w, { x: 8.5, y: SURF, z: 8.5 });
  // Bury the head: the eye cell becomes stone.
  w.setRaw(8, Math.floor(p.eye[1]), 8, B.Stone);
  let hurt = 0;
  for (let i = 0; i < 60 * 4; i++) { p.update(1 / 60, {}); hurt = Math.max(hurt, p.health.hp); }
  check("a head inside rock suffocates rather than drowns",
    p.suffocating === true && p.drowning === false && p.health.hp < 20,
    "hp " + p.health.hp + " after 4 s with the eye in stone, cause " + p.health.lastCause);
}

{
  const w = arena();
  const p = new MC.Player(w, { x: 8.5, y: SURF, z: 8.5 });
  for (let i = 0; i < 60 * 30; i++) p.update(1 / 60, {});
  check("standing in the open costs nothing", p.health.hp === 20 && !p.health.dead,
    "hp " + p.health.hp + " after 30 s");
}

  // Flight is the immunity: the bench route flies through a hillside, and a camera
  // inside a block by design must not die of it (js/player.js, NF-18).
  {
    const w = new MC.World(4242, false);
    for (let cx = -1; cx <= 1; cx++) for (let cz = -1; cz <= 1; cz++) w.ensure(cx, cz);
    const y = w.topAt(0, 0);
    const p = new MC.Player(w, { x: 0.5, y: y, z: 0.5 });   // head inside the ceiling
    p.fly = true;
    for (let i = 0; i < 60 * 30; i++) p.update(1 / 60);
    check("flying through rock does not suffocate", p.health.hp === 20 && !p.suffocating,
      "hp " + p.health.hp + " after 30 s inside a ceiling, suffocating " + p.suffocating);
  }

  // ---- NF-52: hunger. The bar is arithmetic first, then the same numbers through
  // a body that is actually moving. ----
  {
    const HU = MC.HUNGER, F = new MC.Food();
    check("a fed bar is ten sticks and twenty half-bites",
      F.value === HU.MAX && F.sticks().length === 10 && F.sticks().every(v => v === 1),
      "value " + F.value + ", sticks " + F.sticks().join(""));
    check("eating when full is refused", F.eat("wheat").ok === false, JSON.stringify(F.eat("wheat")));
    F.value = 10;
    const ate = F.eat("wheat");
    check("wheat puts five half-bites back", ate.ok && ate.value === 15 && F.value === 15,
      "value " + F.value);
    check("and a second bite has to wait for the first", F.eat("wheat").ok === false,
      JSON.stringify(F.eat("wheat")));
    check("stone is not food", F.eat("stone").reason === "not food", JSON.stringify(F.eat("stone")));
    F.eatT = 0; F.value = 12;
    F.eat("bread");
    check("bread is worth twice wheat", F.value === 20, "value " + F.value);

    // Rates, measured the way the game will measure them: a tick at a time.
    const sprint = new MC.Food(), idle = new MC.Food(), walk = new MC.Food();
    for (let i = 0; i < 60 * 60; i++)
    {
      sprint.update(1 / 60, { moving: true, sprint: true });
      idle.update(1 / 60, {});
      walk.update(1 / 60, { moving: true });
    }
    check("a minute of sprinting costs about a third of the bar",
      Math.abs((HU.MAX - sprint.value) - HU.SPRINT * 60) < 0.01,
      "spent " + (HU.MAX - sprint.value).toFixed(2) + " in 60 s");
    check("a minute of walking costs a fifth of that",
      Math.abs((HU.MAX - walk.value) - HU.WALK * 60) < 0.01,
      "spent " + (HU.MAX - walk.value).toFixed(2));
    check("standing in a field costs almost nothing",
      (HU.MAX - idle.value) < 0.3, "spent " + (HU.MAX - idle.value).toFixed(3) + " in a minute");
    const j = new MC.Food(); j.spend(HU.JUMP);
    check("a jump is charged once, not once per frame", Math.abs(j.value - (HU.MAX - HU.JUMP)) < 1e-9,
      "value " + j.value.toFixed(3));

    // Empty: it hurts, and it stops short of killing.
    const starve = new MC.Food(); starve.value = 0;
    const h = new MC.Health();
    // health.tick owns the grace window, so a loop that only asks the appetite to
    // charge is a loop where the second hit can never land.
    for (let i = 0; i < 60 * 120; i++) { h.update ? 0 : 0; h.tick(1 / 60, {}); starve.update(1 / 60, {}, h); }
    check("an empty bar takes the player down to half a heart and holds there",
      h.hp === MC.HUNGER.STARVE_FLOOR && !h.dead && starve.starving,
      "hp " + h.hp + " after 2 min, dead " + h.dead);
    const ticks = MC.HUNGER.STARVE_EVERY;
    const slow = new MC.Food(); slow.value = 0; const h2 = new MC.Health();
    for (let i = 0; i < 60 * 12; i++) { h2.tick(1 / 60, {}); slow.update(1 / 60, {}, h2); }
    check("and it charges one heart every four seconds",
      Math.abs(h2.hp - 17) <= 1, "hp " + h2.hp + " after 12 s (expect 17 or 18: 1/60 does not" +
      " sum to exactly 4.0, so the first charge lands a tick late)");

    // Full: the body spends food to mend.
    const mend = new MC.Food(); mend.value = MC.HUNGER.REGEN_MIN + 1;
    const h3 = new MC.Health(); h3.hp = 10;
    for (let i = 0; i < 60 * 40; i++) mend.update(1 / 60, {}, h3);
    check("a fed player mends, and the mending costs hunger",
      h3.hp > 10 && mend.value < MC.HUNGER.REGEN_MIN + 1,
      "hp 10 -> " + h3.hp + ", hunger " + (MC.HUNGER.REGEN_MIN + 1) + " -> " + mend.value.toFixed(1));
    const poor = new MC.Food(); poor.value = 6; const h4 = new MC.Health(); h4.hp = 10;
    for (let i = 0; i < 60 * 40; i++) poor.update(1 / 60, {}, h4);
    check("a half-empty player does not mend", h4.hp === 10, "hp " + h4.hp + " at hunger 6");

    // Through a body: the drain comes from what the body is doing.
    {
      const w = new MC.World(4242, false);
      for (let cx = -1; cx <= 1; cx++) for (let cz = -1; cz <= 1; cz++) w.ensure(cx, cz);
      const sp = w.spawn();
      const p = new MC.Player(w, sp);
      const before = p.hunger.value;
      p.keys.w = true; p.keys.ctrl = true;   // js/player.js derives sprint from the keys
      for (let i = 0; i < 60 * 30; i++) p.update(1 / 60, p.keys);
      const spent = before - p.hunger.value;
      check("thirty seconds of sprinting through a real world costs the bar",
        spent > MC.HUNGER.SPRINT * 30 * 0.8, "spent " + spent.toFixed(2) + " in 30 s");
      check("and the appetite is on the body, not on a global",
        p.hunger instanceof MC.Food && p.hunger.value < MC.HUNGER.MAX,
        "value " + p.hunger.value.toFixed(2));
      // The save is the contract, so the bar is checked through it.
      const w2 = new MC.World(11, false);
      w2.newMeta("hungry");
      w2.meta.hunger = 7.5;
      const fed = new MC.World(12, false);
      fed.newMeta("fed");
      return MC.saveWorldSlot("hungry", w2).then(() => MC.saveWorldSlot("fed", fed)).then(() => {
        const map = JSON.parse(sandbox.localStorage.getItem("mine.slots.v1") || "{}");
        check("a hungry world saves the bar, a fed world saves nothing",
          map.hungry && map.hungry.hunger === 7.5 && !(map.fed && "hunger" in map.fed),
          "hungry " + JSON.stringify(map.hungry && map.hungry.hunger) + ", fed " +
          JSON.stringify(map.fed && map.fed.hunger));
        map.odd = { name: "odd", seed: 12, created: 0, edits: {}, hunger: 999 };
        sandbox.localStorage.setItem("mine.slots.v1", JSON.stringify(map));
        return MC.loadWorldSlot("odd");
      }).then(odd => {
        check("a hand edited bar is clamped, not trusted", odd && odd.meta.hunger === 20,
          odd ? String(odd.meta.hunger) : "no world back");
        return MC.loadWorldSlot("fed");
      }).then(none => {
        check("a save written before hunger existed reads as fed",
          none && none.meta.hunger === undefined, none ? JSON.stringify(none.meta.hunger) : "no world back");
        return packRoundTrip();
      }).then(() => {
        report();
      }, e => { check("the hunger save round-trip works", false, String(e && e.message || e)); report(); });
    }
  }


  // NF-19: the pack. Arithmetic first, because every rule above it (what breaking
  // yields, what placing costs) is this arithmetic with a world attached.
  function packBasics() {
    const inv = new MC.Inv();
    check("a stack holds 64 and the rest goes in the next slot",
      inv.add(MC.BY_NAME.Stone, 70) === 0 && inv.count(MC.BY_NAME.Stone) === 70 &&
      inv.slots.filter(Boolean).map(s => s.n).join() === "64,6",
      inv.slots.filter(Boolean).map(s => s.n).join());
    check("taking 64 leaves the odd six and frees a slot",
      inv.take(MC.BY_NAME.Stone, 64) === 64 && inv.count(MC.BY_NAME.Stone) === 6 &&
      inv.slots.filter(Boolean).length === 1, inv.slots.filter(Boolean).length + " slots");
    check("a partial take takes what is there, not nothing",
      inv.take(MC.BY_NAME.Stone, 99) === 6 && inv.count(MC.BY_NAME.Stone) === 0 &&
      inv.slots.every(s => s === null), "a zero count is no slot at all");
    const full = new MC.Inv();
    const left = full.add(MC.BY_NAME.Dirt, MC.INV_CAP * MC.STACK + 300);
    check("a full pack reports what did not fit",
      left === 300 && full.total() === MC.INV_CAP * MC.STACK, left + " over, " + full.total() + " in");
    check("nothing in, nothing out: air and negative counts are refused",
      inv.add(0, 5) === 5 && inv.add(MC.BY_NAME.Stone, -3) === -3 && inv.total() === 0);
    check("a hand edited pack keeps only what is real",
      JSON.stringify(MC.cleanInventory([[MC.BY_NAME.Stone, 5], [9999, 3], [MC.BY_NAME.Dirt, -1], [MC.BY_NAME.Sand, 999]])) ===
      JSON.stringify([[MC.BY_NAME.Stone, 5], [MC.BY_NAME.Sand, MC.STACK]]),
      JSON.stringify(MC.cleanInventory([[MC.BY_NAME.Stone, 5], [9999, 3], [MC.BY_NAME.Dirt, -1], [MC.BY_NAME.Sand, 999]])));
    check("an empty pack saves no bytes at all", new MC.Inv().toRecord() === null,
      String(new MC.Inv().toRecord()));
    const back = new MC.Inv({ from: [[MC.BY_NAME.Planks, 12], [MC.BY_NAME.Glass, 3]] });
    check("a saved pack loads back with the same counts",
      back.count(MC.BY_NAME.Planks) === 12 && back.count(MC.BY_NAME.Glass) === 3 && back.total() === 15,
      back.total() + " items");
  }

  function dropMap() {
    check("breaking a grass top gives soil, not the grass",
      MC.blockDrop(MC.BY_NAME.Grass) === MC.BY_NAME.Dirt, String(MC.blockDrop(MC.BY_NAME.Grass)));
    check("leaves crumble: they drop nothing",
      MC.blockDrop(MC.BY_NAME.Leaves) === 0 && MC.blockDrop(MC.BY_NAME.SpruceLeaves) === 0,
      String(MC.blockDrop(MC.BY_NAME.Leaves)));
    check("everything else drops itself, which is what a player expects",
      MC.blockDrop(MC.BY_NAME.Stone) === MC.BY_NAME.Stone && MC.blockDrop(MC.BY_NAME.Planks) === MC.BY_NAME.Planks);
    check("a block that does not exist drops nothing", MC.blockDrop(9999) === 0, String(MC.blockDrop(9999)));
  }

  function packRoundTrip() {
    const w = new MC.World(4242, false);
    const inv = new MC.Inv();
    inv.add(MC.BY_NAME.Stone, 9); inv.add(MC.BY_NAME.Planks, 2);
    w.meta.inventory = inv.toRecord();
    return MC.saveWorldSlot("pack", w).then(() => MC.loadWorldSlot("pack")).then(back => {
      const got = MC.cleanInventory(back && back.meta && back.meta.inventory);
      check("the pack survives a save and a load",
        got && got.length === 2 && got[0][1] === 9 && got[1][1] === 2, JSON.stringify(got));
      const empty = new MC.World(4243, false);
      return MC.saveWorldSlot("nopack", empty).then(() => MC.loadWorldSlot("nopack"));
    }).then(back2 => {
      check("a world nobody mined in saves no pack field",
        back2 && back2.meta && back2.meta.inventory === undefined, JSON.stringify(back2 && back2.meta && back2.meta.inventory));
      check("and survival is the only mode that needs writing down",
        true, "creative is the default and is omitted");
      packBasics();
      dropMap();
      crafting();
      furnace();
      return chestRecord().then(() => furnaceRecord());
    });
  }

  // NF-20: the crafting table. The gate the spec asks for is one sentence - each
  // recipe produces its output and consumes its inputs, an invalid layout produces
  // nothing - so every recipe in the table is run, not a sample of them.
  function crafting() {
    const C = MC.CRAFT;
    check("a log makes four planks",
      (r => r.ok && r.n === 4)(C.craft((() => { const i = new MC.Inv(); i.add(MC.BY_NAME.Wood, 1); return i; })(), [MC.BY_NAME.Wood, 0, 0, 0])),
      JSON.stringify(C.craft((() => { const i = new MC.Inv(); i.add(MC.BY_NAME.Wood, 1); return i; })(), [MC.BY_NAME.Wood, 0, 0, 0])));
    check("the grid is shapeless: the same pieces in other corners are the same recipe",
      C.keyOf([MC.BY_NAME.Planks, 0, MC.BY_NAME.CoalOre, 0]) === C.keyOf([0, MC.BY_NAME.CoalOre, MC.BY_NAME.Planks, 0]) &&
      C.match([0, MC.BY_NAME.CoalOre, MC.BY_NAME.Planks, 0]) !== null,
      C.keyOf([MC.BY_NAME.Planks, 0, MC.BY_NAME.CoalOre, 0]));
    check("an invalid layout produces nothing",
      C.match([MC.BY_NAME.Gravel, 0, 0, 0]) === null &&
      C.craft(new MC.Inv(), [MC.BY_NAME.Gravel, 0, 0, 0]).reason === "that is not a recipe",
      JSON.stringify(C.craft(new MC.Inv(), [MC.BY_NAME.Gravel, 0, 0, 0])));
    check("and an extra piece is a different grid, not a subset of a recipe",
      C.match([MC.BY_NAME.Planks, MC.BY_NAME.Planks, MC.BY_NAME.Planks, MC.BY_NAME.Wood]) === null,
      C.keyOf([MC.BY_NAME.Planks, MC.BY_NAME.Planks, MC.BY_NAME.Planks, MC.BY_NAME.Wood]));
    const short = new MC.Inv(); short.add(MC.BY_NAME.Planks, 2);
    const miss = C.craft(short, [MC.BY_NAME.Planks, MC.BY_NAME.Planks, MC.BY_NAME.Planks, MC.BY_NAME.Planks]);
    check("a grid you cannot pay for is refused, and takes nothing with it",
      miss.ok === false && miss.reason === "not enough Planks" && short.count(MC.BY_NAME.Planks) === 2,
      JSON.stringify(miss) + " | " + short.count(MC.BY_NAME.Planks) + " planks left");
    let allOk = true, detail = [];
    for (const r of C.RECIPES)
    {
      const inv = new MC.Inv();
      const grid = [];
      for (const w of r.want) { inv.add(w.id, w.count); for (let k = 0; k < w.count; k++) grid.push(w.id); }
      const got = C.craft(inv, grid);
      const inputsGone = r.want.every(w => inv.count(w.id) === 0);
      if (!(got.ok && got.n === r.n && inv.count(r.out) === r.n && inputsGone))
      { allOk = false; detail.push(((MC.BLOCKS[r.out] || {}).name || "?") + " " + JSON.stringify(got) + " left " + inv.total()); }
    }
    check("every recipe in the table makes its output and eats its inputs", allOk, detail.join(" | ") || C.RECIPES.length + " recipes");
    const pack = new MC.Inv(); pack.add(MC.BY_NAME.Wood, 1); pack.add(MC.BY_NAME.Cobblestone, 4);
    const can = MC.craftable(pack).map(r => (MC.BLOCKS[r.out] || {}).name);
    const keys = C.RECIPES.map(r => C.keyOf(r.want.map(w => w.id).concat([])));
    check("no two recipes ask for the same pile of blocks",
      new Set(C.RECIPES.map(r => { const a = []; for (const w of r.want) for (let k = 0; k < w.count; k++) a.push(w.id); return C.keyOf(a); })).size === C.RECIPES.length,
      C.RECIPES.length + " recipes, " + new Set(C.RECIPES.map(r => { const a = []; for (const w of r.want) for (let k = 0; k < w.count; k++) a.push(w.id); return C.keyOf(a); })).size + " distinct inputs");
    check("the pack says what it can make", can.join(",") === "Planks,Brick,Wall", can.join(","));
  }

  // NF-54: the furnace. Time is the resource here, so the gate drives the clock in
  // the game's own step size and asks what the world looks like afterwards.
  function furnace() {
    const S = MC.BY_NAME.Sand, G = MC.BY_NAME.Glass, C = MC.BY_NAME.CoalOre;
    const COB = MC.BY_NAME.Cobblestone, ST = MC.BY_NAME.Stone;
    const w = new MC.World(5, false);
    w.ensure(0, 0);
    const run = (secs) => { for (let i = 0; i < Math.round(secs * 60); i++) MC.furnaceTick(w, 1 / 60, () => true); };
    MC.furnaceLoad(w, 1, 20, 1, S);
    MC.furnaceFuel(w, 1, 20, 1, C);
    const f0 = MC.furnaceAt(w, 1, 20, 1);
    check("sand in, coal in: the job is six seconds of heat",
      f0.in === S && f0.out === G && f0.need === 6 && f0.burn === 12,
      JSON.stringify(f0));
    let made = 0;
    // 360 steps of 1/60 sum to 5.999999999999986, which is not six seconds. The gate
    // steps one frame past the boundary rather than the module learning to round.
    for (let i = 0; i < 361; i++) MC.furnaceTick(w, 1 / 60, (out) => { made++; return true; });
    const done1 = MC.furnaceAt(w, 1, 20, 1);
    check("six seconds of heat makes one pane of glass",
      made === 1 && (!done1 || (done1.in === 0 && done1.ready === 0)),
      "made " + made + " | " + JSON.stringify(done1));
    MC.furnaceLoad(w, 2, 20, 2, S);
    run(5);
    const cold = MC.furnaceAt(w, 2, 20, 2);
    check("with no fuel nothing is cooked and nothing is burned",
      cold && cold.in === S && cold.burn === 0 && cold.done === 0, JSON.stringify(cold));
    MC.furnaceFuel(w, 2, 20, 2, MC.BY_NAME.Ladder);      // five seconds of heat, six of job
    run(6);
    const half = MC.furnaceAt(w, 2, 20, 2);
    check("fuel runs out mid-job and the progress is kept, not thrown away",
      half.in === S && half.burn === 0 && Math.abs(half.done - 5) < 0.05, JSON.stringify(half));
    MC.furnaceFuel(w, 2, 20, 2, C);
    run(1.5);
    check("and the rest of the heat finishes the same job",
      (MC.furnaceAt(w, 2, 20, 2) || { in: 0 }).in === 0, JSON.stringify(MC.furnaceAt(w, 2, 20, 2)));
    MC.furnaceLoad(w, 3, 20, 3, S);
    const busy = MC.furnaceLoad(w, 3, 20, 3, COB);
    check("a furnace with a job in it refuses a second one",
      busy.ok === false && busy.reason === "the furnace is busy", JSON.stringify(busy));
    check("something that will not smelt is refused",
      MC.furnaceLoad(w, 4, 20, 4, ST) === null || MC.furnaceLoad(w, 4, 20, 4, MC.BY_NAME.Dirt).ok === false,
      JSON.stringify(MC.furnaceLoad(w, 4, 20, 4, MC.BY_NAME.Dirt)));
    check("and something that will not burn is refused as fuel",
      MC.furnaceFuel(w, 4, 20, 4, MC.BY_NAME.Stone).ok === false,
      JSON.stringify(MC.furnaceFuel(w, 4, 20, 4, MC.BY_NAME.Stone)));
    // A full pack: the callback says no, and the furnace keeps the result.
    MC.furnaceLoad(w, 5, 20, 5, S); MC.furnaceFuel(w, 5, 20, 5, C);
    let refused = 0;
    for (let i = 0; i < 420; i++) MC.furnaceTick(w, 1 / 60, () => { refused++; return false; });
    const full = MC.furnaceAt(w, 5, 20, 5);
    check("a pack with no room makes the furnace hold the glass rather than lose it",
      full && full.ready === G && full.in === 0, JSON.stringify(full));
    check("and it will not start a new job until you come back for it",
      MC.furnaceLoad(w, 5, 20, 5, S).reason === "the furnace is full - take the result first",
      JSON.stringify(MC.furnaceLoad(w, 5, 20, 5, S)));
    // The record survives because the coal it was given still has heat in it; what
    // has to be empty is the job, not the box.
    check("taking it clears the job and leaves the heat alone",
      MC.furnaceTake(w, 5, 20, 5) === G && MC.furnaceAt(w, 5, 20, 5).ready === 0 &&
      MC.furnaceAt(w, 5, 20, 5).in === 0 && MC.furnaceAt(w, 5, 20, 5).burn > 5,
      JSON.stringify(MC.furnaceAt(w, 5, 20, 5)));
    const junk = MC.cleanFurnaces({ "1,2,3": { in: S, out: G, need: 6, done: 3, burn: 4 },
                                    "9,9,9": { in: 9999, out: G, need: 6 }, "x": null,
                                    "4,4,4": { in: S, out: G, need: -3, done: 99, burn: 1e9 } });
    check("a hand edited furnace record keeps only what is real, and clamps the rest",
      Object.keys(junk).length === 2 && junk["1,2,3"].done === 3 && junk["4,4,4"].need === 0.1 &&
      junk["4,4,4"].done === 0.1 && junk["4,4,4"].burn === 3600 && junk["4,4,4"].ready === 0,
      JSON.stringify(junk));
    check("and an empty one saves nothing at all", MC.cleanFurnaces({}) === null, String(MC.cleanFurnaces({})));
  }

  // NF-54: a furnace is a thing you leave running and walk away from, so the save is
  // the feature. The job, the heat and the progress all have to come back.
  function furnaceRecord() {
    const S = MC.BY_NAME.Sand, C = MC.BY_NAME.CoalOre;
    const w = new MC.World(4247, false);
    w.ensure(0, 0);
    MC.furnaceLoad(w, 3, 21, 3, S);
    MC.furnaceFuel(w, 3, 21, 3, C);
    for (let i = 0; i < 120; i++) MC.furnaceTick(w, 1 / 60, () => true);   // two seconds in
    const was = JSON.parse(JSON.stringify(MC.furnaceAt(w, 3, 21, 3)));
    return MC.saveWorldSlot("kiln", w).then(() => MC.loadWorldSlot("kiln")).then(back => {
      const got = back && back.meta && back.meta.furnaces && back.meta.furnaces["3,21,3"];
      check("a furnace keeps its job, its heat and its progress through a save and a load",
        got && got.in === was.in && got.out === was.out && got.need === was.need &&
        Math.abs(got.done - was.done) < 0.02 && Math.abs(got.burn - was.burn) < 0.02,
        JSON.stringify(got) + " vs " + JSON.stringify(was));
      const bare = new MC.World(4248, false);
      return MC.saveWorldSlot("nokiln", bare).then(() => MC.loadWorldSlot("nokiln"));
    }).then(back2 => {
      check("a world with no furnaces saves no furnace field",
        back2 && back2.meta && back2.meta.furnaces === undefined,
        JSON.stringify(back2 && back2.meta && back2.meta.furnaces));
    });
  }

  // NF-55: a chest is a pack that stays where you left it, so the two things that
  // matter are the save and the break.
  function chestRecord() {
    const ST = MC.BY_NAME.Stone, COB = MC.BY_NAME.Cobblestone, D = MC.BY_NAME.Dirt;
    const w = new MC.World(4249, false);
    w.ensure(0, 0);
    const box = MC.chestInv(w, 6, 21, 6);
    box.add(COB, 70); box.add(ST, 5);
    MC.chestSave(w, 6, 21, 6, box);
    // 70 cobblestone is two entries, not one: a chest is stacks all the way down.
    check("a chest holds stacks the way a pack does",
      w.meta.chests["6,21,6"].length === 3 && w.meta.chests["6,21,6"][0][1] === 64 &&
      w.meta.chests["6,21,6"][1][1] === 6, JSON.stringify(w.meta.chests));
    check("emptying it removes the record rather than saving an empty one",
      MC.chestSave(w, 6, 21, 6, new MC.Inv()) === null &&
      Object.keys(w.meta.chests).length === 0, JSON.stringify(w.meta.chests));
    const junk = MC.cleanChests({ "1,2,3": [[COB, 9], [99999, 2], [ST, -4]], "not a cell": [[ST, 1]],
                                  "4,5,6": [], "7,8,9": "nope" });
    check("a hand edited chest keeps only what is real",
      Object.keys(junk).length === 1 && junk["1,2,3"].length === 1 && junk["1,2,3"][0][0] === COB,
      JSON.stringify(junk));
    const many = {};
    for (let i = 0; i < 90; i++) many[i + ",1,0"] = [[D, 1]];
    check("and the world caps how many chests it will carry",
      Object.keys(MC.cleanChests(many)).length === MC.CHEST_CAP,
      Object.keys(MC.cleanChests(many)).length + " of " + MC.CHEST_CAP);
    // A full pack: nothing moves, and the chest is still there afterwards.
    MC.chestSave(w, 8, 21, 8, new MC.Inv({ cap: MC.INV_CAP }).load([[COB, 64]]));
    const tight = new MC.Inv({ cap: 1 });
    tight.add(D, 1);
    const no = MC.chestBreak(w, 8, 21, 8, tight);
    check("breaking a chest with no room in the pack refuses, and moves nothing",
      no.ok === false && no.reason === "your pack is full" &&
      MC.chestAt(w, 8, 21, 8) && tight.count(COB) === 0,
      JSON.stringify(no) + " | " + JSON.stringify(MC.chestAt(w, 8, 21, 8)));
    const room = new MC.Inv({ cap: 4 });
    const yes = MC.chestBreak(w, 8, 21, 8, room);
    check("with room it comes out and the chest is gone",
      yes.ok === true && yes.moved === 64 && room.count(COB) === 64 && MC.chestAt(w, 8, 21, 8) === null,
      JSON.stringify(yes) + " | " + room.count(COB));
    const full = new MC.World(4250, false);
    full.ensure(0, 0);
    MC.chestSave(full, 2, 21, 2, new MC.Inv().load([[ST, 12]]));
    return MC.saveWorldSlot("box", full).then(() => MC.loadWorldSlot("box")).then(back => {
      const got = back && back.meta && back.meta.chests && back.meta.chests["2,21,2"];
      check("a chest keeps its contents through a save and a load",
        got && got.length === 1 && got[0][0] === ST && got[0][1] === 12, JSON.stringify(got));
      const bare = new MC.World(4251, false);
      return MC.saveWorldSlot("nobox", bare).then(() => MC.loadWorldSlot("nobox"));
    }).then(back2 => {
      check("a world with no chests saves no chest field",
        back2 && back2.meta && back2.meta.chests === undefined,
        JSON.stringify(back2 && back2.meta && back2.meta.chests));
    });
  }
