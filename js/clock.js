/* NF-36: the calendar. Pure functions over (day, time) - no world, no renderer, no
 * game shell - so the sky, the HUD, the save record and a node test can all agree
 * on what time it is. Time itself is a fraction of a day (0 = sunrise in spring);
 * the day number is an integer that only ever goes up. */
(function (MC) {
  "use strict";

  const SEASONS = ["Spring", "Summer", "Autumn", "Winter"];
  const MOON_PHASES = 8;              // new, waxing x3, full, waning x3
  const DAY_MINUTES = 7;              // what the game has always run at
  const MINUTES_MIN = 5, MINUTES_MAX = 40;

  // How much of a day the sun is up, by season. Spring and autumn are the equinoxes
  // and sit at exactly half, which is what the sky did before there were seasons -
  // sunElev() below is bit for bit the old formula on those two days.
  const DAY_LEN = [0.50, 0.62, 0.50, 0.38];

  let seasonDays = 8;                 // days per season; a year is four of them

  function mod(a, n) { const r = a % n; return r < 0 ? r + n : r; }

  MC.SEASONS = SEASONS;
  MC.MOON_PHASES = MOON_PHASES;
  MC.DAY_MINUTES = DAY_MINUTES;

  // 1 to 30 days per season, so a year is 4 to 120 days. At the default 8 a whole
  // year is about 3.7 hours of play.
  MC.setSeasonDays = function (n) {
    seasonDays = MC.clamp(n | 0, 1, 30);
    return seasonDays;
  };
  MC.seasonDays = function () { return seasonDays; };
  MC.yearDays = function () { return seasonDays * 4; };

  // A season lock is applied as an offset to the day number rather than by freezing
  // the counter: the day still ticks, the moon still waxes, only the season holds.
  MC.seasonOffset = function (day, lock) {
    const i = lock | 0;
    if (i < 0 || i > 3) return 0;
    return mod(i - MC.seasonIndex(day), SEASONS.length) * seasonDays;
  };

  MC.seasonIndex = function (day) {
    return Math.floor(mod(day | 0, seasonDays * 4) / seasonDays);
  };
  MC.seasonOf = function (day) { return SEASONS[MC.seasonIndex(day)]; };
  MC.dayOfSeason = function (day) { return mod(day | 0, seasonDays) + 1; };
  MC.dayOfYear = function (day) { return mod(day | 0, seasonDays * 4) + 1; };
  MC.moonPhase = function (day) { return mod(day | 0, MOON_PHASES); };
  // 0 = new, 4 = full, and the lit fraction in between. The moon's brightness in
  // NF-40 reads this.
  MC.moonLit = function (day) {
    return 0.5 - 0.5 * Math.cos(MC.moonPhase(day) / MOON_PHASES * Math.PI * 2);
  };

  // Fraction of the day the sun is up, by season.
  MC.dayLength = function (day) { return DAY_LEN[MC.seasonIndex(day)]; };
  // When the sun crosses the horizon, as a day fraction. Summer rises before the
  // clock rolls over, winter after.
  MC.sunrise = function (day) { return mod(0.25 - MC.dayLength(day) / 2, 1); };
  MC.sunset = function (day) { return mod(MC.sunrise(day) + MC.dayLength(day), 1); };

  // Sun elevation, -1 (deepest night) to 1 (noon). One sine over the daylight
  // window and a matching one through the night, so the sun meets the horizon
  // exactly at sunrise and sunset whatever the season. With dayLength 0.5 this is
  // the same curve the game drew before seasons existed.
  MC.sunElev = function (day, time) {
    const L = MC.dayLength(day);
    const p = mod(time - MC.sunrise(day), 1);
    if (p <= L) return Math.sin(Math.PI * (p / L));
    return -Math.sin(Math.PI * ((p - L) / (1 - L)));
  };
  MC.sunUp = function (day, time) {
    return mod(time - MC.sunrise(day), 1) < MC.dayLength(day);
  };

  // NF-40: how much of the SKY light reaches a surface right now, 0..1. This is the
  // one number the vertex shader needs (uDay): the light field itself stays
  // geometric, because recomputing a 48x48 sky column every tick is not affordable.
  // The sun ramp starts before elev crosses zero, so dawn is already lit at the
  // horizon. Then the moon, which is the only thing outdoors at midnight: a full
  // moon is 0.25 - enough to walk by - and a new moon is nothing at all.
  MC.dayLight = function (day, time, cloud) {
    const sun = MC.clamp(MC.sunElev(day, time) * 1.35 + 0.25, 0, 1);
    const moon = MC.moonLit(day) * 0.25;
    return MC.clamp(Math.max(sun, moon) * (1 - MC.clamp(cloud || 0, 0, 1) * 0.45), 0, 1);
  };
  // How far round the sky the sun has travelled, 0 at sunrise to 1 at sunset, and
  // the same sweep through the night for the moon. env() puts the discs here.
  MC.sunArc = function (day, time) {
    const L = MC.dayLength(day);
    const p = mod(time - MC.sunrise(day), 1);
    return p <= L ? p / L : 1 + (p - L) / (1 - L);
  };

  // "Day 12 · Spring · 14:20" - the HUD line, and what the clock gate compares.
  // ---- the sky palette (NF-37) ----
  // Four seasons of zenith and horizon colour, plus the night pair they fade to.
  // Summer is deeper overhead and hazier at the horizon; autumn goes warm; winter
  // goes pale and bright. The numbers are the whole feature - the renderer just
  // mixes between them by the sun.
  const SKY_ZENITH = [
    [0.44, 0.66, 0.94], [0.32, 0.58, 0.96], [0.42, 0.58, 0.86], [0.56, 0.70, 0.94]
  ];
  const SKY_HORIZON = [
    [0.58, 0.74, 0.90], [0.66, 0.78, 0.88], [0.80, 0.72, 0.64], [0.74, 0.82, 0.92]
  ];
  const SKY_NIGHT_Z = [0.015, 0.025, 0.060];
  const SKY_NIGHT_H = [0.060, 0.085, 0.150];
  MC.SUN_WARM = [1.0, 0.55, 0.30];

  // Fills out.zenith / out.horizon / out.ground / out.glow. The object owns its
  // arrays so a frame costs no allocation (the same rule NF-27 set for env).
  MC.skyPalette = function (day, time, out) {
    const s = MC.seasonIndex(day);
    const elev = MC.sunElev(day, time);
    const sun = elev * 0.5 + 0.5;
    // The colour of the sky arrives faster than the light does, which is what makes
    // a sunrise sky still mostly dark while the horizon is already lit.
    const k = Math.pow(sun, 0.8);
    // Dawn and dusk: the sun near the horizon, in either direction. Zero at noon
    // and zero at midnight, so the glow is only ever a band around sunrise/sunset.
    const dusk = Math.pow(1 - Math.min(1, Math.abs(elev) * 1.6), 3);
    for (let i = 0; i < 3; i++) {
      out.zenith[i] = MC.lerp(SKY_NIGHT_Z[i], SKY_ZENITH[s][i], k);
      out.horizon[i] = MC.lerp(SKY_NIGHT_H[i], SKY_HORIZON[s][i], k) +
        MC.SUN_WARM[i] * dusk * 0.30;
      // Below the horizon the dome fades to a dark haze rather than to black: the
      // ground the player is looking at is not part of the sky, but the band has to
      // end somewhere.
      out.ground[i] = out.horizon[i] * 0.42;
    }
    out.glow = dusk * MC.clamp(sun * 2.2, 0, 1);
    return out;
  };

  MC.clockString = function (day, time) {
    return "Day " + (day | 0) + " \u00b7 " + MC.seasonOf(day) + " \u00b7 " + MC.clockHHMM(time);
  };
  // The clock face is tied to the sun, not to the day fraction: the sun peaks at
  // time 0.25, so 0.25 is 12:00 and time 0 is 06:00. That is what makes the labels
  // agree with the sky - a summer sunrise at 0.94 reads 04:34, a winter one at
  // 0.06 reads 07:26, and the equinox sits at six and six.
  MC.clockHHMM = function (time) {
    const mins = Math.floor(mod(time * 24 + 6, 24) * 60 + 1e-6);   // 14:20 reads 14:20
    const h = Math.floor(mins / 60), m = mins % 60;
    return (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m;
  };

  // The setting is minutes per day; the sim wants a per-second rate.
  MC.dayMinutesToSpeed = function (m) {
    return 1 / (MC.clamp(Number(m) || DAY_MINUTES, MINUTES_MIN, MINUTES_MAX) * 60);
  };

  // ---- NF-38: how warm a column is this season ----
  // The biome map already carries a raw temperature per column (js/gen-core.js
  // keeps it on the biome record). A season shifts the whole map up or down, and
  // altitude takes its own share off. Freezing is a threshold on the result, which
  // is what makes taiga and high ground go white in winter while a desert - whose
  // raw value starts near the hot end - never does, not even in the coldest month.
  const SEASON_SHIFT = [-0.05, 0.16, -0.10, -0.30];   // spring, summer, autumn, winter
  const FREEZE = 0.32;
  const ALT_FROM = 30, ALT_SPAN = 16, ALT_DROP = 0.42;   // the snowline, in height units
  MC.FREEZE = FREEZE;
  MC.SEASON_SHIFT = SEASON_SHIFT;

  MC.seasonTemp = function (rawT, hgt, day) {
    const alt = MC.clamp((hgt - ALT_FROM) / ALT_SPAN, 0, 1) * ALT_DROP;
    return MC.clamp(rawT + SEASON_SHIFT[MC.seasonIndex(day)] - alt, 0, 1);
  };

  // How much of a column's winter actually shows up as snow. Cold is half the
  // story: the same cold that whitens a taiga floor leaves dry ground bare, which
  // is why a desert never does. The biome record already carries the moisture, so
  // the second factor is free.
  MC.snowCover = function (rawT, hgt, day, moist) {
    const cold = MC.clamp((FREEZE - MC.seasonTemp(rawT, hgt, day)) / 0.20, 0, 1);
    const wet = MC.smoothstep(MC.clamp(((moist === undefined ? 0.6 : moist) - 0.42) / 0.16, 0, 1));
    return cold * wet;
  };
  MC.frozen = function (rawT, hgt, day, moist) {
    return MC.snowCover(rawT, hgt, day, moist) >= 0.5;
  };

  // ---- NF-38: what the season does to the colours of the land ----
  // Multiplied into the atlas tiles, not into the vertices: the vertex format is
  // twelve bytes with no spare, and every one of them is spent. A tile is a
  // multiply and a texture upload, and it costs nothing per frame.
  const TILES = { grassTop: 0, grassSide: 1, leaves: 7, spruce: 20 };
  const TINT = [
    // spring: new growth, pale and yellow-green
    { grass: [0.86, 1.00, 0.66], leaves: [0.80, 1.00, 0.62], spruce: [0.92, 1.00, 0.92] },
    // summer: the map at its fullest
    { grass: [0.94, 0.98, 0.86], leaves: [0.92, 0.98, 0.84], spruce: [0.96, 1.00, 0.96] },
    // autumn: grass goes away, oak turns, spruce holds
    { grass: [0.98, 0.84, 0.48], leaves: [1.00, 0.58, 0.26], spruce: [0.94, 1.00, 0.94] },
    // winter: everything dulls towards grey, spruce stays a dark green
    { grass: [0.72, 0.80, 0.86], leaves: [0.52, 0.54, 0.48], spruce: [0.86, 0.96, 0.90] }
  ];
  MC.TINT_TILES = TILES;
  MC.seasonTint = function (day) { return TINT[MC.seasonIndex(day)]; };

  MC.CLOCK = {
    SEASONS, MOON_PHASES, DAY_MINUTES, MINUTES_MIN, MINUTES_MAX, DAY_LEN
  };
})(window.MC);
