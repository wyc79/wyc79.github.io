// Skill Jam rules, part 2: where cars come from.
//
// A supply says WHICH car comes next (a fixed list, or an endless one picked
// from the board). A source says WHEN it comes: when the player picks one from
// a row of the next cars, on a timer, when the player picks a queue column, or
// when a parked car drives out of the lot. Any source works with any supply, and the game model treats
// them all the same: canAccept() / accept(spec) / setSourceExhausted().
(function (SJ) {
  'use strict';

  // ---------- Supplies ----------

  class ScriptedSupply {
    constructor(script) { this.script = script.slice(); this.next = 0; }
    peek() { return this.next < this.script.length ? this.script[this.next] : null; }
    pop() { if (this.next < this.script.length) this.next++; }
    exhausted() { return this.next >= this.script.length; }
    remaining() { return this.script.length - this.next; }
  }

  // Never runs out. Each car's colour is weighted by "stones of that colour in
  // the front row minus room already on the road for it", so it doesn't send
  // cars that can't collect anything; its size follows that number.
  class EndlessSupply {
    constructor(model, seed) {
      this.model = model;
      this.rng = new SJ.MT19937(seed >>> 0);
      this.cached = null;
      this.made = [0, 0, 0];       // cars made per size, to name them
    }
    peek() {
      if (this.cached) return this.cached;
      var exposed = [0, 0, 0, 0, 0, 0], total = [0, 0, 0, 0, 0, 0], pending = [0, 0, 0, 0, 0, 0];
      var any = false;
      this.model.board.forEachFruit(function (cell, f) {
        any = true;
        total[f.color]++;
        if (cell.depth === 0) exposed[f.color]++;
      });
      if (!any) return null;
      this.model.vehicles.forEach(function (v) { pending[v.spec.color] += v.spec.capacity - v.load; });
      var weights = weigh(exposed, pending);
      if (!weights.sum) weights = weigh(total, pending);
      if (!weights.sum) return null;   // everything left is already claimed by cars on the road
      var pick = SJ.uniformInt(this.rng, 0, weights.sum - 1), color = weights.list[0][0];
      for (var i = 0; i < weights.list.length; i++) {
        if (pick < weights.list[i][1]) { color = weights.list[i][0]; break; }
        pick -= weights.list[i][1];
      }
      var n = weights.by[color], size = n >= 7 ? 2 : n >= 4 ? 1 : 0;
      this.cached = SJ.makeVehicle(color, size);
      if (SJ.skillLabel) this.cached.skill = SJ.skillLabel(size, this.made[size]++);
      return this.cached;
    }
    pop() { this.cached = null; }
    exhausted() { return false; }
    remaining() { return -1; }
  }

  function weigh(counts, pending) {
    var list = [], by = {}, sum = 0;
    for (var c = 0; c < counts.length; c++) {
      var w = counts[c] - pending[c];
      if (counts[c] > 0 && w > 0) { list.push([c, w]); by[c] = w; sum += w; }
    }
    return { list: list, by: by, sum: sum };
  }

  SJ.ScriptedSupply = ScriptedSupply;
  SJ.EndlessSupply = EndlessSupply;
  SJ.makeSupply = function (cfg, model) {
    return cfg.supply === 'endless' ? new EndlessSupply(model, cfg.seed) : new ScriptedSupply(cfg.vehicles);
  };

  // ---------- Sources ----------

  class SupplySource {
    constructor(supply) { this.supply = supply; }
    exhausted() { return this.supply.exhausted(); }
    sendNext(sink) {
      if (!sink.canAccept()) return false;
      var spec = this.supply.peek();
      if (!spec || !sink.accept(spec)) return false;
      this.supply.pop();
      return true;
    }
    reportExhausted(sink) { if (this.exhausted()) sink.setSourceExhausted(); }
  }

  // A car every `interval` seconds; a full road simply delays the next one.
  class TimedSource extends SupplySource {
    constructor(supply, interval) { super(supply); this.interval = SJ.f32(interval); this.timer = this.interval; }
    tick(dt, sink) {
      this.timer = SJ.f32(this.timer + SJ.f32(dt));
      if (this.timer >= this.interval && this.sendNext(sink)) this.timer = 0;
      this.reportExhausted(sink);
    }
  }

  // A row of the next cars from the supply, as many as fit in ROW_ROOM (a
  // short car takes 2, a medium 3, a long 5: five short cars, or two long
  // ones). The player sends any car in the row; it refills from the supply in
  // order, stopping at the first car that doesn't fit. A pick the road can't
  // take is dropped, never queued, so cars don't leave later on their own.
  var ROW_ROOM = 10, ROW_WIDTH = [2, 3, 5];
  class RowSource {
    constructor(supply) {
      this.supply = supply;
      this.row = [];
      this.pending = -1;
      this.version = 0;            // bumps whenever the row changes
      this.fill();
    }
    room() {
      return ROW_ROOM - this.row.reduce(function (n, spec) { return n + ROW_WIDTH[spec.size]; }, 0);
    }
    fill() {
      var spec;
      while ((spec = this.supply.peek()) && ROW_WIDTH[spec.size] <= this.room()) {
        this.row.push(spec);
        this.supply.pop();
      }
    }
    request(index) { this.pending = index; }
    tick(dt, sink) {
      var spec = this.row[this.pending], sent = false, before = this.row.length;
      if (spec && sink.canAccept() && sink.accept(spec)) {
        this.row.splice(this.pending, 1);
        sent = true;
      }
      this.pending = -1;
      this.fill();                 // refills after a pick; an endless supply may also catch up later
      if (sent || this.row.length !== before) this.version++;
      if (this.exhausted()) sink.setSourceExhausted();
    }
    exhausted() { return !this.row.length && this.supply.exhausted(); }
  }

  // Several columns of waiting cars; the player sends the front car of a
  // column. Columns are dealt round-robin from the supply and each refills
  // from it when its front car leaves.
  class QueueSource {
    constructor(supply, columns, depth) {
      this.supply = supply;
      this.depth = depth || 4;
      this.columns = [];
      for (var c = 0; c < (columns || 3); c++) this.columns.push([]);
      for (var row = 0; row < this.depth; row++) this.columns.forEach(this.refill, this);
      this.pending = -1;
      this.version = 0;            // bumps whenever a column changes
    }
    request(column) { this.pending = column; }
    tick(dt, sink) {
      var col = this.columns[this.pending];
      if (col && col.length && sink.canAccept() && sink.accept(col[0])) {
        col.shift();
        this.refill(col);
        this.version++;
      }
      this.pending = -1;
      if (this.exhausted()) sink.setSourceExhausted();
    }
    exhausted() {
      if (!this.supply.exhausted()) return false;
      return this.columns.every(function (c) { return !c.length; });
    }
    refill(col) {
      if (col.length >= this.depth) return;
      var spec = this.supply.peek();
      if (spec) { col.push(spec); this.supply.pop(); }
    }
  }

  // ---------- The parking lot ----------
  // Cars parked across and along a grid. Tapping a car sends it straight
  // ahead (the way it faces); it gets out only if every cell to the edge is
  // empty and the road can take a car. The lot is its own supply: the parked
  // cars are all the cars this level has.

  var STEP = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };

  // The cells between a car's nose and the edge of the lot, nearest first.
  SJ.carPath = function (lot, car) {
    var cells = SJ.lotCells(car), d = STEP[car.dir], nose = cells[0];
    if (car.dir === 'E' || car.dir === 'S') nose = cells[cells.length - 1];
    var out = [];
    for (var x = nose[0] + d[0], y = nose[1] + d[1]; x >= 0 && y >= 0 && x < lot.width && y < lot.height;
      x += d[0], y += d[1]) out.push([x, y]);
    return out;
  };

  // The nearest car in the way, or null when the way out is clear.
  SJ.carBlocker = function (lot, cars, car) {
    var owner = {};
    cars.forEach(function (c) {
      if (c === car) return;
      SJ.lotCells(c).forEach(function (p) { owner[p[0] + ',' + p[1]] = c.id; });
    });
    var path = SJ.carPath(lot, car);
    for (var i = 0; i < path.length; i++) {
      var hit = owner[path[i][0] + ',' + path[i][1]];
      if (hit !== undefined) return hit;
    }
    return null;
  };

  class ParkingSource {
    constructor(lot) {
      this.width = lot.width;
      this.height = lot.height;
      this.cars = lot.cars.map(function (c) { return Object.assign({}, c); });
      this.pending = null;
      this.version = 0;            // bumps whenever a car leaves
      this.freeAt = -1;            // the version `free` was worked out for
      this.free = [];
    }
    car(id) {
      for (var i = 0; i < this.cars.length; i++) if (this.cars[i].id === id) return this.cars[i];
      return null;
    }
    blocker(id) {
      var c = this.car(id);
      return c ? SJ.carBlocker(this, this.cars, c) : null;
    }
    // 'free' | 'blocked' | 'full' (the road can't take a car now) | 'gone'
    check(id, sink) {
      var c = this.car(id);
      if (!c) return 'gone';
      if (SJ.carBlocker(this, this.cars, c) !== null) return 'blocked';
      return sink.canAccept() ? 'free' : 'full';
    }
    freeCars() {
      if (this.freeAt !== this.version) {
        var self = this;
        this.free = this.cars.filter(function (c) { return SJ.carBlocker(self, self.cars, c) === null; })
          .map(function (c) { return c.id; });
        this.freeAt = this.version;
      }
      return this.free.slice();
    }
    gridlocked() { return this.cars.length > 0 && this.freeCars().length === 0; }
    request(id) { this.pending = id; }
    tick(dt, sink) {
      if (this.pending !== null && this.check(this.pending, sink) === 'free') {
        var c = this.car(this.pending);
        var spec = SJ.makeVehicle(c.color, c.size);
        spec.skill = c.skill;
        spec.lotCar = c.id;          // lets a view animate this car out of the lot
        if (sink.accept(spec)) {
          this.cars.splice(this.cars.indexOf(c), 1);
          this.version++;
        }
      }
      this.pending = null;
      if (this.exhausted()) sink.setSourceExhausted(this.cars.length ? 'gridlock' : 'outOfCars');
    }
    // No car will ever come again: the lot is empty, or every car left is boxed in.
    exhausted() { return !this.cars.length || this.gridlocked(); }
  }

  SJ.ROW_ROOM = ROW_ROOM;
  SJ.ROW_WIDTH = ROW_WIDTH;
  SJ.TimedSource = TimedSource;
  SJ.RowSource = RowSource;
  SJ.QueueSource = QueueSource;
  SJ.ParkingSource = ParkingSource;

  SJ.createSource = function (cfg, model) {
    if (cfg.source === 'parking') return new SJ.ParkingSource(cfg.lot);
    var supply = SJ.makeSupply(cfg, model);
    if (cfg.source === 'timed') return new TimedSource(supply, cfg.sourceInterval);
    if (cfg.source === 'queue') return new QueueSource(supply, 3);
    return new RowSource(supply);     // 'button': pick any car from the row
  };
})(globalThis.SkillJam = globalThis.SkillJam || {});
