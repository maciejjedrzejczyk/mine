// NF-41: the ecology table. node test/ecology.js
//
// This module is data with a few functions over it, so the gate is mostly about
// the shape of that data: does winter really stop growth, do birds really go
// away, and do the numbers stay in the range the consumers will assume. The one
// piece of behaviour here is the wind, which is the only hook with a consumer
// already in the game (NF-39's weather drives the particles with it).
const fs = require("fs"), path = require("path"), vm = require("vm");
const fakeCanvas = { width: 0, height: 0, getContext: () => ({
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(256) }), imageSmoothingEnabled: true }) };
const sandbox = { console, setTimeout, document: { createElement: () => fakeCanvas }, localStorage: {} };
sandbox.window = sandbox; vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "textures.js", "noise.js", "gen-core.js", "clock.js",
                 "weather.js", "ecology.js", "world.js", "light.js", "shapes.js", "mesher.js", "audio.js"])
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), sandbox, { filename: f });
const MC = sandbox.MC;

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

const SEED = 4242;
const seasonDay = k => k * MC.seasonDays();          // one day inside each season
// Halfway between sunrise and sunset, wrapping over midnight - averaging the two
// times is wrong in summer, where sunrise 04:33 and sunset 19:26 average to
// midnight.
const noon = day => (MC.sunrise(day) + MC.dayLength(day) / 2) % 1;

// ---- the table itself ------------------------------------------------------
check("the table has one row per season, and the families are named",
  MC.ECOLOGY.table.length === 4 && MC.ECOLOGY.families.length === 4,
  MC.ECOLOGY.families.join("/"));
check("every weight in the table is a number between 0 and 1.3",
  MC.ECOLOGY.table.every(s => MC.cropGrowth(0, 1, null) >= 0 &&
    MC.ECOLOGY.families.every(k => typeof s.animals[k] === "number" &&
      s.animals[k] >= 0 && s.animals[k] <= 1.3) &&
    s.lively > 0 && s.lively <= 1.3),
  MC.ECOLOGY.table.map(s => s.lively.toFixed(2)).join(","));

// ---- crops -----------------------------------------------------------------
// The plan's gate line: in winter, crop growth is 0.
const winter = seasonDay(3), summer = seasonDay(1);
check("in winter, crop growth is 0",
  MC.cropGrowth(winter, 1, null) === 0 && MC.cropGrowth(winter, 0.2, null) === 0,
  "winter " + MC.cropGrowth(winter, 1, null) + " at full light");
check("and the season is the only thing making it zero",
  MC.cropGrowth(summer, 1, null) > 0.9 && MC.cropGrowth(seasonDay(0), 1, null) > 0.9,
  "summer " + MC.cropGrowth(summer, 1, null).toFixed(2) +
  ", spring " + MC.cropGrowth(seasonDay(0), 1, null).toFixed(2));
check("nothing grows in the dark, whatever the season",
  MC.cropGrowth(summer, 0, null) === 0 && MC.cropGrowth(summer, 0.1, null) === 0 &&
  MC.cropGrowth(summer, 0.9, null) > 0.9,
  "summer: light 0 -> 0, 0.1 -> 0, 0.9 -> " + MC.cropGrowth(summer, 0.9, null).toFixed(2));
check("rain is a bonus and not a requirement",
  MC.cropGrowth(summer, 0.9, { wet: 1 }) > MC.cropGrowth(summer, 0.9, { wet: 0 }),
  "dry " + MC.cropGrowth(summer, 0.9, { wet: 0 }).toFixed(2) +
  ", wet " + MC.cropGrowth(summer, 0.9, { wet: 1 }).toFixed(2));
check("autumn is a thinner harvest than summer",
  MC.cropGrowth(seasonDay(2), 1, null) < MC.cropGrowth(summer, 1, null),
  "autumn " + MC.cropGrowth(seasonDay(2), 1, null).toFixed(2) +
  " vs summer " + MC.cropGrowth(summer, 1, null).toFixed(2));

// ---- animals ---------------------------------------------------------------
// The other half of the plan's gate line: in winter the bird weight is 0.
check("in winter, the bird spawn weight is 0",
  MC.spawnWeight("bird", winter, noon(winter)) === 0,
  "bird in winter at noon: " + MC.spawnWeight("bird", winter, noon(winter)));
check("and in spring it is the loudest thing in the table",
  MC.spawnWeight("bird", seasonDay(0), noon(seasonDay(0))) >= 0.9,
  "spring bird " + MC.spawnWeight("bird", seasonDay(0), noon(seasonDay(0))).toFixed(2));
check("insects follow the same rule",
  MC.spawnWeight("insect", winter, noon(winter)) === 0 &&
  MC.spawnWeight("insect", summer, noon(summer)) > 0.9,
  "winter 0, summer " + MC.spawnWeight("insect", summer, noon(summer)).toFixed(2));
check("the day changes the weight without changing the season",
  MC.spawnWeight("bird", summer, 0.25) >= 3.5 * MC.spawnWeight("bird", summer, 0.75),
  // The diurnal factor bottoms out at 0.25 and caps at 1, so four times is the
  // ceiling the table allows - ask for three and a half, not more than the max.
  "noon " + MC.spawnWeight("bird", summer, 0.25).toFixed(2) +
  ", midnight " + MC.spawnWeight("bird", summer, 0.75).toFixed(2));
check("burrowers run the other way, so something is awake at night",
  MC.spawnWeight("burrow", summer, 0.75) > MC.spawnWeight("burrow", summer, 0.25),
  "midnight " + MC.spawnWeight("burrow", summer, 0.75).toFixed(2) +
  ", noon " + MC.spawnWeight("burrow", summer, 0.25).toFixed(2));
check("an unknown family gets the season average instead of nothing",
  MC.spawnWeight("wyvern", seasonDay(0), 0.25) > 0.5 &&
  MC.spawnWeight("wyvern", winter, 0.25) < 0.5,
  "spring " + MC.spawnWeight("wyvern", seasonDay(0), 0.25).toFixed(2) +
  ", winter " + MC.spawnWeight("wyvern", winter, 0.25).toFixed(2));

// ---- bloom -----------------------------------------------------------------
check("the short plants are hidden in winter and out in summer",
  MC.bloom(winter) === 0 && MC.bloom(summer) === 1,
  "winter " + MC.bloom(winter) + ", summer " + MC.bloom(summer) +
  ", spring " + MC.bloom(seasonDay(0)) + ", autumn " + MC.bloom(seasonDay(2)));

// ---- soundscape ------------------------------------------------------------
const wxOf = day => new MC.Weather(SEED).at(day);
check("winter is quieter than summer at the same hour",
  MC.soundscape(winter, 0.25, { cloud: 0, wind: 1 }).gain <
  MC.soundscape(summer, 0.25, { cloud: 0, wind: 1 }).gain,
  "winter " + MC.soundscape(winter, 0.25, { cloud: 0, wind: 1 }).gain.toFixed(3) +
  " vs summer " + MC.soundscape(summer, 0.25, { cloud: 0, wind: 1 }).gain.toFixed(3));
check("and night is louder than day, which is the shape the bed has always had",
  MC.soundscape(summer, 0.75, { cloud: 0, wind: 1 }).gain >
  MC.soundscape(summer, 0.25, { cloud: 0, wind: 1 }).gain,
  "midnight " + MC.soundscape(summer, 0.75, { cloud: 0, wind: 1 }).gain.toFixed(3) +
  ", noon " + MC.soundscape(summer, 0.25, { cloud: 0, wind: 1 }).gain.toFixed(3));
check("the gain stays inside 0..1.3 so the audio bed never clips",
  [0, 1, 2, 3].every(k => [0.25, 0.75].every(t => {
    const g = MC.soundscape(seasonDay(k), t, { cloud: 1, wind: 2 }).gain;
    return g >= 0 && g <= 1.3;
  })),
  "worst " + Math.max(...[0, 1, 2, 3].map(k => MC.soundscape(seasonDay(k), 0.75, { cloud: 0, wind: 2 }).gain)).toFixed(3));
check("each season names a soundscape the audio layer knows",
  MC.ECOLOGY.table.every(s => MC.AMBIENCE[s.sound] || s.sound === "winter"),
  MC.ECOLOGY.table.map(s => s.sound).join("/"));

// ---- wind ------------------------------------------------------------------
const w = new MC.World(SEED, false);
w.weather = new MC.Weather(SEED);   // game.js attaches this on world adopt; a bare World has none
const wa = MC.windAt(w, 40, 60, 12), wb = MC.windAt(w, 40, 60, 12);
check("the wind at a column is the same every time it is asked",
  wa.x === wb.x && wa.z === wb.z && wa.speed === wb.speed,
  wa.x.toFixed(3) + "," + wa.z.toFixed(3) + " at speed " + wa.speed.toFixed(3));
check("two columns in a storm blow roughly the same way, not exactly",
  (() => {
    const a = MC.windAt(w, 40, 60, 12), b = MC.windAt(w, 44, 63, 12);
    const dot = (a.x * b.x + a.z * b.z) / Math.max(1e-6, Math.hypot(a.x, a.z) * Math.hypot(b.x, b.z));
    return dot > 0.5 && (Math.abs(a.x - b.x) > 1e-4 || Math.abs(a.z - b.z) > 1e-4);
  })(),
  (() => {
    const a = MC.windAt(w, 40, 60, 12), b = MC.windAt(w, 44, 63, 12);
    const dot = (a.x * b.x + a.z * b.z) / Math.max(1e-6, Math.hypot(a.x, a.z) * Math.hypot(b.x, b.z));
    return "cos " + dot.toFixed(3);
  })());
check("a far column can blow a different way entirely",
  (() => {
    const a = MC.windAt(w, 40, 60, 12), b = MC.windAt(w, 900, -700, 12);
    return Math.abs(a.x - b.x) > 0.05 || Math.abs(a.z - b.z) > 0.05;
  })(),
  (() => {
    const a = MC.windAt(w, 40, 60, 12), b = MC.windAt(w, 900, -700, 12);
    return a.x.toFixed(2) + "," + a.z.toFixed(2) + " vs " + b.x.toFixed(2) + "," + b.z.toFixed(2);
  })());
check("the gust is built on the weather's wind, not beside it",
  (() => {
    const wx = new MC.Weather(SEED).at(12);
    const a = MC.windAt(w, 40, 60, 12);
    return Math.abs(Math.hypot(a.x, a.z) - wx.wind) < wx.wind * 0.5;
  })(),
  "weather " + new MC.Weather(SEED).at(12).wind.toFixed(2) +
  ", column " + Math.hypot(MC.windAt(w, 40, 60, 12).x, MC.windAt(w, 40, 60, 12).z).toFixed(2));

report();
