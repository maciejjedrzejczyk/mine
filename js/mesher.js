/* MINE — chunk mesher: quads + face shading + per-vertex ambient occlusion. */
window.MC = window.MC || {};
(function (MC) {
  "use strict";
  const D = MC.DIMS, CS = D.CS, H = D.H, BLOCKS = MC.BLOCKS;
  const SH = D.SH, MASK = D.MASK;
  // Tile addressing comes from the atlas, never from a literal 4: the mesher
  // maps UVs as (tile + inset) / GRID on both axes, so a registry that grows
  // past 16 blocks has to move the grid with it. Read lazily (inside build) so
  // this file stays independent of script load order.
  function atlasGrid() { return (MC.textures && MC.textures.GRID) || 4; }

  // a = normal axis, s = normal sign, t1/t2 = in-plane axes (t1 x t2 = normal)
  const FACES = [
    { a: 0, s: 1, t1: 1, t2: 2, sh: 0.74, u: 1, v: 0, vf: 1 },
    { a: 0, s: -1, t1: 2, t2: 1, sh: 0.74, u: 0, v: 1, vf: 1 },
    { a: 1, s: 1, t1: 2, t2: 0, sh: 1.0, u: 1, v: 0, vf: 0 },
    { a: 1, s: -1, t1: 0, t2: 2, sh: 0.5, u: 0, v: 1, vf: 0 },
    { a: 2, s: 1, t1: 0, t2: 1, sh: 0.88, u: 0, v: 1, vf: 1 },
    { a: 2, s: -1, t1: 1, t2: 0, sh: 0.88, u: 1, v: 0, vf: 1 }
  ];
  const CORNERS = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const AOSTEP = [0.5, 0.68, 0.86, 1.0];
  // Light now comes from a real field (js/light.js), so this is only a floor: the
  // few levels that keep a cell with no light in it readable as a shape instead of
  // a hole in the world. Four levels, because the darkest face (0.5) times the
  // darkest ambient occlusion (0.5) would otherwise land under the 0.05 that
  // test/geom.js calls a black vertex. NF-25 moved the floor out of the mesher -
  // the vertex carries the raw 0..15 levels, so the shader applies this and
  // MC.mesh.expand below mirrors it.
  const MINLIGHT = 4, MINLUM = MINLIGHT / 15;

  // NF-25: the vertex is 12 bytes, not 24. Three u16 positions at 1/256 of a
  // cell, measured from the origin of the 16x16x16 section they belong to, then
  // u, v, sky light, block light, face shade and corner occlusion as bytes.
  // js/renderer.js pointMesh is the other half of this layout; the two must
  // agree byte for byte.
  //
  // Positions are section-relative because a u16 at 1/256 reaches 255 blocks, and
  // a section is 16 tall: the largest value any vertex can hold is 16 * 256 = 4096
  // (a face on the far side of a cell at the top of a section). The renderer
  // supplies the origin as a uniform per section draw.
  //
  // Light stays two separate bytes so the shader can dim the sky half at night
  // without touching a torch. Shade and occlusion are bytes because they only
  // ever take four values each; quantising them costs under 0.4% of brightness.
  const VSTRIDE = 12;

  // NF-27: the mesher used to push into plain JS arrays and then copy the whole
  // thing into a Float32Array on the way out - ~45k numbers copied twice per
  // chunk, with a dozen reallocations in between. It now writes straight into
  // growable typed arrays and hands the renderer a *view*, so the upload is one
  // bufferData call over memory that already holds the vertices.
  //
  // The buffers belong to the build, not to the module: test/geom.js and
  // test/biome.js hold the buckets from one build while running another, and a
  // shared scratch would quietly rewrite the first result under them.
  function grow(arr, need, Ctor) {
    let cap = arr ? arr.length * 2 : 4096;
    while (cap < need) cap *= 2;
    const next = new Ctor(cap);
    // The whole point of doubling instead of reallocating per push is that the
    // vertices already written come along. A bare `new Ctor(cap)` looked fine and
    // produced chunks with holes in them: black faces, NaN normals, wrong counts.
    if (arr) next.set(arr);
    return next;
  }

  // A vertex buffer is bytes with a u16 view over it, so both views have to be
  // replaced together when it grows - a stale view reads the old, freed memory.
  function growV(bk, need) {
    const next = new Uint8Array(growCap(bk.v ? bk.v.length : 0, need));
    if (bk.v) next.set(bk.v);
    bk.v = next;
    bk.w = new Uint16Array(next.buffer);
  }
  function growCap(cap, need) {
    if (!cap) cap = 4096 * VSTRIDE;
    while (cap < need) cap *= 2;
    return cap;
  }

  // The single push site. Positions are world floats; the bucket carries the
  // origin of the section its vertices belong to.
  function putVertex(bk, px, py, pz, su, sv, sky, blk, sh, ao) {
    const o = bk.n * VSTRIDE;
    if (o + VSTRIDE > bk.v.length) growV(bk, o + VSTRIDE);
    // The u16 view has VSTRIDE/2 = 6 slots per vertex, not 3: slots 0-2 are the
    // position, and 3-5 are the packed uv / light / shade+ao pairs written below.
    // Indexing this view by n*3 writes each position over the previous vertex's
    // uv and light bytes, which is exactly the kind of corruption a byte layout
    // invites.
    const w = bk.w, b = bk.v, k = bk.n * (VSTRIDE >> 1);
    // Round-by-multiply-and-truncate, not Math.round: seven of them per vertex,
    // three million vertices per render distance, and Math.round is not free. Every
    // value here is non-negative (positions are measured from the section's own
    // corner, uv sits inside [0,1], shade and occlusion inside [0.5,1]), which is
    // exactly the case +0.5 then | 0 rounds correctly.
    w[k] = (px - bk.ox) * 256 + 0.5 | 0;
    w[k + 1] = (py - bk.oy) * 256 + 0.5 | 0;
    w[k + 2] = (pz - bk.oz) * 256 + 0.5 | 0;
    b[o + 6] = su * 255 + 0.5 | 0;
    b[o + 7] = sv * 255 + 0.5 | 0;
    b[o + 8] = sky; b[o + 9] = blk;
    b[o + 10] = sh * 255 + 0.5 | 0;
    b[o + 11] = ao * 255 + 0.5 | 0;
    bk.n++;
  }

  // Indices are 32-bit: a chunk can ask for 16384 cells x 6 faces x 4 corners,
  // and 65535 is not a safe ceiling. renderer.upload downgrades to Uint16Array
  // only when OES_element_index_uint is missing.
  const IDXT = Uint32Array;

  // Six indices at a time, growing the bucket's index buffer when it runs out.
  function pushIdx(bk, a, b, c, d, e, f) {
    if (bk.m + 6 > bk.i.length) bk.i = grow(bk.i, bk.m + 6, IDXT);
    const ii = bk.i, o = bk.m;
    ii[o] = a; ii[o + 1] = b; ii[o + 2] = c; ii[o + 3] = d; ii[o + 4] = e; ii[o + 5] = f;
    bk.m = o + 6;
  }

  // A chunk is 16 x 16 x 64, so it is four 16 x 16 x 16 sections (D.SH already
  // says 16^3 chunks; the fourth dimension comes free from H). The streams stay
  // merged - one vertex buffer and one index buffer per bucket - because the y
  // loop runs bottom to top, so each section is a contiguous range of both, and
  // the ranges come out as secV/secI. The renderer uploads and draws one range
  // per section; NF-26 culls them the same way.
  const NSEC = H / 16;

  // ---- NF-38: snow and ice, decided at mesh time ----
  // The season is not stored in the world and not carried on the vertex: the
  // twelve bytes are all spent, and a save written in July has to read the same in
  // January. So the mesher asks the column, once per column per chunk, whether it
  // is cold this season, and paints the exposed top face with the snow tile (the
  // water surface with the ice tile) when it is. A season change re-meshes; the
  // voxel bytes never move.
  const SNOW_TILE = (MC.BY_NAME && MC.BY_NAME.Snow ? BLOCKS[MC.BY_NAME.Snow].top : 12) | 0;
  const ICE_TILE = (MC.BY_NAME && MC.BY_NAME.Ice ? BLOCKS[MC.BY_NAME.Ice].top : 36) | 0;
  const NO_FROST = new Uint8Array(CS * CS);

  // The calendar day the snow is decided for. The game sets world.frostDay to its
  // calendar day (the clock plus any season lock), and the worker's World gets the
  // same number with each build request: the worker's own clock never ticks, so
  // reading world.clock.day there meshed every chunk for day 0, which is spring.
  function meshDay(world) {
    if (typeof world.frostDay === "number") return world.frostDay;
    return world.clock ? world.clock.day : 0;
  }

  function frostMask(world, cx, cz, day) {
    const m = new Uint8Array(CS * CS);
    const x0 = cx * CS, z0 = cz * CS;
    for (let lz = 0; lz < CS; lz++)
      for (let lx = 0; lx < CS; lx++) m[lx + CS * lz] = world.frozenAt(x0 + lx, z0 + lz, day) ? 1 : 0;
    return m;
  }

  function build(world, cx, cz) {
    const GRID = atlasGrid(), INV = 1 / GRID;
    const mk = (vcap, icap) => ({
      v: new Uint8Array(vcap), w: null, n: 0, i: new IDXT(icap), m: 0,
      ox: cx * CS, oz: cz * CS, oy: 0,
      secV: new Int32Array(NSEC + 1), secI: new Int32Array(NSEC + 1)
    });
    const buckets = { op: mk(4096 * VSTRIDE, 2048), wa: mk(1024 * VSTRIDE, 512), gl: mk(1024 * VSTRIDE, 512) };
    for (const k of ["op", "wa", "gl"]) buckets[k].w = new Uint16Array(buckets[k].v.buffer);
    const x0 = cx * CS, z0 = cz * CS;
    const day = meshDay(world);
    const frost = world.frozenAt ? frostMask(world, cx, cz, day) : NO_FROST;

    // F-13: the mesher reads voxels a few million times per chunk, and
    // world.get() resolves a "cx,cz" string key into a Map on every call. It only
    // ever reaches the centre chunk and its eight neighbours, so those nine
    // arrays - block ids and a 0/1 opacity map - are grabbed once and addressed
    // chunk-locally: lx/lz run from -1 to CS, which is all a face and its
    // ambient-occlusion corners can ever touch.
    const nb = new Array(9), op = new Array(9), chs = new Array(9);
    for (let oz = -1; oz <= 1; oz++) for (let ox = -1; ox <= 1; ox++) {
      const nc = world.chunkAt(cx + ox, cz + oz);
      const k = ox + 1 + 3 * (oz + 1);
      nb[k] = nc ? nc.data : null;
      op[k] = nc ? world.opMap(nc) : null;
      chs[k] = nc || null;
    }
    // Chunk-local read: lx/lz run from -2 to CS+1 around the centre chunk, which
    // is all a face and its ambient-occlusion corners can ever touch. The slot
    // arithmetic is inlined here on purpose - a helper returning the slot would
    // allocate an array per call, and this runs a million times per chunk.
    const at = (lx, lz, y) => {
      if (y < 0 || y >= H) return 0;
      let kx = 1, ax = lx;
      if (lx < 0) { kx = 0; ax = lx + CS; } else if (lx > MASK) { kx = 2; ax = lx - CS; }
      let kz = 1, az = lz;
      if (lz < 0) { kz = 0; az = lz + CS; } else if (lz > MASK) { kz = 2; az = lz - CS; }
      const d = nb[kx + 3 * kz];
      return d ? d[ax + CS * (az + CS * y)] : 0;
    };
    const opaque = (lx, lz, y) => {
      if (y < 0 || y >= H) return 0;
      let kx = 1, ax = lx;
      if (lx < 0) { kx = 0; ax = lx + CS; } else if (lx > MASK) { kx = 2; ax = lx - CS; }
      let kz = 1, az = lz;
      if (lz < 0) { kz = 0; az = lz + CS; } else if (lz > MASK) { kz = 2; az = lz - CS; }
      const d = op[kx + 3 * kz];
      return d ? d[ax + CS * (az + CS * y)] : 0;
    };

    // Light is a field, not a question. Ensuring the window computes the two
    // arrays for all nine chunks in one pass, so grabbing them here costs nine
    // map lookups and the mesh reads them the same way it reads the ids (NF-08).
    MC.Light.ensure(world, cx, cz);
    const lsk = new Array(9), lbl = new Array(9);
    for (let k = 0; k < 9; k++) {
      const nc = chs[k];
      lsk[k] = nc ? nc.sky : null;
      lbl[k] = nc ? nc.blk : null;
    }
    // Brightness of the cell a face looks into. NF-25 split the one number the
    // mesher used to bake into two vertex channels, so this hands back both fields
    // through two module-level slots rather than allocating a pair: it runs once
    // per face. An unloaded neighbour reads as open sky, as it always did.
    let LSK = 15, LBL = 0;
    const lit = (lx, lz, y) => {
      if (y < 0) { LSK = 0; LBL = 0; return; }
      if (y >= H) { LSK = 15; LBL = 0; return; }
      let kx = 1, ax = lx;
      if (lx < 0) { kx = 0; ax = lx + CS; } else if (lx > MASK) { kx = 2; ax = lx - CS; }
      let kz = 1, az = lz;
      if (lz < 0) { kz = 0; az = lz + CS; } else if (lz > MASK) { kz = 2; az = lz - CS; }
      const s = lsk[kx + 3 * kz];
      if (!s) { LSK = 15; LBL = 0; return; }
      const i = ax + CS * (az + CS * y);
      LSK = s[i]; LBL = lbl[kx + 3 * kz][i];
    };

    // Metadata drives the shape now (NF-02 put the byte there, NF-07 reads it):
    // which half of the cell a slab occupies, which way a pair of stairs faces,
    // which wall a ladder leans on. A chunk that never had metadata has none
    // allocated, which reads as all zeros - the lower slab, the first orientation.
    const mt = new Array(9);
    for (let k = 0; k < 9; k++) mt[k] = chs[k] && chs[k].meta ? chs[k].meta : null;
    const metaAt = (lx, lz, y) => {
      if (y < 0 || y >= H) return 0;
      let kx = 1, ax = lx;
      if (lx < 0) { kx = 0; ax = lx + CS; } else if (lx > MASK) { kx = 2; ax = lx - CS; }
      let kz = 1, az = lz;
      if (lz < 0) { kz = 0; az = lz + CS; } else if (lz > MASK) { kz = 2; az = lz - CS; }
      const d = mt[kx + 3 * kz];
      return d ? d[ax + CS * (az + CS * y)] : 0;
    };

    // Ambient occlusion for one corner of a face: how many of the three cells
    // hugging that corner are solid. Pulled out of the cube loop because the
    // shaped path needs exactly the same arithmetic around a smaller face.
    function cornerAO(f, i1, i2, fx, fy, fz) {
      const q1x = fx + (f.t1 === 0 ? (i1 ? 1 : -1) : 0),
            q1y = fy + (f.t1 === 1 ? (i1 ? 1 : -1) : 0),
            q1z = fz + (f.t1 === 2 ? (i1 ? 1 : -1) : 0);
      const r1x = fx + (f.t2 === 0 ? (i2 ? 1 : -1) : 0),
            r1y = fy + (f.t2 === 1 ? (i2 ? 1 : -1) : 0),
            r1z = fz + (f.t2 === 2 ? (i2 ? 1 : -1) : 0);
      const s1 = opaque(q1x, q1z, q1y);
      const s2 = opaque(r1x, r1z, r1y);
      const cc = opaque(
        q1x + (f.t2 === 0 ? (i2 ? 1 : -1) : 0),
        q1z + (f.t2 === 2 ? (i2 ? 1 : -1) : 0),
        q1y + (f.t2 === 1 ? (i2 ? 1 : -1) : 0));
      return (s1 && s2) ? 0 : 3 - (s1 + s2 + cc);
    }

    // ---- NF-07: cells that are not cubes ---------------------------------
    // A shaped cell emits one quad per box face instead of one per cell face.
    // A face is dropped when the space on the far side of it is occupied: by the
    // cell's own geometry (the two boxes of a stair meet in the middle) or by a
    // neighbour whose geometry reaches that far. That is the whole rule, and it
    // is a point test at the centre of the face - see js/shapes.js.
    const EPS = 1e-3;

    function shapeCell(id, meta, b, x, y, z, lx, lz) {
      const bk = b.cutout ? buckets.gl : buckets.op;
      const atRel = (dx, dy, dz) => at(lx + dx, lz + dz, y + dy);
      MC.forEachBox(id, meta, atRel, function (bx0, by0, bz0, bx1, by1, bz1) {
        const lo0 = bx0, lo1 = by0, lo2 = bz0, hi0 = bx1, hi1 = by1, hi2 = bz1;
        for (const f of FACES) {
          // The cell on the far side of this face, and where in that cell the face
          // looks from. A face on the cell boundary lands next door; one inside the
          // cell (a stair's two boxes) stays here.
          const sx = lx + (f.a === 0 ? (f.s > 0 ? hi0 + EPS : lo0 - EPS) : (bx0 + bx1) * 0.5);
          const sy = y + (f.a === 1 ? (f.s > 0 ? hi1 + EPS : lo1 - EPS) : (by0 + by1) * 0.5);
          const sz = lz + (f.a === 2 ? (f.s > 0 ? hi2 + EPS : lo2 - EPS) : (bz0 + bz1) * 0.5);
          const ix = Math.floor(sx), iy = Math.floor(sy), iz = Math.floor(sz);
          const own = ix === lx && iy === y && iz === lz;
          if (own) {
            if (MC.coversPoint(id, meta, sx - lx, sy - y, sz - lz, atRel)) continue;
          } else {
            const nbId = at(ix, iz, iy);
            if (nbId && MC.hidesFace(nbId) && MC.coversPoint(nbId, metaAt(ix, iz, iy),
                sx - ix, sy - iy, sz - iz, (dx, dy, dz) => at(ix + dx, iz + dz, iy + dy))) continue;
          }
          const tile = f.a === 1 ? (f.s > 0 ? b.top : b.bottom) : b.side;
          const tx = tile % GRID, ty = (tile / GRID) | 0;
          lit(ix, iz, iy);
          const sky = LSK, blk = LBL;
          const base = bk.n;
          const uAx = f.u === 0 ? f.t1 : f.t2, vAx = f.v === 0 ? f.t1 : f.t2;
          const ao = [3, 3, 3, 3];
          for (let k = 0; k < 4; k++) {
            const i1 = CORNERS[k][0], i2 = CORNERS[k][1];
            const px = x + (f.a === 0 ? (f.s > 0 ? hi0 : lo0) : 0) +
                       (f.t1 === 0 ? (i1 ? hi0 : lo0) : 0) + (f.t2 === 0 ? (i2 ? hi0 : lo0) : 0);
            const py = y + (f.a === 1 ? (f.s > 0 ? hi1 : lo1) : 0) +
                       (f.t1 === 1 ? (i1 ? hi1 : lo1) : 0) + (f.t2 === 1 ? (i2 ? hi1 : lo1) : 0);
            const pz = z + (f.a === 2 ? (f.s > 0 ? hi2 : lo2) : 0) +
                       (f.t1 === 2 ? (i1 ? hi2 : lo2) : 0) + (f.t2 === 2 ? (i2 ? hi2 : lo2) : 0);
            // The box's own extent inside the tile, so a half-height side shows the
            // lower half of the texture instead of a squeezed whole one: a stone
            // slab reads as the bottom of a stone block, which is what it is.
            const uF = (f.u === 0 ? i1 : i2) ? (uAx === 0 ? hi0 : uAx === 1 ? hi1 : hi2)
                                             : (uAx === 0 ? lo0 : uAx === 1 ? lo1 : lo2);
            const vF = (f.v === 0 ? i1 : i2) ? (vAx === 0 ? hi0 : vAx === 1 ? hi1 : hi2)
                                             : (vAx === 0 ? lo0 : vAx === 1 ? lo1 : lo2);
            const su = (tx + 0.02 + 0.96 * uF) * INV;
            const sv = (ty + 0.02 + 0.96 * (f.vf ? 1 - vF : vF)) * INV;
            if (!own && !b.cutout) ao[k] = cornerAO(f, i1, i2, ix, iy, iz);
            putVertex(bk, px, py, pz, su, sv, sky, blk, f.sh,
                      b.cutout ? 0.95 : AOSTEP[ao[k]]);
          }
          if (ao[0] + ao[2] > ao[1] + ao[3]) {
            pushIdx(bk, base, base + 1, base + 2, base, base + 2, base + 3);
          } else {
            pushIdx(bk, base + 1, base + 2, base + 3, base + 1, base + 3, base);
          }
        }
      });
    }

    // A cross block is two vertical quads along the cell diagonals, drawn from both
    // sides: a wheat field has to be seen from every angle and a torch is a sprite.
    // No ambient occlusion (there is no solid cell to occlude against) and the light
    // is read in the cell the plant stands in, not next door.
    const CROSS_UV = [0, 0, 1, 0, 1, 1, 0, 1];
    function crossCell(id, b, x, y, z, lx, lz) {
      const cs = MC.crossOf(id), bk = buckets.gl;
      const ins = cs[0], hgt = cs[1];
      const tile = b.side, tx = tile % GRID, ty = (tile / GRID) | 0;
      lit(lx, lz, y);
      const sky = LSK, blk = LBL;
      for (let p = 0; p < 2; p++) {
        const ax = ins, az = p ? 1 - ins : ins, bx = 1 - ins, bz = p ? ins : 1 - ins;
        const base = bk.n;
        for (let k = 0; k < 4; k++) {
          const far = (k === 1 || k === 2), up = k >= 2;
          putVertex(bk, x + (far ? bx : ax), y + (up ? hgt : 0), z + (far ? bz : az),
                    (tx + 0.02 + 0.96 * CROSS_UV[k * 2]) * INV,
                    (ty + 0.02 + 0.96 * CROSS_UV[k * 2 + 1]) * INV,
                    sky, blk, 1, 0.95);
        }
        pushIdx(bk, base, base + 1, base + 2, base, base + 2, base + 3);
        pushIdx(bk, base, base + 2, base + 1, base, base + 3, base + 2);
      }
    }

    const cd = nb[4];
    const md = mt[4];
    for (let y = 0; y < H; y++) {
      // A new section starts at y = 0, 16, 32, 48. Record where it starts in each
      // bucket and move the vertex origin with it; the y loop only runs upwards, so
      // the ranges cannot interleave.
      if ((y & 15) === 0) {
        const s = y >> 4;
        for (const k of ["op", "wa", "gl"]) {
          const bk = buckets[k];
          bk.secV[s] = bk.n; bk.secI[s] = bk.m; bk.oy = s * 16;
        }
      }
      for (let lz = 0; lz < CS; lz++) {
        for (let lx = 0; lx < CS; lx++) {
          const x = x0 + lx, z = z0 + lz;
          const ci = lx + CS * (lz + CS * y);
          const id = cd ? cd[ci] : 0;
          if (!id) continue;
          const b = BLOCKS[id];
          if (MC.isCross(id)) { crossCell(id, b, x, y, z, lx, lz); continue; }
          if (MC.hasShape(id)) { shapeCell(id, md ? md[ci] : 0, b, x, y, z, lx, lz); continue; }
          const bk = b.liquid ? buckets.wa : (b.cutout ? buckets.gl : buckets.op);
          const liquid = !!b.liquid;
          let hgt = 1;
          // NF-10: a flowing cell is thinner the further it is from its source, and
          // the level lives in the voxel's metadata. A source or a lake surface is
          // level 0 and stays at the height it has always had.
          if (liquid && at(lx, lz, y + 1) !== id) {
            const lv = md ? (md[ci] & 7) : 0;
            hgt = 0.86 - lv * 0.09;
          }

          for (const f of FACES) {
            const fx = lx + (f.a === 0 ? f.s : 0),
                  fy = y + (f.a === 1 ? f.s : 0),
                  fz = lz + (f.a === 2 ? f.s : 0);
            const nb2 = at(fx, fz, fy);
            if (liquid) { if (nb2 === id) continue; }
            else if (MC.hidesFace(nb2) && (nb2 < MC.SHAPED_FIRST ||
                       MC.shapeFills(nb2, metaAt(fx, fz, fy)))) continue;

            let tile = f.a === 1 ? (f.s > 0 ? b.top : b.bottom) : b.side;
            // Reaching this line means the face is exposed, which is exactly the
            // condition for a snow layer: the sky can see it.
            if (frost[lx + CS * lz] && f.a === 1 && f.s > 0)
              tile = liquid ? ICE_TILE : SNOW_TILE;
            const tx = tile % GRID, ty = (tile / GRID) | 0;
            // Light is read in the cell the face looks into, not in the solid cell
            // it belongs to: that is what keeps a sunlit surface face at full
            // brightness and what lets a torch light the wall next to it.
            lit(fx, fz, fy);
            const sky = LSK, blk = LBL;
            const base = bk.n;
            const ao = [0, 0, 0, 0];
            // The mirrored water quad below needs indices but no vertices, and
            // pushIdx grows those.

            for (let k = 0; k < 4; k++) {
              const i1 = CORNERS[k][0], i2 = CORNERS[k][1];
              let px = x + (f.a === 0 ? (f.s > 0 ? 1 : 0) : 0) + (f.t1 === 0 ? i1 : 0) + (f.t2 === 0 ? i2 : 0);
              let py = y + (f.a === 1 ? (f.s > 0 ? 1 : 0) : 0) + (f.t1 === 1 ? i1 : 0) + (f.t2 === 1 ? i2 : 0);
              let pz = z + (f.a === 2 ? (f.s > 0 ? 1 : 0) : 0) + (f.t1 === 2 ? i1 : 0) + (f.t2 === 2 ? i2 : 0);
              if (hgt < 1 && py === y + 1) py = y + hgt;

              const iu = f.u === 0 ? i1 : i2;
              const iv = f.v === 0 ? i1 : i2;
              const su = (tx + 0.02 + 0.96 * iu) * INV;
              const sv = (ty + 0.02 + 0.96 * (f.vf ? 1 - iv : iv)) * INV;

              let sh = f.sh, aoF;
              if (liquid || b.cutout) {
                aoF = 0.95;
              } else {
                ao[k] = cornerAO(f, i1, i2, fx, fy, fz);
                aoF = AOSTEP[ao[k]];
              }
              putVertex(bk, px, py, pz, su, sv, sky, blk, sh, aoF);
            }
            if (ao[0] + ao[2] > ao[1] + ao[3]) {
              pushIdx(bk, base, base + 1, base + 2, base, base + 2, base + 3);
            } else {
              pushIdx(bk, base + 1, base + 2, base + 3, base + 1, base + 3, base);
            }
            // T-20 (F-18): a water surface with air over it has to be seen from
            // underneath too - culling is on for the water pass, so a diver would
            // otherwise look straight through the surface into the sky. Same four
            // vertices, opposite winding: six indices, no new vertices, no new draw.
            // Only when the cell above is air; with a solid over it, that solid is
            // what you see from below anyway and a second quad would z-fight it.
            if (liquid && f.a === 1 && f.s > 0 && nb2 === 0) {
              if (ao[0] + ao[2] > ao[1] + ao[3]) {
                pushIdx(bk, base, base + 2, base + 1, base, base + 3, base + 2);
              } else {
                pushIdx(bk, base + 1, base + 3, base + 2, base + 1, base, base + 3);
              }
            }
          }
        }
      }
    }
    // NF-26: what the renderer needs in order to skip a section without anyone
    // noticing. `opaque` counts the light-blocking cells in it and `maxL` the
    // brightest light in it - both are what the cave-culling gate reports.
    // `airFace` is the one that drives the decision: bit k is set when at least
    // one of the 256 cells on that face is NOT light-blocking, so the section can
    // exchange air - and therefore sight lines - with whatever lies that way.
    // Faces are -x, +x, -z, +z, -y, +y. The renderer floods along those edges
    // outward from the section the camera is in; a section the flood never reaches
    // has nothing visible in it, because every face it meshed sits against a cell
    // no ray from the camera can get to without passing through solid rock.
    const stats = new Array(NSEC);
    const opC = op[4], CS2 = CS * CS;
    for (let s = 0; s < NSEC; s++) {
      const y0 = s * 16, y1 = y0 + 15;
      let opaqueN = 0, maxL = 0, airFace = 0;
      // Where on each face the open cells are, not just whether there are any.
      // 256 bits per face, bit (a*16 + b) for the cell at (a, b) on that face.
      // Opposite faces use the same (a, b) parameterisation, so two neighbours can
      // be ANDed word by word and the bits line up on the shared face.
      const mask = new Uint32Array(48);
      if (opC) {
        for (let y = y0; y <= y1; y++) {
          const row = CS2 * y;
          for (let i = 0; i < CS2; i++) {
            if (opC[row + i]) opaqueN++;
            const l = lsk[4] ? (lsk[4][row + i] > lbl[4][row + i] ? lsk[4][row + i] : lbl[4][row + i]) : 15;
            if (l > maxL) maxL = l;
          }
        }
        // The four side faces: a 16x16 column of cells at the edge of the chunk,
        // indexed (a = the other horizontal axis, b = height).
        for (let f = 0; f < 4; f++) {
          const off = f * 8;
          for (let b = 0; b < CS; b++) {
            const row = CS2 * (y0 + b);
            for (let a = 0; a < CS; a++) {
              const li = f === 0 ? CS * a + row                 // lx = 0
                       : f === 1 ? MASK + CS * a + row           // lx = MASK
                       : f === 2 ? a + row                       // lz = 0
                       : a + CS * MASK + row;                    // lz = MASK
              if (!opC[li]) { const t = a * 16 + b; mask[off + (t >> 5)] |= 1 << (t & 31); airFace |= 1 << f; }
            }
          }
        }
        // The floor and ceiling of the section: a whole 16x16 slab, (a = x, b = z).
        for (let i = 0; i < CS2; i++) {
          const t = (i & MASK) * 16 + ((i >> 4) & MASK), w = t >> 5, bit = 1 << (t & 31);
          if (!opC[CS2 * y0 + i]) { mask[32 + w] |= bit; airFace |= 16; }
          if (!opC[CS2 * y1 + i]) { mask[40 + w] |= bit; airFace |= 32; }
        }
      }
      stats[s] = { opaque: opaqueN, maxL: maxL, airFace: airFace, mask: mask };
    }

    // Views, not copies: the byte view is what the renderer uploads per section,
    // and secV/secI say where each 16-tall section starts in both streams.
    const out = { stats: stats };
    for (const k of ["op", "wa", "gl"]) {
      const b = buckets[k];
      b.secV[NSEC] = b.n; b.secI[NSEC] = b.m;
      out[k] = { v: b.v.subarray(0, b.n * VSTRIDE), i: b.i.subarray(0, b.m),
                 secV: b.secV, secI: b.secI };
    }
    return out;
  }

  // NF-29: distant terrain. A coarse cell is `lv` blocks on a side, and a coarse
  // section is still the same 16x16x16 box in the world - it is just built from
  // 16/lv cells per side instead of 16. Everything after the mesher is unchanged:
  // the same 12-byte vertex, the same secV/secI ranges, the same culling stats, the
  // same upload path. The positions written are coarse cell indices times 256 and
  // the renderer multiplies them by the mesh's `scale` before adding the section
  // origin, so a coarse vertex costs exactly as many bytes as a fine one while a 4x
  // section carries about a sixteenth of the triangles.
  //
  // What is deliberately dropped at distance: ambient occlusion (its three samples
  // per corner would land on one coarse cell each and read as noise), shapes (a
  // fence at 4x is a smear), and water's 0.86 surface (a sub-cell detail). What is
  // kept: the three buckets, face shading, real light read in the cell the face
  // looks into, and the air masks NF-26 floods over.
  function lod(world, cx, cz, lv) {
    lv = lv | 0;
    if (lv < 2) return build(world, cx, cz);
    const GRID = atlasGrid(), INV = 1 / GRID;
    const n = (CS / lv) | 0, nh = (H / lv) | 0, per = n;   // coarse cells per side / per section
    const mk = (vcap, icap) => ({
      v: new Uint8Array(vcap), w: null, n: 0, i: new IDXT(icap), m: 0,
      // Positions are coarse indices, so the bucket origin is the origin: the
      // renderer's uOrg carries the whole world offset, scaled by lv.
      ox: 0, oz: 0, oy: 0,
      secV: new Int32Array(NSEC + 1), secI: new Int32Array(NSEC + 1)
    });
    const buckets = { op: mk(1024 * VSTRIDE, 512), wa: mk(256 * VSTRIDE, 128), gl: mk(256 * VSTRIDE, 128) };
    for (const k of ["op", "wa", "gl"]) buckets[k].w = new Uint16Array(buckets[k].v.buffer);

    const nb = new Array(9), op = new Array(9), chs = new Array(9);
    for (let oz = -1; oz <= 1; oz++) for (let ox = -1; ox <= 1; ox++) {
      const nc = world.chunkAt(cx + ox, cz + oz);
      const k = ox + 1 + 3 * (oz + 1);
      nb[k] = nc ? nc.data : null;
      op[k] = nc ? world.opMap(nc) : null;
      chs[k] = nc || null;
    }
    // The sample point sits at the centre of a coarse cell, so lx reaches lv cells
    // outside the chunk - still inside the +/-CS window this arithmetic handles.
    const at = (lx, lz, y) => {
      if (y < 0 || y >= H) return 0;
      let kx = 1, ax = lx;
      if (lx < 0) { kx = 0; ax = lx + CS; } else if (lx > MASK) { kx = 2; ax = lx - CS; }
      let kz = 1, az = lz;
      if (lz < 0) { kz = 0; az = lz + CS; } else if (lz > MASK) { kz = 2; az = lz - CS; }
      const d = nb[kx + 3 * kz];
      return d ? d[ax + CS * (az + CS * y)] : 0;
    };
    const opaque = (lx, lz, y) => {
      if (y < 0 || y >= H) return 1;
      let kx = 1, ax = lx;
      if (lx < 0) { kx = 0; ax = lx + CS; } else if (lx > MASK) { kx = 2; ax = lx - CS; }
      let kz = 1, az = lz;
      if (lz < 0) { kz = 0; az = lz + CS; } else if (lz > MASK) { kz = 2; az = lz - CS; }
      const d = op[kx + 3 * kz];
      return d ? d[ax + CS * (az + CS * y)] : 0;
    };
    MC.Light.ensure(world, cx, cz);
    const lsk = new Array(9), lbl = new Array(9);
    for (let k = 0; k < 9; k++) {
      const nc = chs[k];
      lsk[k] = nc ? nc.sky : null;
      lbl[k] = nc ? nc.blk : null;
    }
    let LSK = 15, LBL = 0;
    const lit = (lx, lz, y) => {
      if (y < 0) { LSK = 0; LBL = 0; return; }
      if (y >= H) { LSK = 15; LBL = 0; return; }
      let kx = 1, ax = lx;
      if (lx < 0) { kx = 0; ax = lx + CS; } else if (lx > MASK) { kx = 2; ax = lx - CS; }
      let kz = 1, az = lz;
      if (lz < 0) { kz = 0; az = lz + CS; } else if (lz > MASK) { kz = 2; az = lz - CS; }
      const s = lsk[kx + 3 * kz];
      if (!s) { LSK = 15; LBL = 0; return; }
      const i = ax + CS * (az + CS * y);
      LSK = s[i]; LBL = lbl[kx + 3 * kz][i];
    };

    const half = lv >> 1;
    // NF-38: the same snow rule as the fine mesh, sampled at the coarse cell.
    const day = meshDay(world);
    const frost = world.frozenAt ? frostMask(world, cx, cz, day) : NO_FROST;
    for (let cy = 0; cy < nh; cy++) {
      // A coarse layer starts a new section every 16/lv layers, which is an exact
      // integer because lv is 2 or 4 and a section is 16 tall.
      if (cy % per === 0) {
        const s = cy / per;
        for (const k of ["op", "wa", "gl"]) {
          const bk = buckets[k];
          bk.secV[s] = bk.n; bk.secI[s] = bk.m;
          // Positions are coarse indices, so the section origin has to be a coarse
          // index too: putVertex subtracts it before scaling, and the renderer adds
          // s*16 back in world units.
          bk.oy = s * per;
        }
      }
      for (let cb = 0; cb < n; cb++) {
        for (let ca = 0; ca < n; ca++) {
          const lx = ca * lv + half, lz = cb * lv + half, y = cy * lv + half;
          const id = at(lx, lz, y);
          if (!id) continue;
          const b = BLOCKS[id];
          const bk = b.liquid ? buckets.wa : (b.cutout ? buckets.gl : buckets.op);
          for (const f of FACES) {
            const fx = lx + (f.a === 0 ? f.s * lv : 0),
                  fy = y + (f.a === 1 ? f.s * lv : 0),
                  fz = lz + (f.a === 2 ? f.s * lv : 0);
            const nb2 = at(fx, fz, fy);
            if (b.liquid) { if (nb2 === id) continue; }
            else if (MC.hidesFace(nb2)) continue;
            let tile = f.a === 1 ? (f.s > 0 ? b.top : b.bottom) : b.side;
            if (frost[lx + CS * lz] && f.a === 1 && f.s > 0)
              tile = b.liquid ? ICE_TILE : SNOW_TILE;
            const tx = tile % GRID, ty = (tile / GRID) | 0;
            lit(fx, fz, fy);
            const sky = LSK, blk = LBL;
            const base = bk.n;
            for (let k = 0; k < 4; k++) {
              const i1 = CORNERS[k][0], i2 = CORNERS[k][1];
              const px = ca + (f.a === 0 ? (f.s > 0 ? 1 : 0) : 0) + (f.t1 === 0 ? i1 : 0) + (f.t2 === 0 ? i2 : 0);
              const py = cy + (f.a === 1 ? (f.s > 0 ? 1 : 0) : 0) + (f.t1 === 1 ? i1 : 0) + (f.t2 === 1 ? i2 : 0);
              const pz = cb + (f.a === 2 ? (f.s > 0 ? 1 : 0) : 0) + (f.t1 === 2 ? i1 : 0) + (f.t2 === 2 ? i2 : 0);
              const iu = f.u === 0 ? i1 : i2;
              const iv = f.v === 0 ? i1 : i2;
              const su = (tx + 0.02 + 0.96 * iu) * INV;
              const sv = (ty + 0.02 + 0.96 * (f.vf ? 1 - iv : iv)) * INV;
              putVertex(bk, px, py, pz, su, sv, sky, blk, f.sh, 0.95);
            }
            pushIdx(bk, base, base + 1, base + 2, base, base + 2, base + 3);
          }
        }
      }
    }

    // The same stats NF-26 floods over, on the coarse grid. A coarse cell on a face
    // sets the bit of the fine cell in its corner, which is the bit the neighbour
    // chunk sets for the same coarse cell, so MC.mesh.linked still lines up.
    const stats = new Array(NSEC);
    for (let s = 0; s < NSEC; s++) {
      const mask = new Uint32Array(48);
      let opaqueN = 0, maxL = 0, airFace = 0;
      const c0 = s * per, c1 = c0 + per - 1;
      for (let cy = c0; cy <= c1; cy++) {
        for (let cb = 0; cb < n; cb++) {
          for (let ca = 0; ca < n; ca++) {
            const lx = ca * lv + half, lz = cb * lv + half, y = cy * lv + half;
            if (opaque(lx, lz, y)) { opaqueN++; continue; }
            lit(lx, lz, y);
            if (LSK > maxL) maxL = LSK;
            if (LBL > maxL) maxL = LBL;
            // The bit a coarse cell sets is the bit of the fine cell in its corner,
            // and the (a, b) parameterisation has to match js/mesher.js's fine mask
            // exactly: side faces run (a = the other horizontal axis, b = height in
            // the section), floor and ceiling run (a = x, b = z). Only then does
            // MC.mesh.linked line two neighbours up.
            const hb = (cy - c0) * lv, wx = ca * lv, wz = cb * lv;
            const tX = wz * 16 + hb;      // the -x / +x faces: (a = z, b = height)
            const tZ = wx * 16 + hb;      // the -z / +z faces: (a = x, b = height)
            const tY = wx * 16 + wz;      // floor and ceiling: (a = x, b = z)
            if (ca === 0) { mask[0 + (tX >> 5)] |= 1 << (tX & 31); airFace |= 1; }
            if (ca === n - 1) { mask[8 + (tX >> 5)] |= 1 << (tX & 31); airFace |= 2; }
            if (cb === 0) { mask[16 + (tZ >> 5)] |= 1 << (tZ & 31); airFace |= 4; }
            if (cb === n - 1) { mask[24 + (tZ >> 5)] |= 1 << (tZ & 31); airFace |= 8; }
            if (cy === c0) { mask[32 + (tY >> 5)] |= 1 << (tY & 31); airFace |= 16; }
            if (cy === c1) { mask[40 + (tY >> 5)] |= 1 << (tY & 31); airFace |= 32; }
          }
        }
      }
      stats[s] = { opaque: opaqueN, maxL: maxL, airFace: airFace, mask: mask };
    }

    const out = { stats: stats, scale: lv };
    for (const k of ["op", "wa", "gl"]) {
      const b = buckets[k];
      b.secV[NSEC] = b.n; b.secI[NSEC] = b.m;
      out[k] = { v: b.v.subarray(0, b.n * VSTRIDE), i: b.i.subarray(0, b.m),
                 secV: b.secV, secI: b.secI };
    }
    return out;
  }

  // The old 6-float vertex, in world coordinates, for the geometry tests
  // (test/geom.js, test/biome.js, test/smoke.js). Production never calls it: it
  // exists so those gates can keep asserting the same positions, UVs and
  // brightness they always did while the real stream is 12 bytes wide.
  function expand(buckets, cx, cz) {
    const res = {};
    const sc = buckets.scale || 1;         // NF-29: coarse vertices hold cell indices, not cells
    for (const k of ["op", "wa", "gl"]) {
      const b = buckets[k], w = new Uint16Array(b.v.buffer, b.v.byteOffset, b.v.length / 2);
      const n = b.v.length / VSTRIDE, v = new Float32Array(n * 6);
      for (let q = 0; q < n; q++) {
        const o = q * VSTRIDE, t = q * 6;
        const u = q * (VSTRIDE >> 1);                     // 6 u16 slots per vertex
        v[t] = (w[u] * sc + cx * CS * 256) / 256;
        v[t + 1] = w[u + 1] * sc / 256;                   // section origin added below
        v[t + 2] = (w[u + 2] * sc + cz * CS * 256) / 256;
        v[t + 3] = b.v[o + 6] / 255;
        v[t + 4] = b.v[o + 7] / 255;
        const lum = Math.max(Math.max(b.v[o + 8], b.v[o + 9]) / 15, MINLUM);
        v[t + 5] = (b.v[o + 10] / 255) * (b.v[o + 11] / 255) * lum;
      }
      // A vertex's y is relative to its own section, so the origin has to come
      // from the range it falls in.
      for (let s = 0; s < NSEC; s++) {
        for (let q = b.secV[s]; q < b.secV[s + 1]; q++) v[q * 6 + 1] += s * 16;
      }
      res[k] = { v: v, i: b.i };
    }
    return res;
  }

  // Do two sections have an open cell at the same place on the face they share?
  // Each mask is 256 bits for one face, eight words; the offsets pick which face
  // on each side. The renderer walks its visibility flood with this, and only
  // calls it when both faces already report some air.
  function linked(ma, oa, mb, ob) {
    return ((ma[oa] & mb[ob]) | (ma[oa + 1] & mb[ob + 1]) |
            (ma[oa + 2] & mb[ob + 2]) | (ma[oa + 3] & mb[ob + 3]) |
            (ma[oa + 4] & mb[ob + 4]) | (ma[oa + 5] & mb[ob + 5]) |
            (ma[oa + 6] & mb[ob + 6]) | (ma[oa + 7] & mb[ob + 7])) !== 0;
  }

  MC.mesh = { build, lod, expand, linked, meshDay, VSTRIDE, MINLUM };
})(window.MC);
