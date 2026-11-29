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

  // Placeholder until the real parking-lot level is designed.
  var def = Object.assign({}, ring, { name: 'Skill Jam', source: 'parking', lot: { width: 6, height: 6, cars: [] } });

  SJ.BUILTIN_LEVELS = { default: def, ring: ring, lane: lane };
})(globalThis.SkillJam = globalThis.SkillJam || {});
