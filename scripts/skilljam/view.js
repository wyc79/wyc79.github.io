// Skill Jam's canvas view. It draws the rules' state and animates what the
// rules report (stones moving, being collected, cars leaving); it never
// changes the rules' state itself. Taps are turned into targets the page
// acts on: a parked car, a queue column, or a car in the row.
// Colour-blind mode (setColorBlind) gives each colour its own stone shape and
// puts that shape on every car; the page greys the whole game out with CSS.
(function (SJ) {
  'use strict';

  // Green, yellow, orange, red (near the site's own), blue, purple. The text on
  // each (textOn) is at 5:1 or better.
  var HEX = ['#5FA24A', '#E8B93A', '#E07A2A', '#CB1B30', '#2F6FC0', '#8F52AE'];
  var DARK_TEXT = [true, true, true, false, false, false];   // ink on green/yellow/orange, white on red/blue/purple
  // The site's title face; Chinese falls to the system sans, in bold and a size
  // smaller, since its glyphs fill the whole em.
  var FACE = '"Bebas Neue", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  function font(text, px) { return '700 ' + Math.round(/[\u3400-\u9fff]/.test(text) ? px * 0.76 : px) + 'px ' + FACE; }
  var TEXT = {
    en: { inn: 'In', out: 'Out', done: 'No more cars', pick: 'Tap a car to send it' },
    zh: { inn: '入口', out: '出口', done: '车已发完', pick: '点一辆车把它发出去' }
  };

  function ease(t) { return 1 - Math.pow(1 - t, 3); }
  function clamp01(t) { return t < 0 ? 0 : t > 1 ? 1 : t; }
  function textOn(color) { return DARK_TEXT[color] ? '#111111' : '#ffffff'; }

  function View(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.lang = 'en';
    this.palette = { paper: '#F2F0E9', ink: '#111111', ink2: '#5C5A55', rule: 'rgba(17,17,17,.18)', accent: '#A51C30', dark: false };
    this.model = null;
    this.cb = false;
    this.shapes = new Map();
  }

  // Reads the site's colour tokens so the stage follows light / dark.
  View.paletteFrom = function (root) {
    var cs = getComputedStyle(root);
    var v = function (n, d) { return cs.getPropertyValue(n).trim() || d; };
    var paper = v('--paper', '#F2F0E9');
    var dark = root.getAttribute('data-theme') === 'dark' ||
      (root.getAttribute('data-theme') !== 'light' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
    return { paper: paper, ink: v('--ink', '#111111'), ink2: v('--ink-2', '#5C5A55'),
      rule: v('--rule-soft', 'rgba(17,17,17,.18)'), accent: v('--accent-ui', '#A51C30'), dark: dark };
  };

  View.prototype.setPalette = function (p) { this.palette = p; };
  View.prototype.setLang = function (l) { this.lang = l === 'zh' ? 'zh' : 'en'; };
  View.prototype.setColorBlind = function (on) { this.cb = !!on; };

  View.prototype.load = function (cfg, model, source) {
    if (this.model) this.model.removeObserver(this);
    this.cfg = cfg;
    this.model = model;
    this.source = source;
    this.L = SJ.layout(cfg);
    this.reduced = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    var dpr = this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.L.width * dpr);
    this.canvas.height = Math.round(this.L.height * dpr);
    var self = this;
    this.stones = new Map();
    this.shapes = new Map();
    model.board.forEachFruit(function (cell, f) {
      var p = self.L.cellPos(cell);
      self.stones.set(f.id, { id: f.id, color: f.color, x: p.x, y: p.y, r: self.L.cellRadius(cell),
        ax: p.x, ay: p.y, t: 1, dur: 0, grow: 1 });
    });
    this.fx = [];
    this.anim = {};
    this.hidden = {};
    this.lastPos = {};
    this.lotCars = new Map();
    if (source && source.cars) source.cars.forEach(function (c) { self.lotCars.set(c.id, c); });
    this.focus = null;
    model.addObserver(this);
  };

  // ----- Rule events -----

  View.prototype.onFruitMoved = function (id, from, to, dur) {
    var s = this.stones.get(id);
    if (!s) return;
    var p = this.L.cellPos(to);
    this.retarget(s, p, dur);
    s.r = this.L.cellRadius(to);
  };

  View.prototype.onFruitSpawned = function (fruit, cell, dur) {
    var p = this.L.cellPos(cell), start = p;
    for (var i = 0; i < this.L.spawns.length; i++) if (this.L.spawns[i].lane === cell.lane) start = this.L.spawns[i];
    var s = { id: fruit.id, color: fruit.color, x: start.x, y: start.y, r: this.L.cellRadius(cell), grow: 0.3 };
    this.stones.set(fruit.id, s);
    this.retarget(s, p, dur);
  };

  View.prototype.retarget = function (s, p, dur) {
    s.ax = s.x; s.ay = s.y; s.bx = p.x; s.by = p.y; s.t = 0; s.dur = Math.max(dur, 0.0001);
  };

  View.prototype.onFruitRemoved = function (id, cell, vehicleId) {
    var s = this.stones.get(id);
    if (!s) return;
    this.stones.delete(id);
    if (!this.reduced) this.fx.push({ type: 'fly', color: s.color, id: s.id, x: s.x, y: s.y, r: s.r, vehicleId: vehicleId, t: 0, dur: 0.25 });
  };

  View.prototype.onVehicleEntered = function (id, spec) {
    if (spec.lotCar === undefined || this.reduced) return;
    var car = this.lotCars.get(spec.lotCar);
    if (!car) return;
    this.hidden[id] = true;
    this.fx.push({ type: 'lotExit', car: car, spec: spec, vehicleId: id, t: 0, dur: 0.45 });
  };

  View.prototype.onVehicleLeft = function (d) {
    var n = this.L.points.length, at = this.lastPos[d.id];
    if (this.cfg.pathMode !== 'loop') at = { x: this.L.points[n - 1].x, y: this.L.points[n - 1].y, a: this.L.pathAngle(n - 1) };
    delete this.lastPos[d.id];
    delete this.hidden[d.id];
    if (at && !this.reduced) this.fx.push({ type: 'leave', spec: d.spec, load: d.load, x: at.x, y: at.y, a: at.a, t: 0, dur: 0.4 });
  };

  // ----- Feedback for taps -----

  View.prototype.bump = function (carId) { if (!this.reduced) this.anim[carId] = { kind: 'bump', t: 0, dur: 0.28 }; };
  View.prototype.shake = function (carId) { if (!this.reduced) this.anim[carId] = { kind: 'shake', t: 0, dur: 0.32 }; };
  View.prototype.highlight = function (target) { this.focus = target; };

  // ----- Input -----

  View.prototype.toStage = function (clientX, clientY) {
    var r = this.canvas.getBoundingClientRect();
    return { x: (clientX - r.left) / r.width * this.L.width, y: (clientY - r.top) / r.height * this.L.height };
  };

  View.prototype.carAt = function (lx, ly) {
    var cars = this.source && this.source.cars;
    if (!cars) return null;
    for (var i = 0; i < cars.length; i++) {
      var cells = SJ.lotCells(cars[i]);
      for (var k = 0; k < cells.length; k++) if (cells[k][0] === lx && cells[k][1] === ly) return cars[i];
    }
    return null;
  };

  View.prototype.cellAt = function (clientX, clientY) {
    var p = this.toStage(clientX, clientY);
    return this.L.cellAt(p.x, p.y);
  };

  View.prototype.hitTest = function (clientX, clientY) {
    var hit = this.cellAt(clientX, clientY);
    if (!hit) return null;
    if (hit.kind === 'lot') {
      var car = this.carAt(hit.x, hit.y);
      return car ? { kind: 'car', id: car.id } : null;
    }
    if (hit.kind === 'column') return hit;
    if (hit.kind === 'row' && this.source.row) {
      var p = this.toStage(clientX, clientY), i = this.L.rowAt(p.x, p.y, sizesOf(this.source.row));
      return i >= 0 ? { kind: 'pick', index: i } : null;
    }
    return null;
  };

  function sizesOf(specs) { return specs.map(function (spec) { return spec.size; }); }

  // Everything a keyboard user can tap, in reading order.
  View.prototype.targets = function () {
    var src = this.source;
    if (this.cfg.source === 'parking') {
      return src.cars.slice().sort(function (a, b) { return a.y - b.y || a.x - b.x; })
        .map(function (c) { return { kind: 'car', id: c.id }; });
    }
    if (this.cfg.source === 'queue') {
      return [0, 1, 2].filter(function (i) { return src.columns[i].length; })
        .map(function (i) { return { kind: 'column', index: i }; });
    }
    return (src.row || []).map(function (spec, i) { return { kind: 'pick', index: i }; });
  };

  // ----- Drawing -----

  View.prototype.draw = function (dt) {
    if (!this.model) return;
    this.advance(dt || 0);
    var c = this.ctx, P = this.palette;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.fillStyle = P.paper;
    c.fillRect(0, 0, this.L.width, this.L.height);
    this.drawGround();
    this.drawRoad();
    this.drawSpawners();
    var self = this;
    this.stones.forEach(function (s) { self.drawStone(s.x, s.y, s.r * (s.grow || 1), s.color, s.id, 1); });
    this.drawRoadCars();
    if (this.cfg.source === 'parking') this.drawLot();
    else if (this.cfg.source === 'queue') this.drawQueue();
    else this.drawRow();
    this.drawFx();
    this.drawFocus();
    if (this.overlay) this.overlay(c, this.L);
  };

  // Edit mode draws its own marks (cell outlines, hover, ghost car) on top.
  View.prototype.setOverlay = function (fn) { this.overlay = fn || null; };

  View.prototype.advance = function (dt) {
    this.stones.forEach(function (s) {
      if (s.t >= 1 && s.grow >= 1) return;
      s.t = clamp01((s.t * s.dur + dt) / s.dur);
      var k = ease(s.t);
      s.x = s.ax + (s.bx - s.ax) * k;
      s.y = s.ay + (s.by - s.ay) * k;
      if (s.grow < 1) s.grow = 0.3 + 0.7 * k;
    });
    for (var i = this.fx.length - 1; i >= 0; i--) {
      var f = this.fx[i];
      f.t += dt;
      if (f.t >= f.dur) {
        if (f.type === 'lotExit') delete this.hidden[f.vehicleId];
        this.fx.splice(i, 1);
      }
    }
    for (var id in this.anim) {
      this.anim[id].t += dt;
      if (this.anim[id].t >= this.anim[id].dur) delete this.anim[id];
    }
  };

  View.prototype.groundColor = function () {
    return this.palette.dark ? 'rgba(242,240,233,.06)' : 'rgba(17,17,17,.05)';
  };

  View.prototype.drawGround = function () {
    var c = this.ctx;
    c.fillStyle = this.groundColor();
    this.L.ground.forEach(function (g) {
      c.beginPath();
      if (g.type === 'arc') {
        c.arc(g.x, g.y, g.r1, -g.a0, -g.a1, false);
        c.arc(g.x, g.y, g.r0, -g.a1, -g.a0, true);
        c.closePath();
      } else {
        c.rect(g.x, g.y, g.w, g.h);
      }
      c.fill();
    });
  };

  View.prototype.roadColor = function () {
    return this.palette.dark ? 'rgba(242,240,233,.16)' : 'rgba(17,17,17,.14)';
  };

  View.prototype.drawRoad = function () {
    var c = this.ctx, L = this.L, pts = L.points;
    c.save();
    c.lineJoin = 'round';
    c.lineCap = 'square';
    c.strokeStyle = this.roadColor();
    c.lineWidth = L.roadHalf * 2;
    c.beginPath();
    pts.forEach(function (p, i) { if (i) c.lineTo(p.x, p.y); else c.moveTo(p.x, p.y); });
    if (L.loop) c.closePath();
    c.stroke();
    // A dashed centre line in the paper colour.
    c.lineCap = 'butt';
    c.setLineDash([6 * L.scale, 8 * L.scale]);
    c.lineWidth = 1.5;
    c.strokeStyle = this.palette.paper;
    c.stroke();
    c.setLineDash([]);
    var t = TEXT[this.lang];
    this.roadLabel(pts[0], L.loop ? null : pts[1], t.inn, this.palette.ink);
    if (!L.loop) this.roadLabel(pts[pts.length - 1], pts[pts.length - 2], t.out, this.palette.accent);
    c.restore();
  };

  // Painted on the road past its end point `p`, clear of the centre line; `q`
  // is the point before it. A loop has no end: a dot marks where cars join.
  View.prototype.roadLabel = function (p, q, text, color) {
    var c = this.ctx, h = this.L.roadHalf, x = p.x, y = p.y + h * 0.72;
    c.fillStyle = color;
    if (q) {
      var d = Math.hypot(p.x - q.x, p.y - q.y) || 1;
      x = p.x + (p.x - q.x) / d * h * 0.45;
      y = p.y + (p.y - q.y) / d * h * 0.45;
    } else {
      c.beginPath();
      c.arc(p.x, p.y, h * 0.3, 0, Math.PI * 2);
      c.fill();
    }
    c.font = font(text, h * 0.85);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, x, y + 1);
  };

  View.prototype.drawSpawners = function () {
    var c = this.ctx, s = this.L.scale;
    c.fillStyle = this.palette.ink2;
    this.L.spawns.forEach(function (sp) {
      var dx = 11 * s * sp.dir;
      c.beginPath();
      c.moveTo(sp.x + dx, sp.y);
      c.lineTo(sp.x - dx, sp.y + 10 * s);
      c.lineTo(sp.x - dx, sp.y - 10 * s);
      c.closePath();
      c.fill();
    });
  };

  // A stone: a pebble of its own (SJ.stoneShape, seeded by the stone's id),
  // or its colour's shape in colour-blind mode. Shapes are worked out once.
  View.prototype.shapeOf = function (color, id) {
    var key = id + (this.cb ? 'c' : 'p'), shape = this.shapes.get(key);
    if (!shape) { shape = SJ.stoneShape(color, id, this.cb); this.shapes.set(key, shape); }
    return shape;
  };

  function trace(c, shape, r) {
    var pts = shape.points, n = pts.length;
    c.beginPath();
    if (shape.smooth) {
      var mid = function (a, b) { return [(a[0] + b[0]) / 2 * r, (a[1] + b[1]) / 2 * r]; };
      var m0 = mid(pts[n - 1], pts[0]);
      c.moveTo(m0[0], m0[1]);
      for (var i = 0; i < n; i++) {
        var m = mid(pts[i], pts[(i + 1) % n]);
        c.quadraticCurveTo(pts[i][0] * r, pts[i][1] * r, m[0], m[1]);
      }
    } else {
      for (var k = 0; k < n; k++) {
        if (k) c.lineTo(pts[k][0] * r, pts[k][1] * r); else c.moveTo(pts[k][0] * r, pts[k][1] * r);
      }
    }
    c.closePath();
  }

  View.prototype.drawStone = function (x, y, r, color, id, alpha) {
    var c = this.ctx;
    c.save();
    c.globalAlpha = alpha;
    c.translate(x, y);
    trace(c, this.shapeOf(color, id), r);
    c.fillStyle = HEX[color];
    c.fill();
    c.restore();
  };

  // Colour-blind mode only: the colour's stone shape on a car, so you can
  // see which stones it collects without telling colours apart. It sits on a
  // disc, so a triangle reads as a stone, not as the car's nose.
  View.prototype.drawBadge = function (x, y, r, color) {
    if (!this.cb) return;
    var c = this.ctx, P = this.palette;
    c.save();
    c.translate(x, y);
    c.beginPath();
    c.arc(0, 0, r * 1.45, 0, Math.PI * 2);
    c.fillStyle = P.paper;
    c.fill();
    trace(c, SJ.stoneShape(color, null, true), r);
    c.fillStyle = P.ink;
    c.fill();
    c.restore();
  };

  View.prototype.label = function (spec) {
    var name = spec.skill || '';
    if (this.lang === 'zh') {
      for (var i = 0; i < SJ.SKILLS.length; i++) if (SJ.SKILLS[i].name === name) return SJ.SKILLS[i].zh;
    }
    return name;
  };

  // Text that fits `maxW`, shrinking the font first and trimming last.
  View.prototype.fitText = function (text, maxW, px) {
    var c = this.ctx, size = px;
    c.font = font(text, size);
    while (c.measureText(text).width > maxW && size > 10) {
      size -= 1;
      c.font = font(text, size);
    }
    var t = text;
    while (t.length > 1 && c.measureText(t).width > maxW) t = t.slice(0, -2) + '…';
    return t;
  };

  // A car seen from above, `len` long, pointing along angle `a`. The paper
  // inset is the room still empty, so the car visibly fills as it collects.
  View.prototype.drawCarAt = function (x, y, a, spec, load, alpha, scale) {
    var c = this.ctx, s = (scale || 1) * this.L.scale;
    var len = [36, 50, 64][spec.size] * s, w = 28 * s;
    c.save();
    c.globalAlpha = alpha;
    c.translate(x, y);
    c.rotate(a);
    c.fillStyle = HEX[spec.color];
    c.fillRect(-len / 2, -w / 2, len, w);
    var empty = 1 - load / spec.capacity;
    if (empty > 0) {
      var ew = (len - 12 * s) * empty;
      c.fillStyle = this.palette.paper;
      c.globalAlpha = alpha * 0.55;
      c.fillRect(-len / 2 + 4 * s, -w / 2 + 4 * s, ew, w - 8 * s);
      c.globalAlpha = alpha;
    }
    this.drawBadge(-2 * s, 0, 6.5 * s, spec.color);
    c.fillStyle = textOn(spec.color);
    c.beginPath();
    c.moveTo(len / 2 - 2 * s, 0);
    c.lineTo(len / 2 - 8 * s, -5 * s);
    c.lineTo(len / 2 - 8 * s, 5 * s);
    c.closePath();
    c.fill();
    c.restore();
  };

  View.prototype.drawRoadCars = function () {
    var self = this, L = this.L;
    this.model.vehicles.forEach(function (v) {
      var p = L.pathPoint(v.pos), a = L.pathAngle(v.pos);
      self.lastPos[v.id] = { x: p.x, y: p.y, a: a };
      if (!self.hidden[v.id]) self.drawCarAt(p.x, p.y, a, v.spec, v.load, 1);
    });
  };

  // ----- The parking lot -----

  View.prototype.lotCarRect = function (car) {
    var cells = SJ.lotCells(car), a = this.L.lotCellRect(cells[0][0], cells[0][1]);
    var b = this.L.lotCellRect(cells[cells.length - 1][0], cells[cells.length - 1][1]);
    var pad = Math.max(4, this.L.lot.cell * 0.07);
    return { x: a.x + pad, y: a.y + pad, w: b.x + b.w - a.x - 2 * pad, h: b.y + b.h - a.y - 2 * pad };
  };

  var STEP = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };

  View.prototype.drawLot = function () {
    var c = this.ctx, L = this.L, lot = L.lot, P = this.palette, self = this;
    var sl = L.serviceLane;
    c.save();
    c.strokeStyle = this.roadColor();
    c.lineWidth = 16;
    c.strokeRect(sl.x, sl.y, sl.w, sl.h);
    c.fillStyle = this.groundColor();
    c.fillRect(lot.x, lot.y, lot.width * lot.cell, lot.height * lot.cell);
    c.strokeStyle = P.rule;
    c.lineWidth = 1;
    for (var x = 0; x <= lot.width; x++) {
      c.beginPath(); c.moveTo(lot.x + x * lot.cell, lot.y); c.lineTo(lot.x + x * lot.cell, lot.y + lot.height * lot.cell); c.stroke();
    }
    for (var y = 0; y <= lot.height; y++) {
      c.beginPath(); c.moveTo(lot.x, lot.y + y * lot.cell); c.lineTo(lot.x + lot.width * lot.cell, lot.y + y * lot.cell); c.stroke();
    }
    c.restore();
    this.source.cars.forEach(function (car) { self.drawLotCar(car, 1); });
  };

  View.prototype.drawLotCar = function (car, alpha, offset) {
    var c = this.ctx, r = this.lotCarRect(car), cell = this.L.lot.cell;
    var dx = 0, dy = 0, an = this.anim[car.id];
    if (an) {
      var k = an.t / an.dur;
      if (an.kind === 'bump') {
        var push = Math.sin(k * Math.PI) * cell * 0.16, d = STEP[car.dir];
        dx = d[0] * push; dy = d[1] * push;
      } else {
        dx = Math.sin(k * Math.PI * 6) * cell * 0.06 * (1 - k);
      }
    }
    if (offset) { dx += offset.x; dy += offset.y; }
    c.save();
    c.globalAlpha = alpha;
    c.translate(r.x + dx, r.y + dy);
    c.fillStyle = HEX[car.color];
    c.fillRect(0, 0, r.w, r.h);
    var vertical = car.dir === 'N' || car.dir === 'S', long = vertical ? r.h : r.w, short = vertical ? r.w : r.h;
    // Nose chevron at the front edge.
    c.fillStyle = textOn(car.color);
    var n = cell * 0.12, cx = r.w / 2, cy = r.h / 2;
    c.beginPath();
    if (car.dir === 'E') { c.moveTo(r.w - n * 0.6, cy); c.lineTo(r.w - n * 1.8, cy - n); c.lineTo(r.w - n * 1.8, cy + n); }
    if (car.dir === 'W') { c.moveTo(n * 0.6, cy); c.lineTo(n * 1.8, cy - n); c.lineTo(n * 1.8, cy + n); }
    if (car.dir === 'S') { c.moveTo(cx, r.h - n * 0.6); c.lineTo(cx - n, r.h - n * 1.8); c.lineTo(cx + n, r.h - n * 1.8); }
    if (car.dir === 'N') { c.moveTo(cx, n * 0.6); c.lineTo(cx - n, n * 1.8); c.lineTo(cx + n, n * 1.8); }
    c.closePath();
    c.fill();
    // The skill's name in the middle, turned for upright cars.
    c.fillStyle = textOn(car.color);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    if (car.size === 0) {
      // A one-cell car: an upright label, shifted away from the nose, and
      // smaller when it shares the cell with a badge.
      var horiz = car.dir === 'E' || car.dir === 'W';
      var label1 = this.fitText(this.label(car), horiz ? r.w - n * 2.6 : r.w - 8, Math.round(Math.min(r.h * (this.cb ? 0.36 : 0.46), 26)));
      c.fillText(label1, cx + (car.dir === 'E' ? -n * 0.9 : car.dir === 'W' ? n * 0.9 : 0),
        cy + 1 + (car.dir === 'S' ? -n * 0.6 : car.dir === 'N' ? n * 0.6 : 0));
      var corner = car.dir === 'N' ? [n * 1.4, r.h - n * 1.4] : car.dir === 'W' ? [r.w - n * 1.4, n * 1.4] : [n * 1.4, n * 1.4];
      this.drawBadge(corner[0], corner[1], cell * 0.08, car.color);
      c.restore();
      return;
    }
    var back = { E: [n * 1.6, cy], W: [r.w - n * 1.6, cy], S: [cx, n * 1.6], N: [cx, r.h - n * 1.6] }[car.dir];
    this.drawBadge(back[0], back[1], cell * 0.12, car.color);
    c.fillStyle = textOn(car.color);
    c.translate(cx, cy);
    if (vertical) c.rotate(-Math.PI / 2);
    // Shifted off the nose; centred between nose and badge in colour-blind mode.
    var label = this.fitText(this.label(car), long - n * (this.cb ? 7 : 4.5), Math.round(Math.min(short * 0.5, 28)));
    c.fillText(label, this.cb ? 0 : car.dir === 'W' || car.dir === 'S' ? n * 0.8 : -n * 0.8, 1);
    c.restore();
  };

  // ----- Queue columns and the button -----

  View.prototype.drawQueue = function () {
    var c = this.ctx, self = this, L = this.L;
    [0, 1, 2].forEach(function (i) {
      var col = L.queueColumn(i), cars = self.source.columns[i];
      c.strokeStyle = self.palette.rule;
      c.lineWidth = 1;
      c.strokeRect(col.x, col.y, col.w, col.h);
      L.queueBoxes(i, sizesOf(cars)).forEach(function (b, k) {
        self.drawSpecBox(cars[k], b.x, b.y, b.w, b.h, k === 0 ? 1 : 0.62);
      });
    });
  };

  // A waiting car: a tab in its colour, its skill's name, and in colour-blind
  // mode its colour's shape at the left.
  View.prototype.drawSpecBox = function (spec, x, y, w, h, alpha) {
    var c = this.ctx, badge = this.cb ? Math.min(h * 0.22, w * 0.22, 9) : 0;
    c.save();
    c.globalAlpha = alpha;
    c.fillStyle = HEX[spec.color];
    c.fillRect(x, y, w, h);
    if (badge) this.drawBadge(x + 6 + badge * 1.45, y + h / 2, badge, spec.color);
    c.fillStyle = textOn(spec.color);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    var room = w - 12 - (badge ? 3 * badge + 6 : 0);
    var t = this.fitText(this.label(spec), room, Math.round(Math.min(h * 0.7, 28)));
    c.fillText(t, x + w / 2 + (badge ? 1.5 * badge + 3 : 0), y + h / 2 + 1);
    c.restore();
  };

  // The row of next cars, each tab as wide as the room its car takes. With a
  // RowSource you tap any of them; on a timer it just shows what comes next.
  View.prototype.drawRow = function () {
    var c = this.ctx, L = this.L, r = L.row, src = this.source, P = this.palette, self = this, t = TEXT[this.lang];
    var specs = src.row;
    if (!specs) {
      specs = [];
      var sup = src.supply, list = sup.script ? sup.script.slice(sup.next) : sup.peek() ? [sup.peek()] : [], room = SJ.ROW_ROOM;
      for (var i = 0; i < list.length && SJ.ROW_WIDTH[list[i].size] <= room; i++) { specs.push(list[i]); room -= SJ.ROW_WIDTH[list[i].size]; }
    }
    c.save();
    c.strokeStyle = P.rule;
    c.lineWidth = 1;
    c.setLineDash([5, 5]);
    c.strokeRect(r.x - 6, r.y - 6, r.w + 12, r.h + 12);
    c.restore();
    L.rowBoxes(sizesOf(specs)).forEach(function (b, k) {
      self.drawSpecBox(specs[k], b.x, b.y, b.w, b.h, src.row || k === 0 ? 1 : 0.55);
    });
    c.fillStyle = P.ink2;
    c.font = font(t.pick, 19);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    if (!specs.length && src.exhausted()) c.fillText(t.done, r.x + r.w / 2, r.y + r.h / 2);
    else if (src.row) c.fillText(t.pick, r.x + r.w / 2, r.y + r.h + 20);
    if (this.cfg.source === 'timed' && src.timer !== undefined && specs.length) {
      c.fillStyle = P.rule;
      c.fillRect(r.x, r.y + r.h + 14, r.w, 3);
      c.fillStyle = P.accent;
      c.fillRect(r.x, r.y + r.h + 14, r.w * clamp01(src.timer / src.interval), 3);
    }
  };

  // ----- Effects and focus -----

  View.prototype.drawFx = function () {
    var self = this, L = this.L;
    this.fx.forEach(function (f) {
      var k = clamp01(f.t / f.dur);
      if (f.type === 'fly') {
        var to = self.lastPos[f.vehicleId] || f;
        self.drawStone(f.x + (to.x - f.x) * ease(k), f.y + (to.y - f.y) * ease(k), f.r * (1 - 0.7 * k), f.color, f.id, 1 - k * 0.5);
      } else if (f.type === 'leave') {
        var d = 50 * L.scale * ease(k);
        self.drawCarAt(f.x + Math.cos(f.a) * d, f.y + Math.sin(f.a) * d, f.a, f.spec, f.load, 1 - k, 1 - 0.4 * k);
      } else if (f.type === 'lotExit') {
        self.drawLotExit(f, k);
      }
    });
  };

  // Out along the nose to just past the lot's edge, then along the service
  // lane to the road's entry.
  View.prototype.drawLotExit = function (f, k) {
    var L = this.L, r = this.lotCarRect(f.car), d = STEP[f.car.dir];
    var start = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    var lotR = { x: L.lot.x, y: L.lot.y, w: L.lot.width * L.lot.cell, h: L.lot.height * L.lot.cell };
    var edge = {
      x: d[0] > 0 ? lotR.x + lotR.w + 14 : d[0] < 0 ? lotR.x - 14 : start.x,
      y: d[1] > 0 ? lotR.y + lotR.h + 14 : d[1] < 0 ? lotR.y - 14 : start.y
    };
    var end = L.lotEntry, p, a;
    if (k < 0.5) {
      var k1 = ease(k / 0.5);
      p = { x: start.x + (edge.x - start.x) * k1, y: start.y + (edge.y - start.y) * k1 };
      a = Math.atan2(d[1], d[0]);
    } else {
      var k2 = ease((k - 0.5) / 0.5);
      p = { x: edge.x + (end.x - edge.x) * k2, y: edge.y + (end.y - edge.y) * k2 };
      a = Math.atan2(end.y - edge.y, end.x - edge.x);
    }
    this.drawCarAt(p.x, p.y, a, f.spec, 0, 1, 1.15);
  };

  View.prototype.drawFocus = function () {
    var t = this.focus, c = this.ctx, L = this.L, r = null;
    if (!t) return;
    if (t.kind === 'car' && L.lot) {
      var car = this.carAt.apply(this, (function (src) {
        for (var i = 0; i < src.cars.length; i++) if (src.cars[i].id === t.id) return [src.cars[i].x, src.cars[i].y];
        return [-1, -1];
      })(this.source));
      if (car) r = this.lotCarRect(car);
    } else if (t.kind === 'column' && L.queueColumn) {
      r = L.queueColumn(t.index);
    } else if (t.kind === 'pick' && L.row && this.source.row) {
      r = L.rowBoxes(sizesOf(this.source.row))[t.index] || null;
    }
    if (!r) return;
    c.save();
    c.strokeStyle = this.palette.accent;
    c.lineWidth = 3;
    c.strokeRect(r.x - 5, r.y - 5, r.w + 10, r.h + 10);
    c.restore();
  };

  View.HEX = HEX;
  View.textOn = textOn;
  SJ.View = View;
})(globalThis.SkillJam = globalThis.SkillJam || {});
