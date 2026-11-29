// Skill Jam's editing operations. Each takes a level (the parsed form from
// SJ.parseLevel) and returns a new one, leaving its input untouched, so the
// editor can keep every past level for undo.
(function (SJ) {
  'use strict';

  function copy(doc) {
    var d = Object.assign({}, doc);
    d.board = doc.board.slice();
    d.spawners = doc.spawners.map(function (s) { return Object.assign({}, s); });
    d.fixedLanes = doc.fixedLanes.slice();
    d.scripts = Object.assign({}, doc.scripts);
    d.timing = Object.assign({}, doc.timing);
    d.lot = doc.lot ? { width: doc.lot.width, height: doc.lot.height,
      cars: doc.lot.cars.map(function (c) { return Object.assign({}, c); }) } : null;
    return d;
  }
  SJ.editCopy = copy;

  function pad(s, n) { s = s.slice(0, n); while (s.length < n) s += '.'; return s; }
  function setChar(s, i, ch) { return s.slice(0, i) + ch + s.slice(i + 1); }

  // Board size as the editor shows it: ring = positions x rings, lane = rows per side x depth.
  SJ.editSize = function (doc) {
    if (doc.layout === 'ring') return [doc.board[0].length, doc.board.length];
    return [doc.board.length / 2, Math.max.apply(null, doc.board.map(function (r) { return r.length; }).concat([1]))];
  };

  SJ.editPaint = function (doc, cell, letter) {
    var d = copy(doc);
    if (d.layout === 'ring') {
      d.board[cell.depth] = setChar(d.board[cell.depth], cell.lane, letter);
    } else {
      var depth = SJ.editSize(d)[1];
      d.board[cell.lane] = setChar(pad(d.board[cell.lane], depth), cell.depth, letter);
    }
    return d;
  };

  // Resizes the board, keeping every stone that still fits. On a lane board
  // each side keeps its own rows, and spawners / fixed lanes follow their row.
  SJ.editResize = function (doc, a, b) {
    var d = copy(doc), r;
    if (d.layout === 'ring') {
      var rows = [];
      for (r = 0; r < b; r++) rows.push(pad(doc.board[r] || '', a));
      d.board = rows;
      return d;
    }
    var oldRows = doc.board.length / 2, lanes = [];
    var map = function (lane) {          // old lane index -> new lane index, or -1
      var right = lane >= oldRows, row = right ? lane - oldRows : lane;
      return row < a ? (right ? a + row : row) : -1;
    };
    for (r = 0; r < a; r++) lanes.push(pad(r < oldRows ? doc.board[r] : '', b));
    for (r = 0; r < a; r++) lanes.push(pad(r < oldRows ? doc.board[oldRows + r] : '', b));
    d.board = lanes;
    d.spawners = d.spawners.map(function (s) { s.lane = map(s.lane); return s; }).filter(function (s) { return s.lane >= 0; });
    d.fixedLanes = d.fixedLanes.map(map).filter(function (l) { return l >= 0; });
    return d;
  };

  SJ.editSetLayout = function (doc, layout) {
    if (doc.layout === layout) return doc;
    var d = copy(doc);
    d.layout = layout;
    d.board = [];
    var i;
    if (layout === 'ring') for (i = 0; i < 4; i++) d.board.push(pad('', 15));
    else for (i = 0; i < 16; i++) d.board.push(pad('', 4));
    d.spawners = [];
    d.fixedLanes = [];
    return d;
  };

  SJ.editSetSource = function (doc, source) {
    var d = copy(doc);
    d.source = source;
    if (source === 'parking' && !d.lot) d.lot = { width: 6, height: 6, cars: [] };
    return d;
  };

  SJ.editSet = function (doc, key, value) {
    var d = copy(doc);
    if (key.indexOf('timing.') === 0) d.timing[key.slice(7)] = value;
    else if (key.indexOf('scripts.') === 0) d.scripts[key.slice(8)] = value;
    else d[key] = value;
    return d;
  };

  // ----- The lot -----

  function cellsOf(car) { return SJ.lotCells(car); }

  function fits(lot, car, skipIndex) {
    var taken = {};
    lot.cars.forEach(function (c, i) {
      if (i !== skipIndex) cellsOf(c).forEach(function (p) { taken[p[0] + ',' + p[1]] = true; });
    });
    return cellsOf(car).every(function (p) {
      return p[0] >= 0 && p[1] >= 0 && p[0] < lot.width && p[1] < lot.height && !taken[p[0] + ',' + p[1]];
    });
  }

  SJ.carIndexAt = function (doc, x, y) {
    if (!doc.lot) return -1;
    for (var i = 0; i < doc.lot.cars.length; i++) {
      var cells = cellsOf(doc.lot.cars[i]);
      for (var k = 0; k < cells.length; k++) if (cells[k][0] === x && cells[k][1] === y) return i;
    }
    return -1;
  };

  // Adds a car, or returns null when it would leave the lot or overlap a car.
  SJ.editPlaceCar = function (doc, car) {
    var d = copy(doc);
    if (!d.lot) d.lot = { width: 6, height: 6, cars: [] };
    var c = { skill: car.skill, color: car.color, x: car.x, y: car.y, dir: car.dir };
    if (!fits(d.lot, c, -1)) return null;
    d.lot.cars.push(c);
    return d;
  };

  // Turns a car to its next facing (E, S, W, N) that fits where it stands.
  SJ.editRotateCar = function (doc, index) {
    var d = copy(doc), car = d.lot.cars[index], order = 'ESWN';
    var at = order.indexOf(car.dir);
    for (var k = 1; k < 4; k++) {
      var next = Object.assign({}, car, { dir: order[(at + k) % 4] });
      if (fits(d.lot, next, index)) { d.lot.cars[index] = next; return d; }
    }
    return doc;
  };

  // Where `car` could stand facing `dir` while still covering its cell
  // (x, y): first starting there, then shifted back along its length.
  function along(car, dir) {
    var len = SJ.skillSize(car.skill) + 1, horizontal = dir === 'E' || dir === 'W', out = [];
    for (var back = 0; back < len; back++) {
      out.push(Object.assign({}, car, { dir: dir, x: horizontal ? car.x - back : car.x, y: horizontal ? car.y : car.y - back }));
    }
    return out;
  }
  function firstFit(lot, tries, skipIndex) {
    for (var i = 0; i < tries.length; i++) if (fits(lot, tries[i], skipIndex)) return tries[i];
    return null;
  }

  // Parks a car on the clicked cell (car.x, car.y). When it can't stand there
  // facing car.dir, it shifts back along its length, then tries the other
  // facings in turn. null when the cell is taken or nothing fits.
  SJ.editPlaceCarNear = function (doc, car) {
    var lot = doc.lot || { width: 6, height: 6, cars: [] }, order = 'ESWN', at = Math.max(0, order.indexOf(car.dir));
    var c = { skill: car.skill, color: car.color, x: car.x, y: car.y, dir: order[at] }, tries = [];
    for (var k = 0; k < 4; k++) tries = tries.concat(along(c, order[(at + k) % 4]));
    var spot = firstFit(lot, tries, -1);
    return spot ? SJ.editPlaceCar(doc, spot) : null;
  };

  // Changes a parked car's skill, colour or facing. A car that grows, or
  // turns, keeps its first cell and shifts back along its length if it has
  // to; null when it can't fit facing the way asked.
  SJ.editChangeCar = function (doc, index, changes) {
    if (!doc.lot || !doc.lot.cars[index]) return null;
    var d = copy(doc), next = Object.assign({}, d.lot.cars[index], changes);
    var spot = firstFit(d.lot, along(next, next.dir), index);
    if (!spot) return null;
    d.lot.cars[index] = spot;
    return d;
  };

  SJ.editRemoveAt = function (doc, x, y) {
    var i = SJ.carIndexAt(doc, x, y);
    if (i < 0) return doc;
    var d = copy(doc);
    d.lot.cars.splice(i, 1);
    return d;
  };

  // Resizes the lot; cars that no longer fit are removed.
  SJ.editLotSize = function (doc, w, h) {
    var d = copy(doc);
    var lot = { width: w, height: h, cars: [] };
    (d.lot ? d.lot.cars : []).forEach(function (c) { if (fits(lot, c, -1)) lot.cars.push(c); });
    d.lot = lot;
    return d;
  };
})(globalThis.SkillJam = globalThis.SkillJam || {});
