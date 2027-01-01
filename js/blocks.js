/* MINE — block registry. Tile indices refer to the 8x8 texture atlas. */
window.MC = window.MC || {};
(function (MC) {
  "use strict";

  const AIR = 0;

  // tiles: 0 grass_top 1 grass_side 2 dirt 3 stone 4 sand 5 log_side 6 log_top
  //        7 leaves 8 planks 9 glass 10 brick 11 water 12 snow 13 snow_side
  //        14 bedrock 15 cobblestone
  //        16 cactus_side 17 cactus_top
  //        18 spruce_side 19 spruce_top 20 spruce_leaves
  //        21-30 the ten break-crack stages (js/textures.js)
  //        31 gravel 32 mossy stone 33 bookshelf 34 coal ore 35 iron ore 36 ice
  //        37-44 wool (white red blue green yellow magenta cyan black)
  //        45 glow lamp 46 torch 47 ladder 48 farmland 49-52 wheat stages
  //        53 furnace front 54 furnace body 55 chest 56 bed   (57-63 free)
  //
  // hardness is the seconds of *held* aim it takes to break the block (PLAN 3.2).
  // It is time, not frames, so a 120 Hz screen breaks at the same rate as a 30 Hz
  // one. Bedrock is Infinity: it can never be broken.
  //
  // NF-32 adds what a surface does to something standing on it. All four are
  // 0..1 fractions unless noted, and all four are optional - a block that says
  // nothing behaves like stone:
  //   bouncy    what fraction of a landing's speed comes back off the surface
  //   slippery  how much of the footing is missing (0 grippy, 1 skates)
  //   sticky    holds a body against it instead of letting it slide (a ladder)
  //   falls     nothing holds this block up: it becomes a falling body the moment
  //             the cell under it changes (NF-35, js/fall.js)
  //   crumble   seconds of standing before the block gives way (see js/body.js
  //             groundCrumble - the body times it, the world decides what it means)
  const BLOCKS = [
    null,
    { id: 1, name: "Grass",  top: 0, side: 1, bottom: 2, solid: true, hardness: 0.35, drop: 2, color: [0.3, 0.6, 0.2] },
    { id: 2, name: "Dirt",   top: 2, side: 2, bottom: 2, solid: true, hardness: 0.35, color: [0.5, 0.35, 0.2] },
    { id: 3, name: "Stone",  top: 3, side: 3, bottom: 3, solid: true, hardness: 0.9, color: [0.5, 0.5, 0.5] },
    { id: 4, name: "Sand",   top: 4, side: 4, bottom: 4, solid: true, hardness: 0.35, falls: true, color: [0.85, 0.8, 0.55] },
    { id: 5, name: "Wood",   top: 6, side: 5, bottom: 6, solid: true, hardness: 0.6, color: [0.4, 0.25, 0.15] },
    { id: 6, name: "Leaves", top: 7, side: 7, bottom: 7, solid: true, hardness: 0.2, opacity: 1, drop: 0, color: [0.2, 0.5, 0.15] },
    { id: 7, name: "Planks", top: 8, side: 8, bottom: 8, solid: true, hardness: 0.6, color: [0.6, 0.4, 0.2] },
    { id: 8, name: "Glass",  top: 9, side: 9, bottom: 9, solid: true, transparent: true, cutout: true, hardness: 0.3, color: [0.7, 0.85, 0.95] },
    { id: 9, name: "Brick",  top: 10, side: 10, bottom: 10, solid: true, hardness: 0.9, color: [0.6, 0.25, 0.2] },
    { id: 10, name: "Water",  top: 11, side: 11, bottom: 11, solid: false, liquid: true, transparent: true, opacity: 3, hardness: 0.2, color: [0.2, 0.4, 0.7] },
    { id: 11, name: "Snow",   top: 12, side: 13, bottom: 2, solid: true, hardness: 0.35, slippery: 0.15, color: [0.9, 0.9, 0.95] },
    { id: 12, name: "Bedrock", top: 14, side: 14, bottom: 14, solid: true, hardness: Infinity, color: [0.2, 0.2, 0.2] },
    // biome blocks (D4). Cactus is a full opaque cube — the plan sketched it as
    // "solid, transparent", but its texture has no holes and a cutout block
    // draws faces against its own neighbours, so it would cost triangles for
    // nothing. Spruce is the taiga tree: darker wood, dark needles, treated
    // exactly like oak leaves (opaque) so the two tree types mesh alike.
    { id: 13, name: "Cactus", top: 17, side: 16, bottom: 17, solid: true, hardness: 0.6, color: [0.25, 0.5, 0.25] },
    { id: 14, name: "Spruce", top: 19, side: 18, bottom: 19, solid: true, hardness: 0.6, color: [0.3, 0.22, 0.14] },
    { id: 15, name: "SpruceLeaves", top: 20, side: 20, bottom: 20, solid: true, hardness: 0.2, opacity: 1, drop: 0, color: [0.15, 0.35, 0.2] },
    // ---- NF-06: the rest of the block set ----
    // Nothing here is generated into the world yet and the hotbar still shows the
    // original eleven - NF-05 (palette paging) is what makes them reachable. They
    // land now on purpose: the registry and the atlas want to be finished before
    // Tier 5 changes the vertex format, so the geometry only has to be re-checked
    // once.
    { id: 16, name: "Cobblestone", top: 15, side: 15, bottom: 15, solid: true, hardness: 1.1, color: [0.45, 0.45, 0.45] },
    { id: 17, name: "Gravel", top: 31, side: 31, bottom: 31, solid: true, hardness: 0.5, falls: true, color: [0.48, 0.45, 0.42] },
    { id: 18, name: "MossyStone", top: 32, side: 32, bottom: 32, solid: true, hardness: 1.0, color: [0.35, 0.45, 0.32] },
    // A bookshelf is planks above and below with books on the sides - it deliberately
    // shares the plank tile rather than inventing a near-duplicate.
    { id: 19, name: "Bookshelf", top: 8, side: 33, bottom: 8, solid: true, hardness: 0.6, color: [0.55, 0.4, 0.25] },
    { id: 20, name: "CoalOre", top: 34, side: 34, bottom: 34, solid: true, hardness: 1.5, color: [0.35, 0.35, 0.35] },
    { id: 21, name: "IronOre", top: 35, side: 35, bottom: 35, solid: true, hardness: 1.8, color: [0.55, 0.45, 0.35] },
    // Ice stays an opaque cube: this engine's transparency is the cutout pass, which
    // draws faces against neighbours and costs triangles for an effect the palette
    // can fake with a paler tile.
    { id: 22, name: "Ice", top: 36, side: 36, bottom: 36, solid: true, hardness: 0.5, opacity: 3, slippery: 0.85, color: [0.6, 0.75, 0.9] },
    { id: 23, name: "WoolWhite", top: 37, side: 37, bottom: 37, solid: true, hardness: 0.6, bouncy: 0.3, color: [0.93, 0.93, 0.93] },
    { id: 24, name: "WoolRed", top: 38, side: 38, bottom: 38, solid: true, hardness: 0.6, color: [0.75, 0.16, 0.16] },
    { id: 25, name: "WoolBlue", top: 39, side: 39, bottom: 39, solid: true, hardness: 0.6, color: [0.22, 0.42, 0.82] },
    { id: 26, name: "WoolGreen", top: 40, side: 40, bottom: 40, solid: true, hardness: 0.6, color: [0.25, 0.66, 0.28] },
    { id: 27, name: "WoolYellow", top: 41, side: 41, bottom: 41, solid: true, hardness: 0.6, color: [0.84, 0.75, 0.24] },
    { id: 28, name: "WoolMagenta", top: 42, side: 42, bottom: 42, solid: true, hardness: 0.6, color: [0.75, 0.38, 0.69] },
    { id: 29, name: "WoolCyan", top: 43, side: 43, bottom: 43, solid: true, hardness: 0.6, color: [0.25, 0.69, 0.73] },
    { id: 30, name: "WoolBlack", top: 44, side: 44, bottom: 44, solid: true, hardness: 0.6, color: [0.16, 0.16, 0.18] },
    // NF-08 gave this one its light: 14, one short of daylight, so a lamp lights
    // a room 13 cells across and never beats the sun.
    { id: 31, name: "GlowLamp", top: 45, side: 45, bottom: 45, solid: true, light: 14, hardness: 0.5, color: [0.9, 0.75, 0.4] },
    // Cutout and non-solid: the tile carries the shape, the geometry does not. Tier
    // 5.3 (shaped blocks) is what gives a torch an actual post. It lights 12 - a
    // torch marks a corridor, a lamp lights a room.
    { id: 32, name: "Torch", top: 46, side: 46, bottom: 46, solid: false, transparent: true, cutout: true, light: 12, hardness: 0.1, color: [0.8, 0.65, 0.35] },
    // Sticky is what makes a ladder a ladder: the body stops falling while it is
    // inside one, and space pulls it up. NF-07 gave it the shape, NF-32 gives it
    // the physics.
    { id: 33, name: "Ladder", top: 47, side: 47, bottom: 47, solid: false, transparent: true, cutout: true, sticky: 1, hardness: 0.4, color: [0.6, 0.45, 0.3] },
    // Standing on farmland for half a second tramples it back to dirt - the body
    // times the standing, js/game.js makes the edit.
    { id: 34, name: "Farmland", top: 48, side: 2, bottom: 2, solid: true, hardness: 0.4, crumble: 0.5, color: [0.4, 0.3, 0.2] },
    { id: 35, name: "Wheat0", top: 49, side: 49, bottom: 49, solid: false, transparent: true, cutout: true, hardness: 0.05, color: [0.45, 0.65, 0.32] },
    { id: 36, name: "Wheat1", top: 50, side: 50, bottom: 50, solid: false, transparent: true, cutout: true, hardness: 0.05, color: [0.48, 0.68, 0.34] },
    { id: 37, name: "Wheat2", top: 51, side: 51, bottom: 51, solid: false, transparent: true, cutout: true, hardness: 0.05, color: [0.55, 0.7, 0.36] },
    { id: 38, name: "Wheat3", top: 52, side: 52, bottom: 52, solid: false, transparent: true, cutout: true, hardness: 0.05, color: [0.72, 0.68, 0.38] },
    // The registry only knows three faces (top/side/bottom), so the furnace opening
    // faces every way. Tier 5.3's shaped blocks get a real front face.
    { id: 39, name: "Furnace", top: 54, side: 53, bottom: 54, solid: true, hardness: 1.4, color: [0.45, 0.45, 0.45] },
    { id: 40, name: "Chest", top: 55, side: 55, bottom: 55, solid: true, hardness: 0.8, color: [0.5, 0.35, 0.2] },
    { id: 41, name: "Bed", top: 56, side: 56, bottom: 56, solid: true, hardness: 0.3, bouncy: 0.62, color: [0.7, 0.25, 0.22] },
    // ---- NF-07: the shaped band, starting exactly at MC.SHAPED_FIRST ----
    // These are the first blocks whose geometry does not come from the block
    // itself: js/shapes.js says what they look like, what you can stand on and
    // which way they face. Their tiles are drawn so the sub-rectangle the mesher
    // maps onto a box reads correctly - a slab's side shows the lower half of its
    // tile, so the seam in tile 57 sits where the stone's seam would be.
    //
    // opacity is written out where the shape changes what light sees: a slab and a
    // fence let light past (1), a wall does not (the 15 an opaque block defaults to
    // in js/light.js), carpet is thinner than a ray's resolution (0).
    // Partial blocks are nearly transparent to light: the light field is one value
    // per cell, so a half slab cannot be "solid in the lower half, open above" the
    // way it is for faces and collision. Giving them opacity 1 keeps their own
    // faces bright in daylight and means they do not cast a shadow, which is what
    // Minecraft does with them too.
    { id: 42, name: "Slab", top: 57, side: 57, bottom: 57, solid: true, hardness: 0.9, opacity: 1, color: [0.52, 0.52, 0.55] },
    { id: 43, name: "Stairs", top: 58, side: 58, bottom: 58, solid: true, hardness: 0.9, opacity: 1, color: [0.46, 0.46, 0.48] },
    { id: 44, name: "Fence", top: 59, side: 59, bottom: 59, solid: true, hardness: 0.6, opacity: 1, color: [0.55, 0.4, 0.25] },
    { id: 45, name: "Wall", top: 60, side: 60, bottom: 60, solid: true, hardness: 1.1, opacity: 1, color: [0.44, 0.44, 0.46] },
    { id: 46, name: "Carpet", top: 61, side: 61, bottom: 61, solid: true, hardness: 0.3, opacity: 0, color: [0.68, 0.24, 0.22] }
  ];

  const BY_NAME = {};
  for (const b of BLOCKS) if (b) BY_NAME[b.name] = b.id;

  // Ids 42-57 are the shaped-block band (NF-07 filled 42-46: slab, stairs, fence,
  // wall, carpet). Nothing else may take them: renumbering a block would rewrite
  // every saved world, because edits store the id, not the name. The next block
  // added must therefore be id 47, and test/blocks.js fails if the registry ever
  // leaves a hole before the band or skips past it.
  MC.SHAPED_FIRST = 42;
  MC.BLOCKS_MAX = 255;   // cell ids live in a Uint8Array

  // Two more numbers per block, both read by js/light.js (NF-08):
  //
  //   opacity  how much light *entering* this cell loses. 15 for an opaque cube,
  //            0 for anything light sees through. Only the exceptions are written
  //            out below: js/light.js defaults an opaque block to 15 and anything
  //            else to 0, so the registry stays readable.
  //   light    what the block emits, 0-15. 15 is reserved for open daylight, so
  //            the brightest lamp a player can place is 14 and a lamp can never
  //            outshine the sun.
  //
  // Water and ice are the interesting opacities: both are see-through for face
  // culling, but a metre of water does dim the light, which is what makes a deep
  // pool go dark instead of staying as bright as the surface.

  // A note for whoever reaches for "normalise the registry into one shape" next:
  // it looks free and it is not. Adding `falls: true` to two entries costs 0.15 ms
  // per chunk in the Tier 3.1 bench mesh (1.55 -> 1.70) because the differing key
  // sets make the mesher's property reads polymorphic - but rebuilding every entry
  // through one fixed literal measured *worse* (2.08 ms/chunk), and it silently
  // overwrote the defaults js/light.js derives from the registry (an opaque block
  // with no `opacity` written out means 15, not 0), which turned rock transparent
  // to light. The literals stay readable; the cost is recorded in docs/perf-log.md.

  MC.AIR = AIR;
  MC.BLOCKS = BLOCKS;
  MC.BY_NAME = BY_NAME;

  MC.isSolid = function (id) {
    const b = BLOCKS[id];
    return !!b && b.solid;
  };

  // Water is the only liquid so far (NF-10 gives it a level, not a second id).
  // Entities (NF-42) ask this for every cell they might stand in, so it gets its
  // own predicate rather than a BLOCKS[id].liquid lookup at the call site.
  MC.isLiquid = function (id) {
    const b = BLOCKS[id];
    return !!b && !!b.liquid;
  };

  // Seconds of held aim needed to break this block. Infinity means never.
  MC.breakTime = function (id) {
    const b = BLOCKS[id];
    return b && isFinite(b.hardness) ? b.hardness : Infinity;
  };

  // A face is drawn when the neighbour does not hide it.
  MC.hidesFace = function (id) {
    const b = BLOCKS[id];
    if (!b) return false;
    if (b.liquid) return false;
    if (b.cutout) return false; // glass shows through glass
    return b.solid;
  };

  MC.isOpaque = function (id) {
    const b = BLOCKS[id];
    return !!b && b.solid && !b.transparent;
  };
})(window.MC);
