"""Skill Jam rules: the game model, car supplies, and the button / timed /
queue car sources, on tiny levels."""

import unittest

from sj_harness import needs_node, run_sj

# One road node beside depth 0 of every lane; colours G=0 Y=1 O=2 R=3 B=4 P=5.
TINY = """
const G = 0, Y = 1, R = 3, B = 4;
function tiny(layout, lanes, extra) {
  const cfg = { name: 'tiny', layout, lanes: lanes.length, depth: lanes[0].length,
    laneConfigs: lanes.map(colors => ({ colors, pushable: true, spawner: null })),
    pathMode: 'oneway', pathLength: lanes.length + 2, adjacency: [], refill: 'shiftAll',
    supply: 'scripted', vehicles: [], slots: 5, sourceInterval: 1.2, seed: 1, source: 'timed', lot: null,
    timing: { moveTime: 0.35, spawnTime: 0.35, vehicleSpeed: 4 } };
  for (let i = 0; i < cfg.pathLength; i++) cfg.adjacency.push(i < lanes.length ? [{ lane: i, depth: 0 }] : []);
  return Object.assign(cfg, extra || {});
}
const S = 0, M = 1, L = 2;
const car = (c, s) => SJ.makeVehicle(c, s);
const DT = 1 / 60;
// Sends cars in order whenever the road takes one; reports exhaustion when done.
function playInOrder(cfg, specs, maxTime) {
  const model = new SJ.GameModel(cfg), seen = [];
  model.addObserver({ onGameOver: r => seen.push(r) });
  let i = 0, t = 0;
  while (model.result === 'playing' && t < (maxTime || 120)) {
    if (i < specs.length && model.canAccept()) model.accept(specs[i++]);
    if (i >= specs.length) model.setSourceExhausted();
    model.tick(DT); t += DT;
  }
  return { result: model.result, reason: model.loseReason, events: seen };
}
"""


@needs_node
class Supplies(unittest.TestCase):
    def test_scripted_supply_is_finite(self):
        got = run_sj(TINY + """
            const s = new SJ.ScriptedSupply([car(R, S), car(B, L)]), out = [];
            out.push(s.remaining(), s.peek().color); s.pop();
            out.push(s.remaining(), s.peek().color); s.pop();
            out.push(s.exhausted(), s.peek());
            console.log(JSON.stringify(out));
        """)
        self.assertEqual(got, [2, 3, 1, 4, True, None])

    def test_make_vehicle_capacity(self):
        got = run_sj(TINY + "console.log(JSON.stringify([car(G, S), car(G, M).capacity, car(G, L).capacity]))")
        self.assertEqual(got[0], {"color": 0, "size": 0, "capacity": 3})
        self.assertEqual(got[1:], [6, 9])


@needs_node
class Model(unittest.TestCase):
    def test_order_matters_loop_one_slot(self):
        # Green inside, red outside, one slot, looping road: a red car first
        # can never collect and holds the only slot forever.
        got = run_sj(TINY + """
            const lanes = [[G, R], [G, R], [G, R]];
            const opts = { pathMode: 'loop', slots: 1 };
            const bad = playInOrder(tiny('ring', lanes, opts), [car(R, S), car(G, S)]);
            const good = playInOrder(tiny('ring', lanes, opts), [car(G, S), car(R, S)]);
            console.log(JSON.stringify([bad, good]));
        """)
        bad, good = got
        self.assertEqual((bad["result"], bad["reason"]), ("lose", "deadlock"))
        self.assertEqual(bad["events"], ["lose"])
        self.assertEqual(good["result"], "win")
        self.assertEqual(good["events"], ["win"])

    def test_source_exhausted_loses(self):
        got = run_sj(TINY + """
            console.log(JSON.stringify(playInOrder(tiny('ring', [[G], [G], [G], [G], [G], [G]]), [car(G, S)])));
        """)
        self.assertEqual((got["result"], got["reason"]), ("lose", "outOfCars"))

    def test_entry_gap_blocks_a_second_car(self):
        got = run_sj(TINY + """
            const m = new SJ.GameModel(tiny('ring', [[G], [G], [G], [G]]));
            const a = m.accept(car(R, L)), b = m.accept(car(G, L));
            for (let i = 0; i < 20; i++) m.tick(DT);   // 1.33 nodes along: past the 1.2 gap
            console.log(JSON.stringify([a, b, m.canAccept(), m.usedSlots()]));
        """)
        self.assertEqual(got, [True, False, True, 1])


@needs_node
class Sources(unittest.TestCase):
    def test_tap_source_drops_blocked_taps(self):
        got = run_sj(TINY + """
            const cfg = tiny('ring', [[G], [G], [G], [G], [G], [G]], { vehicles: [car(G, S), car(Y, S)] });
            const m = new SJ.GameModel(cfg), src = new SJ.TapSource(new SJ.ScriptedSupply(cfg.vehicles)), out = [];
            for (let i = 0; i < 120; i++) src.tick(DT, m);
            out.push(m.usedSlots());
            src.request(); src.tick(0, m); out.push(m.usedSlots());
            src.request(); src.tick(0, m); src.tick(0, m); out.push(m.usedSlots());   // entry taken: tap dropped
            for (let i = 0; i < 60; i++) m.tick(DT);
            src.tick(0, m); out.push(m.usedSlots());                                  // no replay of the dropped tap
            src.request(); src.tick(0, m); out.push(m.usedSlots(), m.vehicles[1].spec.color);
            console.log(JSON.stringify(out));
        """)
        self.assertEqual(got, [0, 1, 1, 1, 2, 1])

    def test_timed_source_waits_for_interval(self):
        got = run_sj(TINY + """
            const cfg = tiny('ring', [[G], [G], [G], [G], [G], [G]], { vehicles: [car(G, S), car(G, S)] });
            const m = new SJ.GameModel(cfg), src = new SJ.TimedSource(new SJ.ScriptedSupply(cfg.vehicles), 1.2);
            src.tick(DT, m); const first = m.usedSlots();   // the first car goes at once
            for (let i = 0; i < 60; i++) { src.tick(DT, m); m.tick(DT); }
            const at1s = m.usedSlots();
            for (let i = 0; i < 20; i++) { src.tick(DT, m); m.tick(DT); }
            console.log(JSON.stringify([first, at1s, m.usedSlots()]));
        """)
        self.assertEqual(got, [1, 1, 2])

    def test_queue_source_round_robin(self):
        got = run_sj(TINY + """
            const specs = [];
            for (let i = 0; i < 14; i++) specs.push(car(i % 6, i % 3));
            const cfg = tiny('ring', [[G], [G], [G], [G], [G], [G]], { vehicles: specs });
            const m = new SJ.GameModel(cfg), q = new SJ.QueueSource(new SJ.ScriptedSupply(specs), 3), out = [];
            out.push(q.columns[0][0].color, q.columns[1][0].color, q.columns.map(c => c.length), q.supply.remaining());
            q.request(0); q.tick(0, m);
            out.push(m.usedSlots(), q.columns[0].length, q.version);
            console.log(JSON.stringify(out));
        """)
        self.assertEqual(got, [0, 1, [4, 4, 4], 2, 1, 4, 1])

    def test_create_source_by_name(self):
        got = run_sj(TINY + """
            const names = ['button', 'timed', 'queue'].map(source => {
              const cfg = tiny('ring', [[G]], { source, vehicles: [car(G, S)] });
              const s = SJ.createSource(cfg, new SJ.GameModel(cfg));
              return s.constructor.name;
            });
            console.log(JSON.stringify(names));
        """)
        self.assertEqual(got, ["TapSource", "TimedSource", "QueueSource"])


if __name__ == "__main__":
    unittest.main()
