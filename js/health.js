/* NF-18: health, damage and respawn.
 *
 * This module knows nothing about the world, the player or the screen: it is the
 * arithmetic of being alive, so the rules can be tested without a renderer and
 * reused by creatures (js/entities.js already has its own health field, which
 * stays as it is - a sheep's hit points are not the player's).
 *
 * Health is counted in half-hearts, the way the HUD wants to draw it: 20 units is
 * ten hearts, and a unit is the smallest thing a damage rule can deal.
 */
(function (MC) {
  "use strict";

  const MAX_HP = 20;          // ten hearts
  const FALL_FREE = 3;        // blocks a fall costs nothing
  const HP_PER_BLOCK = 2;     // one heart for every block past that
  const GRAVITY = 26;         // js/player.js: the acceleration a fall reaches here
  const DROWN_DAMAGE = 2;     // one heart
  const DROWN_EVERY = 1.0;    // seconds between drowning ticks
  const SUFFOCATE_DAMAGE = 1; // half a heart, once a second, head in rock
  const INVULN = 0.5;         // seconds of grace after any hit

  // A fall is measured by the speed it was stopped at, because that is what the
  // body reports on landing (js/body.js `landed`). v = sqrt(2 g h) inverts to the
  // height it fell from, which is the number the rule is written against.
  function fallHeight(speed) { return (speed * speed) / (2 * GRAVITY); }

  function fallDamage(distance) {
    if (!(distance > FALL_FREE)) return 0;
    return Math.min(MAX_HP, Math.floor(distance - FALL_FREE) * HP_PER_BLOCK);
  }

  function Health(opts) {
    opts = opts || {};
    this.max = opts.max || MAX_HP;
    this.hp = this.max;
    this.dead = false;
    this.grace = 0;             // seconds of invulnerability left
    this.lastCause = null;
    this.lastAmount = 0;
    this.deaths = 0;
    this.drownT = 0;
    this.suffocateT = 0;
  }

  // Returns the damage actually applied, which is what a HUD flash wants to know:
  // a hit inside the grace window applies nothing and says so with a zero.
  Health.prototype.damage = function (amount, cause) {
    if (this.dead || !(amount > 0) || this.grace > 0) return 0;
    const took = Math.min(this.hp, amount);
    this.hp -= took;
    this.lastCause = cause || "damage";
    this.lastAmount = took;
    this.grace = INVULN;
    if (this.hp <= 0) { this.hp = 0; this.dead = true; this.deaths++; }
    return took;
  };

  Health.prototype.heal = function (amount) {
    if (this.dead || !(amount > 0)) return 0;
    const gave = Math.min(this.max - this.hp, amount);
    this.hp += gave;
    return gave;
  };

  // Time-based rules live here so the caller only has to say what is true: is the
  // head underwater, is it inside a block. The module decides how often that hurts.
  Health.prototype.tick = function (dt, state) {
    if (this.grace > 0) this.grace = Math.max(0, this.grace - dt);
    if (this.dead) return 0;
    state = state || {};
    let hurt = 0;
    if (state.drowning) {
      this.drownT -= dt;
      if (this.drownT <= 0) { this.drownT = DROWN_EVERY; hurt += this.damage(DROWN_DAMAGE, "drowning"); }
    } else this.drownT = 0;
    if (state.suffocating) {
      this.suffocateT -= dt;
      if (this.suffocateT <= 0) { this.suffocateT = 1; hurt += this.damage(SUFFOCATE_DAMAGE, "suffocation"); }
    } else this.suffocateT = 0;
    return hurt;
  };

  // A landing is reported once, by whoever notices it (js/player.js impactSense).
  Health.prototype.land = function (speed) {
    if (this.dead || !(speed > 0)) return 0;
    const h = fallHeight(speed);
    const dmg = fallDamage(h);
    if (!dmg) return 0;
    this.lastFall = h;
    return this.damage(dmg, "fall");
  };

  Health.prototype.respawn = function () {
    this.hp = this.max;
    this.dead = false;
    this.grace = 0;
    this.drownT = 0;
    this.suffocateT = 0;
    this.lastCause = null;
    this.lastAmount = 0;
  };

  // For the HUD: ten slots, each full / half / empty.
  Health.prototype.hearts = function () {
    const out = [];
    for (let i = 0; i < this.max; i += 2)
      out.push(this.hp >= i + 2 ? 1 : (this.hp > i ? 0.5 : 0));
    return out;
  };

  MC.Health = Health;
  MC.fallHeight = fallHeight;
  MC.fallDamage = fallDamage;
  MC.HEALTH = { MAX_HP: MAX_HP, FALL_FREE: FALL_FREE, HP_PER_BLOCK: HP_PER_BLOCK,
                DROWN_DAMAGE: DROWN_DAMAGE, DROWN_EVERY: DROWN_EVERY,
                SUFFOCATE_DAMAGE: SUFFOCATE_DAMAGE, INVULN: INVULN };
})(window.MC = window.MC || {});
