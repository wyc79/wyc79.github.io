// Skill Jam rules, part 2: where cars come from.
//
// A supply says WHICH car comes next (a fixed list, or an endless one picked
// from the board). A source says WHEN it comes: on a button press, on a
// timer, when the player picks a queue column, or when a parked car drives
// out of the lot. Any source works with any supply, and the game model treats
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
      var n = weights.by[color];
      this.cached = SJ.makeVehicle(color, n >= 7 ? 2 : n >= 4 ? 1 : 0);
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

  // A car per button press. A press the road can't take is dropped, never
  // queued, so cars don't appear later on their own.
  class TapSource extends SupplySource {
    constructor(supply) { super(supply); this.pending = false; }
    request() { this.pending = true; }
    tick(dt, sink) {
      if (this.pending) this.sendNext(sink);
      this.pending = false;
      this.reportExhausted(sink);
    }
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

  SJ.TimedSource = TimedSource;
  SJ.TapSource = TapSource;
  SJ.QueueSource = QueueSource;

  SJ.createSource = function (cfg, model) {
    if (cfg.source === 'parking') return new SJ.ParkingSource(cfg.lot);
    var supply = SJ.makeSupply(cfg, model);
    if (cfg.source === 'timed') return new TimedSource(supply, cfg.sourceInterval);
    if (cfg.source === 'queue') return new QueueSource(supply, 3);
    return new TapSource(supply);
  };
})(globalThis.SkillJam = globalThis.SkillJam || {});
