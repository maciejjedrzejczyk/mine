/* NF-43: creature models. Data in, triangles and matrices out.
 *
 * A creature is a list of cuboids — pivot, size, one tile from the creature
 * atlas, and the animation group it belongs to. That is the whole definition,
 * which is deliberate: NF-44 adds sheep, cows, pigs and chickens, and it should
 * do that by adding rows to MC.MODELS, not by writing drawing code.
 *
 * Two things come out of a model:
 *   modelMesh(type)  one static mesh per model type, built once. Each vertex
 *                    carries the index of the part it belongs to, so the whole
 *                    animal is one draw call and the parts move by matrix.
 *   modelAnim(type,e) the per-part matrices for one frame: legs swing, head
 *                    turns, tail flicks, body bobs, a dead animal tips over.
 *
 * The matrices are uniforms, not vertex writes: the spec asks for "one shared
 * VBO per model and a per-entity uniform matrix", and it keeps the CPU out of
 * the transform. A 12-part animal is 12 mat4s a frame instead of 300 vertices.
 *
 * Model space: feet at y = 0, the animal faces +x. That is not arbitrary — the
 * entity's heading is used as rotY(heading), and rotY takes +x to
 * (cos h, 0, -sin h), which is exactly the velocity js/entities.js asks the body
 * for. Facing is therefore free: no atan2, no per-model fudge.
 */
(function (MC) {
  "use strict";

  // The creature atlas: 64x64, sixteen 16x16 tiles, painted in js/textures.js.
  // Separate from the terrain atlas on purpose — the terrain tiles are 16x16 of
  // stone and grass, and mixing animal hides into that grid would mean re-uploading
  // the world's texture whenever a new animal arrived.
  const ATLAS = 64, TILE = 16, COLS = ATLAS / TILE;
  MC.CREATURE = { ATLAS: ATLAS, TILE: TILE, COLS: COLS };

  // Tile names, so a model reads as an animal and not as a number.
  const TILES = {
    hide: 0, hideDark: 1, wool: 2, woolDark: 3,
    skin: 4, muzzle: 5, hoof: 6, beak: 7,
    feather: 8, eye: 9, mane: 10, tail: 11,
    scale: 12, wing: 13, horn: 14, spare: 15
  };
  MC.CTILES = TILES;

  // How many parts one animal may have. A mat4 array in a vertex shader is
  // allowed to be indexed by a non-constant expression (only samplers and
  // fragment-shader arrays are not), so this is one uniform call per animal —
  // 12 mat4 is 48 vec4, against a WebGL1 floor of 128 vertex uniform vectors.
  const MAX_PARTS = 12;
  MC.MODEL_PART_MAX = MAX_PARTS;

  // The face table: corner order is counter-clockwise seen from outside, which is
  // what test/geom.js checks, and the shade matches js/mesher.js so an animal in a
  // cave goes dark the same way the wall next to it does.
  const FACES = [
    { n: [1, 0, 0], c: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]], sh: 0.74 },
    { n: [-1, 0, 0], c: [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]], sh: 0.74 },
    { n: [0, 1, 0], c: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]], sh: 1.0 },
    { n: [0, -1, 0], c: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], sh: 0.5 },
    { n: [0, 0, 1], c: [[1, 0, 1], [1, 1, 1], [0, 1, 1], [0, 0, 1]], sh: 0.88 },
    { n: [0, 0, -1], c: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]], sh: 0.88 }
  ];

  // ---------------------------------------------------------------- the models
  //
  // `pivot` is where the part hangs from, in model space; `size` is the box;
  // `anim` picks the motion: body, head, legA/legB (opposite phase), tail, ear,
  // wing. A part with no `anim` is welded to the model.
  const MODELS = {
    // The NF-42 stand-in: a four-legged animal of no particular species, used by
    // every gate until NF-44 puts real ones here.
    walker: {
      parts: [
        { name: "body", pivot: [0, 0.55, 0], size: [0.86, 0.42, 0.52], tile: "hide", anim: "body" },
        { name: "head", pivot: [0.52, 0.86, 0], size: [0.34, 0.34, 0.34], tile: "hideDark", anim: "head" },
        { name: "muzzle", pivot: [0.72, 0.78, 0], size: [0.14, 0.16, 0.2], tile: "muzzle", anim: "head" },
        // Dark legs against a light body: at four blocks the silhouette is all you
        // get, and a same-coloured leg merges into the body and reads as a loaf.
        // anchor "top": the pivot is the hip, and the leg hangs from it to the
        // floor. Centre-anchored legs (which is what this was until NF-44) leave a
        // four-legged animal floating a fifth of a block above the ground.
        { name: "legFL", anchor: "top", pivot: [0.3, 0.69, -0.16], size: [0.15, 0.69, 0.15], tile: "hideDark", anim: "legA" },
        { name: "legFR", anchor: "top", pivot: [0.3, 0.69, 0.16], size: [0.15, 0.69, 0.15], tile: "hideDark", anim: "legB" },
        { name: "legBL", anchor: "top", pivot: [-0.3, 0.69, -0.16], size: [0.15, 0.69, 0.15], tile: "hideDark", anim: "legB" },
        { name: "legBR", anchor: "top", pivot: [-0.3, 0.69, 0.16], size: [0.15, 0.69, 0.15], tile: "hideDark", anim: "legA" },
        { name: "tail", pivot: [-0.44, 0.72, 0], size: [0.24, 0.1, 0.1], tile: "tail", anim: "tail" },
        // Two boxes of the eye tile, protruding from the head. A box can only carry
        // one tile, so the face is a separate part - and the pupil is what makes an
        // animal look like it is looking at you rather than at the horizon.
        { name: "eyeL", pivot: [0.68, 0.92, -0.16], size: [0.06, 0.08, 0.04], tile: "eye", anim: "head" },
        { name: "eyeR", pivot: [0.68, 0.92, 0.16], size: [0.06, 0.08, 0.04], tile: "eye", anim: "head" }
      ]
    },
    // A small animal that sits: no legs to swing, so it exercises the head, ear
    // and tail groups instead, and it is what a penned animal looks like.
    sitter: {
      parts: [
        { name: "body", pivot: [0, 0.24, 0], size: [0.44, 0.48, 0.44], tile: "wool", anim: "body" },
        { name: "head", pivot: [0.16, 0.66, 0], size: [0.3, 0.3, 0.3], tile: "wool", anim: "head" },
        { name: "earL", pivot: [0.14, 0.82, -0.1], size: [0.08, 0.16, 0.08], tile: "woolDark", anim: "ear" },
        { name: "earR", pivot: [0.14, 0.82, 0.1], size: [0.08, 0.16, 0.08], tile: "woolDark", anim: "ear" },
        { name: "tail", pivot: [-0.24, 0.3, 0], size: [0.18, 0.08, 0.08], tile: "tail", anim: "tail" }
      ]
    }
  };
  // The four-legged template every NF-44 species is written from. Five numbers
  // describe the animal - trunk length, trunk height, depth, leg length, head
  // size - and the tiles say what it is made of. A builder rather than five hand
  // written part lists because the proportions have to stay consistent with the
  // physics box in js/entities.js, and a number copied by hand from one animal to
  // the next is how you get a cow whose legs end in the air.
  function quad(o) {
    const L = o.len, H = o.tall, D = o.deep, LH = o.legs, HS = o.head;
    const bodyY = LH + H * 0.5;
    const headY = bodyY + H * 0.25;
    const headX = L * 0.6;
    const legW = Math.max(0.09, LH * 0.26);
    const parts = [
      { name: "body", pivot: [0, bodyY, 0], size: [L, H, D], tile: o.bodyTile || o.body, anim: "body" },
      { name: "head", pivot: [headX, headY, 0], size: [HS, HS, HS * 0.92], tile: o.headTile || o.head, anim: "head" },
      { name: "muzzle", pivot: [headX + HS * 0.6, headY - HS * 0.12, 0],
        size: [HS * 0.34, HS * 0.42, HS * 0.6], tile: o.muzzle || "muzzle", anim: "head" },
      { name: "legFL", anchor: "top", pivot: [L * 0.32, LH, -D * 0.3], size: [legW, LH, legW], tile: o.legTile, anim: "legA" },
      { name: "legFR", anchor: "top", pivot: [L * 0.32, LH, D * 0.3], size: [legW, LH, legW], tile: o.legTile, anim: "legB" },
      { name: "legBL", anchor: "top", pivot: [-L * 0.32, LH, -D * 0.3], size: [legW, LH, legW], tile: o.legTile, anim: "legB" },
      { name: "legBR", anchor: "top", pivot: [-L * 0.32, LH, D * 0.3], size: [legW, LH, legW], tile: o.legTile, anim: "legA" },
      { name: "tail", pivot: [-L * 0.56, bodyY + H * 0.2, 0], size: [L * 0.22, D * 0.16, D * 0.16],
        tile: o.tail || "tail", anim: "tail" },
      { name: "eyeL", pivot: [headX + HS * 0.42, headY + HS * 0.2, -HS * 0.44],
        size: [HS * 0.16, HS * 0.24, HS * 0.1], tile: "eye", anim: "head" },
      { name: "eyeR", pivot: [headX + HS * 0.42, headY + HS * 0.2, HS * 0.44],
        size: [HS * 0.16, HS * 0.24, HS * 0.1], tile: "eye", anim: "head" }
    ];
    if (o.horns)
      parts.push({ name: "hornL", pivot: [headX, headY + HS * 0.55, -HS * 0.4], size: [HS * 0.14, HS * 0.3, HS * 0.14], tile: "horn", anim: "head" },
                 { name: "hornR", pivot: [headX, headY + HS * 0.55, HS * 0.4], size: [HS * 0.14, HS * 0.3, HS * 0.14], tile: "horn", anim: "head" });
    if (o.ears)
      parts.push({ name: "earL", pivot: [headX - HS * 0.1, headY + HS * 0.55, -HS * 0.3], size: [HS * 0.2, HS * 0.55, HS * 0.16], tile: o.headTile || o.head, anim: "ear" },
                 { name: "earR", pivot: [headX - HS * 0.1, headY + HS * 0.55, HS * 0.3], size: [HS * 0.2, HS * 0.55, HS * 0.16], tile: o.headTile || o.head, anim: "ear" });
    if (o.wings)
      parts.push({ name: "wingL", pivot: [0, bodyY + H * 0.3, -D * 0.5], size: [L * 0.42, H * 0.12, D * 0.5], tile: "wing", anim: "wing" },
                 { name: "wingR", pivot: [0, bodyY + H * 0.3, D * 0.5], size: [L * 0.42, H * 0.12, D * 0.5], tile: "wing", anim: "wing" });
    return { parts: parts };
  }

  // The species. Each row's proportions have to fit the body box in
  // js/entities.js - test/geom.js checks that, per species, every frame.
  // Note the *Tile names: `legs` and `head` are measurements, `legTile` and
  // `headTile` are textures. Overloading them (which is what this did first) makes
  // the leg height a string, and every vertex in the model comes out NaN.
  MODELS.sheep = quad({ len: 0.86, tall: 0.46, deep: 0.6, legs: 0.52, head: 0.32,
                        body: "wool", headTile: "wool", legTile: "hideDark", tail: "woolDark" });
  MODELS.cow = quad({ len: 1.0, tall: 0.62, deep: 0.72, legs: 0.72, head: 0.4,
                      body: "hide", headTile: "hideDark", legTile: "hideDark", tail: "tail", horns: true });
  MODELS.pig = quad({ len: 0.8, tall: 0.5, deep: 0.56, legs: 0.42, head: 0.34,
                      body: "skin", headTile: "skin", legTile: "hideDark", muzzle: "muzzle", tail: "tail" });
  // A chicken is the one that is not really a quad: wings, and a body that sits on
  // legs a quarter of a block tall.
  MODELS.chicken = quad({ len: 0.42, tall: 0.42, deep: 0.34, legs: 0.24, head: 0.24,
                          bodyTile: "feather", headTile: "feather", legTile: "hoof", muzzle: "beak",
                          tail: "feather", wings: true });
  MODELS.rabbit = quad({ len: 0.38, tall: 0.32, deep: 0.3, legs: 0.18, head: 0.22,
                         body: "hide", headTile: "hide", legTile: "hideDark", tail: "wool", ears: true });

  // NF-45: water life. A fish is not a quad with fins - it has no legs and no neck,
  // and the thing that sells it is the tail swinging about a vertical axis, which is
  // what the "tail" animation slot already does.
  MODELS.fish = {
    parts: [
      { name: "body", pivot: [0.05, 0.15, 0], size: [0.46, 0.26, 0.18], tile: "scale", anim: "body" },
      { name: "tail", pivot: [-0.16, 0.15, 0], size: [0.22, 0.20, 0.04], tile: "tail", anim: "tail" },
      { name: "dorsal", pivot: [0.02, 0.30, 0], size: [0.16, 0.10, 0.03], tile: "feather", anim: "body" },
      { name: "finL", pivot: [0.02, 0.10, 0.10], size: [0.14, 0.03, 0.07], tile: "wing", anim: "body" },
      { name: "finR", pivot: [0.02, 0.10, -0.10], size: [0.14, 0.03, 0.07], tile: "wing", anim: "body" },
      { name: "eyeL", pivot: [0.24, 0.20, 0.07], size: [0.04, 0.06, 0.03], tile: "eye", anim: "body" },
      { name: "eyeR", pivot: [0.24, 0.20, -0.07], size: [0.04, 0.06, 0.03], tile: "eye", anim: "body" }
    ]
  };
  MODELS.squid = {
    parts: [
      { name: "mantle", pivot: [0, 0.38, 0], size: [0.44, 0.34, 0.44], tile: "skin", anim: "body" },
      { name: "eyeL", pivot: [0.12, 0.30, 0.20], size: [0.08, 0.10, 0.05], tile: "eye", anim: "body" },
      { name: "eyeR", pivot: [0.12, 0.30, -0.20], size: [0.08, 0.10, 0.05], tile: "eye", anim: "body" },
      { name: "armFL", pivot: [0.11, 0.28, 0.11], size: [0.09, 0.28, 0.09], tile: "hide", anim: "tail", anchor: "top" },
      { name: "armFR", pivot: [0.11, 0.28, -0.11], size: [0.09, 0.28, 0.09], tile: "hide", anim: "tail", anchor: "top" },
      { name: "armBL", pivot: [-0.11, 0.28, 0.11], size: [0.09, 0.28, 0.09], tile: "hide", anim: "tail", anchor: "top" },
      { name: "armBR", pivot: [-0.11, 0.28, -0.11], size: [0.09, 0.28, 0.09], tile: "hide", anim: "tail", anchor: "top" }
    ]
  };

  MC.MODELS = MODELS;
  MC.modelTemplate = quad;

  // A part's box in model space: pivot is the top of the box for legs (so they
  // swing from the hip) and the centre for everything else, which is what `anchor`
  // says. Keeping that in the data rather than in the animation code is what lets
  // NF-44 describe a sheep's legs without knowing anything about matrices.
  function boxOf(p) {
    const s = p.size, a = p.anchor || "center";
    let x0, y0, z0;
    if (a === "top") { x0 = p.pivot[0] - s[0] * 0.5; y0 = p.pivot[1] - s[1]; z0 = p.pivot[2] - s[2] * 0.5; }
    else if (a === "bottom") { x0 = p.pivot[0] - s[0] * 0.5; y0 = p.pivot[1]; z0 = p.pivot[2] - s[2] * 0.5; }
    else { x0 = p.pivot[0] - s[0] * 0.5; y0 = p.pivot[1] - s[1] * 0.5; z0 = p.pivot[2] - s[2] * 0.5; }
    return [x0, y0, z0, s[0], s[1], s[2]];
  }
  MC.modelBox = boxOf;

  // Which tile face each corner's UV comes from. Side faces read the tile
  // upright — v runs from the top of the tile down — so a stripe painted across a
  // tile lands across the animal, not under its feet.
  function uvOf(face, corner, box, tile) {
    const span = TILE / ATLAS;                 // one tile, in uv units
    const u0 = (tile % COLS) * span, v0 = ((tile / COLS) | 0) * span;
    const w = 0.5 / ATLAS;                     // half a pixel of inset, so tiles never bleed
    const s = [u0 + w, v0 + w, u0 + span - w, v0 + span - w];
    const x = corner[0], y = corner[1], z = corner[2];
    let u, v;
    if (face.n[1] === 1) { u = x; v = z; }                 // top
    else if (face.n[1] === -1) { u = x; v = 1 - z; }       // bottom
    else { u = face.n[0] !== 0 ? z : x; v = 1 - y; }       // sides
    return [s[0] + u * (s[2] - s[0]), s[1] + v * (s[3] - s[1])];
  }

  // ------------------------------------------------------------ the static mesh
  //
  // Vertex layout: x, y, z, u, v, shade, part — seven floats, 28 bytes. The part
  // index is a float because WebGL1 has no integer attributes; the shader turns
  // it into an array index.
  const VSTRIDE = 7;
  MC.MODEL_VSTRIDE = VSTRIDE;

  const cache = {};
  MC.modelMesh = function (type) {
    if (cache[type]) return cache[type];
    const m = MODELS[type];
    if (!m) return null;
    if (m.parts.length > MAX_PARTS) throw new Error("model " + type + " has " + m.parts.length + " parts, the limit is " + MAX_PARTS);
    const verts = [], idx = [];
    for (let pi = 0; pi < m.parts.length; pi++) {
      const p = m.parts[pi], box = boxOf(p), tile = TILES[p.tile] !== undefined ? TILES[p.tile] : 0;
      for (const f of FACES) {
        const first = verts.length / VSTRIDE;
        for (const c of f.c) {
          const uv = uvOf(f, c, box, tile);
          verts.push(box[0] + c[0] * box[3], box[1] + c[1] * box[4], box[2] + c[2] * box[5],
                     uv[0], uv[1], f.sh, pi);
        }
        idx.push(first, first + 1, first + 2, first, first + 2, first + 3);
      }
    }
    // How far the silhouette reaches forward. A dead animal tips about its feet,
    // and without a lift the head ends up under the floor by exactly this much.
    // How far the silhouette reaches forward and to the side. A dead animal rolls
    // onto its side about its own long axis, and without a lift the side it rolls
    // onto ends up under the floor by exactly `depth`.
    let reach = 0, depth = 0;
    for (let i = 0; i < verts.length; i += VSTRIDE) {
      reach = Math.max(reach, Math.abs(verts[i]));
      depth = Math.max(depth, Math.abs(verts[i + 2]));
    }
    const out = {
      type: type, parts: m.parts.length, reach: reach, depth: depth,
      v: new Float32Array(verts), n: verts.length / VSTRIDE,
      i: new Uint16Array(idx), m: idx.length
    };
    cache[type] = out;
    return out;
  };
  MC.modelTypes = function () { return Object.keys(MODELS); };
  // Which model an entity type draws. One line per animal, and NF-44's job.
  MC.modelFor = function (type) {
    if (MODELS[type]) return type;
    // NF-55: an item on the ground is drawn by its own cube (MC.itemMesh), not by
    // an animal model. Falling back to "walker" here would put a placeholder
    // quadruped on every drop, which is worse than drawing nothing.
    const t = MC.ENTITY_TYPES && MC.ENTITY_TYPES[type];
    if (t && t.drop) return null;
    return MODELS.walker ? "walker" : null;
  };

  // ------------------------------------------------------- an item on the ground
  //
  // NF-55. A drop is one cube wearing the block's own tiles, and it reads them
  // from the terrain atlas (MC.textures.GRID) rather than the creature atlas the
  // animals use - which is what makes a dropped cobblestone look like the wall it
  // came out of. The cube is a third of a block (MC.ITEM_CUBE), the same size as
  // the physics box js/entities.js gives the drop, and it straddles the model
  // origin so the turn in MC.itemMatrix spins it on the spot.
  const ITEM_CUBE = 0.32;
  MC.ITEM_CUBE = ITEM_CUBE;

  function terrainUv(face, corner, tile) {
    const GRID = (MC.textures && MC.textures.GRID) || 4, INV = 1 / GRID;
    const tx = tile % GRID, ty = (tile / GRID) | 0;
    const x = corner[0], y = corner[1], z = corner[2];
    let u, v;
    if (face.n[1] === 1) { u = x; v = z; }                 // top
    else if (face.n[1] === -1) { u = x; v = 1 - z; }       // bottom
    else { u = face.n[0] !== 0 ? z : x; v = 1 - y; }       // sides
    // The same 0.02 / 0.96 inset js/mesher.js uses, so the cube samples the middle
    // of the tile instead of its edge and nothing bleeds in from its neighbour.
    return [(tx + 0.02 + 0.96 * u) * INV, (ty + 0.02 + 0.96 * v) * INV];
  }

  const itemCache = {};
  MC.itemMesh = function (id) {
    if (itemCache[id]) return itemCache[id];
    const b = MC.BLOCKS && MC.BLOCKS[id];
    if (!b) return null;
    const half = ITEM_CUBE * 0.5;
    const box = [-half, 0, -half, ITEM_CUBE, ITEM_CUBE, ITEM_CUBE];
    const verts = [], idx = [];
    for (const f of FACES) {
      const tile = f.n[1] === 1 ? (b.top !== undefined ? b.top : b.side)
                 : f.n[1] === -1 ? (b.bottom !== undefined ? b.bottom : b.side) : b.side;
      const first = verts.length / VSTRIDE;
      for (const c of f.c) {
        const uv = terrainUv(f, c, tile);
        verts.push(box[0] + c[0] * box[3], box[1] + c[1] * box[4], box[2] + c[2] * box[5],
                   uv[0], uv[1], f.sh, 0);
      }
      idx.push(first, first + 1, first + 2, first, first + 2, first + 3);
    }
    const out = {
      type: "item:" + id, parts: 1, reach: half, depth: half,
      v: new Float32Array(verts), n: verts.length / VSTRIDE,
      i: new Uint16Array(idx), m: idx.length
    };
    itemCache[id] = out;
    return out;
  };
  // Which item cubes have been built, which is which buffers the renderer holds.
  MC.itemMeshTypes = function () { return Object.keys(itemCache); };

  // ------------------------------------------------------------- the matrices
  //
  // Column-major, because that is what uniformMatrix4fv wants.
  function ident(o, k) {
    o[k] = 1; o[k + 1] = 0; o[k + 2] = 0; o[k + 3] = 0;
    o[k + 4] = 0; o[k + 5] = 1; o[k + 6] = 0; o[k + 7] = 0;
    o[k + 8] = 0; o[k + 9] = 0; o[k + 10] = 1; o[k + 11] = 0;
    o[k + 12] = 0; o[k + 13] = 0; o[k + 14] = 0; o[k + 15] = 1;
    return o;
  }
  MC.mat4Identity = ident;

  // T(pivot) * R * T(-pivot): the part turns about the place it hangs from.
  function pivotRot(o, k, p, ax, ang) {
    const c = Math.cos(ang), s = Math.sin(ang);
    ident(o, k);
    if (ax === "x") {
      o[k + 5] = c; o[k + 6] = s; o[k + 9] = -s; o[k + 10] = c;
    } else if (ax === "y") {
      o[k] = c; o[k + 2] = -s; o[k + 8] = s; o[k + 10] = c;
    } else {
      o[k] = c; o[k + 1] = s; o[k + 4] = -s; o[k + 5] = c;
    }
    // The translation column: pivot - R*pivot.
    const px = p[0], py = p[1], pz = p[2];
    o[k + 12] = px - (o[k] * px + o[k + 4] * py + o[k + 8] * pz);
    o[k + 13] = py - (o[k + 1] * px + o[k + 5] * py + o[k + 9] * pz);
    o[k + 14] = pz - (o[k + 2] * px + o[k + 6] * py + o[k + 10] * pz);
    return o;
  }

  // The per-frame pose. Everything here is driven by numbers the entity already
  // carries — phase, speed, where its head is pointed, whether it is hurt — so
  // there is no animation state to save and nothing to go out of sync on a load.
  MC.modelAnim = function (type, e, out) {
    const m = MODELS[type];
    if (!m) return out;
    const a = e.anim, sp = a.speed || 0;
    // Every animal has a constant phase offset (js/entities.js), so a herd does
    // not walk like a clockwork toy; the phase itself stays "time since spawn".
    const ph = a.phase + (a.offset || 0);
    // A standstill should not be a statue: an animal breathes, and it does that
    // whether or not it is walking. The swing is proportional to speed, so the
    // walk cycle is what carries the difference between standing and moving.
    const swing = 0.55 * Math.min(1, sp / 2.2);
    const sw = Math.sin(ph) * swing;
    const bob = Math.abs(Math.sin(ph)) * 0.03 * Math.min(1, sp / 2.2);
    const hy = a.headYaw || 0, hp = a.headPitch || 0;
    for (let i = 0; i < m.parts.length; i++) {
      const p = m.parts[i], k = i * 16;
      ident(out, k);
      switch (p.anim) {
        case "legA": pivotRot(out, k, p.pivot, "z", sw); break;
        case "legB": pivotRot(out, k, p.pivot, "z", -sw); break;
        case "head":
          pivotRot(out, k, p.pivot, "y", hy);
          // Two turns about the same pivot: compose by hand rather than allocate.
          // Pitch is about z, not x: the head looks along +x, and a rotation about
          // the axis you are looking down does nothing at all.
          rotInPlace(out, k, "z", hp, p.pivot);
          break;
        case "tail": pivotRot(out, k, p.pivot, "y", Math.sin(ph * 0.6) * 0.35); break;
        case "ear": pivotRot(out, k, p.pivot, "x", Math.sin(ph * 0.9 + 1.2) * 0.18); break;
        case "wing": pivotRot(out, k, p.pivot, "x", Math.sin(ph * 2.2) * 0.9); break;
        case "body":
          out[k + 13] = bob + (a.hurt ? 0.02 : 0);
          if (a.hurt) pivotRot(out, k, p.pivot, "z", Math.sin(ph * 9) * 0.06);
          break;
        default: break;
      }
    }
    return out;
  };

  // Post-multiply a rotation into a matrix that already holds one, keeping the
  // same pivot. Only used by the head, which turns its neck twice.
  // A shared scratch matrix: this runs once per head per animal per frame, and the
  // steady-frame gate (test/play.html) counts a single allocation per frame as a
  // regression, because a GC pause in a 60 Hz loop is a stutter you can feel.
  const SCRATCH = new Float32Array(16);
  function rotInPlace(o, k, ax, ang, p) {
    if (!ang) return;
    const t = SCRATCH;
    pivotRot(t, 0, p, ax, ang);
    for (let col = 0; col < 4; col++) {
      for (let r = 0; r < 4; r++) {
        o[k + col * 4 + r] = o[k + col * 4] * t[r] + o[k + col * 4 + 1] * t[4 + r] +
                             o[k + col * 4 + 2] * t[8 + r] + o[k + col * 4 + 3] * t[12 + r];
      }
    }
  }

  // Where the animal is, which way it faces, and whether it has fallen over.
  // The tip-over is a rotation about the feet, so a dead animal lies down where
  // it stood instead of sinking or floating.
  MC.modelMatrix = function (e, out) {
    const p = e.body.pos, h = e.heading || 0, a = e.anim;
    const fall = a && a.fallen ? Math.min(1, a.fallen) : 0;
    const c = Math.cos(h), s = Math.sin(h);
    ident(out, 0);
    out[0] = c; out[2] = -s; out[8] = s; out[10] = c;   // rotY(heading)
    if (fall) {
      // Roll about the model's own long axis (+x, applied before the yaw), which
      // is what falling over means for an animal lying along x: the back tips
      // sideways and the height collapses to the body's depth. Tipping about z
      // would stand it on its head.
      const ang = Math.PI * 0.5 * fall, cc = Math.cos(ang), ss = Math.sin(ang);
      const r5 = out[5], r6 = out[6], r9 = out[9], r10 = out[10];
      out[5] = r5 * cc + r9 * ss; out[6] = r6 * cc + r10 * ss;
      out[9] = r9 * cc - r5 * ss; out[10] = r10 * cc - r6 * ss;
    }
    // Tipping about the feet would bury the head: the silhouette reaches `reach`
    // blocks forward, and a 90 degree tip puts all of that below the floor. The
    // lift is the same sine, so the carcase rolls onto its side and stays on the
    // ground it fell on.
    let lift = a && a.sink ? a.sink : 0;
    if (fall) {
      const mesh = MC.modelMesh(MC.modelFor(e.type));
      lift += Math.sin(Math.PI * 0.5 * fall) * ((mesh && mesh.depth) || 0.3);
    }
    out[12] = p[0]; out[13] = p[1] + lift; out[14] = p[2];
    return out;
  };

  // Where the drop is and which way it is turning. A translation and a turn about
  // y, because the cube is already the right size and it straddles the origin - so
  // the spin is on the spot, not an orbit around one corner. The bobbing that sells
  // "item on the ground" in Minecraft is a float; here the turn does that job, and
  // it costs one number per drop instead of a second sine per vertex.
  MC.itemMatrix = function (e, out) {
    const p = e.body.pos, c = Math.cos(e.spin || 0), s = Math.sin(e.spin || 0);
    // e.scale: a falling block (NF-35) is drawn with the item cube blown up to a
    // whole block, so both share one mesh per block type.
    const k = e.scale || 1;
    ident(out, 0);
    out[0] = c * k; out[2] = -s * k; out[5] = k; out[8] = s * k; out[10] = c * k;
    out[12] = p[0]; out[13] = p[1]; out[14] = p[2];
    return out;
  };
})(typeof MC !== "undefined" ? MC : (typeof window !== "undefined" ? (window.MC = window.MC || {}) : this.MC = {}));
