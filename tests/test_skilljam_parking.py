"""Skill Jam's parking lot: tap a car and it drives straight out if its way is
clear and the road can take it."""

import unittest

from sj_harness import needs_node, run_sj

PRELUDE = """
const DT = 1 / 60, G = 0, R = 3, B = 4;
function tinyCfg(extra) {
  const lanes = [[G], [G], [G], [G], [G], [G]];
  const cfg = { name: 'tiny', layout: 'ring', lanes: 6, depth: 1,
    laneConfigs: lanes.map(colors => ({ colors, pushable: true, spawner: null })),
    pathMode: 'oneway', pathLength: 8, adjacency: [], refill: 'shiftAll', supply: 'scripted', vehicles: [],
    slots: 5, sourceInterval: 1.2, seed: 1, source: 'parking', lot: null,
    timing: { moveTime: 0.35, spawnTime: 0.35, vehicleSpeed: 4 } };
  for (let i = 0; i < 8; i++) cfg.adjacency.push(i < 6 ? [{ lane: i, depth: 0 }] : []);
  return Object.assign(cfg, extra || {});
}
function lot(w, h, cars) {
  return { width: w, height: h, cars: cars.map((c, id) =>
    ({ id, skill: c[0], size: SJ.skillSize(c[0]), color: c[1], x: c[2], y: c[3], dir: c[4] })) };
}
"""


@needs_node
class Parking(unittest.TestCase):
    def test_free_car_drives_out(self):
        got = run_sj(PRELUDE + """
            const cfg = tinyCfg({ lot: lot(4, 4, [['Python', G, 0, 0, 'E']]) });
            const m = new SJ.GameModel(cfg), src = SJ.createSource(cfg, m);
            const status = src.check(0, m);
            src.request(0); src.tick(0, m);
            const v = m.vehicles[0];
            console.log(JSON.stringify([src.constructor.name, status, m.vehicles.length, v.spec.skill, v.spec.capacity,
              src.cars.length, src.exhausted()]));
        """)
        self.assertEqual(got, ["ParkingSource", "free", 1, "Python", 6, 0, True])

    def test_blocked_car_stays(self):
        got = run_sj(PRELUDE + """
            const cfg = tinyCfg({ lot: lot(4, 4, [['C#', R, 0, 1, 'E'], ['Java', B, 2, 0, 'S']]) });
            const m = new SJ.GameModel(cfg), src = SJ.createSource(cfg, m);
            const out = [src.check(0, m), src.blocker(0)];
            src.request(0); src.tick(0, m);
            out.push(src.cars.length, m.vehicles.length);
            console.log(JSON.stringify(out));
        """)
        self.assertEqual(got, ["blocked", 1, 2, 0])

    def test_full_road_keeps_car(self):
        got = run_sj(PRELUDE + """
            const cfg = tinyCfg({ slots: 1, lot: lot(4, 4, [['C', G, 0, 0, 'N']]) });
            const m = new SJ.GameModel(cfg), src = SJ.createSource(cfg, m);
            for (let i = 0; i < 20; i++) m.tick(DT);
            m.accept(SJ.makeVehicle(R, 2));
            const status = src.check(0, m);
            src.request(0); src.tick(0, m);
            console.log(JSON.stringify([status, src.cars.length, m.vehicles.length]));
        """)
        self.assertEqual(got, ["full", 1, 1])

    def test_vertical_and_west_paths(self):
        got = run_sj(PRELUDE + """
            const l = lot(4, 4, [['R', R, 2, 1, 'W'], ['C', G, 3, 0, 'N'], ['Unity', B, 1, 2, 'S']]);
            console.log(JSON.stringify([SJ.carPath(l, l.cars[0]), SJ.carPath(l, l.cars[1]), SJ.carPath(l, l.cars[2]),
              SJ.lotCells(l.cars[2])]));
        """)
        self.assertEqual(got, [[[1, 1], [0, 1]], [], [], [[1, 2], [1, 3]]])

    def test_unblocking_order(self):
        got = run_sj(PRELUDE + """
            const cfg = tinyCfg({ lot: lot(4, 4, [['C#', R, 0, 1, 'E'], ['Java', B, 2, 0, 'S']]) });
            const m = new SJ.GameModel(cfg), src = SJ.createSource(cfg, m);
            const before = src.freeCars();
            src.request(1); src.tick(0, m);
            console.log(JSON.stringify([before, src.freeCars(), src.check(0, m) === 'blocked' ? 'road' : src.check(0, m)]));
        """)
        # Right after Java leaves, the entry is still taken, so C# is free but the road is "full" for a moment.
        self.assertEqual(got[0], [1])
        self.assertEqual(got[1], [0])
        self.assertIn(got[2], ["free", "full"])

    def test_gridlock_from_start_loses(self):
        got = run_sj(PRELUDE + """
            const cfg = tinyCfg({ lot: lot(4, 3, [['C', G, 0, 0, 'E'], ['R', R, 1, 0, 'W']]) });
            const m = new SJ.GameModel(cfg), src = SJ.createSource(cfg, m);
            const g = src.gridlocked();
            let t = 0;
            while (m.result === 'playing' && t < 600) { src.tick(DT, m); m.tick(DT); t += DT; }
            console.log(JSON.stringify([g, src.exhausted(), m.result, m.loseReason, t < 1]));
        """)
        self.assertEqual(got, [True, True, "lose", "gridlock", True])

    def test_road_cars_still_finish_after_gridlock(self):
        # One green car gets out; the two left behind block each other. The
        # green car still clears the board, so the level is won.
        got = run_sj(PRELUDE + """
            const cfg = tinyCfg({ lot: lot(4, 3, [['Project management', G, 0, 2, 'E'], ['C', R, 0, 0, 'E'], ['R', R, 1, 0, 'W']]) });
            const m = new SJ.GameModel(cfg), src = SJ.createSource(cfg, m);
            src.request(0);
            let t = 0;
            while (m.result === 'playing' && t < 600) { src.tick(DT, m); m.tick(DT); t += DT; }
            console.log(JSON.stringify([m.result, src.cars.length]));
        """)
        self.assertEqual(got, ["win", 2])


if __name__ == "__main__":
    unittest.main()
