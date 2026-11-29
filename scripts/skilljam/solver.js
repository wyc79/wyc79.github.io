// Skill Jam's level checker. It plays levels with the real rules, headless:
//   simulateTimed  - does this car list clear the level, sent on a timer?
//   generateScript - a car list that clears it (always send the colour most
//                    exposed and least claimed by cars already on the road)
//   checkRow       - is there an order of picks from the row of next cars that clears it?
//   checkQueue     - is there an order of queue picks that clears it?
//   checkParking   - is there an order of parked cars that clears it?
// The searches go depth first over the moments a player must choose,
// replaying the level from the start for each branch; they prune branches
// that can't have enough car capacity left, skip positions already proven
// dead, and give up as "unknown" after a node budget.
(function (SJ) {
  'use strict';

  var f32 = SJ.f32;
  var DT = f32(1 / 60);
  var MAX_TIME = 600;
  var BUDGET = 2000;

  function run(model, tickSource) {
    var t = 0;
    while (model.result === 'playing' && t < MAX_TIME) {
      tickSource();
      model.tick(DT);
      t = f32(t + DT);
    }
    return t;
  }

  SJ.simulateTimed = function (cfg) {
    var model = new SJ.GameModel(cfg);
    var source = new SJ.TimedSource(SJ.makeSupply(cfg, model), cfg.sourceInterval);
    var t = run(model, function () { source.tick(DT, model); });
    return { win: model.result === 'win', time: t };
  };

  // Counts per colour of the stones left, the ones in the front row, and the
  // room cars already on the road still have.
  function tally(model) {
    var onBoard = [0, 0, 0, 0, 0, 0], exposed = [0, 0, 0, 0, 0, 0], pending = [0, 0, 0, 0, 0, 0];
    model.board.forEachFruit(function (c, f) {
      onBoard[f.color]++;
      if (c.depth === 0) exposed[f.color]++;
    });
    model.vehicles.forEach(function (v) { pending[v.spec.color] += v.spec.capacity - v.load; });
    return { onBoard: onBoard, exposed: exposed, pending: pending };
  }

  SJ.generateScript = function (cfg) {
    var model = new SJ.GameModel(cfg);
    var interval = f32(cfg.sourceInterval), timer = interval, chosen = [];
    var t = run(model, function () {
      timer = f32(timer + DT);
      if (timer < interval || !model.canAccept()) return;
      var n = tally(model), best = -1, bestScore = -1000, bestNeed = 0;
      for (var c = 0; c < 6; c++) {
        if (!n.onBoard[c]) continue;
        var need = n.onBoard[c] - n.pending[c];
        if (need <= 0) continue;
        var score = n.exposed[c] - n.pending[c];
        if (score > bestScore || (score === bestScore && need > bestNeed)) { best = c; bestScore = score; bestNeed = need; }
      }
      if (best < 0) return;
      var e = Math.max(bestScore, 1);
      var spec = SJ.makeVehicle(best, e >= 7 ? 2 : e >= 4 ? 1 : 0);
      model.accept(spec);
      chosen.push(spec);
      timer = 0;
    });
    return model.result === 'win' ? { script: chosen, time: t } : null;
  };

  // The position at a decision point: what the player has taken so far,
  // every stone (and whether it is still moving), every car on the road.
  function boardKey(model) {
    var k = '';
    model.board.forEachFruit(function (c, f) {
      k += c.lane + ',' + c.depth + ':' + f.color + (f.moving ? 'm' : '') + ';';
    });
    k += '|';
    model.vehicles.forEach(function (v) {
      k += v.spec.color + '/' + v.spec.capacity + '/' + v.load + '@' + Math.trunc(f32(v.pos * 100)) + ';';
    });
    return k;
  }

  function enteredCounter() {
    var cap = [0, 0, 0, 0, 0, 0];
    return { cap: cap, onVehicleEntered: function (id, spec) { cap[spec.color] += spec.capacity; } };
  }

  // Generic depth-first search over decision points. `simulate(prefix)` replays
  // the choices in `prefix` and returns {result: 'win'|'lose'} or a decision
  // point {key, hopeless, order}.
  function search(simulate, budget) {
    var nodes = 0, outOfBudget = false, dead = {}, solution = null, time = null;
    function dfs(prefix) {
      if (nodes >= budget) { outOfBudget = true; return false; }
      nodes++;
      var n = simulate(prefix);
      if (n.result === 'win') { solution = prefix.slice(); time = n.time; return true; }
      if (n.result === 'lose' || n.hopeless) return false;
      if (dead[n.key]) return false;
      for (var i = 0; i < n.order.length; i++) {
        prefix.push(n.order[i]);
        if (dfs(prefix)) return true;
        prefix.pop();
        if (outOfBudget) return false;   // not fully searched: can't call it dead
      }
      dead[n.key] = true;
      return false;
    }
    var found = dfs([]);
    return {
      verdict: found ? 'solvable' : outOfBudget ? 'unknown' : 'unsolvable',
      nodes: nodes,
      solution: solution || [],
      time: time                   // how long the winning line takes, when there is one
    };
  }

  // Replays choices with the player's timing rule: choose as soon as the road
  // takes a car and the level's interval has passed since the last one.
  function replay(cfg, source, model, prefix, take, atDecision) {
    var interval = f32(cfg.sourceInterval), sinceLast = interval, next = 0, t = 0;
    while (model.result === 'playing' && t < MAX_TIME) {
      if (!source.exhausted() && model.canAccept() && sinceLast >= interval) {
        if (next === prefix.length) return atDecision();
        take(prefix[next++]);
        sinceLast = 0;
      }
      source.tick(DT, model);
      model.tick(DT);
      sinceLast = f32(sinceLast + DT);
      t = f32(t + DT);
    }
    return { result: model.result === 'win' ? 'win' : 'lose', time: t };
  }

  function sameColumn(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i].color !== b[i].color || a[i].size !== b[i].size || a[i].capacity !== b[i].capacity) return false;
    }
    return true;
  }

  SJ.checkQueue = function (cfg, columns, budget) {
    columns = columns || 3;
    if (cfg.supply === 'endless') return { verdict: 'unknown', nodes: 0, solution: [] };
    var scripted = [0, 0, 0, 0, 0, 0];
    cfg.vehicles.forEach(function (v) { scripted[v.color] += v.capacity; });

    function simulate(prefix) {
      var model = new SJ.GameModel(cfg), entered = enteredCounter();
      model.addObserver(entered);
      var source = new SJ.QueueSource(new SJ.ScriptedSupply(cfg.vehicles), columns);
      var taken = new Array(columns).fill(0);
      return replay(cfg, source, model, prefix, function (col) { taken[col]++; source.request(col); }, function () {
        var n = tally(model);
        var node = { key: taken.map(function (x) { return String.fromCharCode(97 + x); }).join('') + '|' + boardKey(model) };
        for (var c = 0; c < 6; c++) {
          if (n.onBoard[c] && scripted[c] - entered.cap[c] + n.pending[c] < n.onBoard[c]) { node.hopeless = true; return node; }
        }
        var cands = [];
        source.columns.forEach(function (col, i) {
          if (!col.length) return;
          for (var k = 0; k < cands.length; k++) if (sameColumn(col, source.columns[cands[k].column])) return;
          var color = col[0].color;
          // Columns are dealt round-robin, so column i's next car is script car i + taken[i] * columns.
          cands.push({ score: n.exposed[color] - n.pending[color], index: i + taken[i] * columns, column: i });
        });
        cands.sort(function (a, b) { return a.score !== b.score ? b.score - a.score : a.index - b.index; });
        node.order = cands.map(function (c) { return c.column; });
        return node;
      });
    }
    return search(simulate, budget || BUDGET);
  };

  function specKey(spec) { return spec.color + '/' + spec.size + '/' + spec.capacity; }

  // Picks from the row (SJ.RowSource). Two equal cars in the row lead to the
  // same futures, so only one of them is tried. The car the level's list
  // would send next goes first (a list may be written to be sent as is),
  // then the colours most exposed and least claimed.
  SJ.checkRow = function (cfg, budget) {
    if (cfg.supply === 'endless') return { verdict: 'unknown', nodes: 0, solution: [] };
    var scripted = [0, 0, 0, 0, 0, 0];
    cfg.vehicles.forEach(function (v) { scripted[v.color] += v.capacity; });

    function simulate(prefix) {
      var model = new SJ.GameModel(cfg), entered = enteredCounter();
      model.addObserver(entered);
      var source = new SJ.RowSource(new SJ.ScriptedSupply(cfg.vehicles));
      return replay(cfg, source, model, prefix, function (i) { source.request(i); }, function () {
        var n = tally(model);
        var node = { key: source.supply.next + '|' + source.row.map(specKey).sort().join(',') + '|' + boardKey(model) };
        for (var c = 0; c < 6; c++) {
          if (n.onBoard[c] && scripted[c] - entered.cap[c] + n.pending[c] < n.onBoard[c]) { node.hopeless = true; return node; }
        }
        var cands = [], seen = {};
        source.row.forEach(function (spec, i) {
          if (seen[specKey(spec)]) return;
          seen[specKey(spec)] = true;
          cands.push({ index: i, score: n.exposed[spec.color] - n.pending[spec.color] });
        });
        cands.sort(function (a, b) {
          if (a.index === 0 || b.index === 0) return a.index - b.index;
          return a.score !== b.score ? b.score - a.score : a.index - b.index;
        });
        node.order = cands.map(function (c) { return c.index; });
        return node;
      });
    }
    return search(simulate, budget || BUDGET);
  };

  SJ.checkParking = function (cfg, budget) {
    function simulate(prefix) {
      var model = new SJ.GameModel(cfg);
      var source = new SJ.ParkingSource(cfg.lot);
      return replay(cfg, source, model, prefix, function (id) { source.request(id); }, function () {
        var n = tally(model), parked = [0, 0, 0, 0, 0, 0];
        source.cars.forEach(function (c) { parked[c.color] += SJ.CAPACITY[c.size]; });
        var ids = source.cars.map(function (c) { return c.id; }).sort(function (a, b) { return a - b; });
        var node = { key: ids.join(',') + '|' + boardKey(model) };
        for (var c = 0; c < 6; c++) {
          if (n.onBoard[c] && parked[c] + n.pending[c] < n.onBoard[c]) { node.hopeless = true; return node; }
        }
        node.order = source.freeCars().map(function (id) {
          var color = source.car(id).color;
          return { id: id, score: n.exposed[color] - n.pending[color] };
        }).sort(function (a, b) { return a.score !== b.score ? b.score - a.score : a.id - b.id; })
          .map(function (c) { return c.id; });
        return node;
      });
    }
    return search(simulate, budget || BUDGET);
  };

  // Per colour: stones the level will need (board + spawners that release in
  // order; random spawners can add up to `extra`) against the car capacity
  // this level provides. 'short' can't clear; 'maybe' depends on the dice.
  SJ.capacityTable = function (doc) {
    var need = [0, 0, 0, 0, 0, 0], extra = [0, 0, 0, 0, 0, 0], cars = [0, 0, 0, 0, 0, 0];
    var count = function (s, arr) { s.split('').forEach(function (ch) { var c = SJ.COLORS.indexOf(ch); if (c >= 0) arr[c]++; }); };
    count(doc.board.join(''), need);
    if (doc.layout === 'lane') {
      doc.spawners.forEach(function (s) {
        if (s.mode === 'sequence') count(s.pool, need);
        else Array.from(new Set(s.pool.split(''))).forEach(function (ch) {
          // Any colour in a random pool could come out every time, up to the limit.
          var c = SJ.COLORS.indexOf(ch);
          if (c >= 0) extra[c] += s.limit;
        });
      });
    }
    var endless = doc.source !== 'parking' && doc.supply === 'endless';
    if (doc.source === 'parking') {
      (doc.lot ? doc.lot.cars : []).forEach(function (c) { cars[SJ.COLORS.indexOf(c.color)] += SJ.CAPACITY[SJ.skillSize(c.skill)]; });
    } else if (!endless) {
      (SJ.scriptFromString(doc.scripts[doc.path]).script || []).forEach(function (v) { cars[v.color] += v.capacity; });
    }
    var rows = [];
    for (var c = 0; c < 6; c++) {
      if (!need[c] && !extra[c] && !cars[c]) continue;
      var ok = endless ? 'ok' : cars[c] < need[c] ? 'short' : cars[c] < need[c] + extra[c] ? 'maybe' : 'ok';
      rows.push({ color: SJ.COLORS[c], board: need[c], extra: extra[c], cars: endless ? null : cars[c], ok: ok });
    }
    return rows;
  };

  // Everything the editor shows about a level. Never throws.
  SJ.checkLevel = function (input) {
    var p = SJ.parseLevel(input);
    if (p.error) return { errors: [p.error], capacity: [], verdict: null };
    var doc = p.doc, errors = [];
    if (doc.source === 'parking') {
      if (!doc.lot || !doc.lot.cars.length) errors.push('the parking lot has no cars');
    } else if (doc.supply === 'scripted' && !doc.scripts[doc.path]) {
      errors.push('the car list for the ' + (doc.path === 'loop' ? 'looping' : 'one-way') + ' road is empty');
    }
    if (!SJ.countStones(doc) && !doc.spawners.length) errors.push('the board has no stones');
    var capacity = SJ.capacityTable(doc);
    if (errors.length) return { errors: errors, capacity: capacity, verdict: null };

    var cfg = SJ.makeConfig(doc), r;
    var okOf = function (v) { return v === 'solvable' ? true : v === 'unsolvable' ? false : null; };
    if (doc.source === 'parking') {
      r = SJ.checkParking(cfg);
      return { errors: [], capacity: capacity, verdict: { kind: 'parking', ok: okOf(r.verdict), result: r.verdict, nodes: r.nodes, solution: r.solution } };
    }
    if (doc.supply === 'endless') return { errors: [], capacity: capacity, verdict: { kind: 'endless', ok: null } };
    if (doc.source === 'queue') {
      r = SJ.checkQueue(cfg, 3);
      return { errors: [], capacity: capacity, verdict: { kind: 'queue', ok: okOf(r.verdict), result: r.verdict, nodes: r.nodes } };
    }
    if (doc.source === 'button') {
      r = SJ.checkRow(cfg);
      return { errors: [], capacity: capacity, verdict: { kind: 'pick', ok: okOf(r.verdict), result: r.verdict, nodes: r.nodes } };
    }
    r = SJ.simulateTimed(cfg);
    return { errors: [], capacity: capacity, verdict: { kind: 'timed', ok: r.win, time: Math.round(r.time * 10) / 10 } };
  };
})(globalThis.SkillJam = globalThis.SkillJam || {});
