// NF-15: the minimap. A top-down colour buffer of the surface block of every
// column, kept in step with what the world has actually loaded, plus the
// heading arrow that makes it a compass rather than a picture.
//
// It is a 2D canvas over the 3D one, and it never asks the world for a chunk:
// an unloaded column is a hole in the map, which is the honest answer and the
// one that keeps streaming cheap.
(function (MC) {
  "use strict";

  const D = MC.DIMS;
  const SIZE = 128;                 // cells across, so 64 in every direction
  const WATER = MC.BY_NAME.Water;

  // The map is the block's own colour, baked once into a flat table. Nothing
  // here invents a palette: a map that disagrees with the texture is a bug.
  function bakeColours()
  {
    const n = MC.BLOCKS.length;
    const out = new Uint8Array(n * 3);
    for (let id = 0; id < n; id++) {
      const b = MC.BLOCKS[id];
      const c = b && b.color ? b.color : [0.5, 0.5, 0.5];
      out[id * 3] = Math.round(c[0] * 255);
      out[id * 3 + 1] = Math.round(c[1] * 255);
      out[id * 3 + 2] = Math.round(c[2] * 255);
    }
    return out;
  }
  const COL = bakeColours();

  // Relief has to read on a map that is one pixel per column, so height is a
  // shade: the same grass is lighter on a ridge than in a valley.
  function shade(y)
  {
    const t = MC.clamp((y - 4) / (D.H - 8), 0, 1);
    return 0.62 + 0.38 * t;
  }

  function Minimap(opts)
  {
    opts = opts || {};
    this.size = opts.size || SIZE;
    this.buf = new Uint8ClampedArray(this.size * this.size * 4);
    this.dirty = new Uint8Array(this.size * this.size);
    for (let i = 0; i < this.dirty.length; i++) this.dirty[i] = 1;
    this.fw = 0; this.fz = 0;       // the cell the buffer is centred on
    this.budget = opts.budget || 1024;   // cells painted per sync
    this.stats = { painted: 0, shifts: 0, marks: 0 };
    this.face = null;               // the offscreen canvas, made on first draw
  }

  Minimap.prototype.index = function (x, z)
  {
    const c = x - this.fw + (this.size >> 1), r = z - this.fz + (this.size >> 1);
    if (c < 0 || r < 0 || c >= this.size || r >= this.size) return -1;
    // A fractional cell would return a fractional byte offset, and paint()
    // truncates it - which writes one pixel's green byte over the next pixel's
    // alpha and produces a map of colours no block has. Refuse instead.
    if ((c | 0) !== c || (r | 0) !== r) return -1;
    return (r * this.size + c) * 4;
  };

  // Re-centre the buffer on a new cell. The pixels that survive the move are
  // moved, not repainted: a map that follows the player should cost the band
  // that scrolled in, never the whole square.
  Minimap.prototype.focusOn = function (x, z)
  {
    let dx = x - this.fw, dz = z - this.fz;
    if (!dx && !dz) return;
    if (Math.abs(dx) >= this.size || Math.abs(dz) >= this.size) { dx = dz = this.size; }
    const src = this.buf, dst = new Uint8ClampedArray(src.length);
    const dsrc = this.dirty, ddst = new Uint8Array(this.size * this.size);
    for (let r = 0; r < this.size; r++) {
      // The cell that lands here came from where it used to be indexed, which
      // is the OLD focus's frame: shift by +delta, not -delta.
      const or = r + dz;
      for (let c = 0; c < this.size; c++) {
        const oc = c + dx, i = r * this.size + c;
        if (oc < 0 || or < 0 || oc >= this.size || or >= this.size) { ddst[i] = 1; continue; }
        const j = (or * this.size + oc) * 4, k = i * 4;
        dst[k] = src[j]; dst[k + 1] = src[j + 1]; dst[k + 2] = src[j + 2]; dst[k + 3] = src[j + 3];
        ddst[i] = dsrc[or * this.size + oc];
      }
    }
    this.buf = dst; this.dirty = ddst;
    this.fw = x; this.fz = z;
    this.stats.shifts++;
  };

  // A chunk came into the world: every cell of it inside the window has to be
  // looked at again. This is the seam world.js calls, and the only reason the
  // map ever repaints on its own.
  Minimap.prototype.markChunk = function (cx, cz)
  {
    let n = 0;
    for (let x = cx * D.CS; x < cx * D.CS + D.CS; x++) {
      for (let z = cz * D.CS; z < cz * D.CS + D.CS; z++) {
        const i = this.index(x, z);
        if (i < 0) continue;
        this.dirty[i >> 2] = 1; n++;
      }
    }
    this.stats.marks += n;
    return n;
  };

  // One column, as the map sees it: the surface block, its colour, a shade for
  // how high it is, and water treated as a thing with depth rather than a hole.
  Minimap.prototype.paint = function (world, x, z)
  {
    const i = this.index(x, z);
    if (i < 0) return false;
    const y = world.topAt(x, z);
    const k = i | 0;
    if (y < 0) { this.buf[k + 3] = 0; this.dirty[i >> 2] = 0; return true; }
    // Water is not solid, so topAt stops at the bed. Look one above it: a lake
    // is the most useful thing on a map and must not be drawn as its floor - and
    // when it is water, the colour is the WATER's, not the bed's.
    let id = world.get(x, y, z);
    let depth = 0;
    if (world.get(x, y + 1, z) === WATER) {
      id = WATER; depth = 1;
      while (depth < 4 && world.get(x, y + 1 + depth, z) === WATER) depth++;
    }
    let r = COL[id * 3], g = COL[id * 3 + 1], b = COL[id * 3 + 2];
    if (depth) { const t = 1 - (depth - 1) * 0.18; r = Math.round(r * t); g = Math.round(g * t); b = Math.round(b * t); }
    const s = shade(y);
    this.buf[k] = Math.min(255, Math.round(r * s));
    this.buf[k + 1] = Math.min(255, Math.round(g * s));
    this.buf[k + 2] = Math.min(255, Math.round(b * s));
    this.buf[k + 3] = 255;
    this.dirty[i >> 2] = 0;
    this.stats.painted++;
    return true;
  };

  // Paint the dirty cells, bounded. A map that repaints 16k columns in one
  // frame is a frame hitch, and the player will not see the difference.
  Minimap.prototype.sync = function (world, x, z)
  {
    // The caller passes the player's POSITION, which is fractional. Everything
    // below is a cell coordinate, so floor once here: the first version floored
    // for focusOn and then swept the rings with the raw floats, and every cell
    // it painted landed a few bytes off its true slot.
    const px = Math.floor(x), pz = Math.floor(z);
    this.focusOn(px, pz);
    const half = this.size >> 1;
    let n = this.budget;
    const one = (cx, cz) => {
      if (n <= 0) return;
      const at = this.index(cx, cz);
      if (at >= 0 && this.dirty[at >> 2] === 1) { this.paint(world, cx, cz); n--; }
    };
    // Sweep from the player outward: the middle of the map is what is being
    // looked at, and a budget that runs out should run out at the edges.
    one(px, pz);
    for (let ring = 1; ring <= half && n > 0; ring++) {
      for (let d = -ring; d <= ring && n > 0; d++) { one(px + d, pz - ring); one(px + d, pz + ring); }
      for (let d = -ring + 1; d <= ring - 1 && n > 0; d++) { one(px - ring, pz + d); one(px + ring, pz + d); }
    }
    return this.budget - n;
  };

  // Bearing, clockwise from the top of the map. The map is north-up with -Z up
  // (js/player.js looks down -Z at yaw 0), so the heading is simply -yaw.
  MC.bearing = function (yaw)
  {
    const t = ((-yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    return { deg: t * 180 / Math.PI, name: "NESW".charAt(Math.round(t / (Math.PI / 2)) & 3) };
  };

  // Where a world cell lands on the canvas, or null when it is off the square.
  // This is the same offset draw() uses for the terrain blit, kept as a function
  // so a gate (and the marker code below) can ask the question without a canvas.
  Minimap.prototype.markerAt = function (player, x, z)
  {
    const half = this.size >> 1;
    const c = x - this.fw + half, r = z - this.fz + half;
    if (c < 0 || r < 0 || c >= this.size || r >= this.size) return null;
    const ox = Math.round(half - (player.pos[0] - this.fw)) - half;
    const oz = Math.round(half - (player.pos[2] - this.fz)) - half;
    return { px: c + ox, py: r + oz };
  };

  // Blit the buffer with the player dead centre, then the arrow on top. The
  // canvas is the size of the buffer, so this is one putImageData and a path.
  Minimap.prototype.draw = function (ctx, player, waypoints)
  {
    if (!this.face) {
      this.face = document.createElement("canvas");
      this.face.width = this.size; this.face.height = this.size;
      this.fctx = this.face.getContext("2d");
    }
    const img = this.fctx.createImageData(this.size, this.size);
    img.data.set(this.buf);
    this.fctx.putImageData(img, 0, 0);
    const ox = (this.size >> 1) - (player.pos[0] - this.fw);
    const oz = (this.size >> 1) - (player.pos[2] - this.fz);
    ctx.clearRect(0, 0, this.size, this.size);
    ctx.drawImage(this.face, Math.round(ox) - (this.size >> 1), Math.round(oz) - (this.size >> 1));
    // NF-16: the marks go under the arrow, so the heading is always the sharpest
    // thing in the square. A diamond rather than a dot: on a 128 px map a dot is
    // the same size as a block, and a mark is not a block.
    if (waypoints && waypoints.length) {
      for (const wp of waypoints) {
        const m = this.markerAt(player, wp.x, wp.z);
        if (!m) continue;
        ctx.beginPath();
        ctx.moveTo(m.px, m.py - 4); ctx.lineTo(m.px + 4, m.py);
        ctx.lineTo(m.px, m.py + 4); ctx.lineTo(m.px - 4, m.py);
        ctx.closePath();
        ctx.fillStyle = "rgba(20,20,24,0.85)";
        ctx.fill();
        ctx.strokeStyle = "rgba(255,236,150,0.95)";
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
    // The heading arrow: a wedge at the centre, turned by the yaw. It is drawn
    // after the map so it is always the sharpest thing in the square.
    const b = MC.bearing(player.yaw), a = b.deg * Math.PI / 180;
    const cx = this.size >> 1, cy = this.size >> 1;
    ctx.save();
    ctx.translate(cx, cy); ctx.rotate(a);
    ctx.beginPath();
    ctx.moveTo(0, -9); ctx.lineTo(5, 6); ctx.lineTo(0, 3); ctx.lineTo(-5, 6);
    ctx.closePath();
    ctx.fillStyle = "rgba(255,255,255,0.92)"; ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,0.55)"; ctx.lineWidth = 1; ctx.stroke();
    ctx.restore();
    return b;
  };

  MC.Minimap = Minimap;
  MC.MAP = { SIZE };
})(window.MC);
