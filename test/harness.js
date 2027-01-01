/* Shared verdict plumbing for the browser harnesses (T-01 / F-10).

   Before this, every test page printed its own "ok"/"FAIL" words into a <pre> and
   set document.title to something friendly. A broken game and a working one looked
   the same to anything but a human reading the page, and tools/headless.sh exited 0
   either way.

   The contract now:
     H.check(name, cond, detail)  one verdict; counts towards the total
     H.log(...args)               an informational line, never counted
     H.done()                     appends "RESULT PASS|FAIL n", sets document.title
                                  to "PASS" or "FAIL n", and writes the report into
                                  <pre id="o"> if the page has one
   tools/headless.sh reads the title and the RESULT line and exits non-zero on FAIL,
   so test/run-all.sh can gate a whole run on it.

   Load this FIRST in a harness — before js/*.js — because the pages push their
   report lines into H.out as they run.
*/
(function () {
  "use strict";

  var fails = 0, total = 0;
  var out = [];

  function line(s) {
    out.push(s);
    // Keep the <pre> live: a page that hangs or runs out of virtual time still
    // shows how far it got, instead of the placeholder text.
    var pre = document.getElementById("o");
    if (pre) pre.textContent = out.join("\n");
  }

  function check(name, cond, detail) {
    total++;
    var s = (cond ? "ok   " : "FAIL ") + name + (detail === undefined ? "" : " | " + detail);
    line(s);
    if (!cond) fails++;
    return !!cond;
  }

  // Informational lines are not counted as checks — but a line that carries a
  // verdict marker is. The existing pages already write their verdicts inline, as
  // `cond ? "ok" : "FAIL"` or `"FAIL (R6)"`, and rewriting 70 call sites to thread
  // each condition through check() risks breaking the very harness that is supposed
  // to protect the next 20 tasks. Counting the markers keeps every existing verdict
  // counted: a page cannot print FAIL and still exit 0, and the check total stays
  // honest. New checks should still use check(), which states the condition instead
  // of trusting the wording.
  var FAILISH = /\bFAIL\b/, OKISH = /\bok\b/;

  function log() {
    var s = Array.prototype.slice.call(arguments).join(" ");
    line(s);
    if (FAILISH.test(s)) { fails++; total++; }
    else if (OKISH.test(s)) total++;
  }

  function done() {
    line("RESULT " + (fails ? "FAIL " + fails + " of " + total : "PASS " + total) + " checks");
    try { document.title = fails ? "FAIL " + fails : "PASS"; } catch (e) {}
    var pre = document.getElementById("o");
    if (pre) pre.textContent = out.join("\n");
    // A machine-readable handle for anything driving the page from outside.
    window.HARNESS = { fails: fails, total: total, done: true };
    return fails;
  }

  window.H = {
    out: out,
    check: check,
    log: log,
    done: done,
    fails: function () { return fails; },
    total: function () { return total; }
  };

  // Read the WebGL back buffer into a Uint8Array of w*h*4 RGBA. Must be called in
  // the same task as the draw - once the browser composites, readPixels returns
  // zeros. Used by the gates that have to prove something is on screen.
  H.readFrame = function (gl, w, h) {
    const buf = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return buf;
  };

  // Count pixels in a frame from H.readFrame whose colour is within `tol` of rgb.
  H.countColour = function (f, rgb, tol) {
    let n = 0;
    for (let i = 0; i < f.length; i += 4) {
      if (Math.abs(f[i] - rgb[0]) <= tol && Math.abs(f[i + 1] - rgb[1]) <= tol &&
          Math.abs(f[i + 2] - rgb[2]) <= tol) n++;
    }
    return n;
  };

  // Mean Rec.709 luma of a frame from H.readFrame.
  H.luma = function (f) {
    let s = 0;
    for (let i = 0; i < f.length; i += 4) s += 0.2126 * f[i] + 0.7152 * f[i + 1] + 0.0722 * f[i + 2];
    return s / (f.length / 4);
  };
})();
