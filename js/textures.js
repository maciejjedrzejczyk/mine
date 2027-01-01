/* MINE — procedural 8x8 texture atlas (16px tiles, no external assets). */
window.MC = window.MC || {};
(function (MC) {
  "use strict";

  const TS = 16, GRID = 8, SIZE = TS * GRID; // 128px atlas (tiles 0-63)
  // The atlas stays a GRID x GRID square: js/mesher.js maps UVs as
  // (tile + inset) / GRID on BOTH axes, so a non-square atlas would stretch
  // every v and sample pixels from the tile below (striped, wrong textures).
  // GRID grew from 4 to 5 in Tier 3 Stage 4 because the 16 slots were full: 0-14
  // are block faces, 16-20 are the biome blocks. It grew to 6 in Tier 3 Stage 5 to
  // hold the ten break-crack stages (21-30); the old single crack tile (15) is
  // free now that the overlay is a textured cube rather than a point sprite. It
  // grew to 8 in NF-06 for the 26 new blocks: 15 and 31-56 are block faces, and
  // NF-07 took 57-61 for the shaped blocks (slab, stairs, fence, wall, carpet).
  // 62-63 are still free. Tiles stay a square grid because js/mesher.js divides
  // by GRID on both axes.
  const CRACK_FIRST = 21, CRACK_STAGES = 10;

  function px(img, tile, x, y, r, g, b, a) {
    const tx = tile % GRID, ty = (tile / GRID) | 0;
    const i = (((ty * TS + y) * SIZE) + (tx * TS + x)) * 4;
    const d = img.data;
    d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = a === undefined ? 255 : a;
  }

  function fill(img, tile, rnd, base, jitter) {
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const n = (rnd() - 0.5) * jitter;
      px(img, tile, x, y, base[0] + n, base[1] + n, base[2] + n);
    }
  }

  function paint(ctx, rnd) {
    const img = ctx.createImageData(SIZE, SIZE);

    fill(img, 0, rnd, [96, 148, 74], 34);                       // 0 grass top
    fill(img, 1, rnd, [128, 96, 66], 26);                       // 1 grass side base
    for (let x = 0; x < TS; x++) {                                 //   grass lip
      const h = 3 + Math.floor(rnd() * 3);
      for (let y = 0; y < h; y++) {
        const n = (rnd() - 0.5) * 26;
        px(img, 1, x, y, 96 + n, 148 + n, 74 + n);
      }
    }
    fill(img, 2, rnd, [128, 96, 66], 30);                       // 2 dirt
    fill(img, 3, rnd, [130, 131, 136], 22);                     // 3 stone
    for (let i = 0; i < 10; i++) {                                 //   specks
      const x = (rnd() * TS) | 0, y = (rnd() * TS) | 0, n = rnd() < 0.5 ? -26 : 20;
      px(img, 3, x, y, 130 + n, 131 + n, 136 + n);
    }
    fill(img, 4, rnd, [222, 207, 160], 20);                     // 4 sand
    fill(img, 5, rnd, [110, 82, 52], 14);                       // 5 log side
    for (let x = 0; x < TS; x += 4) for (let y = 0; y < TS; y++)   //   bark lines
      px(img, 5, x, y, 88, 64, 40);
    fill(img, 6, rnd, [150, 118, 76], 10);                      // 6 log top
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
      if ((d | 0) % 2 === 0) px(img, 6, x, y, 128, 100, 62);
    }
    fill(img, 7, rnd, [64, 116, 58], 40);                       // 7 leaves
    for (let i = 0; i < 22; i++) px(img, 7, (rnd() * TS) | 0, (rnd() * TS) | 0, 40, 84, 40);
    fill(img, 8, rnd, [172, 132, 80], 14);                      // 8 planks
    for (let y = 0; y < TS; y++) if (y % 4 === 3) for (let x = 0; x < TS; x++) px(img, 8, x, y, 126, 94, 56);
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) if (y % 4 !== 3 && (x + (y >> 2) * 5) % 8 === 0) px(img, 8, x, y, 138, 104, 62);
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {    // 9 glass
      const edge = x === 0 || y === 0 || x === TS - 1 || y === TS - 1;
      const shine = (x + y) % 7 === 0 && !edge;
      px(img, 9, x, y, edge ? 226 : shine ? 240 : 200, edge ? 232 : shine ? 246 : 226, edge ? 240 : shine ? 252 : 244, edge ? 255 : shine ? 150 : 46);
    }
    fill(img, 10, rnd, [158, 78, 62], 16);                      // 10 brick
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const row = (y / 4) | 0, off = (row % 2) * 4;
      if (y % 4 === 0 || (x + off) % 8 === 0) px(img, 10, x, y, 196, 190, 182);
    }
    fill(img, 11, rnd, [58, 110, 176], 22);                     // 11 water
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) if ((x + y * 3) % 9 === 0) px(img, 11, x, y, 84, 138, 200);
    fill(img, 12, rnd, [238, 242, 248], 12);                    // 12 snow top
    fill(img, 13, rnd, [128, 96, 66], 26);                      // 13 snow side
    for (let x = 0; x < TS; x++) {
      const h = 4 + Math.floor(rnd() * 3);
      for (let y = 0; y < h; y++) { const n = (rnd() - 0.5) * 12; px(img, 13, x, y, 238 + n, 242 + n, 248 + n); }
    }
    fill(img, 14, rnd, [62, 62, 68], 34);                       // 14 bedrock

    // ---- biome blocks (Tier 3 Stage 4) ----
    fill(img, 16, rnd, [58, 118, 62], 18);                      // 16 cactus side
    for (let x = 1; x < TS; x += 5) for (let y = 0; y < TS; y++) px(img, 16, x, y, 40, 92, 46);   //   ribs
    for (let y = 2; y < TS; y += 5) for (let x = 3; x < TS; x += 5) px(img, 16, x, y, 206, 200, 160); //   spines
    fill(img, 17, rnd, [76, 138, 74], 16);                      // 17 cactus top
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
      if (d > 5.5) px(img, 17, x, y, 52, 106, 56);
      else if (d < 2) px(img, 17, x, y, 98, 158, 90);
    }
    fill(img, 18, rnd, [78, 56, 36], 12);                       // 18 spruce log side
    for (let x = 0; x < TS; x += 3) for (let y = 0; y < TS; y++) px(img, 18, x, y, 58, 41, 26);   //   bark
    fill(img, 19, rnd, [112, 86, 56], 10);                      // 19 spruce log top
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
      if ((d | 0) % 2 === 0) px(img, 19, x, y, 92, 70, 44);
    }
    fill(img, 20, rnd, [40, 84, 52], 30);                       // 20 spruce leaves
    for (let i = 0; i < 26; i++) px(img, 20, (rnd() * TS) | 0, (rnd() * TS) | 0, 26, 62, 38);

    // ---- NF-06: the rest of the block set ----
    // Painted in the same style as the originals: a flat base colour with jitter,
    // then a few hard-edged features. Cutout tiles (torch, ladder, wheat) leave
    // their empty pixels at alpha 0 - the fragment shader discards a < 0.04, which
    // is the same mechanism glass and the crack overlay already use.
    const WOOL = [
      [236, 236, 236], [190, 42, 42], [56, 108, 208], [64, 168, 72],
      [214, 190, 62], [190, 96, 176], [64, 176, 186], [40, 40, 46]
    ];

    fill(img, 15, rnd, [118, 118, 124], 30);                    // 15 cobblestone
    for (let i = 0; i < 14; i++) {
      const cx = 2 + (rnd() * 12) | 0, cy = 2 + (rnd() * 12) | 0, r = 1 + (rnd() * 2 | 0);
      for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) {
        if (x * x + y * y > r * r) continue;
        const ax = cx + x, ay = cy + y;
        if (ax < 0 || ay < 0 || ax >= TS || ay >= TS) continue;
        const n = (rnd() - 0.5) * 26;
        px(img, 15, ax, ay, 142 + n, 142 + n, 148 + n);
      }
    }

    fill(img, 31, rnd, [122, 116, 110], 34);                    // 31 gravel
    for (let i = 0; i < 20; i++) {
      const x = (rnd() * TS) | 0, y = (rnd() * TS) | 0, n = rnd() < 0.5 ? -34 : 30;
      px(img, 31, x, y, 122 + n, 116 + n, 110 + n);
      if (x + 1 < TS) px(img, 31, x + 1, y, 110 + n, 104 + n, 98 + n);
    }

    fill(img, 32, rnd, [126, 130, 132], 22);                    // 32 mossy stone
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      if ((x + y) % 5 === 0 || (x * 3 + y * 2) % 11 === 0) px(img, 32, x, y, 78, 116, 66);
      else if ((x + y) % 7 === 0) px(img, 32, x, y, 96, 128, 78);
    }

    fill(img, 33, rnd, [172, 132, 80], 12);                     // 33 bookshelf side
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      if (y === 0 || y === TS - 1 || y === 7 || y === 8) px(img, 33, x, y, 138, 104, 62);
      else if (x % 3 === 0) px(img, 33, x, y, 96 + (x * 7) % 40, 60 + (y * 11) % 50, 48);
      else if (x % 3 === 1) px(img, 33, x, y, 150 - (x * 5) % 60, 70 + (x * 13) % 60, 60 + (x * 3) % 40);
    }

    for (const [tile, ore, warm] of [[34, [36, 34, 32], 0], [35, [196, 148, 96], 1]]) {
      fill(img, tile, rnd, [130, 131, 136], 22);                // 34 coal ore, 35 iron ore
      for (let i = 0; i < 5; i++) {
        const cx = 3 + (rnd() * 10) | 0, cy = 3 + (rnd() * 10) | 0;
        for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
          if (Math.abs(x) + Math.abs(y) > 2 + (rnd() * 2 | 0)) continue;
          const ax = cx + x, ay = cy + y;
          if (ax < 0 || ay < 0 || ax >= TS || ay >= TS) continue;
          const n = (rnd() - 0.5) * 18;
          px(img, tile, ax, ay, ore[0] + n, ore[1] + n, ore[2] + n);
        }
      }
    }

    fill(img, 36, rnd, [148, 190, 232], 16);                    // 36 ice
    for (let i = 0; i < 5; i++) {
      let x = (rnd() * TS) | 0, y = (rnd() * TS) | 0, d = rnd() * Math.PI * 2;
      for (let k = 0; k < 9; k++) {
        d += (rnd() - 0.5) * 1.1;
        x = Math.round(x + Math.cos(d)); y = Math.round(y + Math.sin(d));
        if (x < 0 || y < 0 || x >= TS || y >= TS) break;
        px(img, 36, x, y, 196, 222, 246);
      }
    }

    for (let i = 0; i < 8; i++) {                               // 37-44 wool
      const c = WOOL[i], tile = 37 + i;
      fill(img, tile, rnd, c, 12);
      for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++)
        if ((x + y * 2) % 6 === 0) px(img, tile, x, y, c[0] * 0.9, c[1] * 0.9, c[2] * 0.9);
    }

    fill(img, 45, rnd, [226, 186, 92], 18);                     // 45 glow lamp
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
      if (d < 3) px(img, 45, x, y, 252, 236, 168);
      else if (x % 4 === 0 || y % 4 === 0) px(img, 45, x, y, 176, 138, 70);
    }

    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {  // 46 torch (cutout)
      if (x >= 7 && x <= 8 && y >= 6) px(img, 46, x, y, 122, 92, 58);          // stick
      else if (y <= 5 && x >= 6 && x <= 9) px(img, 46, x, y, 250, 214, 120);   // flame
      else px(img, 46, x, y, 0, 0, 0, 0);
    }

    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {  // 47 ladder (cutout)
      const rail = (x === 3 || x === 4 || x === 11 || x === 12);
      const rung = (y % 5 === 1) && x > 3 && x < 12;
      if (rail || rung) px(img, 47, x, y, 156, 122, 76);
      else px(img, 47, x, y, 0, 0, 0, 0);
    }

    fill(img, 48, rnd, [104, 76, 50], 22);                      // 48 farmland top
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++)
      if (y % 4 === 0) px(img, 48, x, y, 78, 56, 36);

    for (let st = 0; st < 4; st++) {                            // 49-52 wheat stages
      const tile = 49 + st, tall = 3 + st * 3;
      for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
        const stalk = (x % 4 === 1) && y >= TS - tall;
        const head = st >= 2 && (x % 4 === 1) && y >= TS - tall - 2 && y < TS - tall;
        if (stalk) px(img, tile, x, y, 96, 152, 72);
        else if (head) px(img, tile, x, y, 206, 186, 96);
        else px(img, tile, x, y, 0, 0, 0, 0);
      }
    }

    fill(img, 53, rnd, [120, 121, 126], 18);                    // 53 furnace front
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const open = x >= 4 && x <= 11 && y >= 8 && y <= 13;
      if (open) px(img, 53, x, y, x >= 5 && x <= 10 && y >= 10 ? 40 : 22, x >= 5 && x <= 10 && y >= 10 ? 26 : 20, 20);
      else if (y === 0 || y === TS - 1 || x === 0 || x === TS - 1) px(img, 53, x, y, 92, 93, 98);
    }
    fill(img, 54, rnd, [124, 125, 130], 18);                    // 54 furnace body
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++)
      if (y === 0 || y === TS - 1 || x === 0 || x === TS - 1) px(img, 54, x, y, 96, 97, 102);

    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {  // 55 chest
      const lid = y <= 4;
      const n = (rnd() - 0.5) * 12;
      if (lid) px(img, 55, x, y, 148 + n, 106 + n, 58 + n);
      else if (x === 7 || x === 8) px(img, 55, x, y, 96, 68, 36);
      else px(img, 55, x, y, 128 + n, 90 + n, 48 + n);
      if (y === 5 || y === 0 || y === TS - 1) px(img, 55, x, y, 92, 62, 32);
    }

    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {  // 56 bed
      const n = (rnd() - 0.5) * 10;
      if (y <= 4) px(img, 56, x, y, 232 + n, 232 + n, 236 + n);          // pillow
      else if (y === 5 || y === TS - 1) px(img, 56, x, y, 120, 44, 40);  // hem
      else px(img, 56, x, y, 176 + n, 62 + n, 56 + n);                   // blanket
    }

    // NF-07's shaped blocks: 57-61. Each is one tile for all faces, because the
    // shape - not the texture - carries the silhouette. They are drawn so the
    // sub-rectangle the mesher maps onto a partial box still reads: a slab covers
    // the lower half of its tile, so tile 57 puts its seam in the lower half.
    fill(img, 57, rnd, [136, 136, 141], 18);                    // 57 slab
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      if (y === 8 || y === 9) px(img, 57, x, y, 104, 104, 110);          // seam
      if (x === 0 || x === TS - 1) px(img, 57, x, y, 116, 116, 122);     // edges
    }
    fill(img, 58, rnd, [120, 120, 126], 26);                    // 58 stairs
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const step = y >= 8 ? 8 : 0;
      if (y === step || y === 7) px(img, 58, x, y, 92, 92, 98);          // tread + riser
      if (x === step) px(img, 58, x, y, 100, 100, 106);
    }
    fill(img, 59, rnd, [146, 112, 70], 16);                     // 59 fence
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      if (x === 6 || x === 9) px(img, 59, x, y, 112, 84, 50);            // uprights
      if (y === 4 || y === 5 || y === 10 || y === 11) px(img, 59, x, y, 126, 96, 58);
    }
    fill(img, 60, rnd, [124, 124, 130], 20);                    // 60 wall
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const row = (y / 4) | 0, off = row % 2 ? 4 : 0;                     // courses
      if (y % 4 === 0 || (x + off) % 8 === 0) px(img, 60, x, y, 96, 96, 102);
    }
    fill(img, 61, rnd, [176, 60, 56], 14);                      // 61 carpet
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++)
      if ((x + y) % 4 === 0) px(img, 61, x, y, 150, 48, 46);             // weave
      else if ((x * 3 + y) % 7 === 0) px(img, 61, x, y, 196, 76, 70);

    // Tiles 21-30: the ten break-crack stages. Ten jagged paths are drawn once, and
    // stage n+1 draws one more than stage n, so the damage only ever grows: stage 1
    // is a single crack at the centre, stage 10 is a web over the face. Lines stay
    // dark but partly transparent, so the block underneath still reads.
    const crackRng = MC.rng(42);
    const paths = [];
    for (let li = 0; li < CRACK_STAGES; li++) {
      const th = crackRng() * Math.PI * 2;
      let x = 8 + Math.cos(th) * (0.4 + crackRng() * 0.9);
      let y = 8 + Math.sin(th) * (0.4 + crackRng() * 0.9);
      let dir = th;
      const pts = [[x, y]];
      const steps = 6 + (crackRng() * 6 | 0);
      for (let k = 0; k < steps; k++) {
        dir += (crackRng() - 0.5) * 1.25;                       // jagged, not straight
        x += Math.cos(dir) * (0.9 + crackRng() * 0.6);
        y += Math.sin(dir) * (0.9 + crackRng() * 0.6);
        pts.push([x, y]);
      }
      paths.push({ pts, shade: (crackRng() - 0.5) * 26, alpha: 150 + (crackRng() * 80 | 0) });
    }
    for (let st = 0; st < CRACK_STAGES; st++) {
      const tile = CRACK_FIRST + st;
      const thick = st >= 6 ? 1 : 0;                            // late stages chew wider
      for (let li = 0; li <= st; li++) {
        const P = paths[li];
        for (let k = 0; k + 1 < P.pts.length; k++) {
          const x0 = P.pts[k][0], y0 = P.pts[k][1], x1 = P.pts[k + 1][0], y1 = P.pts[k + 1][1];
          const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
          for (let s = 0; s <= n; s++) {
            const t = s / n;
            const xx = Math.round(x0 + (x1 - x0) * t), yy = Math.round(y0 + (y1 - y0) * t);
            for (let o = 0; o <= thick; o++) {
              const ax = xx + o, ay = yy - o * 0;
              if (ax < 0 || ay < 0 || ax >= TS || ay >= TS) continue;
              const j = (crackRng() - 0.5) * 20;
              px(img, tile, ax, ay, 16 + P.shade + j, 14 + P.shade + j, 12 + P.shade + j, P.alpha);
            }
          }
        }
      }
    }

    ctx.imageSmoothingEnabled = false;
    ctx.putImageData(img, 0, 0);
  }

  let canvas = null, gl = null, tex = null, ctx2d = null;
  let originals = null, tinted = -1, uploaded = null;
  const TINT_TILES = [0, 1, 7, 20];   // grass top, grass side, oak leaves, spruce

  function tileData(t) {
    const tx = t % GRID, ty = (t / GRID) | 0;
    return ctx2d.getImageData(tx * TS, ty * TS, TS, TS).data;
  }
  function putTile(t, data) {
    const tx = t % GRID, ty = (t / GRID) | 0;
    ctx2d.putImageData(new ImageData(data, TS, TS), tx * TS, ty * TS);
  }

  // ---------- NF-43: the creature atlas ----------
  // 64x64: sixteen 16x16 tiles, painted with the same deterministic rng as the
  // terrain atlas, so an animal in a screenshot is the same animal next week.
  // It is a separate canvas from the terrain atlas on purpose: the terrain tiles
  // are stone and grass and get re-uploaded when the season turns, and an animal
  // hide should not ride along with that.
  const CGRID = 4, CSIZE = TS * CGRID;

  function cpx(img, tile, x, y, r, g, b) {
    const tx = tile % CGRID, ty = (tile / CGRID) | 0;
    const i = (((ty * TS + y) * CSIZE) + (tx * TS + x)) * 4;
    const d = img.data;
    d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
  }
  function cfill(img, tile, rnd, base, jitter) {
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++) {
      const n = (rnd() - 0.5) * jitter;
      cpx(img, tile, x, y, base[0] + n, base[1] + n, base[2] + n);
    }
  }
  function paintCreatures(ctx, rnd) {
    const img = ctx.createImageData(CSIZE, CSIZE);
    // 0 hide: a tawny coat, mottled rather than speckled, so a body of four boxes
    //   still reads as one animal at ten blocks.
    cfill(img, 0, rnd, [148, 116, 84], 26);
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++)
      if ((x + y * 2) % 7 === 0) cpx(img, 0, x, y, 122, 94, 66);
    // 1 hideDark: the same coat a shade down, for the head and the extremities.
    cfill(img, 1, rnd, [104, 80, 58], 20);
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++)
      if ((x * 3 + y) % 9 === 0) cpx(img, 1, x, y, 86, 64, 46);
    // 2 wool: crimp. Horizontal bands with a stagger read as fleece from any
    //   distance, which a flat white does not.
    cfill(img, 2, rnd, [226, 224, 218], 14);
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++)
      if ((y + ((x >> 1) & 1)) % 4 === 0) cpx(img, 2, x, y, 204, 202, 196);
    // 3 woolDark
    cfill(img, 3, rnd, [126, 124, 120], 14);
    for (let y = 0; y < TS; y++) for (let x = 0; x < TS; x++)
      if ((y + ((x >> 1) & 1)) % 4 === 0) cpx(img, 3, x, y, 104, 102, 98);
    // 4 skin
    cfill(img, 4, rnd, [212, 156, 140], 18);
    // 5 muzzle: damp and dark, with a nostril pair so a head reads as a face.
    cfill(img, 5, rnd, [92, 74, 70], 14);
    for (const [nx, ny] of [[4, 6], [11, 6]])
      for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++)
        if ((x + y) % 2 === 0) cpx(img, 5, nx + x, ny + y, 40, 32, 30);
    // 6 hoof: near black with a sole line at the bottom edge.
    cfill(img, 6, rnd, [52, 48, 46], 10);
    for (let x = 0; x < TS; x++) cpx(img, 6, x, TS - 1, 96, 92, 88);
    // 7 beak
    cfill(img, 7, rnd, [226, 168, 62], 16);
    for (let y = 0; y < TS; y++) for (let x = 10; x < TS; x++) cpx(img, 7, x, y, 176, 122, 44);
    // 8 feather: white with a dark quill down the middle.
    cfill(img, 8, rnd, [238, 238, 234], 10);
    for (let y = 0; y < TS; y++) cpx(img, 8, 8, y, 150, 148, 142);
    for (let y = 0; y < TS; y += 3) for (let x = 0; x < TS; x++) cpx(img, 8, x, y, 214, 212, 206);
    // 9 eye: sclera, iris, pupil, and a highlight. Two pixels of highlight is what
    //   makes a box look like it is looking at you.
    cfill(img, 9, rnd, [232, 230, 226], 6);
    for (let y = 4; y < 12; y++) for (let x = 4; x < 12; x++) cpx(img, 9, x, y, 96, 74, 48);
    for (let y = 6; y < 10; y++) for (let x = 6; x < 10; x++) cpx(img, 9, x, y, 22, 18, 14);
    cpx(img, 9, 6, 6, 246, 246, 244);
    // 10 mane: hair, so vertical strands with a break.
    cfill(img, 10, rnd, [72, 56, 40], 14);
    for (let x = 0; x < TS; x += 3) for (let y = 0; y < TS; y++) cpx(img, 10, x, y, 52, 40, 28);
    // 11 tail: a tuft - dark at the root, lighter at the tip.
    for (let y = 0; y < TS; y++) {
      const t = y / (TS - 1), r = 70 + t * 90;
      for (let x = 0; x < TS; x++) cpx(img, 11, x, y, r, r * 0.9, r * 0.78);
    }
    // 12 scale: fish. Offset diamonds, so a school reads as movement.
    cfill(img, 12, rnd, [96, 132, 168], 16);
    for (let y = 0; y < TS; y += 4) for (let x = 0; x < TS; x += 4) {
      const ox = ((y / 4) & 1) * 2;
      for (let d = 0; d < 4; d++) cpx(img, 12, (x + ox + d) % TS, y + 3 - d, 132, 168, 200);
    }
    // 13 wing: a membrane between ribs.
    cfill(img, 13, rnd, [128, 118, 128], 12);
    for (let x = 0; x < TS; x++) for (const y of [2, 6, 10, 14]) cpx(img, 13, x, y, 88, 80, 90);
    // 14 horn: bone with a ridge.
    cfill(img, 14, rnd, [206, 198, 178], 12);
    for (let y = 0; y < TS; y++) cpx(img, 14, 5 + ((y >> 2) & 1), y, 168, 158, 138);
    // 15 spare: neutral, so an unused tile never shows up as a bright square.
    cfill(img, 15, rnd, [120, 120, 120], 8);
    ctx.putImageData(img, 0, 0);
  }
  let ccanvas = null, cctx = null, cstamp = 0;

  MC.textures = {
    SIZE, TS, GRID, CRACK_FIRST, CRACK_STAGES,
    CSIZE, CGRID,
    // NF-43: the creature atlas, built once and uploaded once. Painted from a
    // fixed seed like the terrain atlas, so a creature screenshot is a fixture.
    buildCreatures() {
      const rnd = MC.rng(991);
      ccanvas = document.createElement("canvas");
      ccanvas.width = CSIZE;
      ccanvas.height = CSIZE;
      cctx = ccanvas.getContext("2d", { willReadFrequently: true });
      paintCreatures(cctx, rnd);
      cstamp++;
      return ccanvas;
    },
    creatureCanvas() { return ccanvas || this.buildCreatures(); },
    creatureStamp() { return cstamp; },
    build() {
      const rnd = MC.rng(1337);
      canvas = document.createElement("canvas");
      canvas.width = SIZE;
      canvas.height = SIZE;
      ctx2d = canvas.getContext("2d", { willReadFrequently: true });
      paint(ctx2d, rnd);
      return canvas;
    },
    canvas() { return canvas; },
    // NF-38: the season repaints four tiles in place - grass top, grass side, oak
    // leaves, spruce needles. The pixels from build() are kept, so a tint is always
    // applied to the source art and never compounds with the last season's.
    // Everything else in the atlas is untouched, and the mesher never hears about
    // it: a repaint is four tiles and one texture upload.
    tintSeason(day) {
      if (!ctx2d || !MC.seasonTint) return false;
      const s = MC.seasonIndex(day);
      if (s === tinted) return false;
      if (!originals) {
        originals = {};
        for (const t of TINT_TILES) originals[t] = tileData(t);
      }
      const c = MC.seasonTint(day);
      for (const t of TINT_TILES) {
        const mul = t === TINT_TILES[2] ? c.leaves : t === TINT_TILES[3] ? c.spruce : c.grass;
        const src = originals[t], out = new Uint8ClampedArray(src.length);
        for (let i = 0; i < src.length; i += 4) {
          out[i] = src[i] * mul[0]; out[i + 1] = src[i + 1] * mul[1];
          out[i + 2] = src[i + 2] * mul[2]; out[i + 3] = src[i + 3];
        }
        putTile(t, out);
      }
      tinted = s;
      return true;
    },
    season() { return tinted; },
    // The canvas after the last upload: the game compares this against its own copy to
    // know when the GPU needs the atlas again.
    stamp() { return uploaded; },
    glTexture(g) {
      if (tex && gl === g) return tex;
      gl = g;
      tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      // 6-arg form: the canvas IS the source. The 9-arg form's pixels param is
      // ArrayBufferView-only in WebGL1 (TexImageSource landed in WebGL2), so
      // passing the canvas there throws a TypeError and kills boot().
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
      uploaded = canvas;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return tex;
    },
    // Push the canvas to the GPU again after a repaint. Cheap enough to do on a
    // season change and never per frame.
    update() {
      if (!tex || !gl || uploaded === canvas) return false;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
      uploaded = canvas;
      return true;
    },
    // average colour of a tile -> used for hotbar icons
    avg(tile) {
      const tx = tile % GRID, ty = (tile / GRID) | 0;
      const d = ctx2d.getImageData(tx * TS, ty * TS, TS, TS).data;
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
      return [r / n, g / n, b / n];
    }
  };
})(window.MC);
