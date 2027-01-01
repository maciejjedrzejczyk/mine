/* MINE — shaped blocks (NF-07): the geometry of everything that is not a cube.

   Until now "a block is a 1x1x1 cube" was assumed in six places: the mesher's
   face emission, the raycast (it returned the cell, not the face), collision
   (a full-cell AABB), isOpaque/hidesFace (a block either hides a neighbour or
   does not, with no notion of *which side*), the column top scan, and the
   selection wireframe (one cube). This file is the single registry all of them
   consult.

   A shape is a list of boxes in cell-local coordinates, 0..1 on every axis:

       [x0, y0, z0, x1, y1, z1]

   MC.SHAPES[id] describes one block id:

       { meta:   [boxes | null, ...],   // indexed by the cell's metadata byte
         connects: bool,                // arms are built from the neighbours
         cross:  [h0, h1, ...],         // two crossed quads instead of boxes
         step:   number }               // how high a walking player is lifted

   The plan sketched `MC.SHAPES[id][meta] -> [boxes]`. It is one level deeper
   here because two of the cases the plan itself asks for cannot be written as a
   box list: a cross block (torch, wheat) is two diagonal quads, and a fence or
   wall grows arms depending on what stands next to it. `shapeOf()` keeps the
   plan's call shape: give it an id and a meta, get boxes back.

   Meta is the byte js/world.js already stores per cell (NF-02). It is the
   orientation: which way a pair of stairs faces, which wall a ladder leans on,
   whether a slab is the lower or the upper half. Connections are NOT stored in
   meta - they are read from the neighbours on the fly, so placing a fence never
   has to touch the ones already standing.
*/
window.MC = window.MC || {};
(function (MC) {
  "use strict";

  const S = MC.SHAPES = {};

  // Directions, in the order a meta byte numbers them: 0 = -x, 1 = +x,
  // 2 = -z, 3 = +z. Stairs and ladders use it directly; the connection arms use
  // it to pick which neighbour to look at.
  const DIRS = [[-1, 0, 0], [1, 0, 0], [0, 0, -1], [0, 0, 1]];

  function def(id, spec) { S[id] = spec; }

  // ---- existing blocks that were pretending to be cubes -------------------
  // A torch is a sprite on two crossed planes, exactly as Minecraft draws it:
  // its tile already has the stick and the flame in the middle of a square, so
  // squeezing it onto a thin post would squash the flame. 0.6 tall, non-solid.
  def(32, { meta: [null], cross: [0.15, 0.6], step: 0 });
  // A ladder is a thin panel against one wall. It stays non-solid (climbing is
  // Tier 6), but it now has a face you can aim at and it stops hiding the wall
  // behind it.
  def(33, { meta: [
    [0, 0, 0, 0.125, 1, 1],          // leaning on the -x wall
    [0.875, 0, 0, 1, 1, 1],          // +x
    [0, 0, 0, 1, 1, 0.125],          // -z
    [0, 0, 0.875, 1, 1, 1]           // +z
  ], step: 0 });
  // Wheat: the four growth ids are one plant at four heights, so the cross
  // height is per id rather than per meta.
  def(35, { meta: [null], cross: [0.15, 0.3] });
  def(36, { meta: [null], cross: [0.15, 0.5] });
  def(37, { meta: [null], cross: [0.15, 0.7] });
  def(38, { meta: [null], cross: [0.15, 0.9] });

  // ---- the shaped band (ids 42 up, MC.SHAPED_FIRST) ----------------------
  // A slab is half a cube, and the half is the metadata: 0 sits on the floor, 1
  // hangs from the ceiling. `step` is what makes it walkable - see
  // Player.moveAxis - because a 0.5 lip is something you step up onto, not a
  // wall you have to jump.
  def(42, { meta: [
    [0, 0, 0, 1, 0.5, 1],
    [0, 0.5, 0, 1, 1, 1]
  ], step: 0.55 });
  // Stairs: a bottom slab plus a half block on one side. The meta says which
  // side the tall half is on, which is also the direction the player walks up.
  const STEP_BASE = [0, 0, 0, 1, 0.5, 1];
  def(43, { meta: [
    [STEP_BASE, [0, 0.5, 0, 1, 1, 0.5]],        // tall half against -z
    [STEP_BASE, [0, 0.5, 0.5, 1, 1, 1]],        // +z
    [STEP_BASE, [0, 0.5, 0, 0.5, 1, 1]],        // -x
    [STEP_BASE, [0.5, 0.5, 0, 1, 1, 1]]         // +x
  ], step: 0.55 });
  // Fence and wall: a post, plus an arm towards every neighbour that is also a
  // fence / wall. The arms are built at mesh and collision time from the
  // neighbours, never stored.
  def(44, { meta: [[0.375, 0, 0.375, 0.625, 1, 0.625]], connects: true, step: 0 });
  def(45, { meta: [[0.25, 0, 0.25, 0.75, 0.875, 0.75]], connects: true, step: 0 });
  // Carpet is 1/16 of a block: you walk on it as if the floor were the floor.
  def(46, { meta: [[0, 0, 0, 1, 0.0625, 1]], step: 0.1 });

  // The arm each connection block grows towards DIRS[d], in cell-local coords.
  const ARMS = {
    44: [[0, 0.375, 0.4375, 0.375, 0.625, 0.5625],
         [0.625, 0.375, 0.4375, 1, 0.625, 0.5625],
         [0.4375, 0.375, 0, 0.5625, 0.625, 0.375],
         [0.4375, 0.375, 0.625, 0.5625, 0.625, 1]],
    45: [[0, 0, 0.375, 0.25, 0.75, 0.625],
         [0.75, 0, 0.375, 1, 0.75, 0.625],
         [0.375, 0, 0, 0.625, 0.75, 0.25],
         [0.375, 0, 0.75, 0.625, 0.75, 1]]
  };

  MC.hasShape = function (id) { return !!S[id]; };
  MC.isCross = function (id) { const s = S[id]; return !!s && !!s.cross; };
  // [inset, height] for a cross block: the two planes run between (inset,0,inset)
  // and (1-inset,height,1-inset). Null for everything else.
  MC.crossOf = function (id) { const s = S[id]; return s && s.cross ? s.cross : null; };
  MC.connects = function (id) { const s = S[id]; return !!s && !!s.connects; };

  // Boxes for one cell, or null when the block is an ordinary cube. A meta byte
  // outside the shape's table falls back to entry 0 rather than to a cube: a
  // slab saved with a corrupt orientation is still a slab.
  MC.shapeOf = function (id, meta) {
    const s = S[id];
    if (!s) return null;
    if (s.cross) return null;
    let b = s.meta[(meta | 0) % s.meta.length];
    if (b === undefined) b = s.meta[0];
    return b;
  };

  // How high a walking player is lifted onto this block (0 = a wall, must jump).
  MC.stepUp = function (id, meta) {
    const s = S[id];
    if (!s || !MC.isSolid(id)) return 0;
    return s.step || 0;
  };

  // Does this block fill its whole cell? That is the question the opacity map
  // asks: a fence is "solid" but it does not stop light or hide a neighbour's
  // face, and js/light.js must not treat it as a wall either.
  MC.shapeFills = function (id, meta) {
    const b = MC.shapeOf(id, meta);
    if (!b) return !MC.isCross(id);            // a cube fills; a cross does not
    if (b.length && Array.isArray(b[0])) return false;   // several boxes never fill
    return b[0] === 0 && b[1] === 0 && b[2] === 0 && b[3] === 1 && b[4] === 1 && b[5] === 1;
  };

  // The opacity map's question, per cell rather than per block type.
  MC.opaqueAt = function (id, meta) {
    return MC.isOpaque(id) && MC.shapeFills(id, meta);
  };

  // The neighbour test for a plain cube face. `hidesFace` alone used to be enough,
  // because every solid neighbour was a full block; now a fence post or a half slab
  // can sit next to a wall and cover only part of it, and culling the wall's face
  // there leaves a hole you can see straight through the gap in the fence. So the
  // neighbour has to hide faces by type *and* fill its cell. Glass still hides
  // glass, exactly as before.
  MC.blocksFace = function (id, meta) {
    return MC.hidesFace(id) && MC.shapeFills(id, meta);
  };

  // Walk every box of one cell - the shape plus any connection arms - and hand
  // it to fn(x0,y0,z0,x1,y1,z1) in CELL-LOCAL coordinates. Nothing is allocated:
  // the tables in this file are never copied, which matters because collision
  // calls this a few hundred times a frame.
  //   at(dx,dy,dz) -> the id of the neighbour cell, used for the arms.
  MC.forEachBox = function (id, meta, at, fn) {
    const s = S[id];
    if (!s) { fn(0, 0, 0, 1, 1, 1); return; }
    if (s.cross) {                                  // a cross is aimed at as a slim post
      const h = s.cross[1];
      fn(s.cross[0], 0, s.cross[0], 1 - s.cross[0], h, 1 - s.cross[0]);
      return;
    }
    const b = MC.shapeOf(id, meta);
    if (Array.isArray(b[0])) { for (const one of b) fn(one[0], one[1], one[2], one[3], one[4], one[5]); }
    else fn(b[0], b[1], b[2], b[3], b[4], b[5]);
    if (!s.connects) return;
    const arms = ARMS[id];
    for (let d = 0; d < 4; d++) {
      const nb = at(DIRS[d][0], 0, DIRS[d][2]);
      if (!MC.connects(nb)) continue;               // only like joins to like
      const a = arms[d];
      fn(a[0], a[1], a[2], a[3], a[4], a[5]);
    }
  };

  // Does this block's geometry contain the cell-local point (lx,ly,lz)?
  //
  // This is the question the mesher asks about the space on the far side of a
  // face: if the neighbour's geometry is standing there, the face is hidden.
  // A fence post does not cover the space beside it, so the wall behind a fence
  // keeps its face; two slabs stacked on each other do cover it, so the face
  // between them goes away.
  //
  // It samples the middle of the face rather than testing the whole rectangle.
  // Every face here is a whole box face, so a shared face always has its centre
  // inside the block on the other side; the case that would be missed is a face
  // whose centre is open but whose edges are plugged, which costs one quad and
  // is worth the simpler code.
  //
  // `atRel(dx,dy,dz)` reads the neighbour ids of the cell under test, in cell
  // units on x, y and z - only the connection arms need it, and the caller makes
  // the one small closure that binds its own coordinate space to it.
  MC.coversPoint = function (id, meta, lx, ly, lz, atRel) {
    if (!MC.hidesFace(id)) return false;
    let inside = false;
    MC.forEachBox(id, meta, atRel, function (x0, y0, z0, x1, y1, z1) {
      if (inside) return;
      if (lx > x0 && lx < x1 && ly > y0 && ly < y1 && lz > z0 && lz < z1) inside = true;
    });
    return inside;
  };

  MC.DIRS = DIRS;
})(window.MC);
