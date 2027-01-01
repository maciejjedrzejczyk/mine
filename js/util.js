/* MINE — math + small helpers (classic script, global namespace MC) */
window.MC = window.MC || {};
(function (MC) {
  "use strict";

  // ---- mat4 (column-major, WebGL friendly) ----
  function identity() {
    return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }

  function mul(a, b, out) { // a * b
    const o = out || new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        o[c * 4 + r] =
          a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] +
          a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }

  // NF-27: the same four builders, writing into a caller-owned matrix. The camera
  // rebuilds proj and view every frame, and the allocating versions below cost
  // six Float32Array(16) per frame for numbers that are thrown away 16 ms later.
  // `out` must not alias either input of mul().
  function perspectiveInto(out, fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    for (let i = 0; i < 16; i++) out[i] = 0;
    out[0] = f / aspect; out[5] = f; out[11] = -1;
    out[10] = (far + near) * nf;
    out[14] = 2 * far * near * nf;
    return out;
  }

  function translateInto(out, x, y, z) {
    out[0] = 1; out[1] = 0; out[2] = 0; out[3] = 0;
    out[4] = 0; out[5] = 1; out[6] = 0; out[7] = 0;
    out[8] = 0; out[9] = 0; out[10] = 1; out[11] = 0;
    out[12] = x; out[13] = y; out[14] = z; out[15] = 1;
    return out;
  }

  function rotXInto(out, a) {
    const c = Math.cos(a), s = Math.sin(a);
    out[0] = 1; out[1] = 0; out[2] = 0; out[3] = 0;
    out[4] = 0; out[5] = c; out[6] = s; out[7] = 0;
    out[8] = 0; out[9] = -s; out[10] = c; out[11] = 0;
    out[12] = 0; out[13] = 0; out[14] = 0; out[15] = 1;
    return out;
  }

  function rotYInto(out, a) {
    const c = Math.cos(a), s = Math.sin(a);
    out[0] = c; out[1] = 0; out[2] = -s; out[3] = 0;
    out[4] = 0; out[5] = 1; out[6] = 0; out[7] = 0;
    out[8] = s; out[9] = 0; out[10] = c; out[11] = 0;
    out[12] = 0; out[13] = 0; out[14] = 0; out[15] = 1;
    return out;
  }

  function perspective(fovy, aspect, near, far) {
    return perspectiveInto(new Float32Array(16), fovy, aspect, near, far);
  }

  function translate(x, y, z) {
    return translateInto(new Float32Array(16), x, y, z);
  }

  function rotX(a) {
    return rotXInto(new Float32Array(16), a);
  }

  function rotY(a) {
    return rotYInto(new Float32Array(16), a);
  }

  function scale(s) {
    const o = identity();
    o[0] = o[5] = o[10] = s;
    return o;
  }

  // ---- frustum culling (Gribb-Hartmann planes from a column-major VP) ----
  const ROWS = [[0, 4, 8, 12], [1, 5, 9, 13], [2, 6, 10, 14], [3, 7, 11, 15]];
  const COMBOS = [[3, 0, 1], [3, 0, -1], [3, 1, 1], [3, 1, -1], [3, 2, 1], [3, 2, -1]];

  function frustumPlanes(vp, out) {
    const p = out || new Float32Array(24);
    for (let i = 0; i < 6; i++) {
      const a = ROWS[COMBOS[i][0]], b = ROWS[COMBOS[i][1]], s = COMBOS[i][2];
      p[i * 4] = vp[a[0]] + s * vp[b[0]];
      p[i * 4 + 1] = vp[a[1]] + s * vp[b[1]];
      p[i * 4 + 2] = vp[a[2]] + s * vp[b[2]];
      p[i * 4 + 3] = vp[a[3]] + s * vp[b[3]];
    }
    return p;
  }

  // true if the AABB may intersect the frustum (positive-vertex test)
  function boxVisible(planes, x0, y0, z0, x1, y1, z1) {
    for (let i = 0; i < 6; i++) {
      const o = i * 4;
      const px = planes[o] > 0 ? x1 : x0, py = planes[o + 1] > 0 ? y1 : y0, pz = planes[o + 2] > 0 ? z1 : z0;
      if (planes[o] * px + planes[o + 1] * py + planes[o + 2] * pz + planes[o + 3] < 0) return false;
    }
    return true;
  }

  // ---- misc ----
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  function lerp(a, b, t) { return a + (b - a) * t; }

  function smoothstep(t) { return t * t * (3 - 2 * t); }

  // deterministic 32-bit hash -> [0,1)
  function hash2(x, y, seed) {
    let h = (x | 0) * 374761393 + (y | 0) * 668265263 + (seed | 0) * 1442695041;
    h = (h ^ (h >>> 13)) * 1274126177;
    h = h ^ (h >>> 16);
    return (h >>> 0) / 4294967296;
  }

  function hash3(x, y, z, seed) {
    let h = (x | 0) * 374761393 + (y | 0) * 668265263 + (z | 0) * 2147483647 + (seed | 0) * 1442695041;
    h = (h ^ (h >>> 13)) * 1274126177;
    h = h ^ (h >>> 16);
    return (h >>> 0) / 4294967296;
  }

  // mulberry32 PRNG
  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  MC.mat = { identity, mul, perspective, translate, rotX, rotY, scale,
             perspectiveInto, translateInto, rotXInto, rotYInto };
  MC.frustumPlanes = frustumPlanes;
  MC.boxVisible = boxVisible;
  MC.clamp = clamp;
  MC.lerp = lerp;
  MC.smoothstep = smoothstep;
  MC.hash2 = hash2;
  MC.hash3 = hash3;
  MC.rng = rng;

  // ---- fog computation (Stage 5) ----
  // Pure function: returns { fogNear, fogFar, farPlane }.
  // Maintains: fogNear < fogFar <= (R - 0.5) * CS
  // and: fogFar < farPlane <= 2 * fogFar
  // How hard the fog pulls: the shader ramps as 1 - exp(-distance * K), and K is
  // set so the factor reaches 1 - exp(-FOG_K) = 0.988 at fogFar.
  MC.FOG_K = 4.4;
  // Radius of the star sphere and of the sun/moon rig. The sky is drawn around
  // the eye with its own projection, so this only has to sit inside that
  // projection's far plane - it is no longer tied to the terrain's.
  MC.SKY_R = 205;
  // F-19: how far apart two W presses may be and still count as one double-tap.
  MC.SPRINT_TAP_MS = 300;

  MC.fogFor = function (R, sun, density, underwater, out) {
    const CS = 16;
    const o = out || {};
    if (underwater) {
      o.fogNear = 1.5; o.fogFar = 20; o.farPlane = 36;
      return o;
    }
    const span = R * CS;
    let near = span * 0.35, far = span * 0.875;
    const dim = MC.lerp(0.55, 1.0, sun);  // night pulls the fog in
    near *= dim;
    far *= MC.lerp(0.62, 1.0, sun);
    if (density !== 1) {
      near = span * 0.35 + (near - span * 0.35) / density;
      far  = span * 0.875 + (far  - span * 0.875) / density;
    }
    // 0.875 * R only stays inside (R - 0.5) * CS from R = 4 up. At the short
    // render distances the fog has to be pulled in to reach the last ring that
    // is actually meshed, otherwise the world ends in a lit silhouette.
    const cap = (R - 0.5) * CS;
    if (far > cap) far = cap;
    if (near > far * 0.6) near = far * 0.6;
    o.fogNear = near; o.fogFar = far; o.farPlane = far * 1.8;
    return o;
  };

  // JS mirror of the fog lines in renderer.js FS. Keep them in step: the tests
  // assert what the GPU will do, not what this guesses.
  MC.fogFactor = function (dist, alt, env) {
    const near = env.fogNear, far = env.fogFar;
    const t = MC.clamp((dist - near) / (far - near), 0, 1);
    const f = 1 - Math.exp(-MC.FOG_K * t * t);
    // The height haze thins the fog on high ground, but only in the first 60% of
    // the fog band: it must not be able to hold the fog back at the boundary.
    const th = MC.clamp(t / 0.6, 0, 1);
    const haze = MC.lerp(1, 0.55, MC.clamp((alt - 24) / 24, 0, 1));
    return f * MC.lerp(1, haze, 1 - th);
  };

  // ---- break particles (Tier 2 Stage 3) ----
  // Kept as pure functions over a plain array + a world, so test/smoke.js can
  // exercise the real physics instead of a copy of it (a duplicated test can
  // never fail when the game code changes).
  MC.PARTICLE_CAP = 200;          // R5: bound the cost, drop the oldest first
  // The cap is a setting - the quality presets trade it for frame time. PARTICLE_MAX
  // is the ceiling the renderer sizes its vertex buffer for, so raising the cap at
  // runtime never reallocates and can never overflow the buffer.
  MC.PARTICLE_MAX = 800;
  MC.particleCap = MC.PARTICLE_CAP;

  // 10 debris bits at the centre of the broken cell, tinted with the block colour.
  MC.spawnBreakParticles = function (list, x, y, z, color) {
    const c = color || [0.5, 0.5, 0.5];
    for (let i = 0; i < 10; i++) {
      list.push({
        x: x + 0.5 + (Math.random() - 0.5) * 0.4,
        y: y + 0.5 + (Math.random() - 0.5) * 0.4,
        z: z + 0.5 + (Math.random() - 0.5) * 0.4,
        vx: (Math.random() - 0.5) * 1.5,
        vy: 0.5 + Math.random() * 1.0,
        vz: (Math.random() - 0.5) * 1.5,
        life: 1.0,
        r: c[0], g: c[1], b: c[2]
      });
    }
    while (list.length > MC.particleCap) list.shift();
    return list.length;
  };

  // NF-34: dust kicked up by an impact - a landing, a placement, a block giving way.
  // `power` is 0..1. Fewer bits and less energy than a break burst: this is the ground
  // reacting, not the block coming apart. Bits leave the top face of the cell in a ring
  // and are thrown out and up, so stepParticles drops them back onto that face.
  MC.impactParticles = function (list, x, y, z, color, power) {
    const c = color || [0.5, 0.5, 0.5];
    const p = MC.clamp(power === undefined ? 1 : power, 0.05, 1);
    const n = 3 + Math.round(p * 9);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.6;
      const sp = 0.5 + p * 1.5;
      list.push({
        x: x + 0.5 + Math.cos(a) * 0.28,
        y: y + 0.06,
        z: z + 0.5 + Math.sin(a) * 0.28,
        vx: Math.cos(a) * sp,
        vy: 0.5 + p * 1.8,
        vz: Math.sin(a) * sp,
        life: 0.5 + p * 0.5,
        r: c[0], g: c[1], b: c[2]
      });
    }
    while (list.length > MC.particleCap) list.shift();
    return list.length;
  };

    // Particles are drawn as camera-facing quads - two triangles each - carrying
  // the particle's *own* alpha on every vertex. They used to be point sprites
  // sharing one alpha, the minimum life across the whole list, so a fresh burst
  // went invisible the moment an older one was nearly out; and gl_PointSize was a
  // fixed 3 px at any distance, clamped to 1 px by a lot of drivers and not
  // rasterized at all by the software GL the tests run on (F-17).
  //
  // Vertex layout: x, y, z, r, g, b, a. Returns the vertex count.
  const PCORNERS = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
  MC.PARTICLE_FLOATS = 7;
  MC.particleQuads = function (out, list, right, up, tanHalf, viewH, eye) {
    const n = Math.min(list.length, MC.particleCap);
    let o = 0;
    for (let i = 0; i < n; i++) {
      const p = list[i];
      const dx = p.x - eye[0], dy = p.y - eye[1], dz = p.z - eye[2];
      const dist = Math.max(0.5, Math.sqrt(dx * dx + dy * dy + dz * dz));
      // 3 px at arm's length (8 blocks away), scaled by depth, held inside the
      // 2..8 px band so debris never turns into a wall or a sub-pixel speck.
      const px = Math.min(8, Math.max(2, 3 * 8 / dist));
      const hs = px * dist * tanHalf / viewH;      // half the quad, in world units
      const a = p.life < 0 ? 0 : (p.life > 1 ? 1 : p.life);
      const rx = right[0] * hs, ry = right[1] * hs, rz = right[2] * hs;
      const ux = up[0] * hs, uy = up[1] * hs, uz = up[2] * hs;
      for (let k = 0; k < 6; k++) {
        const q = PCORNERS[k];
        out[o++] = p.x + rx * q[0] + ux * q[1];
        out[o++] = p.y + ry * q[0] + uy * q[1];
        out[o++] = p.z + rz * q[0] + uz * q[1];
        out[o++] = p.r; out[o++] = p.g; out[o++] = p.b; out[o++] = a;
      }
    }
    return o / MC.PARTICLE_FLOATS;
  };

  // Integrate, fade, and cull. `world` may be null (no collision test).
  // R6: a particle must not end up inside a solid voxel — if the next step
  // would put it there, the step is dropped and the particle settles instead,
  // so debris lands on the floor of the hole it came from.
  //
  // Precipitation is the exception (NF-39, marked `fall`): a flake or a drop has a
  // terminal velocity rather than an accelerating fall, its wind is already in vx/vz,
  // and hitting something ends it rather than settling it - rain does not pile up.
  MC.stepParticles = function (list, dt, world) {
    const G = 9.8;
    for (let i = list.length - 1; i >= 0; i--) {
      const p = list[i];
      if (p.fall) {
        const ny = p.y - p.term * dt;
        const nx = p.x + p.vx * dt, nz = p.z + p.vz * dt;
        if (world && MC.isSolid(world.get(Math.floor(nx), Math.floor(ny), Math.floor(nz)))) {
          list.splice(i, 1);                     // landed: gone
          continue;
        }
        p.x = nx; p.y = ny; p.z = nz;
        p.life -= dt * (p.fade || 0.8);
        if (p.life <= 0 || p.y < -10) list.splice(i, 1);
        continue;
      }
      const nx = p.x + p.vx * dt, nz = p.z + p.vz * dt;
      const ny = p.y + p.vy * dt - G * dt * dt;
      p.vy -= G * dt;
      if (world && MC.isSolid(world.get(Math.floor(nx), Math.floor(ny), Math.floor(nz)))) {
        p.vx *= 0.5; p.vz *= 0.5; p.vy = 0;      // landed: keep the old position
      } else {
        p.x = nx; p.y = ny; p.z = nz;
      }
      p.life -= dt * (p.fade || 0.8);            // fades over ~1.25s
      if (p.life <= 0 || p.y < -10) list.splice(i, 1);
    }
    return list.length;
  };
})(window.MC);
