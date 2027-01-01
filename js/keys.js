// NF-17: one table of what every key does.
//
// Until now the bindings lived inside a keydown switch in js/game.js, which meant
// the only way to change one was to edit the game. This file is the whole map: the
// defaults, the shape a saved map may have, and the lookup the switch became. It
// is deliberately free of the DOM and of the game, so test/keys.js can ask hard
// questions about it in node - "can a saved file make two actions share a key",
// "does an old settings file still get the default bindings".
//
// A binding is a chord: an optional run of modifiers in the order Ctrl, Shift, Alt,
// then a KeyboardEvent.code. "KeyW", "Shift+KeyR", "Ctrl+Shift+KeyZ". Codes rather
// than characters, because `code` is layout-independent: a French keyboard's KeyW
// is its KeyZ, and the label on the screen should follow the plastic, not the glyph.
window.MC = window.MC || {};
(function (M) {
  "use strict";

  const MODS = ["Ctrl", "Shift", "Alt"];
  const MAX_PER_ACTION = 4;      // two hands, two shift keys, and no reason for more

  // kind: "hold" feeds player.keys and has press/release semantics; "tap" is a
  // one-shot command. `key` is the name the player module already uses, which is
  // kept because js/player.js and a dozen gates speak it.
  //
  // Digit1-9 (the block bar) is deliberately absent. Decision D6 freezes those
  // semantics: a number always means "the nth block on this page", whatever the
  // rest of the map says. Rebinding them would break the one muscle memory the
  // game has.
  const ACTIONS = [
    { id: "forward", label: "Move forward", kind: "hold", key: "w", def: ["KeyW"] },
    { id: "back", label: "Move back", kind: "hold", key: "s", def: ["KeyS"] },
    { id: "left", label: "Move left", kind: "hold", key: "a", def: ["KeyA"] },
    { id: "right", label: "Move right", kind: "hold", key: "d", def: ["KeyD"] },
    { id: "jump", label: "Jump / swim", kind: "hold", key: "space", def: ["Space"] },
    { id: "sneak", label: "Sneak", kind: "hold", key: "shift", def: ["ShiftLeft", "ShiftRight"] },
    { id: "sprint", label: "Sprint", kind: "hold", key: "ctrl", def: ["ControlLeft", "ControlRight"] },
    { id: "fly", label: "Fly", kind: "tap", def: ["KeyF"] },
    { id: "timeSkip", label: "Skip time", kind: "tap", def: ["KeyT"] },
    { id: "reroll", label: "Re-roll seed", kind: "tap", def: ["Shift+KeyR"] },
    { id: "map", label: "Map", kind: "tap", def: ["KeyN"] },
    { id: "mark", label: "Mark a spot", kind: "tap", def: ["KeyB"] },
    // NF-44b: G feeds the animal you are looking at. G was free, and E/Tab/Q stay
    // reserved for the inventory NF-52 will put there (decision D6).
    { id: "feed", label: "Feed an animal", kind: "tap", def: ["KeyG"] },
    { id: "shear", label: "Shear a sheep", kind: "tap", def: ["KeyC"] },
    { id: "lead", label: "Lead or tie an animal", kind: "tap", def: ["KeyL"] },
    { id: "name", label: "Name an animal", kind: "tap", def: ["KeyJ"] },
    { id: "eat", label: "Eat what is in hand", kind: "tap", def: ["KeyH"] },
    { id: "mode", label: "Creative / survival", kind: "tap", def: ["KeyV"] },
    { id: "mute", label: "Mute audio", kind: "tap", def: ["KeyM"] },
    { id: "undo", label: "Undo", kind: "tap", def: ["Ctrl+KeyZ"] },
    { id: "redo", label: "Redo", kind: "tap", def: ["Ctrl+Shift+KeyZ"] },
    { id: "lastBlock", label: "Last block used", kind: "tap", def: ["KeyQ"] },
    { id: "pageNext", label: "Next block page", kind: "tap", def: ["Digit0"] },
    { id: "pagePrev", label: "Previous block page", kind: "tap", def: ["Minus"] },
    { id: "debug", label: "Debug panel", kind: "tap", def: ["F3"] },
    { id: "hideHud", label: "Hide HUD", kind: "tap", def: ["F1"] },
    { id: "shot", label: "Screenshot", kind: "tap", def: ["F2"] }
  ];

  const BY_ID = {};
  ACTIONS.forEach(a => { BY_ID[a.id] = a; });

  // Escape is not in this table and never will be: it is the one key that has to
  // work while the menu is open, and it is the one key the browser may take.
  const NEVER = { Escape: true };

  const CHORD = /^(?:(?:Ctrl|Shift|Alt)\+)*[A-Za-z][A-Za-z0-9]*$|^(?:(?:Ctrl|Shift|Alt)\+)*F(?:[1-9]|1[0-2])$/;

  function isChord(s) { return typeof s === "string" && CHORD.test(s); }

  // The base code of a chord, without its modifiers.
  function codeOf(chord) { const i = chord.lastIndexOf("+"); return i < 0 ? chord : chord.slice(i + 1); }

  function modsOf(chord) {
    const i = chord.lastIndexOf("+");
    return i < 0 ? [] : chord.slice(0, i).split("+");
  }

  // From a KeyboardEvent (or anything shaped like one) to the chord string.
  // Cmd counts as Ctrl: on a Mac the natural undo is Cmd+Z, and the game should
  // not care which of the two you press. (Ctrl+W stays out of reach either way -
  // the browser eats it before the page sees it, F-19.)
  function chordOf(ev) {
    const code = ev && ev.code;
    if (!code || NEVER[code]) return null;
    let s = "";
    if (ev.ctrlKey || ev.metaKey) s += "Ctrl+";
    if (ev.shiftKey) s += "Shift+";
    if (ev.altKey) s += "Alt+";
    return s + code;
  }

  function defaults() {
    const out = {};
    ACTIONS.forEach(a => { out[a.id] = a.def.slice(); });
    return out;
  }

  // What comes out of localStorage is data, not truth: unknown actions are dropped,
  // a malformed chord is dropped, an action left with nothing gets its default back,
  // and a hold action never keeps a chord - releasing a modifier you never pressed
  // is not a thing the browser reliably reports, so a held action must be one key.
  function clean(rec) {
    const out = {};
    const src = (rec && typeof rec === "object") ? rec : {};
    for (const a of ACTIONS) {
      const list = Array.isArray(src[a.id]) ? src[a.id] : [];
      const keep = [];
      for (const c of list) {
        if (!isChord(c)) continue;
        if (a.kind === "hold" && modsOf(c).length) continue;
        if (keep.indexOf(c) < 0) keep.push(c);
        if (keep.length >= MAX_PER_ACTION) break;
      }
      out[a.id] = keep.length ? keep : a.def.slice();
    }
    return out;
  }

  // Which action this chord belongs to. ACTIONS order, so a conflict resolves the
  // same way every time rather than by property enumeration luck.
  function actionOf(map, chord) {
    if (!chord) return null;
    for (const a of ACTIONS) {
      const list = map && map[a.id];
      if (list && list.indexOf(chord) >= 0) return a.id;
    }
    return null;
  }

  // keyup carries the code and whatever modifiers happen to still be down, which is
  // not the chord that went down. Only unmodified bindings can release a hold, and
  // clean() guarantees a hold action has nothing else.
  function actionOfCode(map, code) {
    if (!code || NEVER[code]) return null;
    for (const a of ACTIONS) {
      const list = map && map[a.id];
      if (list && list.indexOf(code) >= 0) return a.id;
    }
    return null;
  }

  // Every chord claimed by more than one action, for the menu to shout about.
  function conflicts(map) {
    const seen = {}, out = [];
    for (const a of ACTIONS) {
      const list = (map && map[a.id]) || [];
      for (const c of list) {
        if (!seen[c]) seen[c] = [];
        seen[c].push(a.id);
      }
    }
    for (const c of Object.keys(seen)) if (seen[c].length > 1) out.push([c, seen[c]]);
    return out;
  }

  // The menu's whole write path. Refused rather than quietly stealing: if `jump`
  // already owns Space and you press Space at `sneak`, the honest answer is "Space
  // belongs to jump", not "sneak now does nothing".
  function rebind(map, id, chord) {
    const a = BY_ID[id];
    if (!a) return { ok: false, reason: "unknown action" };
    if (!isChord(chord) || NEVER[codeOf(chord)]) return { ok: false, reason: "not a key" };
    if (a.kind === "hold" && modsOf(chord).length)
      return { ok: false, reason: "a held action needs a single key" };
    const owner = actionOf(map, chord);
    if (owner && owner !== id) return { ok: false, reason: "already used", by: owner };
    const list = (map[id] || []).slice();
    if (list.indexOf(chord) < 0) {
      list.push(chord);
      if (list.length > MAX_PER_ACTION) list.shift();     // oldest binding goes first
    }
    map[id] = list;
    return { ok: true, map: map, added: chord };
  }

  function unbind(map, id, chord) {
    const a = BY_ID[id];
    if (!a) return { ok: false, reason: "unknown action" };
    const had = map[id] || [];
    if (had.indexOf(chord) < 0) return { ok: false, reason: "not bound" };
    const list = had.filter(c => c !== chord);
    if (!list.length) return { ok: false, reason: "an action needs one key" };
    map[id] = list;
    return { ok: true, map: map };
  }

  // For the menu: the label a chord gets on a button.
  function pretty(chord) {
    const code = codeOf(chord), mods = modsOf(chord);
    let c = code;
    if (/^Key[A-Z]$/.test(code)) c = code.slice(3);
    else if (/^Digit\d$/.test(code)) c = code.slice(5);
    else if (code === "Space") c = "Space";
    else if (code === "Minus") c = "-";
    else if (code.endsWith("Left")) c = code.slice(0, -4);
    else if (code.endsWith("Right")) c = code.slice(0, -5);
    return mods.concat([c]).join(" + ");
  }

  M.KEYS = {
    ACTIONS, MODS, NEVER, MAX_PER_ACTION,
    defaults, clean, actionOf, actionOfCode, conflicts, rebind, unbind,
    chordOf, codeOf, modsOf, isChord, pretty,
    kindOf: id => (BY_ID[id] ? BY_ID[id].kind : null),
    keyOf: id => (BY_ID[id] ? BY_ID[id].key : null),
    labelOf: id => (BY_ID[id] ? BY_ID[id].label : id)
  };
})(window.MC);
