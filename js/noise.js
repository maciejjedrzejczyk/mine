/* MINE — value noise + fBm for terrain. */
window.MC = window.MC || {};
(function (MC) {
  "use strict";

  function value2(x, y, seed) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const a = MC.hash2(xi, yi, seed),
          b = MC.hash2(xi + 1, yi, seed),
          c = MC.hash2(xi, yi + 1, seed),
          d = MC.hash2(xi + 1, yi + 1, seed);
    const u = MC.smoothstep(xf), v = MC.smoothstep(yf);
    return MC.lerp(MC.lerp(a, b, u), MC.lerp(c, d, u), v);
  }

  function fbm2(x, y, seed, octaves, freq) {
    let sum = 0, amp = 1, norm = 0, f = freq || 1;
    for (let i = 0; i < octaves; i++) {
      sum += value2(x * f, y * f, seed + i * 977) * amp;
      norm += amp;
      amp *= 0.5;
      f *= 2;
    }
    return sum / norm;
  }

  function value3(x, y, z, seed) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const xf = x - xi, yf = y - yi, zf = z - zi;
    const u = MC.smoothstep(xf), v = MC.smoothstep(yf), w = MC.smoothstep(zf);
    const c000 = MC.hash3(xi, yi, zi, seed), c100 = MC.hash3(xi + 1, yi, zi, seed),
          c010 = MC.hash3(xi, yi + 1, zi, seed), c110 = MC.hash3(xi + 1, yi + 1, zi, seed),
          c001 = MC.hash3(xi, yi, zi + 1, seed), c101 = MC.hash3(xi + 1, yi, zi + 1, seed),
          c011 = MC.hash3(xi, yi + 1, zi + 1, seed), c111 = MC.hash3(xi + 1, yi + 1, zi + 1, seed);
    const x00 = MC.lerp(c000, c100, u), x10 = MC.lerp(c010, c110, u),
          x01 = MC.lerp(c001, c101, u), x11 = MC.lerp(c011, c111, u);
    return MC.lerp(MC.lerp(x00, x10, v), MC.lerp(x01, x11, v), w);
  }

  function fbm3(x, y, z, seed, octaves, freq) {
    let sum = 0, amp = 1, norm = 0, f = freq || 1;
    for (let i = 0; i < octaves; i++) {
      sum += value3(x * f, y * f, z * f, seed + i * 613) * amp;
      norm += amp;
      amp *= 0.5;
      f *= 2;
    }
    return sum / norm;
  }

  MC.noise = { value2, fbm2, value3, fbm3 };
})(window.MC);
