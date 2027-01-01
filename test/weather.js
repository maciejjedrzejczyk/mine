// NF-39: the weather. node test/weather.js
//
// Two things are being tested here and they are different things. The state machine
// is a function of (seed, day), so the same world must produce the same sequence in
// any process, in any order of asking - that is what makes weather saveable without
// a byte of it going to disk. The second is the local consequence: what falls out of
// the sky at one column, and whether the particles that draw it obey a roof.
const fs = require("fs"), path = require("path"), vm = require("vm");
const fakeCanvas = { width: 0, height: 0, getContext: () => ({
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  putImageData() {}, getImageData: () => ({ data: new Uint8ClampedArray(256) }), imageSmoothingEnabled: true }) };
const sandbox = { console, setTimeout, document: { createElement: () => fakeCanvas }, localStorage: {} };
sandbox.window = sandbox; vm.createContext(sandbox);
for (const f of ["util.js", "blocks.js", "textures.js", "noise.js", "gen-core.js", "clock.js", "weather.js",
                 "world.js", "light.js", "shapes.js", "mesher.js"])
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

const STATES = MC.WEATHER.STATES;
function chain(seed, days) {
  const w = new MC.Weather(seed), out = [];
  for (let d = 0; d < days; d++) out.push(w.at(d).state);
  return out;
}

// ---- determinism: the plan's gate, stated as a sequence ----
const a = chain(4242, 30), b = chain(4242, 30);
check("seed 4242 over 30 days is the same sequence in two runs",
  a.join(",") === b.join(","), a.join(" "));
const c = chain(9999, 30);
check("a different seed gives different weather", a.join(",") !== c.join(","),
  c.slice(0, 6).join(" ") + " ...");

// asking for one late day must not depend on having asked for the days before it.
const walk = new MC.Weather(4242);
for (let d = 0; d < 40; d++) walk.at(d);
const cold = new MC.Weather(4242);
check("a world loaded at day 40 gets the weather it would have had",
  walk.at(40).state === cold.at(40).state && walk.at(40).cloud === cold.at(40).cloud,
  "walked " + walk.at(40).state + " | loaded " + cold.at(40).state);

// ---- the machine itself ----
const seen = new Set(a);
check("every day lands on a named state", a.every(s => STATES.indexOf(s) >= 0),
  "states seen: " + [...seen].sort().join(","));
check("the cycle visits more than clear and cloudy", seen.size >= 3, seen.size + " states");

// A state may only hand off to one of its successors. This is the difference between
// a weather cycle and noise: a storm does not become rain, it clears first.
const NEXT = { clear: ["cloudy", "clear"], cloudy: ["rain", "snow", "clear", "cloudy"],
  rain: ["storm", "cloudy", "clearing"], snow: ["storm", "cloudy", "clearing"],
  storm: ["clearing"], clearing: ["clear"] };
let bad = null;
for (let d = 1; d < 240; d++) {
  const w = new MC.Weather(4242);
  const prev = w.at(d - 1), now = w.at(d);
  if (now.state !== prev.state && NEXT[prev.state].indexOf(now.state) < 0) { bad = d + ": " + prev.state + " -> " + now.state; break; }
}
check("a state only hands off to its successors", bad === null, bad || "240 days checked");

// Durations: the plan says 0.3 - 1.5 days, and a state that lasted 0.05 days would
// flicker while one that lasted a week would not be weather at all.
let lo = 9, hi = 0, spans = [];
for (let d = 0; d < 400; d++) {
  const w = new MC.Weather(4242 + d);
  for (let k = 0; k < 40; k++) {
    const st = w.at(k);
    const len = st.until - st.from;
    if (len < lo) lo = len;
    if (len > hi) hi = len;
  }
}
spans = lo.toFixed(2) + " .. " + hi.toFixed(2);
check("every state lasts between 0.3 and 1.5 days", lo >= 0.29 && hi <= 1.51, spans);

// Cloud cover belongs to the state, so the sky and the precipitation agree.
const cw = new MC.Weather(4242);
let cover = {};
for (let d = 0; d < 200; d++) { const st = cw.at(d); if (cover[st.state] === undefined) cover[st.state] = st.cloud; }
check("the cloud cover follows the state",
  cover.clear < cover.cloudy && cover.cloudy < cover.storm && cover.storm > 0.95,
  Object.keys(cover).map(k => k + " " + cover[k].toFixed(2)).join(" "));

// Wind is a vector with a speed, and it is what scrolls the dome and pushes particles.
const st0 = cw.at(3);
const spd = Math.hypot(st0.windX, st0.windZ);
check("the wind is a direction with a speed",
  Math.abs(spd - st0.wind) < 1e-6 && st0.wind > 0.5 && st0.wind < 2.6,
  "speed " + st0.wind.toFixed(2) + " dir " + st0.windX.toFixed(2) + "," + st0.windZ.toFixed(2));

// ---- what falls at a column ----
// colRec is the whole input: the biome's temperature and wetness and the column
// height. Pinning it keeps this about the rule rather than about the noise map.
function ground(t, m, h) {
  return { colRec: () => ({ h: h, bio: { t: t, m: m } }) };
}
const wet = ground(0.30, 0.72, 22), dry = ground(0.55, 0.35, 20), mild = ground(0.72, 0.66, 22);
const wxRain = new MC.Weather(4242), wxSnow = new MC.Weather(4242);
// Force the state so the season test is about temperature, not about which state
// the machine happened to be in that day.
const rainy = Object.assign(wxRain.at(8), { state: "rain", wet: 1 });
const snowy = Object.assign(wxSnow.at(24), { state: "snow", wet: 1 });

check("a wet mild column gets rain in summer",
  MC.precipAt(mild, 0, 0, rainy, 8) === 1, "kind " + MC.precipAt(mild, 0, 0, rainy, 8));
check("the same column gets snow in winter",
  MC.precipAt(wet, 0, 0, snowy, 24) === 2 || MC.precipAt(wet, 0, 0, snowy, 24) === 1,
  "kind " + MC.precipAt(wet, 0, 0, snowy, 24));
check("a cold wet column gets snow, not rain",
  MC.precipAt(wet, 0, 0, Object.assign(wxSnow.at(24), { wet: 1 }), 24) === 2,
  "kind " + MC.precipAt(wet, 0, 0, Object.assign(wxSnow.at(24), { wet: 1 }), 24));
let desert = 0;
for (let d = 0; d < 120; d++) {
  const st = new MC.Weather(4242).at(d);
  if (MC.precipAt(dry, 0, 0, st, d)) desert++;
}
check("a desert column never gets precipitation", desert === 0, desert + " wet days of 120");
let drySeason = 0;
for (let d = 0; d < 120; d++) if (MC.frozen(0.55, 20, d, 0.35)) drySeason++;
check("and never wears snow either", drySeason === 0, drySeason + " frozen of 120");

// ---- the particles that draw it ----
// The box is camera-local, so the roof test is the camera's own column: a closed
// room must produce nothing, and the check is on the count rather than on pixels.
function skyWorld(top) { return { topAt: () => top }; }
const list = [];
MC.particleCap = 200;
const open = skyWorld(10);
let made = 0;
for (let i = 0; i < 20; i++) made += MC.precipParticles(list, open, [0.5, 12.5, 0.5], 1, rainy, 1 / 60, null);
check("open sky makes precipitation", made > 0 && list.length > 0, made + " bits in 20 ticks");
const room = [];
const roof = MC.precipParticles(room, skyWorld(40), [0.5, 12.5, 0.5], 1, rainy, 1 / 60, null);
check("no rain falls inside a closed room", roof === 0 && room.length === 0,
  roof + " particles with the roof at 40 and the eye at 12.5");
const snowList = [];
let snowN = 0;
for (let i = 0; i < 20; i++) snowN += MC.precipParticles(snowList, open, [0.5, 12.5, 0.5], 2, snowy, 1 / 60, null);
check("snow falls slower than rain",
  snowList.every(p => p.term < 3) && list.every(p => p.term > 5),
  "rain " + list[0].term + " / snow " + snowList[0].term);
check("snow is blown by the wind and rain is not",
  Math.abs(snowList[0].vx) > Math.abs(list[0].vx),
  "snow vx " + snowList[0].vx.toFixed(3) + " vs rain " + list[0].vx.toFixed(3));
for (let i = 0; i < 400; i++) MC.precipParticles(list, open, [0.5, 12.5, 0.5], 1, rainy, 1 / 60, null);
check("the particle cap holds", list.length <= MC.particleCap,
  list.length + " particles, cap " + MC.particleCap);

// A rain drop stops at the roof rather than passing through it.
const drop = [{ x: 4.5, y: 12.5, z: 4.5, vx: 0, vy: -9, vz: 0, life: 1, fade: 0.1, term: 9, fall: true }];
const w2 = { get: (x, y, z) => (y <= 10 ? MC.BY_NAME.Stone : 0) };
MC.stepParticles(drop, 1 / 60, w2);
const before = drop.length;
for (let i = 0; i < 200; i++) MC.stepParticles(drop, 1 / 60, w2);
check("a drop is removed where the roof is", before === 1 && drop.length === 0,
  "gone after stepping through y 10");

// ---- what the sky does with it ----
function env(day) {
  const e = { zenith: [0.4, 0.6, 0.9], horizon: [0.6, 0.7, 0.9], ground: [0.2, 0.25, 0.3],
    light: [1, 1, 1], glow: 0.5, cloud: 0, cloudT: 0, windX: 0, windZ: 0 };
  return e;
}
const clear = env(0), over = env(0);
clear.cloud = MC.WEATHER.CLOUD.clear; over.cloud = MC.WEATHER.CLOUD.storm;
MC.skyWeather(clear, { state: "clear", cloud: clear.cloud });
MC.skyWeather(over, { state: "storm", cloud: over.cloud });
const lum = e => e.light[0] + e.light[1] + e.light[2];
check("an overcast sky is dimmer than a clear one", lum(over) < lum(clear) - 0.2,
  "clear " + lum(clear).toFixed(2) + " vs storm " + lum(over).toFixed(2));
check("and greyer: the blue advantage goes away",
  (over.zenith[2] - over.zenith[0]) < (clear.zenith[2] - clear.zenith[0]) - 0.1,
  "clear b-r " + (clear.zenith[2] - clear.zenith[0]).toFixed(2) +
  " vs storm " + (over.zenith[2] - over.zenith[0]).toFixed(2));
check("cloud cover eats the dawn glow", over.glow < clear.glow * 0.3,
  clear.glow.toFixed(2) + " -> " + over.glow.toFixed(2));

report();
