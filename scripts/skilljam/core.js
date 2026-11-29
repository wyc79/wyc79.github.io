// Skill Jam rules, part 1: random numbers, the board, and the game model.
//
// Every rule file attaches to one namespace, globalThis.SkillJam, so the same
// code runs in the page, in the checker's Web Worker and in node tests. The
// rules never draw anything: time only enters through tick(dt), and views
// learn what happened through observer events.
(function (SJ) {
  'use strict';

  SJ.COLORS = 'GYORBP';          // colour letters; a colour is its index here
  SJ.SIZES = 'SML';
  SJ.CAPACITY = [3, 6, 9];        // small / medium / large
  SJ.NO_COLOR = -1;

  // Time, timers and positions are 32-bit floats, so levels clear in exactly
  // the same frame everywhere (a 1.2 s timer in float math fires a frame later
  // than in doubles, which adds up over a whole level).
  var f32 = Math.fround;
  SJ.f32 = f32;

  // Calls obj[name](...args) when the observer implements it.
  function emit(obj, name, a, b, c, d) {
    if (obj && typeof obj[name] === 'function') obj[name](a, b, c, d);
  }
  SJ.emit = emit;

  // ---------- Random numbers ----------
  // A standard 32-bit Mersenne Twister, so seeded levels replay exactly.
  function MT19937(seed) {
    var mt = this.mt = new Uint32Array(624);
    this.i = 624;
    mt[0] = seed >>> 0;
    for (var i = 1; i < 624; i++) {
      var prev = mt[i - 1] ^ (mt[i - 1] >>> 30);
      mt[i] = (Math.imul(1812433253, prev) + i) >>> 0;
    }
  }
  MT19937.prototype.next = function () {
    var mt = this.mt;
    if (this.i >= 624) {
      for (var k = 0; k < 624; k++) {
        var y = (mt[k] & 0x80000000) | (mt[(k + 1) % 624] & 0x7fffffff);
        mt[k] = mt[(k + 397) % 624] ^ (y >>> 1) ^ ((y & 1) ? 0x9908b0df : 0);
      }
      this.i = 0;
    }
    var v = mt[this.i++];
    v ^= v >>> 11;
    v ^= (v << 7) & 0x9d2c5680;
    v ^= (v << 15) & 0xefc60000;
    v ^= v >>> 18;
    return v >>> 0;
  };
  SJ.MT19937 = MT19937;

  // An integer in [a, b] by Lemire's nearly divisionless method: scale a
  // 32-bit draw by the range and keep the high word, rejecting the few draws
  // that would bias it. The product stays exact in a double for the small
  // ranges the game uses.
  var TWO32 = 4294967296;
  SJ.uniformInt = function (rng, a, b) {
    var range = b - a + 1;
    var product = rng.next() * range;
    var low = product % TWO32;
    if (low < range) {
      var threshold = (TWO32 - range) % range;
      while (low < threshold) {
        product = rng.next() * range;
        low = product % TWO32;
      }
    }
    return a + Math.floor(product / TWO32);
  };

  // ---------- Board ----------
  // Cells are {lane, depth}. Ring: lane = position round the ring, depth = ring
  // (0 is the innermost, beside the road). Lane layout: lane = row of stones,
  // depth = place in the row (0 touches the road).

  function Grid(lanes, depth) {
    this.lanes = lanes;
    this.depth = depth;
    this.cells = new Array(lanes * depth).fill(null);
  }
  Grid.prototype.valid = function (c) {
    return c.lane >= 0 && c.lane < this.lanes && c.depth >= 0 && c.depth < this.depth;
  };
  Grid.prototype.at = function (c) { return this.cells[c.lane * this.depth + c.depth]; };
  Grid.prototype.set = function (c, fruit) { this.cells[c.lane * this.depth + c.depth] = fruit; };
  SJ.Grid = Grid;

  function cell(lane, depth) { return { lane: lane, depth: depth }; }

  // Packs every listed lane towards depth 0. Moves come out in depth order,
  // so applying them in turn never overwrites a stone.
  function planCompaction(grid, lanes) {
    var plan = [];
    lanes.forEach(function (lane) {
      var next = 0;
      for (var d = 0; d < grid.depth; d++) {
        if (!grid.at(cell(lane, d))) continue;
        if (d !== next) plan.push([cell(lane, d), cell(lane, next)]);
        next++;
      }
    });
    return plan;
  }
  SJ.planCompaction = planCompaction;

  // Ring refill: every position moves its whole column in by one ring.
  SJ.refillShiftAll = function (grid) {
    var all = [];
    for (var i = 0; i < grid.lanes; i++) all.push(i);
    return planCompaction(grid, all);
  };

  // Ring refill: only gaps in the inner ring are filled, each from the nearest
  // stone of the next ring out, moving further out when that ring is empty.
  SJ.refillInnerOnly = function (grid) {
    var plan = [];
    var occ = [];
    for (var r = 0; r < grid.depth; r++) {
      occ.push([]);
      for (var i = 0; i < grid.lanes; i++) occ[r].push(!!grid.at(cell(i, r)));
    }
    for (var gap = 0; gap < grid.lanes; gap++) {
      if (occ[0][gap]) continue;
      for (var ring = 1; ring < grid.depth; ring++) {
        var best = -1;
        for (var j = 0; j < grid.lanes; j++) {
          if (occ[ring][j] && (best < 0 || Math.abs(j - gap) < Math.abs(best - gap))) best = j;
        }
        if (best < 0) continue;
        plan.push([cell(best, ring), cell(gap, 0)]);
        occ[ring][best] = false;
        occ[0][gap] = true;
        break;
      }
    }
    return plan;
  };

  function makeSpawner(spec, seed) {
    if (!spec) return null;
    if (spec.mode === 'random') {
      var rng = new MT19937(seed), left = spec.limit | 0, pool = spec.pool;
      return function () {
        if (left <= 0 || !pool.length) return null;
        left--;
        return pool[SJ.uniformInt(rng, 0, pool.length - 1)];
      };
    }
    var i = 0, seq = spec.pool;
    return function () { return i < seq.length ? seq[i++] : null; };
  }

  // Stores the stones, answers what a car can collect, runs the lock timers
  // (a stone that is still moving can't be collected) and refills gaps the
  // way the layout says.
  function Board(cfg) {
    var self = this;
    this.grid = new Grid(cfg.lanes, cfg.depth);
    this.timing = cfg.timing;
    this.adjacency = cfg.adjacency;
    this.nextId = 1;
    this.count = 0;
    this.dirty = false;
    cfg.laneConfigs.forEach(function (lc, l) {
      for (var d = 0; d < cfg.depth && d < lc.colors.length; d++) {
        if (lc.colors[d] === SJ.NO_COLOR) continue;
        self.grid.set(cell(l, d), { id: self.nextId++, color: lc.colors[d], moving: false, lockTimer: 0 });
        self.count++;
      }
    });
    if (cfg.layout === 'ring') {
      this.refill = cfg.refill === 'innerOnly' ? SJ.refillInnerOnly : SJ.refillShiftAll;
    } else {
      this.pushable = [];
      this.spawners = cfg.laneConfigs.map(function (lc, l) {
        if (lc.pushable !== false) self.pushable.push(l);
        return makeSpawner(lc.spawner, (cfg.seed + l) >>> 0);
      });
    }
  }

  Board.prototype.forEachFruit = function (fn) {
    for (var l = 0; l < this.grid.lanes; l++) {
      for (var d = 0; d < this.grid.depth; d++) {
        var f = this.grid.at(cell(l, d));
        if (f) fn(cell(l, d), f);
      }
    }
  };

  Board.prototype.collectableAt = function (node, color) {
    var out = [];
    var near = this.adjacency[node];
    if (!near) return out;
    for (var i = 0; i < near.length; i++) {
      var f = this.grid.at(near[i]);
      if (f && f.color === color && !f.moving) out.push(near[i]);
    }
    return out;
  };

  Board.prototype.remove = function (c, vehicleId, events) {
    var f = this.grid.at(c);
    if (!f) return;
    this.grid.set(c, null);
    this.count--;
    this.dirty = true;          // refill once, in this frame's tick
    emit(events, 'onFruitRemoved', f.id, c, vehicleId);
  };

  Board.prototype.tick = function (dt, events) {
    dt = f32(dt);
    var cells = this.grid.cells;
    for (var i = 0; i < cells.length; i++) {
      var f = cells[i];
      if (f && f.moving && (f.lockTimer = f32(f.lockTimer - dt)) <= 0) {
        f.lockTimer = 0;
        f.moving = false;
      }
    }
    if (this.dirty) {
      this.dirty = false;
      this.settle(events);
    }
  };

  Board.prototype.settle = function (events) {
    if (this.refill) { this.applyMoves(this.refill(this.grid), events); return; }
    this.applyMoves(planCompaction(this.grid, this.pushable), events);
    for (var l = 0; l < this.grid.lanes; l++) {
      var next = this.spawners[l];
      if (!next) continue;
      for (var d = 0; d < this.grid.depth; d++) {
        if (this.grid.at(cell(l, d))) continue;
        var color = next();
        if (color === null) break;
        this.spawnAt(cell(l, d), color, events);
      }
    }
  };

  Board.prototype.applyMoves = function (plan, events) {
    var t = f32(this.timing.moveTime);
    for (var i = 0; i < plan.length; i++) {
      var from = plan[i][0], to = plan[i][1];
      var f = this.grid.at(from);
      this.grid.set(from, null);
      f.moving = true;
      f.lockTimer = t;
      this.grid.set(to, f);
      emit(events, 'onFruitMoved', f.id, from, to, t);
    }
  };

  Board.prototype.spawnAt = function (c, color, events) {
    var t = f32(this.timing.spawnTime);
    var f = { id: this.nextId++, color: color, moving: true, lockTimer: t };
    this.grid.set(c, f);
    this.count++;
    emit(events, 'onFruitSpawned', f, c, t);
  };

  Board.prototype.empty = function () { return this.count === 0 && !this.dirty; };

  Board.prototype.busy = function () {
    if (this.dirty) return true;
    var cells = this.grid.cells;
    for (var i = 0; i < cells.length; i++) if (cells[i] && cells[i].moving) return true;
    return false;
  };

  SJ.Board = Board;
  SJ.createBoard = function (cfg) { return new Board(cfg); };

  // ---------- Game model ----------

  SJ.makeVehicle = function (color, size) {
    return { color: color, size: size, capacity: SJ.CAPACITY[size] };
  };

  var ENTRY_GAP = f32(1.2);   // no new car while another is this close to the entry (road nodes)

  var EVENTS = ['onFruitRemoved', 'onFruitMoved', 'onFruitSpawned', 'onVehicleEntered',
    'onVehicleLoaded', 'onVehicleLeft', 'onSlotsChanged', 'onGameOver'];

  // The rules' single entry point. A car source hands it cars (canAccept /
  // accept) and says when no more will come (setSourceExhausted); tick(dt)
  // does the rest: cars drive, collect matching stones beside them, the
  // board refills, finished cars leave, and the result is decided.
  function GameModel(cfg) {
    var self = this;
    this.board = SJ.createBoard(cfg);
    this.timing = cfg.timing;
    this.pathMode = cfg.pathMode;
    this.pathLength = cfg.pathLength;
    this.slots = cfg.slots;
    this.vehicles = [];            // in entry order, which is also collection order
    this.nextVehicleId = 1;
    this.sourceExhausted = false;
    this.exhaustReason = 'outOfCars';
    this.result = 'playing';
    this.loseReason = null;
    this.observers = [];
    this.events = {};
    EVENTS.forEach(function (name) {
      self.events[name] = function (a, b, c, d) {
        for (var i = 0; i < self.observers.length; i++) emit(self.observers[i], name, a, b, c, d);
      };
    });
  }

  GameModel.prototype.addObserver = function (o) {
    if (o && this.observers.indexOf(o) < 0) this.observers.push(o);
  };
  GameModel.prototype.removeObserver = function (o) {
    var i = this.observers.indexOf(o);
    if (i >= 0) this.observers.splice(i, 1);
  };
  GameModel.prototype.usedSlots = function () { return this.vehicles.length; };
  GameModel.prototype.totalSlots = function () { return this.slots; };
  GameModel.prototype.exitPos = function () { return this.pathLength - 1; };

  GameModel.prototype.tick = function (dt) {
    if (this.result !== 'playing') return;
    this.moveVehicles(dt);
    this.collect();
    this.board.tick(dt, this.events);
    this.releaseDeparting();
    this.checkResult();
  };

  GameModel.prototype.canAccept = function () {
    if (this.result !== 'playing' || this.vehicles.length >= this.slots) return false;
    for (var i = 0; i < this.vehicles.length; i++) {
      var p = this.vehicles[i].pos;
      if (p < ENTRY_GAP) return false;
      if (this.pathMode === 'loop' && p > f32(this.pathLength - ENTRY_GAP)) return false;   // coming round to the entry
    }
    return true;
  };

  GameModel.prototype.accept = function (spec) {
    if (!this.canAccept()) return false;
    var v = { id: this.nextVehicleId++, spec: spec, load: 0, pos: 0, idle: 0 };
    this.vehicles.push(v);
    this.events.onVehicleEntered(v.id, spec);
    this.events.onSlotsChanged(this.vehicles.length, this.slots);
    return true;
  };

  GameModel.prototype.setSourceExhausted = function (reason) {
    this.sourceExhausted = true;
    this.exhaustReason = reason || 'outOfCars';
  };

  function full(v) { return v.load >= v.spec.capacity; }

  GameModel.prototype.moveVehicles = function (dt) {
    var dist = f32(f32(this.timing.vehicleSpeed) * f32(dt));
    var loop = this.pathMode === 'loop';
    for (var i = 0; i < this.vehicles.length; i++) {
      var v = this.vehicles[i];
      v.pos = f32(v.pos + dist);
      if (loop) v.pos = v.pos % this.pathLength;   // exact for floats
      v.idle = f32(v.idle + dist);
    }
  };

  GameModel.prototype.collect = function () {
    for (var i = 0; i < this.vehicles.length; i++) {
      var v = this.vehicles[i];
      if (full(v)) continue;
      var node = Math.floor(f32(v.pos + 0.5));
      node = this.pathMode === 'loop' ? node % this.pathLength : Math.min(node, this.pathLength - 1);
      var cells = this.board.collectableAt(node, v.spec.color);
      for (var k = 0; k < cells.length; k++) {
        if (full(v)) break;
        this.board.remove(cells[k], v.id, this.events);
        v.load++;
        v.idle = 0;
        this.events.onVehicleLoaded(v.id, v.load);
      }
    }
  };

  // Loop: a car leaves once full. One-way: every car drives to the exit and
  // leaves there, full or not.
  GameModel.prototype.departs = function (v) {
    return this.pathMode === 'loop' ? full(v) : v.pos >= this.pathLength - 1;
  };

  GameModel.prototype.releaseDeparting = function () {
    var departed = [], keep = [];
    for (var i = 0; i < this.vehicles.length; i++) {
      var v = this.vehicles[i];
      if (this.departs(v)) departed.push({ id: v.id, spec: v.spec, load: v.load });
      else keep.push(v);
    }
    if (!departed.length) return;
    this.vehicles = keep;
    this.events.onSlotsChanged(this.vehicles.length, this.slots);
    for (var j = 0; j < departed.length; j++) this.events.onVehicleLeft(departed[j]);
  };

  // Only a looping road can jam: no more cars can come (slots full or the
  // source is done), the board is still, and every car has driven a whole
  // lap without collecting anything.
  GameModel.prototype.deadlocked = function () {
    if (this.pathMode !== 'loop' || !this.vehicles.length || this.board.busy()) return false;
    if (this.vehicles.length < this.slots && !this.sourceExhausted) return false;
    for (var i = 0; i < this.vehicles.length; i++) {
      if (this.vehicles[i].idle < this.pathLength) return false;
    }
    return true;
  };

  GameModel.prototype.checkResult = function () {
    // A lap only counts as idle once the board has stopped moving.
    if (this.board.busy()) for (var i = 0; i < this.vehicles.length; i++) this.vehicles[i].idle = 0;

    if (this.board.empty()) {
      this.result = 'win';
    } else if (this.sourceExhausted && !this.vehicles.length) {
      this.result = 'lose';
      this.loseReason = this.exhaustReason;
    } else if (this.deadlocked()) {
      this.result = 'lose';
      this.loseReason = 'deadlock';
    }
    if (this.result !== 'playing') this.events.onGameOver(this.result);
  };

  SJ.GameModel = GameModel;
})(globalThis.SkillJam = globalThis.SkillJam || {});
