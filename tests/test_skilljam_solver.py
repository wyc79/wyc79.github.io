"""Skill Jam's checker: does a car list clear a level on a timer, what car
list would, and is there an order of queue picks / parked cars that clears it."""

import unittest

from sj_harness import needs_node, run_sj

PRELUDE = """
function cfgOf(name, path, extra) {
  const doc = SJ.parseLevel(SJ.BUILTIN_LEVELS[name]).doc;
  return Object.assign(SJ.makeConfig(Object.assign({}, doc, { path })), extra || {});
}
function cfgFrom(level) {
  const p = SJ.parseLevel(level);
  if (p.error) throw new Error(p.error);
  return SJ.makeConfig(p.doc);
}
// Green inside, red outside, one slot, looping road: order decides everything.
const ORDER_BOARD = { layout: 'ring', board: ['GGG', 'RRR'], path: 'loop', slots: 1 };
const lot = cars => ({ width: 3, height: 3, cars: cars.map(c => ({ skill: c[0], color: c[1], x: c[2], y: c[3], dir: c[4] })) });
const RUNS = [['ring', 'loop'], ['ring', 'oneway'], ['lane', 'loop'], ['lane', 'oneway']];
"""


@needs_node
class Timed(unittest.TestCase):
    def test_simulate_timed_clear_times(self):
        got = run_sj(PRELUDE + """
            console.log(JSON.stringify(RUNS.map(([n, p]) => { const r = SJ.simulateTimed(cfgOf(n, p)); return [r.win, Math.round(r.time * 10) / 10]; })));
        """)
        self.assertEqual(got, [[True, 20.3], [True, 21.6], [True, 32.5], [True, 32.1]])

    def test_generated_car_lists(self):
        got = run_sj(PRELUDE + """
            console.log(JSON.stringify(RUNS.map(([n, p]) => SJ.scriptToString(SJ.generateScript(cfgOf(n, p)).script))));
        """)
        self.assertEqual(got, [
            "GL YL OM RM RS YS OS RS GS OS RS YS OS RS",
            "GL YM OM YM RM OS RM GS YS OS YS RS OS RS OS RS",
            "OM YM GM RM OM GS YS OS RM YS GM BS YS BS OS BS RS PS YS PS BS PS",
            "OM YM GM RM OM YS GM OM RM YM GM OS RM YM BS PS GS RS BS BS PS BS YS PS",
        ])


@needs_node
class Queue(unittest.TestCase):
    def test_queue_solver_node_counts(self):
        got = run_sj(PRELUDE + """
            console.log(JSON.stringify(RUNS.map(([n, p]) => { const r = SJ.checkQueue(cfgOf(n, p), 3); return [r.verdict, r.nodes]; })));
        """, timeout=300)
        self.assertEqual(got, [["solvable", 15], ["solvable", 17], ["solvable", 23], ["solvable", 25]])

    def test_queue_order_matters(self):
        got = run_sj(PRELUDE + """
            const two = SJ.checkQueue(cfgFrom(Object.assign({}, ORDER_BOARD, { scripts: { loop: 'RS GS' } })), 2);
            const one = SJ.checkQueue(cfgFrom(Object.assign({}, ORDER_BOARD, { scripts: { loop: 'RS GS' } })), 1);
            const none = SJ.checkQueue(cfgFrom(Object.assign({}, ORDER_BOARD, { scripts: { loop: 'GS' } })), 2);
            const endless = SJ.checkQueue(cfgFrom(Object.assign({}, ORDER_BOARD, { supply: 'endless' })), 2);
            console.log(JSON.stringify([two.verdict, two.solution, one.verdict, none.verdict, none.nodes, endless.verdict]));
        """)
        self.assertEqual(got, ["solvable", [1, 0], "unsolvable", "unsolvable", 1, "unknown"])


@needs_node
class Row(unittest.TestCase):
    def test_row_search_finds_the_order(self):
        # Sending the list in order loses; picking the green car out of the row first wins.
        got = run_sj(PRELUDE + """
            const lv = Object.assign({}, ORDER_BOARD, { source: 'button', scripts: { loop: 'RS GS' } });
            const r = SJ.checkRow(cfgFrom(lv)), inOrder = SJ.simulateTimed(cfgFrom(lv));
            const none = SJ.checkRow(cfgFrom(Object.assign({}, lv, { scripts: { loop: 'GS' } })));
            const endless = SJ.checkRow(cfgFrom(Object.assign({}, lv, { supply: 'endless' })));
            console.log(JSON.stringify([r.verdict, r.solution, inOrder.win, none.verdict, endless.verdict]));
        """)
        self.assertEqual(got, ["solvable", [1, 0], False, "unsolvable", "unknown"])

    def test_built_in_lane_level_checks_quickly(self):
        got = run_sj(PRELUDE + """
            console.log(JSON.stringify(RUNS.filter(([n]) => n === 'lane').map(([n, p]) => { const r = SJ.checkRow(cfgOf(n, p)); return [r.verdict, r.nodes < 200]; })));
        """, timeout=300)
        self.assertEqual(got, [["solvable", True], ["solvable", True]])


@needs_node
class Parking(unittest.TestCase):
    def test_parking_solver_finds_order(self):
        got = run_sj(PRELUDE + """
            const cfg = cfgFrom(Object.assign({}, ORDER_BOARD, { source: 'parking',
              lot: lot([['R', 'R', 0, 0, 'W'], ['C', 'G', 1, 0, 'E']]) }));
            const r = SJ.checkParking(cfg);
            console.log(JSON.stringify([r.verdict, r.solution]));
        """)
        self.assertEqual(got, ["solvable", [1, 0]])

    def test_parking_wrong_only_order_is_unsolvable(self):
        got = run_sj(PRELUDE + """
            const cfg = cfgFrom(Object.assign({}, ORDER_BOARD, { source: 'parking',
              lot: lot([['C', 'G', 0, 0, 'E'], ['R', 'R', 1, 0, 'E']]) }));
            console.log(JSON.stringify(SJ.checkParking(cfg).verdict));
        """)
        self.assertEqual(got, "unsolvable")

    def test_parking_gridlock_is_unsolvable(self):
        got = run_sj(PRELUDE + """
            const cfg = cfgFrom(Object.assign({}, ORDER_BOARD, { source: 'parking',
              lot: lot([['C', 'G', 0, 0, 'E'], ['R', 'R', 1, 0, 'W']]) }));
            const r = SJ.checkParking(cfg);
            console.log(JSON.stringify([r.verdict, r.nodes]));
        """)
        self.assertEqual(got[0], "unsolvable")
        self.assertGreaterEqual(got[1], 1)

    def test_parking_capacity_pruning(self):
        # Only one small green car for three green stones: pruned at the first decision.
        got = run_sj(PRELUDE + """
            const cfg = cfgFrom(Object.assign({}, ORDER_BOARD, { board: ['GGG', 'GGG'], source: 'parking',
              lot: lot([['C', 'G', 0, 0, 'N']]) }));
            const r = SJ.checkParking(cfg);
            console.log(JSON.stringify([r.verdict, r.nodes]));
        """)
        self.assertEqual(got, ["unsolvable", 1])


@needs_node
class Speed(unittest.TestCase):
    def test_parking_check_is_fast_on_a_hard_edit(self):
        # One recoloured stone sends the search to its node budget; it must still answer quickly.
        got = run_sj("""
            const doc = SJ.editPaint(SJ.parseLevel(SJ.BUILTIN_LEVELS.default).doc, { lane: 0, depth: 3 }, 'B');
            const t0 = Date.now(), r = SJ.checkParking(SJ.makeConfig(doc));
            console.log(JSON.stringify([r.verdict, Date.now() - t0]));
        """, timeout=300)
        self.assertLess(got[1], 5000)


@needs_node
class CheckLevel(unittest.TestCase):
    def test_check_level_shapes(self):
        got = run_sj(PRELUDE + """
            const ring = SJ.checkLevel(SJ.BUILTIN_LEVELS.ring), lane = SJ.checkLevel(SJ.BUILTIN_LEVELS.lane);
            const park = SJ.checkLevel(Object.assign({}, ORDER_BOARD, { source: 'parking', lot: lot([['R', 'R', 0, 0, 'W'], ['C', 'G', 1, 0, 'E']]) }));
            const endless = SJ.checkLevel(Object.assign({}, ORDER_BOARD, { supply: 'endless', source: 'timed' }));
            const broken = SJ.checkLevel({ layout: 'hex', board: ['GG'] });
            const empty = SJ.checkLevel(Object.assign({}, ORDER_BOARD, { source: 'parking', lot: { width: 4, height: 4, cars: [] } }));
            console.log(JSON.stringify([ring.errors, ring.verdict.kind, ring.verdict.result, ring.capacity.length <= 6,
              lane.verdict.kind, lane.verdict.ok, park.verdict.kind, park.verdict.ok, endless.verdict.kind,
              broken.errors.length, broken.verdict, empty.errors.length, empty.verdict]));
        """, timeout=300)
        self.assertEqual(got, [[], "queue", "solvable", True, "pick", True, "parking", True, "endless",
                               1, None, 1, None])

    def test_capacity_table(self):
        got = run_sj(PRELUDE + """
            const lane = { layout: 'lane', board: ['GG', 'RR'], spawners: [{ lane: 0, mode: 'sequence', pool: 'GG' },
              { lane: 1, mode: 'random', pool: 'RRB', limit: 2 }], scripts: { oneway: 'GM RS' } };   // R twice: still +2
            console.log(JSON.stringify(SJ.capacityTable(SJ.parseLevel(lane).doc)));
        """)
        rows = {r["color"]: r for r in got}
        self.assertEqual((rows["G"]["board"], rows["G"]["cars"], rows["G"]["ok"]), (4, 6, "ok"))
        self.assertEqual((rows["R"]["board"], rows["R"]["extra"], rows["R"]["cars"], rows["R"]["ok"]), (2, 2, 3, "maybe"))
        self.assertEqual((rows["B"]["board"], rows["B"]["extra"], rows["B"]["cars"], rows["B"]["ok"]), (0, 2, 0, "maybe"))

    def test_capacity_short(self):
        got = run_sj(PRELUDE + """
            console.log(JSON.stringify(SJ.capacityTable(SJ.parseLevel({ layout: 'ring', board: ['GGR'], scripts: { oneway: 'GS' } }).doc)));
        """)
        rows = {r["color"]: r["ok"] for r in got}
        self.assertEqual(rows, {"G": "ok", "R": "short"})


if __name__ == "__main__":
    unittest.main()
