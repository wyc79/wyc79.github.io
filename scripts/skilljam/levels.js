// Skill Jam's built-in levels, in the same shape as a saved level file.
(function (SJ) {
  'use strict';

  var TIMING = { moveTime: 0.35, spawnTime: 0.35, vehicleSpeed: 4 };

  var ring = {
    name: 'Ring', layout: 'ring', refill: 'shiftAll', slots: 5, sourceInterval: 1.2, seed: 1,
    path: 'oneway', source: 'queue', supply: 'scripted', timing: TIMING,
    board: [
      'GGGYGGGYGGGYGGG',
      'YOYYYYYYOYYYYOY',
      'ROOOOROOOOROOOO',
      'RRRRRRRRRRRRRRR'
    ],
    spawners: [], fixedLanes: [],
    scripts: {
      loop: 'GL YL OM RM RS YS OS RS GS OS RS YS OS RS',
      oneway: 'GL YM OM YM RM OS RM GS YS OS YS RS OS RS OS RS'
    }
  };

  var lane = {
    name: 'Lane', layout: 'lane', slots: 5, sourceInterval: 1.2, seed: 7,
    path: 'oneway', source: 'button', supply: 'scripted', timing: TIMING,
    board: [
      'OOGG', 'OOOO', 'OGOO', 'GGGG', 'GGOG', 'GGGG', 'RRRR', 'RRGR',
      'YYYY', 'YRYY', 'YYYY', 'RRRR', 'RYRR', 'YYYY', 'OOOO', 'OOOO'
    ],
    spawners: [
      { lane: 1, mode: 'sequence', pool: 'BBB' },
      { lane: 4, mode: 'sequence', pool: 'BBB' },
      { lane: 6, mode: 'sequence', pool: 'BBB' },
      { lane: 9, mode: 'random', pool: 'PPB', limit: 3 },
      { lane: 12, mode: 'random', pool: 'PPB', limit: 3 },
      { lane: 14, mode: 'random', pool: 'PPB', limit: 3 }
    ],
    fixedLanes: [],
    scripts: {
      loop: 'OM YM GM RM OM GS YS OS RM YS GM BS YS BS OS BS RS PS YS PS BS PS',
      oneway: 'OM YM GM RM OM YS GM OM RM YM GM OS RM YM BS PS GS RS BS BS PS BS YS PS'
    }
  };

  // The default level: four rings of stones and a jammed lot of the user's
  // skills. Almost every car starts boxed in; sending the colours that are
  // showing, in an order the jam allows, clears it.
  var def = {
    name: 'Skill Jam', layout: 'ring', refill: 'shiftAll', slots: 5, sourceInterval: 1.2, seed: 1,
    path: 'oneway', source: 'parking', supply: 'scripted', timing: TIMING,
    board: ['GGYYGGBBGGYYGGB', 'YYRRYYGGYYRRYYG', 'RRBBRROORRBBRRO', 'OOGGOOYYOOGGOOY'],
    spawners: [], fixedLanes: [], scripts: { loop: '', oneway: '' },
    lot: {
      width: 7, height: 6, cars: [
        { skill: 'CSS', color: 'B', x: 2, y: 2, dir: 'E' },
        { skill: 'Java', color: 'O', x: 5, y: 4, dir: 'N' },
        { skill: 'C', color: 'G', x: 5, y: 2, dir: 'N' },
        { skill: 'MATLAB', color: 'Y', x: 4, y: 1, dir: 'W' },
        { skill: 'Python', color: 'G', x: 2, y: 1, dir: 'W' },
        { skill: 'Robotics (basic)', color: 'O', x: 1, y: 0, dir: 'S' },
        { skill: 'Linux shell', color: 'Y', x: 0, y: 2, dir: 'S' },
        { skill: 'Onshape CAD', color: 'R', x: 1, y: 3, dir: 'S' },
        { skill: 'R', color: 'R', x: 6, y: 2, dir: 'N' },
        { skill: 'PHP', color: 'O', x: 6, y: 1, dir: 'N' },
        { skill: 'HTML', color: 'Y', x: 3, y: 4, dir: 'E' },
        { skill: 'C++', color: 'R', x: 3, y: 5, dir: 'W' },
        { skill: 'Project management', color: 'G', x: 6, y: 3, dir: 'S' },
        { skill: 'Unity', color: 'B', x: 0, y: 0, dir: 'S' },
        { skill: 'C#', color: 'B', x: 3, y: 2, dir: 'S' },
        { skill: 'Docker', color: 'R', x: 2, y: 3, dir: 'N' },
        { skill: 'GitHub', color: 'G', x: 4, y: 2, dir: 'S' },
        { skill: 'SQL', color: 'Y', x: 6, y: 0, dir: 'E' }
      ]
    }
  };

  SJ.BUILTIN_LEVELS = { default: def, ring: ring, lane: lane };

  function keyOf(level) { return SJ.levelKey(SJ.parseLevel(level).doc); }

  // Which stone EXP reward a win on `doc` earns: the default level always pays
  // 'jam-default'; the built-in Ring and Lane pay nothing; any other level pays
  // 'jam-custom' once, if it starts with at least 20 stones. `paid` lists the
  // keys of custom levels that already paid. Names don't count: a renamed
  // copy is the same level.
  SJ.payoutFor = function (doc, paid) {
    var key = SJ.levelKey(doc);
    if (key === keyOf(def)) return { game: 'jam-default', key: key };
    if (key === keyOf(ring) || key === keyOf(lane)) return null;
    if (SJ.countStones(doc) < 20 || (paid || []).indexOf(key) >= 0) return null;
    return { game: 'jam-custom', key: key };
  };
})(globalThis.SkillJam = globalThis.SkillJam || {});
