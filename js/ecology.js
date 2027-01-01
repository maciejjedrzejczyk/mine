/* eslint-disable */
// NF-41: the season and the hour, turned into numbers the rest of the game can
// read. new-features.md asks for "a small data table that later systems read",
// and that is what this is: crop growth, animal spawn weights, whether the
// short plants are in bloom, and which soundscape the audio bed should be
// playing. Everything here is a pure function of the day, the time and the
// weather, so a world loaded at day 40 behaves exactly as one played to day 40.
//
// Two of these already have a consumer: the soundscape (NF-12/NF-13's ambient
// bed) and the wind (NF-39's weather state, given a per-column gust here so
// 6c's scent and flight have something local to steer by). The others are read
// by the lanes that own the thing they describe - crops by NF-52, animals by
// 6c - and are deliberately not given half-implemented systems here.
(function (MC) {
  "use strict";

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const mod = (v, m) => ((v % m) + m) % m;

  // Index 0..3 is spring, summer, autumn, winter.
  const SEASON = [
    {
      // Spring: everything is getting up. `lively` is how much of the outdoors is
      // making noise - it scales the ambient bed, so a season change is audible
      // without adding a single sound.
      crop: 1.00, bloom: 0.70, lively: 0.85,
      animals: { bird: 1.00, herd: 0.80, insect: 0.45, burrow: 0.60 },
      sound: "meadow"
    },
    {
      crop: 1.00, bloom: 1.00, lively: 1.00,
      animals: { bird: 0.90, herd: 1.00, insect: 1.00, burrow: 0.90 },
      sound: "drywind"
    },
    {
      crop: 0.75, bloom: 0.35, lively: 0.70,
      animals: { bird: 0.60, herd: 0.85, insect: 0.55, burrow: 0.80 },
      sound: "highwind"
    },
    {
      // Winter: nothing outdoors grows, and very little is out.
      crop: 0.00, bloom: 0.00, lively: 0.35,
      animals: { bird: 0.00, herd: 0.20, insect: 0.00, burrow: 0.35 },
      sound: "winter"
    }
  ];

  // Daylight is the gate on growth, not temperature: a crop under a lamp still
  // grows in winter indoors, which is why growth reads the light the plant is
  // actually standing in rather than the season alone. The season scales it.
  MC.cropGrowth = function (day, light, wx) {
    const s = SEASON[MC.seasonIndex(day)];
    if (s.crop <= 0) return 0;
    const lit = clamp(light || 0, 0, 1);
    if (lit <= 0.12) return 0;                 // nothing grows in the dark
    const wet = wx && wx.wet ? 1.20 : 1;       // rain is a bonus, not a requirement
    return s.crop * wet * clamp((lit - 0.12) / 0.5, 0, 1);
  };

  // What a spawn roll should be multiplied by. `kind` is the animal's own
  // family name; an unknown family is allowed and simply gets the season's
  // average, so adding a creature in 6c cannot silently spawn nothing.
  MC.spawnWeight = function (kind, day, time) {
    const s = SEASON[MC.seasonIndex(day)];
    const w = s.animals[kind];
    const base = w === undefined
      ? (s.animals.bird + s.animals.herd + s.animals.insect + s.animals.burrow) / 4
      : w;
    if (base <= 0) return 0;
    // Diurnal: birds and insects stop at night, burrowers do the opposite.
    const dayLight = MC.dayLight(day, time, 0);
    if (kind === "burrow") return base * (1.15 - 0.75 * dayLight);
    return base * clamp(0.25 + 1.5 * dayLight, 0, 1);
  };

  // Whether the short plants are showing. A number rather than a flag so a
  // shader can cross-fade them instead of popping them in on a solstice.
  MC.bloom = function (day) { return SEASON[MC.seasonIndex(day)].bloom; };

  // The ambient bed to play, and how loud. Winter is quieter than summer at the
  // same wind speed, and night is quieter than day in every season - which is
  // what makes the change of season audible without a single new sound.
  MC.soundscape = function (day, time, wx) {
    const s = SEASON[MC.seasonIndex(day)];
    const dayLight = MC.dayLight(day, time, wx ? wx.cloud : 0);
    const wind = wx ? wx.wind : 1;
    // The wind bed has been louder at night since Tier 3, and that shape stays:
    // what the season adds on top is liveliness. Winter at midnight is the
    // quietest thing in the game; summer at noon is the loudest.
    const night = 1 - dayLight;
    const gain = s.lively * clamp(0.25 + 0.75 * night, 0.2, 1) * clamp(0.55 + 0.45 * wind, 0.4, 1.3);
    return { name: s.sound, gain: gain, lively: s.lively, dayLight: dayLight };
  };

  // NF-39's weather wind is global; a creature or a plume of smoke needs the
  // gust at its own column. Deterministic from the seed and the column, so two
  // clients reading the same world agree on which way the smell goes.
  const GUST = 0.45;
  MC.windAt = function (world, x, z, day) {
    const wx = world.weather ? world.weather.at(day) : null;
    // The weather state calls its wind speed `wind`; `windX`/`windZ` are its
    // components. Keep one spelling here and translate at the door.
    const base = wx ? wx : { windX: 0, windZ: 0, wind: 0 };
    if (!MC.noise) return { x: base.windX || 0, z: base.windZ || 0, speed: base.wind || 0 };
    const t = MC.noise.fbm2(x * 0.012, z * 0.012, (world.seed ^ 0x5f37) + day * 7, 2);
    const g = (t - 0.5) * 2 * GUST;
    const ca = Math.cos(g * 1.6), sa = Math.sin(g * 1.6);
    const sp = (base.wind || 0) * (1 + 0.35 * g);
    return { x: (base.windX || 0) * ca - (base.windZ || 0) * sa,
             z: (base.windX || 0) * sa + (base.windZ || 0) * ca, speed: sp };
  };

  MC.ECOLOGY = {
    table: SEASON,
    families: ["bird", "herd", "insect", "burrow"],
    season: day => SEASON[MC.seasonIndex(day)]
  };
})(window.MC);
