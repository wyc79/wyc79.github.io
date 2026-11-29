// Skill Jam's stage geometry, shared by the canvas view and the editor.
//
// The stage is 720 units wide, y pointing down. The board (ring or lanes)
// and its road sit at the top, scaled to fit; the car area sits below it:
// the parking lot, the queue's columns, or the row of next cars. Tabs in the
// queue and the row are as long as their car. Road node i of the rules is
// points[i] here.
(function (SJ) {
  'use strict';

  var W = 720, MARGIN = 16, BOARD_MAX_H = 640, MAX_SCALE = 1.25;
  var ROAD_HALF = 24, STUB = 64;
  var DEG = Math.PI / 180;

  function lerp(a, b, t) { return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }; }

  // ----- Stone shapes -----
  // Every stone is a pebble: an oval of its own length, lying its own way,
  // with knobbly sides, seeded by the stone's id so it never flickers. In
  // colour-blind mode each colour has its own shape as well, since grey alone
  // can't tell them apart. Points are at unit radius, y down; a seed of null
  // gives the plain shape (car badges, the editor's swatches).
  var PEBBLE = { sides: 10, r: 0.9, smooth: true };
  var SHAPES = [
    { sides: 3, turn: -90, r: 1.12 },                         // green: triangle, point up (less area, so larger)
    { sides: 4, turn: 90, r: 1.06, sx: 0.84 },                // yellow: diamond, taller than wide
    { sides: 4, turn: 45, r: 0.95 },                          // orange: square
    { sides: 10, turn: 0, r: 0.9, sy: 0.84, smooth: true },   // red: round pebble
    { sides: 6, turn: 90, r: 0.94 },                          // blue: hexagon, point down
    { sides: 8, turn: 22.5, r: 0.92 }                         // purple: octagon, flat top
  ];

  // mulberry32: a tiny seeded generator, only for how stones look.
  function looks(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  SJ.stoneShape = function (color, seed, shaped) {
    var plain = seed === null || seed === undefined;
    var rnd = plain ? function () { return 0.5; } : looks(Math.imul(seed | 0, 2654435761) ^ Math.imul(color + 1, 40503));
    var points = [], i, a, r;
    if (!shaped) {
      var lie = (rnd() - 0.5) * Math.PI, flat = 0.76 + rnd() * 0.16, cos = Math.cos(lie), sin = Math.sin(lie);
      for (i = 0; i < PEBBLE.sides; i++) {
        a = (i * 360 / PEBBLE.sides + (rnd() - 0.5) * 9) * DEG;
        r = PEBBLE.r * (1 + (rnd() - 0.5) * 0.14);
        var x = Math.cos(a) * r, y = Math.sin(a) * r * flat;
        points.push([x * cos - y * sin, x * sin + y * cos]);
      }
      return { points: points, smooth: true };
    }
    var k = SHAPES[color] || SHAPES[0];
    var spin = (rnd() - 0.5) * 14, wobble = 180 / k.sides * 0.24;
    for (i = 0; i < k.sides; i++) {
      a = (k.turn + spin + i * 360 / k.sides + (rnd() - 0.5) * wobble) * DEG;
      r = k.r * (1 + (rnd() - 0.5) * 0.14);
      points.push([Math.cos(a) * r * (k.sx || 1), Math.sin(a) * r * (k.sy || 1)]);
    }
    return { points: points, smooth: !!k.smooth };
  };

  // A shape as SVG path data at `scale` (also fed to the canvas as a Path2D).
  // Smooth shapes curve through the midpoints of their sides.
  SJ.stonePath = function (shape, scale) {
    var pts = shape.points, n = pts.length, i;
    var f = function (v) { return Math.round(v * scale * 100) / 100; };
    var xy = function (p) { return f(p[0]) + ' ' + f(p[1]); };
    var mid = function (p, q) { return xy([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]); };
    var d;
    if (shape.smooth) {
      d = 'M' + mid(pts[n - 1], pts[0]);
      for (i = 0; i < n; i++) d += 'Q' + xy(pts[i]) + ' ' + mid(pts[i], pts[(i + 1) % n]);
    } else {
      d = 'M' + xy(pts[0]);
      for (i = 1; i < n; i++) d += 'L' + xy(pts[i]);
    }
    return d + 'Z';
  };

  // Extends a one-way road with an entry stub before node 0 and an exit stub
  // after the last node, each continuing the end segment's direction.
  function addStubs(points) {
    var n = points.length;
    var d0 = { x: points[0].x - points[1].x, y: points[0].y - points[1].y };
    var d1 = { x: points[n - 1].x - points[n - 2].x, y: points[n - 1].y - points[n - 2].y };
    var l0 = Math.hypot(d0.x, d0.y) || 1, l1 = Math.hypot(d1.x, d1.y) || 1;
    points.unshift({ x: points[0].x + d0.x / l0 * STUB, y: points[0].y + d0.y / l0 * STUB });
    points.push({ x: points[n].x + d1.x / l1 * STUB, y: points[n].y + d1.y / l1 * STUB });
  }

  // A horseshoe of rings opening downward, from lower left over the top to
  // lower right. Rings grow geometrically so outer stones are bigger; the
  // growth is capped so boards with few positions stay compact.
  function ringRaw(cfg) {
    var n = cfg.lanes, step = 220 / (n - 1) * DEG, k = Math.min(step, 0.4);
    var angle = function (lane) { return (200 - 220 * lane / (n - 1)) * DEG; };
    var radius = function (ring) { return 150 * Math.pow(1 + k, ring); };
    var cellR = function (ring) { return radius(ring) * k * 0.45; };
    var roadR = radius(0) - cellR(0) - ROAD_HALF;
    var points = [];
    for (var i = 0; i < n; i++) points.push({ x: Math.cos(angle(i)) * roadR, y: -Math.sin(angle(i)) * roadR });
    if (cfg.pathMode === 'loop') {
      var from = points[n - 1], to = points[0], back = cfg.pathLength - n;
      for (var b = 1; b <= back; b++) points.push(lerp(from, to, b / (back + 1)));
    } else {
      addStubs(points);
    }
    // The fan behind the stones reaches past the end stones and the outer
    // ring's edge, with room for colour-blind shapes (up to 1.2 x a cell).
    var outer = radius(cfg.depth - 1) + cellR(cfg.depth - 1) * 1.2 + 8;
    var pad = Math.asin(Math.min(1, k * 0.45 * 1.2)) + 0.04;
    return {
      points: points,
      cell: function (c) {
        var a = angle(c.lane), r = radius(c.depth);
        return { x: Math.cos(a) * r, y: -Math.sin(a) * r, r: cellR(c.depth) };
      },
      ground: [{ type: 'arc', x: 0, y: 0, r0: roadR - ROAD_HALF - 6, r1: outer, a0: 200 * DEG + pad, a1: -20 * DEG - pad }],
      spawns: []
    };
  }

  // Two shelves of lanes either side of an inverted-U road: up the left,
  // across the top, down the right.
  function laneRaw(cfg) {
    var rows = cfg.lanes / 2, LX = 300, RX = 420, ROW = 62, CELL = 60, FIRST = 46;
    var rowY = function (h) { return -h * ROW; };
    var top = rowY(rows - 1) - 66, bottom = rowY(0) + 64;
    var points = [], h;
    for (h = 0; h < rows; h++) points.push({ x: LX, y: rowY(h) });
    points.push({ x: LX, y: top }, { x: RX, y: top });
    for (h = rows - 1; h >= 0; h--) points.push({ x: RX, y: rowY(h) });
    if (cfg.pathMode === 'loop') points.push({ x: RX, y: bottom }, { x: LX, y: bottom });
    else addStubs(points);
    var cell = function (c) {
      var left = c.lane < rows, row = left ? c.lane : c.lane - rows, off = FIRST + c.depth * CELL;
      return { x: left ? LX - off : RX + off, y: rowY(row), r: 26 };
    };
    var span = FIRST + (cfg.depth - 1) * CELL + 36, y0 = rowY(rows - 1) - 36, y1 = rowY(0) + 36;
    var spawns = [];
    cfg.laneConfigs.forEach(function (lc, l) {
      if (!lc.spawner) return;
      var p = cell({ lane: l, depth: cfg.depth - 1 }), left = l < rows;
      spawns.push({ lane: l, x: p.x + (left ? -CELL : CELL), y: p.y, dir: left ? 1 : -1 });
    });
    return {
      points: points, cell: cell, spawns: spawns,
      ground: [
        { type: 'rect', x: LX - span - 30, y: y0, w: span + 20, h: y1 - y0 },
        { type: 'rect', x: RX + 10, y: y0, w: span + 20, h: y1 - y0 }
      ]
    };
  }

  SJ.layout = function (cfg) {
    var raw = cfg.layout === 'ring' ? ringRaw(cfg) : laneRaw(cfg);
    var cells = [];
    for (var l = 0; l < cfg.lanes; l++) for (var d = 0; d < cfg.depth; d++) cells.push({ lane: l, depth: d });

    // Fit the board's bounding box into the top of the stage.
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    function grow(x, y, r) {
      minX = Math.min(minX, x - r); maxX = Math.max(maxX, x + r);
      minY = Math.min(minY, y - r); maxY = Math.max(maxY, y + r);
    }
    cells.forEach(function (c) { var p = raw.cell(c); grow(p.x, p.y, p.r); });
    raw.points.forEach(function (p) { grow(p.x, p.y, ROAD_HALF + 3); });
    raw.spawns.forEach(function (s) { grow(s.x, s.y, 16); });
    raw.ground.forEach(function (g) {
      if (g.type !== 'arc') return;
      for (var t = 0; t <= 48; t++) {
        var a = g.a0 + (g.a1 - g.a0) * t / 48;
        grow(Math.cos(a) * g.r1, -Math.sin(a) * g.r1, 0);
        grow(Math.cos(a) * g.r0, -Math.sin(a) * g.r0, 0);
      }
    });
    var s = Math.min(MAX_SCALE, (W - 2 * MARGIN) / (maxX - minX), BOARD_MAX_H / (maxY - minY));
    var ox = (W - (maxX - minX) * s) / 2 - minX * s, oy = MARGIN - minY * s;
    var tx = function (p) { return { x: ox + p.x * s, y: oy + p.y * s }; };

    var L = {
      width: W, scale: s, loop: cfg.pathMode === 'loop', roadHalf: ROAD_HALF * s,
      points: raw.points.map(tx),
      boardBottom: MARGIN + (maxY - minY) * s
    };
    L.cellPos = function (c) { return tx(raw.cell(c)); };
    L.cellRadius = function (c) { return raw.cell(c).r * s; };
    L.spawns = raw.spawns.map(function (sp) { var p = tx(sp); return { lane: sp.lane, x: p.x, y: p.y, dir: sp.dir }; });
    L.ground = raw.ground.map(function (g) {
      if (g.type === 'arc') { var c = tx(g); return { type: 'arc', x: c.x, y: c.y, r0: g.r0 * s, r1: g.r1 * s, a0: g.a0, a1: g.a1 }; }
      var p = tx(g);
      return { type: 'rect', x: p.x, y: p.y, w: g.w * s, h: g.h * s };
    });

    var n = L.points.length;
    L.pathPoint = function (pos) {
      if (L.loop) {
        pos = ((pos % n) + n) % n;
        var i = Math.floor(pos);
        return lerp(L.points[i % n], L.points[(i + 1) % n], pos - i);
      }
      pos = Math.max(0, Math.min(pos, n - 1));
      var j = Math.min(Math.floor(pos), n - 2);
      return lerp(L.points[j], L.points[j + 1], pos - j);
    };
    L.pathAngle = function (pos) {
      if (!L.loop) pos = Math.max(0.05, Math.min(pos, n - 1 - 0.05));
      var a = L.pathPoint(pos - 0.05), b = L.pathPoint(pos + 0.05);
      return Math.atan2(b.y - a.y, b.x - a.x);
    };
    L.lotEntry = L.pathPoint(0);

    // ----- The car area below the board -----
    var top = L.boardBottom + 24;
    if (cfg.source === 'parking' && cfg.lot) {
      var lw = cfg.lot.width, lh = cfg.lot.height;
      var cell = Math.min(84, Math.floor((W - 2 * 48) / lw));
      L.lot = { x: (W - lw * cell) / 2, y: top + 34, cell: cell, width: lw, height: lh };
      L.lotCellRect = function (x, y) { return { x: L.lot.x + x * cell, y: L.lot.y + y * cell, w: cell, h: cell }; };
      // A service lane round the lot carries cars that drive out to the road.
      L.serviceLane = { x: L.lot.x - 20, y: L.lot.y - 20, w: lw * cell + 40, h: lh * cell + 40 };
      L.height = L.lot.y + lh * cell + 20 + 24;
    } else if (cfg.source === 'queue') {
      // Three columns of four waiting cars. A tab's height follows its car's
      // room in the row (SJ.ROW_WIDTH: 2 / 3 / 5 units), so four long cars
      // fill a column and shorter ones leave part of it empty.
      var colW = 170, gap = 30, x0 = (W - 3 * colW - 2 * gap) / 2, qy = top + 16, QU = 17, QGAP = 6, QPAD = 6;
      var colH = 4 * SJ.ROW_WIDTH[2] * QU - QGAP + 2 * QPAD;
      L.queueColumn = function (i) { return { x: x0 + i * (colW + gap), y: qy, w: colW, h: colH }; };
      L.queueBoxes = function (i, sizes) {
        var col = L.queueColumn(i), y = col.y + QPAD;
        return sizes.map(function (size) {
          var h = SJ.ROW_WIDTH[size] * QU - QGAP, b = { x: col.x + 10, y: y, w: col.w - 20, h: h };
          y += h + QGAP;
          return b;
        });
      };
      L.height = qy + colH + 24;
    } else {
      // The row of next cars (SJ.RowSource; for a timer, just what comes next).
      // Its width is SJ.ROW_ROOM units: five short cars or two long ones fill it.
      L.row = { x: 60, y: top + 14, w: W - 120, h: 64, gap: 12 };
      L.height = L.row.y + L.row.h + (cfg.source === 'timed' ? 44 : 32);
      L.rowBoxes = function (sizes) {
        var r = L.row, unit = (r.w + r.gap) / SJ.ROW_ROOM, x = r.x;
        return sizes.map(function (size) {
          var w = SJ.ROW_WIDTH[size] * unit - r.gap, b = { x: x, y: r.y, w: w, h: r.h };
          x += w + r.gap;
          return b;
        });
      };
      L.rowAt = function (x, y, sizes) {
        var boxes = L.rowBoxes(sizes);
        for (var i = 0; i < boxes.length; i++) if (inRect(boxes[i], x, y)) return i;
        return -1;
      };
    }

    function inRect(r, x, y) { return r && x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h; }

    // What is under a stage point: a board cell, a lot cell, a queue column or the row.
    L.cellAt = function (x, y) {
      var best = null, bestD = Infinity;
      cells.forEach(function (c) {
        var p = L.cellPos(c), r = L.cellRadius(c), dd = Math.hypot(p.x - x, p.y - y);
        if (dd <= r * 1.15 && dd < bestD) { best = c; bestD = dd; }
      });
      if (best) return { kind: 'board', lane: best.lane, depth: best.depth };
      if (L.lot) {
        var lr = { x: L.lot.x, y: L.lot.y, w: L.lot.width * L.lot.cell, h: L.lot.height * L.lot.cell };
        if (inRect(lr, x, y)) return { kind: 'lot', x: Math.floor((x - lr.x) / L.lot.cell), y: Math.floor((y - lr.y) / L.lot.cell) };
      }
      if (L.queueColumn) for (var i = 0; i < 3; i++) if (inRect(L.queueColumn(i), x, y)) return { kind: 'column', index: i };
      if (inRect(L.row, x, y)) return { kind: 'row' };
      return null;
    };
    return L;
  };
})(globalThis.SkillJam = globalThis.SkillJam || {});
