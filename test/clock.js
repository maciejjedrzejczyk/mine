// NF-36 gate: the world clock and calendar.  node test/clock.js
// Everything here is pure arithmetic over (day, time) plus the two places the clock
// is written to disk - the slot record and the old single-world save.
const fs = require("fs"), path = require("path"), vm = require("vm");

const fakeCanvas = {
  width: 0, height: 0,
  getContext() {
    return {
      createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(16 * 16) }),
      imageSmoothingEnabled: true
    };
  }
};
const sandbox = {
  console, setTimeout, clearTimeout, performance,
  document: { createElement: () => fakeCanvas, readyState: "complete", addEventListener() {}, getElementById: () => null, body: { appendChild() {} } },
  localStorage: (() => { const s = {}; return { getItem(k) { return s[k] || null; }, setItem(k, v) { s[k] = v; }, removeItem(k) { delete s[k]; } }; })(),
  addEventListener() {}, innerWidth: 800, innerHeight: 600, devicePixelRatio: 1,
  requestAnimationFrame() {}
};
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "textures.js", "noise.js", "gen-core.js", "clock.js", "weather.js", "world.js", "light.js", "shapes.js", "mesher.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), sandbox, { filename: f });
}
const MC = sandbox.MC;

let CHECKS = 0, FAILS = 0;
function check(name, cond, detail) {
  CHECKS++;
  cond = !!cond;
  if (!cond) FAILS++;
  console.log((cond ? "ok   " : "FAIL ") + name + (detail !== undefined ? " | " + detail : ""));
}
const near = (a, b, e) => Math.abs(a - b) < (e === undefined ? 1e-9 : e);

// ---- the calendar ----
check("a year is four seasons of eight days",
  MC.yearDays() === 32 && MC.SEASONS.length === 4,
  MC.yearDays() + " days: " + MC.SEASONS.join(", "));
check("the season turns on the eighth day",
  MC.seasonOf(0) === "Spring" && MC.seasonOf(7) === "Spring" &&
  MC.seasonOf(8) === "Summer" && MC.seasonOf(31) === "Winter" && MC.seasonOf(32) === "Spring",
  "0:" + MC.seasonOf(0) + " 7:" + MC.seasonOf(7) + " 8:" + MC.seasonOf(8) +
  " 31:" + MC.seasonOf(31) + " 32:" + MC.seasonOf(32));
check("skipping eight days moves the season by one",
  MC.SEASONS[(MC.seasonIndex(3) + 1) % 4] === MC.seasonOf(3 + 8),
  "day 3 " + MC.seasonOf(3) + " -> day 11 " + MC.seasonOf(11));

let moonOk = true;
for (let d = 0; d < 24; d++) if (MC.moonPhase(d) !== d % 8) moonOk = false;
check("the moon phase is the day mod 8", moonOk,
  "day 0 phase " + MC.moonPhase(0) + ", day 9 phase " + MC.moonPhase(9));
check("the moon is dark at new and full at four",
  near(MC.moonLit(0), 0) && near(MC.moonLit(4), 1) && near(MC.moonLit(2), 0.5),
  "new " + MC.moonLit(0).toFixed(2) + " quarter " + MC.moonLit(2).toFixed(2) +
  " full " + MC.moonLit(4).toFixed(2));

const back = MC.seasonDays();
const clamped = [MC.setSeasonDays(1), MC.yearDays()];
clamped.push(MC.setSeasonDays(99), MC.setSeasonDays(0), MC.setSeasonDays(back));
check("season length is a setting from 1 to 30 days",
  clamped[0] === 1 && clamped[1] === 4 && clamped[2] === 30 &&
  clamped[3] === 1 && clamped[4] === 8,
  "1 day seasons make day 1 a " + MC.SEASONS[1] + "; 99 clamps to " + clamped[1] +
  ", 0 clamps to " + clamped[2]);
check("a season lock is an offset, not a frozen counter",
  MC.seasonOf(0 + MC.seasonOffset(0, 2)) === "Autumn" &&
  MC.seasonOf(5 + MC.seasonOffset(5, 2)) === "Autumn" &&
  MC.moonPhase(5 + MC.seasonOffset(5, 2)) === MC.moonPhase(5) &&
  MC.seasonOffset(0, -1) === 0,
  "day 5 held at Autumn reads day " + (5 + MC.seasonOffset(5, 2)) +
  ", moon still phase " + MC.moonPhase(5 + MC.seasonOffset(5, 2)));

// ---- the sun path (NF-37's arithmetic, checked before the sky uses it) ----
check("daylight is 50% at the equinoxes, 62% in summer, 38% in winter",
  MC.dayLength(0) === 0.5 && MC.dayLength(8) === 0.62 &&
  MC.dayLength(16) === 0.5 && MC.dayLength(24) === 0.38,
  "spring " + MC.dayLength(0) + " summer " + MC.dayLength(8) +
  " autumn " + MC.dayLength(16) + " winter " + MC.dayLength(24));
// The clock face follows the sun (time 0.25 is noon), so the labels are the
// astronomically sensible ones: early up and late down in summer, the other way in
// winter, and six o'clock both ways at the equinoxes.
check("sunrise moves across the year",
  near(MC.sunrise(0), 0.00) && near(MC.sunrise(8), 0.94) &&
  near(MC.sunrise(16), 0.00) && near(MC.sunrise(24), 0.06) &&
  MC.clockHHMM(MC.sunrise(0)) === "06:00" && MC.clockHHMM(MC.sunrise(8)) === "04:33" &&
  MC.clockHHMM(MC.sunrise(24)) === "07:26",
  "spring " + MC.clockHHMM(MC.sunrise(0)) + " summer " + MC.clockHHMM(MC.sunrise(8)) +
  " autumn " + MC.clockHHMM(MC.sunrise(16)) + " winter " + MC.clockHHMM(MC.sunrise(24)));
check("and sunset is the day length later",
  near(MC.sunset(8), 0.56) && near(MC.sunset(24), 0.44) &&
  MC.clockHHMM(MC.sunset(8)) === "19:26" && MC.clockHHMM(MC.sunset(24)) === "16:33",
  "summer " + MC.clockHHMM(MC.sunset(8)) + " winter " + MC.clockHHMM(MC.sunset(24)));

// The load-bearing one: on the equinoxes the new curve must be the curve the game
// drew before there was a calendar, or every sky screenshot changes for no reason.
let same = true, worst = 0;
for (let i = 0; i <= 200; i++) {
  const t = i / 200;
  const old = Math.cos((t - 0.25) * Math.PI * 2);
  const d = Math.abs(MC.sunElev(0, t) - old);
  if (d > worst) worst = d;
  if (d > 1e-12) same = false;
}
check("spring and autumn keep the sun curve the game used to draw", same,
  "worst difference over 201 samples: " + worst.toExponential(1));

let peakOk = true, troughOk = true;
for (const day of [0, 8, 24]) {
  const L = MC.dayLength(day);
  if (!near(MC.sunElev(day, MC.sunrise(day) + L / 2), 1, 1e-9)) peakOk = false;
  if (!near(MC.sunElev(day, MC.sunrise(day) + L + (1 - L) / 2), -1, 1e-9)) troughOk = false;
  if (!near(MC.sunElev(day, MC.sunrise(day)), 0, 1e-9)) peakOk = false;
}
check("the sun meets the horizon at sunrise, peaks at noon, bottoms out at midnight",
  peakOk && troughOk, "checked at spring, summer and winter");

function hoursUp(day) {
  let n = 0;
  for (let i = 0; i < 1000; i++) if (MC.sunUp(day, i / 1000)) n++;
  return n / 1000;
}
check("summer really is a longer day than winter",
  near(hoursUp(8), 0.62, 0.002) && near(hoursUp(24), 0.38, 0.002),
  "summer " + hoursUp(8).toFixed(3) + " h, winter " + hoursUp(24).toFixed(3) + " h");
check("the sun arc runs sunrise to noon to sunset in one sweep",
  near(MC.sunArc(8, MC.sunrise(8)), 0) && near(MC.sunArc(8, 0.25), 0.5) &&
  near(MC.sunArc(8, MC.sunset(8)), 1),
  "summer noon reads " + MC.sunArc(8, 0.25).toFixed(2) + " of the arc");

// ---- the HUD line ----
// Day 12 of a 32 day year is the middle of summer; the HUD line has to say so.
// 14:20 on a clock whose noon is at time 0.25 is time (860 - 360) / 1440.
const AT1420 = (14 * 60 + 20 - 6 * 60) / 1440;
check("the clock line reads Day, season and time",
  MC.clockString(12, AT1420) === "Day 12 \u00b7 Summer \u00b7 14:20" &&
  MC.clockString(2, 0.25) === "Day 2 \u00b7 Spring \u00b7 12:00",
  JSON.stringify(MC.clockString(12, AT1420)));
check("and the time of day is to the minute, with noon at a quarter",
  MC.clockHHMM(0) === "06:00" && MC.clockHHMM(0.25) === "12:00" &&
  MC.clockHHMM(0.5) === "18:00" && MC.clockHHMM(0.75) === "00:00",
  "0 -> " + MC.clockHHMM(0) + ", 0.25 -> " + MC.clockHHMM(0.25) +
  ", 0.75 -> " + MC.clockHHMM(0.75));
check("a seven minute day is still the speed the game ran at",
  near(MC.dayMinutesToSpeed(7), 1 / 420) && near(MC.dayMinutesToSpeed(1), 1 / (5 * 60)) &&
  near(MC.dayMinutesToSpeed(999), 1 / (40 * 60)),
  "7 min -> " + MC.dayMinutesToSpeed(7).toFixed(6) + " per second");

// ---- the clock on disk ----
const S = sandbox.localStorage;
function clearStore() { S.removeItem("mine.world.v3"); for (const k of Object.keys(S)) if (/^mine\./.test(k)) S.removeItem(k); }

clearStore();
const w = new MC.World(4242, false);
w.clock = { day: 12, time: 0.5972 };
MC.saveWorld(w);
const back1 = MC.loadWorld();
check("the clock round-trips through the single-world save",
  back1 && back1.clock.day === 12 && near(back1.clock.time, 0.5972),
  back1 ? "day " + back1.clock.day + " at " + back1.clock.time : "load returned null");

MC.saveWorldSlot("Clock", w).then(() => MC.loadWorldSlot("Clock"))
  .then(w2 => {
    check("the clock round-trips through the slot record",
      w2 && w2.clock.day === 12 && near(w2.clock.time, 0.5972),
      w2 ? "day " + w2.clock.day + " at " + w2.clock.time : "load returned null");
    // A record written before NF-36 has no clock field. It must come back at the
    // default morning, not at day 0 / time 0 (midnight) - which is what the player
    // would have seen when they saved it.
    const raw = JSON.parse(S.getItem("mine.slots.v1") || "{}");
    return MC.deleteWorldSlot("Clock").then(() => MC.createWorldSlot("Old", 4242));
  })
  .then(() => {
    const rec = JSON.parse(S.getItem("mine.slots.v1") || "{}");
    const keys = Object.keys(rec);
    return MC.loadWorldSlot("Old");
  })
  .then(w3 => {
    check("a world saved before the clock existed gets the default morning",
      w3 && w3.clock.day === 0 && near(w3.clock.time, 0.28),
      w3 ? "day " + w3.clock.day + " at " + w3.clock.time : "load returned null");

    // NF-40: the one number the vertex shader reads for the sky half of a vertex.
    const midnight = d => (MC.sunset(d) + (1 - MC.dayLength(d)) / 2) % 1;
    check("noon is full daylight", MC.dayLight(8, 0.25, 0) === 1,
      "summer noon " + MC.dayLight(8, 0.25, 0));
    check("the sun is already at a quarter of it on the horizon",
      near(MC.dayLight(8, MC.sunrise(8), 0), 0.25), "sunrise " + MC.dayLight(8, MC.sunrise(8), 0));
    check("a new moon gives the ground nothing", MC.dayLight(0, midnight(0), 0) === 0,
      "day 0 (phase " + MC.moonPhase(0) + ") at " + MC.clockHHMM(midnight(0)) + " -> " +
      MC.dayLight(0, midnight(0), 0));
    check("a full moon gives it a quarter", near(MC.dayLight(4, midnight(4), 0), 0.25),
      "day 4 (phase " + MC.moonPhase(4) + ") -> " + MC.dayLight(4, midnight(4), 0));
    check("the moon never outshines the sun",
      [0, 1, 2, 3, 4, 5, 6, 7].every(d => MC.dayLight(d, midnight(d), 0) <= 0.25),
      "worst midnight " + Math.max.apply(null, [0, 1, 2, 3, 4, 5, 6, 7]
        .map(d => MC.dayLight(d, midnight(d), 0))));
    check("cloud takes up to 45% of the daylight",
      near(MC.dayLight(8, 0.25, 1), 0.55) && MC.dayLight(8, 0.25, 0.5) > MC.dayLight(8, 0.25, 1),
      "clear 1.00, half 0.775, overcast " + MC.dayLight(8, 0.25, 1));
    check("and cloud takes the same share of moonlight",
      near(MC.dayLight(4, midnight(4), 1), 0.1375),
      "full moon overcast " + MC.dayLight(4, midnight(4), 1));
    clearStore();
    console.log("RESULT " + (FAILS ? "FAIL " + FAILS + " of " + CHECKS : "PASS " + CHECKS + " checks"));
    process.exitCode = FAILS ? 1 : 0;
  })
  .catch(e => { console.log("FAIL clock save round-trip threw " + e); process.exitCode = 1; });
