// NF-17: the key map, in node. node test/keys.js
//
// The map is the one piece of the input layer that can be wrong without anyone
// noticing for a while: a saved file that gives two actions the same key, or an
// old settings file that leaves an action with no key at all. None of that shows up
// as a crash - it shows up three weeks later as "W stopped working". So it is all
// asserted here, against the pure module, before the game agrees to use it.
const fs = require("fs"), path = require("path"), vm = require("vm");
const sandbox = { console, setTimeout, document: { createElement: () => ({}) }, localStorage: {} };
sandbox.window = sandbox; vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", "keys.js"), "utf8"), sandbox,
                { filename: "keys.js" });
const MC = sandbox.MC, K = MC.KEYS;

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

// ---------- the table itself ----------
check("every action has an id, a label, a kind and a default",
  K.ACTIONS.every(a => a.id && a.label && (a.kind === "hold" || a.kind === "tap") &&
                       Array.isArray(a.def) && a.def.length),
  K.ACTIONS.length + " actions");
check("hold actions name the player key the game already speaks",
  K.ACTIONS.filter(a => a.kind === "hold").every(a => a.key),
  K.ACTIONS.filter(a => a.kind === "hold").map(a => a.id + ":" + a.key).join(" "));
check("no action ids repeat",
  new Set(K.ACTIONS.map(a => a.id)).size === K.ACTIONS.length);
check("the block bar's digits stay out of the map (decision D6)",
  !K.ACTIONS.some(a => /^Digit[1-9]$/.test((a.def[0] || ""))),
  K.ACTIONS.filter(a => /^Digit/.test(a.def[0])).map(a => a.id + "=" + a.def[0]).join(" "));
check("Escape is not bindable, and says so",
  K.NEVER.Escape === true && K.chordOf({ code: "Escape" }) === null);

// ---------- defaults are the bindings the game had before ----------
const D = K.defaults();
const want = { forward: "KeyW", back: "KeyS", left: "KeyA", right: "KeyD", jump: "Space",
               sneak: "ShiftLeft", fly: "KeyF", timeSkip: "KeyT", reroll: "Shift+KeyR",
               map: "KeyN", mark: "KeyB", mute: "KeyM", undo: "Ctrl+KeyZ",
               redo: "Ctrl+Shift+KeyZ", lastBlock: "KeyQ", pageNext: "Digit0",
               pagePrev: "Minus", debug: "F3", hideHud: "F1", shot: "F2" };
const wrong = Object.keys(want).filter(id => (D[id] || []).indexOf(want[id]) < 0);
check("the defaults are the bindings the game has always had", wrong.length === 0,
      wrong.map(id => id + " wants " + want[id] + " got " + JSON.stringify(D[id])).join(" | "));
check("the defaults hold no conflict", K.conflicts(D).length === 0,
      JSON.stringify(K.conflicts(D)));
const scratch = K.defaults();
check("defaults() hands out a fresh copy every time",
  (scratch.forward.push("KeyZ"), K.defaults().forward.length === 1),
  "mutated to " + scratch.forward.join(",") + " | fresh is " + JSON.stringify(K.defaults().forward));

// ---------- chords ----------
check("a bare key is its own chord", K.chordOf({ code: "KeyW" }) === "KeyW");
check("modifiers come out in one fixed order",
  K.chordOf({ code: "KeyZ", shiftKey: true, ctrlKey: true }) === "Ctrl+Shift+KeyZ",
  K.chordOf({ code: "KeyZ", shiftKey: true, ctrlKey: true }));
check("the modifier keys themselves are ordinary codes",
  K.chordOf({ code: "ShiftLeft", shiftKey: true }) === "Shift+ShiftLeft",
  K.chordOf({ code: "ShiftLeft", shiftKey: true }));
check("codeOf and modsOf split a chord back apart",
  K.codeOf("Ctrl+Shift+KeyZ") === "KeyZ" &&
  K.modsOf("Ctrl+Shift+KeyZ").join(",") === "Ctrl,Shift" &&
  K.modsOf("KeyW").length === 0);
check("a chord is only a chord",
  !K.isChord("") && !K.isChord("Ctrl+") && !K.isChord("KeyW+KeyS") && !K.isChord(7) &&
  !K.isChord("Ctrl+Shift+") && K.isChord("Alt+F4") && K.isChord("F12"),
  JSON.stringify(["", "Ctrl+", "KeyW+KeyS", 7, "Ctrl+Shift+", "Alt+F4", "F12"].map(K.isChord)));

// ---------- lookup ----------
check("the lookup finds a tap action by its chord", K.actionOf(D, "Ctrl+KeyZ") === "undo");
check("and a hold action too", K.actionOf(D, "Space") === "jump");
check("an unbound chord answers null rather than guessing", K.actionOf(D, "KeyZ") === null);
check("keyup matches on the bare code, not the chord",
  K.actionOfCode(D, "ShiftLeft") === "sneak" && K.actionOfCode(D, "KeyR") === null);
check("a chord with modifiers never releases a hold",
  K.actionOfCode(D, "Shift+ShiftLeft") === null);

// ---------- what a saved file may say ----------
check("an empty or missing record still gets the full default map",
  JSON.stringify(K.clean(null)) === JSON.stringify(D) &&
  JSON.stringify(K.clean({})) === JSON.stringify(D) &&
  JSON.stringify(K.clean({ forward: [] })) === JSON.stringify(D));
check("unknown actions in a file are dropped",
  K.clean({ forward: ["KeyQ"], cheat: ["KeyW"], nope: "x" }).cheat === undefined &&
  K.clean({ forward: ["KeyQ"] }).forward.join(",") === "KeyQ");
check("a malformed chord is dropped, and the action keeps its default",
  K.clean({ jump: ["", "Ctrl+", "Key W", 42, "Space"] }).jump.join(",") === "Space",
  JSON.stringify(K.clean({ jump: ["", "Ctrl+", "Key W", 42, "Space"] }).jump));
check("a hold action never keeps a chord",
  K.clean({ sneak: ["Shift+KeyA"] }).sneak.join(",") === "ShiftLeft,ShiftRight",
  JSON.stringify(K.clean({ sneak: ["Shift+KeyA"] }).sneak));
check("a tap action keeps its chords",
  K.clean({ undo: ["Ctrl+KeyZ"] }).undo.join(",") === "Ctrl+KeyZ");
check("a list is capped, so a file cannot stuff the map",
  K.clean({ fly: ["KeyF", "KeyG", "KeyH", "KeyJ", "KeyK", "KeyL"] }).fly.length === K.MAX_PER_ACTION,
  JSON.stringify(K.clean({ fly: ["KeyF", "KeyG", "KeyH", "KeyJ", "KeyK", "KeyL"] }).fly));
check("clean() is idempotent - a saved map survives a second pass unchanged",
  JSON.stringify(K.clean(K.clean(D))) === JSON.stringify(D));
check("clean() reports the conflicts a file brought with it",
  JSON.stringify(K.conflicts(K.clean({ fly: ["KeyF"], mute: ["KeyF"] }))) ===
  '[["KeyF",["fly","mute"]]]',
  JSON.stringify(K.conflicts(K.clean({ fly: ["KeyF"], mute: ["KeyF"] }))));
check("a conflicted map still resolves, and always the same way",
  K.actionOf({ fly: ["KeyF"], mute: ["KeyF"] }, "KeyF") === "fly" &&
  K.actionOf({ mute: ["KeyF"], fly: ["KeyF"] }, "KeyF") === "fly");

// ---------- the menu's write path ----------
let m = K.defaults();
check("rebinding adds a key the map does not already own",
  K.rebind(m, "forward", "KeyI").ok && m.forward.join(",") === "KeyW,KeyI",
  JSON.stringify(m.forward));
check("the old key keeps working, so a rebind is additive",
  K.actionOf(m, "KeyW") === "forward" && K.actionOf(m, "KeyI") === "forward");
check("rebinding a chord a hold action owns is refused, with the owner named",
  (r => !r.ok && r.reason === "already used" && r.by === "jump")(K.rebind(m, "back", "Space")),
  JSON.stringify(K.rebind(m, "back", "Space")));
check("a hold action cannot be given a chord",
  (r => !r.ok && r.reason === "a held action needs a single key")(K.rebind(m, "sneak", "Ctrl+KeyA")),
  JSON.stringify(K.rebind(m, "sneak", "Ctrl+KeyA")));
check("a tap action can be given a chord",
  K.rebind(m, "undo", "Ctrl+KeyY").ok && m.undo.indexOf("Ctrl+KeyY") >= 0);
check("an unknown action is refused", !K.rebind(m, "launch", "KeyZ").ok);
// NF-44b added G for feeding, and a new default must not collide with an old one.
check("the feed action exists on G, and G belongs to nothing else",
  K.defaults().feed.join() === "KeyG" &&
  K.ACTIONS.filter(a => a.id !== "feed" && (K.defaults()[a.id] || []).indexOf("KeyG") >= 0).length === 0 &&
  K.conflicts(K.defaults()).length === 0,
  JSON.stringify(K.conflicts(K.defaults())));
// NF-19 took V for the creative/survival toggle.
check("the mode toggle exists on V, and V belongs to nothing else",
  K.defaults().mode.join() === "KeyV" &&
  K.ACTIONS.filter(a => a.id !== "mode" && (K.defaults()[a.id] || []).indexOf("KeyV") >= 0).length === 0 &&
  K.conflicts(K.defaults()).length === 0,
  JSON.stringify(K.conflicts(K.defaults())));
check("so is a key that is not a key", !K.rebind(m, "fly", "").ok && !K.rebind(m, "fly", 9).ok);
check("Escape cannot be bound to anything",
  K.ACTIONS.every(a => !K.rebind(m, a.id, "Escape").ok));
check("rebinding the same chord twice does not duplicate it",
  (K.rebind(m, "fly", "KeyU"), K.rebind(m, "fly", "KeyU"), m.fly.filter(c => c === "KeyU").length === 1),
  JSON.stringify(m.fly));
// KeyH/KeyJ/KeyL are taken by feed/name/lead now, so the cap is tested with keys
// that are genuinely free - a chord another action owns is refused, not swapped.
check("the list stays capped as keys are added",
  (["KeyV", "KeyU", "KeyY", "KeyX", "KeyP"].forEach(c => K.rebind(m, "fly", c)),
   m.fly.length === K.MAX_PER_ACTION),
  JSON.stringify(m.fly));
check("an action cannot be left with no key",
  (K.unbind(m, "map", "KeyN"), !K.unbind(m, "map", "KeyN").ok && m.map.length === 1),
  JSON.stringify(m.map));
check("and unbinding a key the action never had is a no, not a wipe",
  (r => r.ok === false && m.mark.join(",") === "KeyB")(K.unbind(m, "mark", "KeyV")),
  JSON.stringify(m.mark));

// ---------- labels ----------
check("a chord reads the way a person would write it",
  K.pretty("KeyW") === "W" && K.pretty("Shift+KeyR") === "Shift + R" &&
  K.pretty("Ctrl+Shift+KeyZ") === "Ctrl + Shift + Z" && K.pretty("Digit0") === "0" &&
  K.pretty("Minus") === "-" && K.pretty("Space") === "Space" &&
  K.pretty("ShiftLeft") === "Shift" && K.pretty("ShiftRight") === "Shift",
  ["KeyW", "Shift+KeyR", "Ctrl+Shift+KeyZ", "Digit0", "Minus", "Space", "ShiftLeft"]
    .map(K.pretty).join(" / "));
// The point of pretty() is that a button never shows a KeyboardEvent code.
check("no default binding is labelled with a raw code",
  K.ACTIONS.every(a => a.def.every(c =>
    !/^(Key[A-Z]|Shift(Left|Right)|Control(Left|Right)|Digit\d|Minus)$/.test(K.pretty(c)))),
  K.ACTIONS.map(a => a.def.map(K.pretty).join("/")).join(" "));

report();
