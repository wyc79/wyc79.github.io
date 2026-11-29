// Skill Jam levels: the JSON file format, the skills that name the cars, and
// turning a level file into the config the rules run on.
//
// A level file stores what a designer edits: the board as strings (one letter
// per stone), spawners, the car list per road shape, and the parking lot.
// Road geometry is not stored; makeConfig derives it from the layout.
(function (SJ) {
  'use strict';

  // The user's skills. A car is as long as its skill's name: up to 3
  // characters is small, up to 6 medium, longer is large.
  SJ.SKILLS = [
    ['C'], ['R'], ['C#'], ['C++'], ['UE5'], ['SQL'], ['CSS'], ['PHP'],
    ['Unity'], ['Godot'], ['Python'], ['MATLAB'], ['Java'], ['HTML'], ['Docker'], ['GitHub'],
    ['Linux shell'], ['Onshape CAD'], ['Robotics (basic)', '机器人（基础）'], ['Project management', '项目管理']
  ].map(function (s) {
    var n = s[0].length;
    return { name: s[0], zh: s[1] || s[0], size: n <= 3 ? 0 : n <= 6 ? 1 : 2 };
  });

  // The n-th skill of a size, cycling: names cars that come from a car list.
  SJ.skillLabel = function (size, n) {
    var of = SJ.SKILLS.filter(function (s) { return s.size === size; });
    return of[n % of.length].name;
  };

  SJ.skillSize = function (name) {
    for (var i = 0; i < SJ.SKILLS.length; i++) if (SJ.SKILLS[i].name === name) return SJ.SKILLS[i].size;
    return -1;
  };

  var DIRS = 'NESW';
  var SOURCES = ['button', 'timed', 'queue', 'parking'];
  var LIMITS = { ringPositions: 30, rings: 8, lanes: 24, laneDepth: 10, lotMin: 3, lotMax: 10,
    cars: 60, scriptCars: 200, slots: 12 };

  function colorOf(letter) { return SJ.COLORS.indexOf(letter); }

  function scriptFromString(text) {
    var out = [];
    var tokens = String(text || '').split(/\s+/).filter(Boolean);
    if (tokens.length > LIMITS.scriptCars) return { error: 'at most ' + LIMITS.scriptCars + ' cars in a car list' };
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      var color = t.length === 2 ? colorOf(t[0]) : -1;
      var size = t.length === 2 ? SJ.SIZES.indexOf(t[1]) : -1;
      if (color < 0 || size < 0) {
        return { error: 'bad vehicle "' + t + '" (expected color letter + S/M/L, e.g. GL)' };
      }
      out.push(SJ.makeVehicle(color, size));
    }
    return { script: out };
  }
  function scriptToString(script) {
    return script.map(function (v) { return SJ.COLORS[v.color] + SJ.SIZES[v.size]; }).join(' ');
  }
  SJ.scriptFromString = scriptFromString;
  SJ.scriptToString = scriptToString;

  function isInt(v) { return typeof v === 'number' && Math.floor(v) === v && isFinite(v); }
  function fail(msg) { throw { levelError: msg }; }

  function readInt(o, key, def, min, max, label) {
    if (o[key] === undefined) return def;
    var name = label || key;
    if (!isInt(o[key])) fail('"' + name + '" must be an integer');
    if (o[key] < min || o[key] > max) fail('"' + name + '" must be between ' + min + ' and ' + max);
    return o[key];
  }
  function readNum(o, key, def, min, max, label) {
    if (o[key] === undefined) return def;
    var name = label || key;
    if (typeof o[key] !== 'number' || !isFinite(o[key])) fail('"' + name + '" must be a number');
    if (o[key] < min || o[key] > max) fail('"' + name + '" must be between ' + min + ' and ' + max);
    return o[key];
  }
  function readEnum(o, key, values, def) {
    if (o[key] === undefined) return def;
    if (values.indexOf(o[key]) < 0) {
      fail('"' + key + '" must be ' + (values.length === 2 ? '"' + values[0] + '" or "' + values[1] + '"'
        : 'one of ' + values.join(', ')));
    }
    return o[key];
  }
  function checkColors(s, where, allowEmpty) {
    for (var i = 0; i < s.length; i++) {
      var ok = colorOf(s[i]) >= 0 || (allowEmpty && s[i] === '.');
      if (!ok) fail(where + ": bad color letter '" + s[i] + "' (use G Y O R B P" + (allowEmpty ? ' or .' : '') + ')');
    }
  }

  // The cells a parked car covers: E/W cars lie along x, N/S cars along y.
  SJ.lotCells = function (car) {
    var len = (car.size !== undefined ? car.size : SJ.skillSize(car.skill)) + 1, cells = [];
    var horizontal = car.dir === 'E' || car.dir === 'W';
    for (var i = 0; i < len; i++) cells.push(horizontal ? [car.x + i, car.y] : [car.x, car.y + i]);
    return cells;
  };

  function readLot(o) {
    if (o === undefined || o === null) return null;
    if (typeof o !== 'object' || Array.isArray(o)) fail('"lot" must be an object');
    var lot = {
      width: readInt(o, 'width', 6, LIMITS.lotMin, LIMITS.lotMax, 'lot.width'),
      height: readInt(o, 'height', 6, LIMITS.lotMin, LIMITS.lotMax, 'lot.height'),
      cars: []
    };
    var cars = o.cars === undefined ? [] : o.cars;
    if (!Array.isArray(cars)) fail('"lot.cars" must be an array');
    if (cars.length > LIMITS.cars) fail('a lot holds at most ' + LIMITS.cars + ' cars');
    var taken = {};
    cars.forEach(function (c, n) {
      if (!c || typeof c !== 'object') fail('car ' + n + ' must be an object');
      if (SJ.skillSize(c.skill) < 0) fail('car ' + n + ': unknown skill "' + c.skill + '"');
      if (typeof c.color !== 'string' || c.color.length !== 1 || colorOf(c.color) < 0) {
        fail('car ' + n + ': "color" must be one of G Y O R B P');
      }
      if (!isInt(c.x) || !isInt(c.y)) fail('car ' + n + ': "x" and "y" must be integers');
      if (typeof c.dir !== 'string' || c.dir.length !== 1 || DIRS.indexOf(c.dir) < 0) {
        fail('car ' + n + ': "dir" must be N, E, S or W');
      }
      var car = { skill: c.skill, color: c.color, x: c.x, y: c.y, dir: c.dir };
      SJ.lotCells(car).forEach(function (p) {
        if (p[0] < 0 || p[1] < 0 || p[0] >= lot.width || p[1] >= lot.height) fail('car ' + n + ' is outside the lot');
        var key = p[0] + ',' + p[1];
        if (taken[key] !== undefined) fail('cars ' + taken[key] + ' and ' + n + ' overlap');
        taken[key] = n;
      });
      lot.cars.push(car);
    });
    return lot;
  }

  function parse(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) fail('level file must be a JSON object');
    var doc = {};
    if (o.name !== undefined && typeof o.name !== 'string') fail('"name" must be a string');
    doc.name = o.name === undefined ? 'Untitled' : o.name.slice(0, 60);
    doc.layout = readEnum(o, 'layout', ['ring', 'lane'], undefined);
    if (!doc.layout) fail('"layout" must be "ring" or "lane"');
    doc.refill = readEnum(o, 'refill', ['shiftAll', 'innerOnly'], 'shiftAll');
    doc.path = readEnum(o, 'path', ['oneway', 'loop'], 'oneway');
    doc.source = readEnum(o, 'source', SOURCES, 'button');
    doc.supply = readEnum(o, 'supply', ['scripted', 'endless'], 'scripted');
    doc.slots = readInt(o, 'slots', 5, 1, LIMITS.slots);
    doc.sourceInterval = readNum(o, 'sourceInterval', 1.2, 0.1, 30);
    doc.seed = readInt(o, 'seed', 1, 0, 4294967295);
    var t = o.timing === undefined ? {} : o.timing;
    if (!t || typeof t !== 'object' || Array.isArray(t)) fail('"timing" must be an object');
    doc.timing = {
      moveTime: readNum(t, 'moveTime', 0.35, 0, 5, 'timing.moveTime'),
      spawnTime: readNum(t, 'spawnTime', 0.35, 0, 5, 'timing.spawnTime'),
      vehicleSpeed: readNum(t, 'vehicleSpeed', 4, 0.1, 20, 'timing.vehicleSpeed')
    };

    if (!Array.isArray(o.board) || !o.board.length || o.board.some(function (r) { return typeof r !== 'string'; })) {
      fail('"board" must be a non-empty array of strings');
    }
    o.board.forEach(function (row, i) { checkColors(row, 'board[' + i + ']', true); });
    if (doc.layout === 'ring') {
      var n = o.board[0].length;
      if (n < 2) fail('ring board rows need at least 2 positions');
      if (n > LIMITS.ringPositions) fail('a ring has at most ' + LIMITS.ringPositions + ' positions');
      if (o.board.length > LIMITS.rings) fail('a ring board has at most ' + LIMITS.rings + ' rings');
      o.board.forEach(function (row) { if (row.length !== n) fail('all ring board rows must have the same length'); });
    } else {
      if (o.board.length % 2) fail('lane board needs an even number of lanes (first half left side, second half right side)');
      if (o.board.length > LIMITS.lanes) fail('a lane board has at most ' + LIMITS.lanes + ' lanes');
      o.board.forEach(function (row) {
        if (row.length > LIMITS.laneDepth) fail('a lane holds at most ' + LIMITS.laneDepth + ' stones');
      });
    }
    doc.board = o.board.slice();
    var lanes = doc.layout === 'ring' ? doc.board[0].length : doc.board.length;

    doc.spawners = [];
    if (o.spawners !== undefined) {
      if (!Array.isArray(o.spawners)) fail('"spawners" must be an array');
      o.spawners.forEach(function (s) {
        if (!s || typeof s !== 'object') fail('each spawner must be an object');
        var lane = readInt(s, 'lane', 0, -Infinity, Infinity);
        if (lane < 0 || lane >= lanes) fail('spawner lane ' + lane + ' is out of range');
        var mode = readEnum(s, 'mode', ['sequence', 'random'], 'sequence');
        if (typeof s.pool !== 'string') fail('spawner needs a "pool" string');
        checkColors(s.pool, 'spawner pool', false);
        doc.spawners.push({ lane: lane, mode: mode, pool: s.pool, limit: readInt(s, 'limit', 0, 0, 100) });
      });
    }
    doc.fixedLanes = [];
    if (o.fixedLanes !== undefined) {
      if (!Array.isArray(o.fixedLanes)) fail('"fixedLanes" must be an array of lane indices');
      o.fixedLanes.forEach(function (v) {
        if (!isInt(v) || v < 0 || v >= lanes) fail('"fixedLanes" contains an invalid lane index');
        doc.fixedLanes.push(v);
      });
    }
    doc.scripts = { loop: '', oneway: '' };
    if (o.scripts !== undefined) {
      if (!o.scripts || typeof o.scripts !== 'object') fail('"scripts" must be an object with "loop" / "oneway"');
      ['loop', 'oneway'].forEach(function (key) {
        var s = o.scripts[key];
        if (s === undefined) return;
        if (typeof s !== 'string') fail('"scripts.' + key + '" must be a string');
        var r = scriptFromString(s);
        if (r.error) fail('scripts.' + key + ': ' + r.error);
        doc.scripts[key] = scriptToString(r.script);
      });
    }
    doc.lot = readLot(o.lot);
    if (doc.source === 'parking' && !doc.lot) doc.lot = { width: 6, height: 6, cars: [] };
    return doc;
  }

  // Returns {doc} or {error}; never throws.
  SJ.parseLevel = function (input) {
    var o = input;
    if (typeof input === 'string') {
      try { o = JSON.parse(input); } catch (e) { return { error: 'JSON syntax error: ' + e.message }; }
    }
    try {
      return { doc: parse(o) };
    } catch (e) {
      if (e && e.levelError) return { error: e.levelError };
      return { error: 'invalid level: ' + (e && e.message ? e.message : String(e)) };
    }
  };

  // Numbers with up to 6 significant digits and no trailing zeros.
  function num(n) { return String(Number(n.toPrecision(6))); }
  var q = JSON.stringify;

  // Fixed field order and layout, so saved files diff cleanly.
  SJ.levelToJson = function (doc) {
    var o = '{\n';
    o += '  "name": ' + q(doc.name) + ',\n';
    o += '  "layout": "' + doc.layout + '",\n';
    if (doc.layout === 'ring') o += '  "refill": "' + doc.refill + '",\n';
    o += '  "slots": ' + doc.slots + ',\n';
    o += '  "sourceInterval": ' + num(doc.sourceInterval) + ',\n';
    o += '  "seed": ' + doc.seed + ',\n';
    o += '  "path": "' + doc.path + '",\n';
    o += '  "source": "' + doc.source + '",\n';
    o += '  "supply": "' + doc.supply + '",\n';
    o += '  "timing": {"moveTime": ' + num(doc.timing.moveTime) + ', "spawnTime": ' + num(doc.timing.spawnTime) +
         ', "vehicleSpeed": ' + num(doc.timing.vehicleSpeed) + '},\n';
    o += '  "board": [\n' + doc.board.map(function (r) { return '    ' + q(r); }).join(',\n') + '\n  ],\n';
    o += '  "spawners": [' + (doc.spawners.length ? '\n' + doc.spawners.map(function (s) {
      return '    {"lane": ' + s.lane + ', "mode": "' + s.mode + '", "pool": ' + q(s.pool) +
        (s.mode === 'random' ? ', "limit": ' + s.limit : '') + '}';
    }).join(',\n') + '\n  ' : '') + '],\n';
    o += '  "fixedLanes": [' + doc.fixedLanes.join(', ') + '],\n';
    if (doc.lot) {
      o += '  "lot": {"width": ' + doc.lot.width + ', "height": ' + doc.lot.height + ', "cars": [' +
        (doc.lot.cars.length ? '\n' + doc.lot.cars.map(function (c) {
          return '    {"skill": ' + q(c.skill) + ', "color": "' + c.color + '", "x": ' + c.x + ', "y": ' + c.y +
            ', "dir": "' + c.dir + '"}';
        }).join(',\n') + '\n  ' : '') + ']},\n';
    }
    o += '  "scripts": {\n    "loop": ' + q(doc.scripts.loop) + ',\n    "oneway": ' + q(doc.scripts.oneway) + '\n  }\n}\n';
    return o;
  };

  // What the rules run on: board colours per lane, spawners, the car list for
  // this level's road, the lot with each car's size, and the road geometry.
  SJ.makeConfig = function (doc) {
    var ring = doc.layout === 'ring';
    var lanes = ring ? doc.board[0].length : doc.board.length;
    var depth = ring ? doc.board.length : Math.max.apply(null, doc.board.map(function (r) { return r.length; }).concat([1]));
    var cfg = {
      name: doc.name, layout: doc.layout, pathMode: doc.path, refill: doc.refill, slots: doc.slots,
      sourceInterval: doc.sourceInterval, seed: doc.seed, timing: Object.assign({}, doc.timing),
      source: doc.source, supply: doc.supply, lanes: lanes, depth: depth, laneConfigs: [],
      vehicles: scriptFromString(doc.scripts[doc.path]).script || []
    };
    var seen = [0, 0, 0];
    cfg.vehicles.forEach(function (v) { v.skill = SJ.skillLabel(v.size, seen[v.size]++); });
    for (var l = 0; l < lanes; l++) {
      var colors = [];
      for (var d = 0; d < depth; d++) {
        var ch = ring ? doc.board[d][l] : doc.board[l][d];
        colors.push(ch === undefined || ch === '.' ? SJ.NO_COLOR : colorOf(ch));
      }
      cfg.laneConfigs.push({ colors: colors, pushable: true, spawner: null });
    }
    if (!ring) {
      doc.spawners.forEach(function (s) {
        cfg.laneConfigs[s.lane].spawner = { mode: s.mode, pool: s.pool.split('').map(colorOf), limit: s.limit };
      });
      doc.fixedLanes.forEach(function (l2) { cfg.laneConfigs[l2].pushable = false; });
    }

    var n = lanes, adj = [], i, h;
    if (ring) {
      cfg.pathLength = doc.path === 'loop' ? n + 4 : n + 2;
      for (i = 0; i < cfg.pathLength; i++) adj.push([]);
      for (i = 0; i < n; i++) adj[doc.path === 'loop' ? i : i + 1] = [{ lane: i, depth: 0 }];
    } else {
      var rows = n / 2;
      cfg.pathLength = 2 * rows + 4;
      for (i = 0; i < cfg.pathLength; i++) adj.push([]);
      for (h = 0; h < rows; h++) {
        if (doc.path === 'loop') {
          adj[h] = [{ lane: h, depth: 0 }];
          adj[rows + 2 + rows - 1 - h] = [{ lane: rows + h, depth: 0 }];
        } else {
          adj[1 + h] = [{ lane: h, depth: 0 }];
          adj[2 * rows + 2 - h] = [{ lane: rows + h, depth: 0 }];
        }
      }
    }
    cfg.adjacency = adj;

    cfg.lot = doc.lot ? {
      width: doc.lot.width, height: doc.lot.height,
      cars: doc.lot.cars.map(function (c, id) {
        return { id: id, skill: c.skill, size: SJ.skillSize(c.skill), color: colorOf(c.color), x: c.x, y: c.y, dir: c.dir };
      })
    } : null;
    return cfg;
  };

  // Identifies a level by its content, ignoring its name, so a renamed copy
  // counts as the same level. FNV-1a over the saved JSON.
  SJ.levelKey = function (doc) {
    var s = SJ.levelToJson(Object.assign({}, doc, { name: '' }));
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  };

  SJ.countStones = function (doc) {
    return doc.board.join('').replace(/\./g, '').length;
  };
})(globalThis.SkillJam = globalThis.SkillJam || {});
