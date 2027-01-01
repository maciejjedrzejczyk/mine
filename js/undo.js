/* MINE — undo / redo for block edits (NF-03).

   A stack of *items*, where one item is one thing the player did, which is often
   more than one block: a line placed while holding right-click, a burst of
   blocks. Undo restores an item's `from` values in reverse order, so a merged
   burst lands back exactly as it was even when the same cell was touched twice
   inside the burst (edit A then edit B on one cell restores B's `from`, then A's).

   Deliberately not a diff of the world and not a snapshot: an item stores one
   {x,y,z,from,to,fromMeta,toMeta} per voxel, a handful of numbers, and it never copies a chunk.
   The stack holds at most UNDO_LIMIT items (256), so the memory follows the
   player's last few minutes of building, not the whole session.
*/
window.MC = window.MC || {};
(function (MC) {
  "use strict";

  const UNDO_LIMIT = 256;         // items, not blocks (plan §4 NF-03)
  const MERGE_WINDOW_MS = 1500;   // a burst this close together is one "action"
  // How close a new block has to sit to a block already in the open action for it
  // to count as the same piece of building. See continues() below.
  // Adjacency, not proximity: two blocks one cell apart are the same drag, and
  // anything further is a different command. Two was tried and over-merged - a gate
  // that lays a row one cell from a wall it built earlier got both in one action, and
  // one Ctrl+Z took 21 blocks.
  const REACH_CELLS = 1;

  // opts.world   World, or a function returning it (game.js swaps the world out
  //              when you change slot, so a getter keeps the stack honest)
  // opts.onApply called once per undo()/redo() that changed something — the game
  //              uses it to schedule the save and refresh the menu's edit count.
  //              Chunk dirtying is NOT done here: World.set() already touches the
  //              owning chunk and its border neighbour.
  // opts.notify  called with a string when part of an item could not be restored.
  // opts.now     clock, injectable so a test can control the merge window.
  function createUndoStack(opts) {
    const o = opts || {};
    const limit = o.limit > 0 ? o.limit : UNDO_LIMIT;
    const mergeMs = o.mergeWindowMs === undefined ? MERGE_WINDOW_MS : o.mergeWindowMs;
    const notify = o.notify || function () {};
    const onApply = o.onApply || function () {};
    const now = o.now || (typeof performance !== "undefined" && performance.now
      ? function () { return performance.now(); }
      : function () { return Date.now(); });
    const worldOf = typeof o.world === "function" ? o.world : function () { return o.world; };
    const SH = (MC.DIMS && MC.DIMS.SH) || 4;

    let items = [];   // { at: ms, blocks: [{x,y,z,from,to,fromMeta,toMeta}] }
    let cursor = -1;  // index of the item the world currently reflects

    const chunkKey = b => (b.x >> SH) + "," + (b.z >> SH);

    // Two edits belong to one action when they happen inside the merge window and
    // are part of the same piece of building. "Part of the same piece" is one of:
    //   - the same chunk, which is the cheap case and covers almost every burst;
    //   - within REACH_CELLS of a block already in the item, which is what keeps a
    //     line that crosses a chunk line under one Ctrl+Z. Without that, dragging
    //     a wall across a chunk border splits the action at the border, and one
    //     undo leaves half the wall standing - which is exactly the surprise the
    //     chunk rule was there to prevent, only at a different place.
    // The distance test is what stops a burst from becoming one giant item as the
    // player walks across the map: the moment the new block is not next to the last
    // one, the action ends, and undo peels off one run of building at a time.
      function continues(item, blocks) {
      const seen = Object.create(null);
      for (let i = 0; i < item.blocks.length; i++) seen[chunkKey(item.blocks[i])] = 1;
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        if (seen[chunkKey(b)]) return true;
        for (let j = 0; j < item.blocks.length; j++) {
          const a = item.blocks[j];
          if (Math.abs(a.x - b.x) <= REACH_CELLS && Math.abs(a.y - b.y) <= REACH_CELLS &&
              Math.abs(a.z - b.z) <= REACH_CELLS) return true;
        }
      }
      return false;
    }

    // record([{x,y,z,from,to,fromMeta,toMeta}, ...]) or record(one) — called *after*
    // the world was written, with the value that was there before it (`from`) and
    // the value that is there now (`to`). The two meta bytes (NF-02) are optional and
    // default to 0: a top slab, a ladder's facing or a water level is part of what the
    // cell was, and an undo that brought back the id alone would hand back a bottom
    // slab, a ladder on the wrong wall, or a source block where a puddle had been.
    function copyBlock(b) {
      return { x: b.x, y: b.y, z: b.z, from: b.from | 0, to: b.to | 0,
               fromMeta: (b.fromMeta | 0) & 0xff, toMeta: (b.toMeta | 0) & 0xff };
    }

    function record(blocks) {
      if (!blocks) return null;
      if (!Array.isArray(blocks)) blocks = [blocks];
      if (!blocks.length) return null;
      const t = now();
      const top = cursor >= 0 ? items[cursor] : null;
      if (top && t - top.at <= mergeMs && continues(top, blocks)) {
        for (let i = 0; i < blocks.length; i++) {
          const b = blocks[i];
          top.blocks.push(copyBlock(b));
        }
        top.at = t;                       // a held button keeps the burst alive
        return top;
      }
      const item = { at: t, blocks: [] };
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        item.blocks.push(copyBlock(b));
      }
      items.length = cursor + 1;          // a fresh edit drops the redo tail
      items.push(item);
      cursor = items.length - 1;
      // Oldest first: the player never needs to step back 300 actions, and an
      // unbounded stack is a leak in a game you can leave running for hours.
      if (items.length > limit) { items.shift(); cursor--; }
      return item;
    }

    // forward = redo (apply `to`, oldest first), backward = undo (`from`, newest
    // first). Reverse order is not cosmetic: within one item a later edit may have
    // overwritten an earlier one, and replaying forwards would land on the wrong
    // value.
    function apply(item, forward) {
      const w = worldOf();
      let changed = 0, failed = 0;
      const cells = [];   // what actually moved, so a caller can undo the *stuff* too (NF-55)
      const n = item.blocks.length;
      for (let i = 0; i < n; i++) {
        const b = item.blocks[forward ? i : n - 1 - i];
        const want = forward ? b.to : b.from;
        const wantMeta = (forward ? b.toMeta : b.fromMeta) | 0;
        if (!w || !w.inBounds(b.x, b.y, b.z)) { failed++; continue; }
        const metaOf = () => (w.metaAt ? w.metaAt(b.x, b.y, b.z) : 0);
        // An *unloaded* chunk reads as air, so a get() there would look like the
        // value is already right and skip the write — and the stored edit would
        // repaint the block the moment the player walked back. Set anyway: set()
        // regenerates the chunk, repaints the edit index, then writes, which makes
        // the undo durable (and the chunk costs a few ms on a deliberate keypress).
        const loaded = !!w.chunkAt(b.x >> SH, b.z >> SH);
        if (loaded && w.get(b.x, b.y, b.z) === want && metaOf() === wantMeta) continue;   // already right: not a failure
        w.set(b.x, b.y, b.z, want, wantMeta);
        if (w.get(b.x, b.y, b.z) === want && metaOf() === wantMeta) { changed++; cells.push(b); }
        else failed++;                                  // chunk could not be loaded
      }
      if (failed) {
        // Only a voxel the world refuses to write (out of range, or a chunk that
        // could not be generated) lands here. Say what was lost instead of letting
        // the player believe the world matches their undo.
        notify(failed === 1 ? "1 block of that edit could not be restored"
                            : failed + " blocks of that edit could not be restored");
      }
      if (changed) onApply(item);
      return { blocks: changed, failed: failed, cells: cells };
    }

    function undo() {
      if (cursor < 0) return null;
      const r = apply(items[cursor], false);
      cursor--;
      return r;
    }

    function redo() {
      if (cursor >= items.length - 1) return null;
      const r = apply(items[cursor + 1], true);
      cursor++;
      return r;
    }

    // A new world is a new history: the coordinates in the stack belong to the old
    // seed's terrain, and restoring them into the new one would paste a building
    // onto land the player never edited.
    function clear() { items = []; cursor = -1; }

    return {
      undo, redo, record, clear,
      canUndo: () => cursor >= 0,
      canRedo: () => cursor < items.length - 1,
      undoDepth: () => cursor + 1,
      redoDepth: () => items.length - 1 - cursor,
      size: () => items.length,
      limit: () => limit,
      itemAt: i => items[i] || null
    };
  }

  MC.createUndoStack = createUndoStack;
  MC.UNDO_LIMIT = UNDO_LIMIT;
  MC.UNDO_MERGE_MS = MERGE_WINDOW_MS;
  MC.UNDO_REACH = REACH_CELLS;
})(window.MC);
