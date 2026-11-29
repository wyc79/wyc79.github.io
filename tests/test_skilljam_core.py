"""Skill Jam rules: random numbers, the board and how it refills."""

import unittest

from sj_harness import needs_node, run_sj

# A tiny level: one road node beside depth 0 of every lane.
TINY = """
function tiny(layout, lanes, extra) {
  const cfg = { layout, lanes: lanes.length, depth: lanes[0].length,
    laneConfigs: lanes.map(colors => ({ colors, pushable: true, spawner: null })),
    pathLength: lanes.length + 2, adjacency: [], refill: 'shiftAll', seed: 1,
    timing: { moveTime: 0.35, spawnTime: 0.35, vehicleSpeed: 4 } };
  for (let i = 0; i < cfg.pathLength; i++) cfg.adjacency.push(i < lanes.length ? [{ lane: i, depth: 0 }] : []);
  return Object.assign(cfg, extra || {});
}
function colorAt(board, lane, depth) {
  let c = -1;
  board.forEachFruit((cell, f) => { if (cell.lane === lane && cell.depth === depth) c = f.color; });
  return c;
}
function recorder() {
  const r = { removed: 0, moved: 0, spawned: 0 };
  r.onFruitRemoved = () => r.removed++;
  r.onFruitMoved = () => r.moved++;
  r.onFruitSpawned = () => r.spawned++;
  return r;
}
"""


@needs_node
class RandomNumbers(unittest.TestCase):
    def test_mt19937_matches_reference(self):
        got = run_sj("""
            const a = new SJ.MT19937(5489); const first = a.next();
            const b = new SJ.MT19937(5489); let v = 0; for (let i = 0; i < 10000; i++) v = b.next();
            console.log(JSON.stringify([first, v]));
        """)
        self.assertEqual(got, [3499211612, 4123659995])

    def test_uniform_int_small_ranges_deterministic(self):
        got = run_sj("""
            const a = new SJ.MT19937(1), b = new SJ.MT19937(7), x = [], y = [];
            for (let i = 0; i < 20; i++) x.push(SJ.uniformInt(a, 0, 2));
            for (let i = 0; i < 20; i++) y.push(SJ.uniformInt(b, 0, 9));
            console.log(JSON.stringify([x, y]));
        """)
        self.assertEqual(got[0], [1, 2, 2, 2, 0, 0, 0, 2, 0, 0, 0, 1, 0, 1, 1, 2, 1, 2, 1, 2])
        self.assertEqual(got[1], [0, 2, 7, 3, 4, 9, 7, 4, 9, 3, 5, 2, 5, 0, 0, 4, 2, 0, 4, 5])


@needs_node
class Refill(unittest.TestCase):
    def test_shift_all_refill(self):
        got = run_sj(TINY + """
            const b = SJ.createBoard(tiny('ring', [[0, 1, 2], [3, 3, 3]])), r = recorder();
            b.remove({ lane: 0, depth: 0 }, 1, r); b.tick(0, r);
            console.log(JSON.stringify([r.moved, colorAt(b, 0, 0), colorAt(b, 0, 1), colorAt(b, 0, 2)]));
        """)
        self.assertEqual(got, [2, 1, 2, -1])

    def test_inner_only_refill(self):
        got = run_sj("""
            const g = new SJ.Grid(3, 3);
            g.set({ lane: 1, depth: 1 }, { id: 1, color: 5, moving: false, lockTimer: 0 });
            g.set({ lane: 2, depth: 2 }, { id: 2, color: 6, moving: false, lockTimer: 0 });
            g.set({ lane: 0, depth: 0 }, { id: 3, color: 7, moving: false, lockTimer: 0 });
            console.log(JSON.stringify(SJ.refillInnerOnly(g)));
        """)
        self.assertEqual(got, [[{"lane": 1, "depth": 1}, {"lane": 1, "depth": 0}],
                               [{"lane": 2, "depth": 2}, {"lane": 2, "depth": 0}]])

    def test_lock_timer(self):
        got = run_sj(TINY + """
            const b = SJ.createBoard(tiny('ring', [[0, 0, 0]], { timing: { moveTime: 0.5, spawnTime: 0.35, vehicleSpeed: 4 } }));
            const r = recorder(), out = [];
            b.remove({ lane: 0, depth: 0 }, 1, r); b.tick(0, r);
            out.push(b.collectableAt(0, 0).length, b.busy());
            b.tick(0.3, r); out.push(b.collectableAt(0, 0).length);
            b.tick(0.3, r); out.push(b.collectableAt(0, 0).length, b.busy());
            console.log(JSON.stringify(out));
        """)
        self.assertEqual(got, [0, True, 0, 1, False])


@needs_node
class Lanes(unittest.TestCase):
    def test_lane_push_and_spawn(self):
        got = run_sj(TINY + """
            const cfg = tiny('lane', [[0, 1, 2], [0, 1, 2]]);
            cfg.laneConfigs[0].spawner = { mode: 'sequence', pool: [4], limit: 0 };
            const b = SJ.createBoard(cfg), r = recorder();
            b.remove({ lane: 0, depth: 0 }, 1, r); b.remove({ lane: 1, depth: 0 }, 1, r); b.tick(0, r);
            const first = [colorAt(b, 0, 0), colorAt(b, 0, 2), colorAt(b, 1, 0), colorAt(b, 1, 2), r.spawned];
            b.remove({ lane: 0, depth: 0 }, 1, r); b.tick(0, r);
            console.log(JSON.stringify([first, colorAt(b, 0, 2)]));
        """)
        self.assertEqual(got, [[1, 4, 1, -1, 1], -1])

    def test_non_pushable_lane(self):
        got = run_sj(TINY + """
            const cfg = tiny('lane', [[0, 0]]); cfg.laneConfigs[0].pushable = false;
            const b = SJ.createBoard(cfg), r = recorder();
            b.remove({ lane: 0, depth: 0 }, 1, r); b.tick(1, r);
            console.log(JSON.stringify([b.collectableAt(0, 0).length, b.empty()]));
        """)
        self.assertEqual(got, [0, False])

    def test_random_spawner_is_seeded_per_lane(self):
        # Lane l draws from MT19937(seed + l): two identical boards spawn the same colours.
        got = run_sj(TINY + """
            function run() {
              const cfg = tiny('lane', [[0, 0, 0], [0, 0, 0]], { seed: 7 });
              cfg.laneConfigs[1].spawner = { mode: 'random', pool: [3, 4, 5], limit: 3 };
              const b = SJ.createBoard(cfg), r = recorder(), out = [];
              for (let k = 0; k < 3; k++) { b.remove({ lane: 1, depth: 0 }, 1, r); b.tick(0, r); b.tick(1, r); }
              for (let d = 0; d < 3; d++) out.push(colorAt(b, 1, d));
              return out;
            }
            const expect = []; const rng = new SJ.MT19937(8);
            for (let k = 0; k < 3; k++) expect.push([3, 4, 5][SJ.uniformInt(rng, 0, 2)]);
            console.log(JSON.stringify([run(), run(), expect]));
        """)
        self.assertEqual(got[0], got[1])
        self.assertEqual(sorted(got[0]), sorted(got[2]))


if __name__ == "__main__":
    unittest.main()
