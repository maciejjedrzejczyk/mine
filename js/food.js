// NF-52: hunger. Pure arithmetic, like js/health.js - no world, no DOM - so the
// rates can be argued about in a test rather than in a play session.
//
// The bar is twenty half-bites (ten drumsticks), the same half-unit the heart bar
// uses, because "one carrot" is not a whole bar and a rule written in whole bites
// would round every food to either nothing or everything.
(function () {
  "use strict";
  const MC = window.MC;

  const MAX = 20;                 // ten drumsticks
  const PASSIVE = 0.004;          // a bite every four minutes of standing still
  const WALK = 0.020;             // per second while moving
  const SPRINT = 0.110;           // sprinting is where hunger actually comes from
  const SWIM = 0.030;
  const JUMP = 0.060;             // per jump, not per second
  const DIG = 0.060;              // per block broken
  const STARVE_EVERY = 4.0;       // hunger empty: one heart every four seconds...
  const STARVE_HP = 1;
  const STARVE_FLOOR = 1;         // ...and it stops at half a heart. Killing a player
                                  // with no food is a difficulty rule (NF-20), not a
                                  // fact about hunger, and it is not scheduled yet.
  const REGEN_MIN = 18;           // fed enough: the body spends hunger to mend
  const REGEN_EVERY = 4.0;
  const REGEN_HP = 1;
  const REGEN_COST = 0.5;
  const EAT_COOLDOWN = 1.2;       // one bite at a time

  // Half-bites restored. Raw things are weak and cooked things are strong; the
  // furnace (NF-54) is what turns the first into the second.
  const FOOD = {
    bread: 10, wheat: 5, carrot: 5, potato: 6, beetroot: 6,
    apple: 4, mushroom: 5, pork: 12, beef: 12, chicken: 8, fish: 8
  };

  function Food(opts) {
    const o = opts || {};
    this.value = typeof o.value === "number" ? MC.clamp(o.value, 0, MAX) : MAX;
    this.eatT = 0;                // cooldown left after a bite
    this.starveT = 0;
    this.regenT = 0;
    this.starving = false;
  }

  // act: {moving, sprint, inWater, jumped} as reported by the body this tick.
  Food.prototype.update = function (dt, act, health) {
    if (!(dt > 0)) return;
    if (this.eatT > 0) this.eatT = Math.max(0, this.eatT - dt);
    let drain = PASSIVE;
    if (act)
    {
      if (act.sprint) drain = SPRINT;
      else if (act.inWater) drain = SWIM;
      else if (act.moving) drain = WALK;
      if (act.jumped) drain += JUMP / dt;       // charged below, see spend()
    }
    this.value = Math.max(0, this.value - drain * dt);
    this.starving = this.value <= 0;
    if (health)
    {
      if (this.value <= 0)
      {
        this.starveT += dt;
        if (this.starveT >= STARVE_EVERY)
        {
          this.starveT = 0;
          if (health.hp > STARVE_FLOOR) health.damage(STARVE_HP, "hunger");
        }
        this.regenT = 0;
      }
      else if (this.value >= REGEN_MIN && health.hp < health.max)
      {
        this.regenT += dt;
        if (this.regenT >= REGEN_EVERY)
        {
          this.regenT = 0;
          health.heal(REGEN_HP);
          this.value = Math.max(0, this.value - REGEN_COST);
        }
      }
      else this.regenT = 0;
    }
  };

  // A jump or a swing is a flat charge, not a rate: the caller says "one happened".
  Food.prototype.spend = function (amount) {
    if (!(amount > 0)) return 0;
    const was = this.value;
    this.value = Math.max(0, this.value - amount);
    return was - this.value;
  };

  Food.prototype.eat = function (kind) {
    if (!kind || FOOD[kind] === undefined) return { ok: false, reason: "not food" };
    if (this.eatT > 0) return { ok: false, reason: "not hungry yet", left: this.eatT };
    if (this.value >= MAX) return { ok: false, reason: "full" };
    const restore = FOOD[kind];
    this.value = Math.min(MAX, this.value + restore);
    this.eatT = EAT_COOLDOWN;
    this.starveT = 0;
    return { ok: true, kind: kind, restore: restore, value: this.value };
  };

  // Ten slots of 1 / 0.5 / 0, filled from the left, like the heart bar.
  Food.prototype.sticks = function () {
    const out = [];
    for (let i = 0; i < MAX / 2; i++)
    {
      const v = this.value - i * 2;
      out.push(v >= 2 ? 1 : v >= 1 ? 0.5 : 0);
    }
    return out;
  };

  Food.prototype.clean = function () {
    return typeof this.value === "number" && isFinite(this.value) && this.value < MAX ? this.value : null;
  };

  MC.Food = Food;
  MC.FOOD = FOOD;
  MC.HUNGER = { MAX: MAX, PASSIVE: PASSIVE, WALK: WALK, SPRINT: SPRINT, SWIM: SWIM, JUMP: JUMP,
                DIG: DIG, STARVE_EVERY: STARVE_EVERY, STARVE_HP: STARVE_HP, STARVE_FLOOR: STARVE_FLOOR,
                REGEN_MIN: REGEN_MIN, REGEN_EVERY: REGEN_EVERY, REGEN_HP: REGEN_HP,
                REGEN_COST: REGEN_COST, EAT_COOLDOWN: EAT_COOLDOWN };
})();
