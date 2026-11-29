"""Skill Jam levels: the JSON format, the skills table, the built-in levels,
and the rules played on the real Ring and Lane boards."""

import unittest

from sj_harness import needs_node, run_sj

PRELUDE = """
const DT = 1 / 60;
const G = 0, Y = 1, R = 3;
function cfgOf(name, path, extra) {
  const doc = SJ.parseLevel(SJ.BUILTIN_LEVELS[name]).doc;
  return Object.assign(SJ.makeConfig(Object.assign({}, doc, { path })), extra || {});
}
function runTimed(cfg, maxTime) {
  const m = new SJ.GameModel(cfg), src = new SJ.TimedSource(SJ.makeSupply(cfg, m), cfg.sourceInterval);
  let t = 0;
  // Sim time is a 32-bit float like the rules' own clocks.
  while (m.result === 'playing' && t < maxTime) { src.tick(DT, m); m.tick(DT); t = Math.fround(t + Math.fround(DT)); }
  return { result: m.result, reason: m.loseReason, time: Math.round(t * 10) / 10, slotsOk: m.usedSlots() <= m.totalSlots() };
}
function recorder() {
  const r = { removed: 0, left: 0, departed: [] };
  r.onFruitRemoved = () => r.removed++;
  r.onVehicleLeft = d => { r.left++; r.departed.push(d); };
  return r;
}
function errorOf(input) {
  try { const r = SJ.parseLevel(input); return r.error || null; } catch (e) { return 'THREW: ' + e.message; }
}
"""


@needs_node
class Format(unittest.TestCase):
    def test_round_trip_is_stable(self):
        got = run_sj(PRELUDE + """
            console.log(JSON.stringify(Object.keys(SJ.BUILTIN_LEVELS).map(k => {
              const a = SJ.levelToJson(SJ.parseLevel(SJ.BUILTIN_LEVELS[k]).doc);
              return SJ.levelToJson(SJ.parseLevel(a).doc) === a;
            })))
        """)
        self.assertTrue(got and all(got))

    def test_minimal_level_reads(self):
        got = run_sj(PRELUDE + """
            const d = SJ.parseLevel('{"layout": "ring", "board": ["G.", "YY"]}').doc, c = SJ.makeConfig(d);
            console.log(JSON.stringify([c.lanes, c.depth, d.slots, d.scripts.loop, d.path, d.source, d.supply, d.lot]));
        """)
        self.assertEqual(got, [2, 2, 5, "", "oneway", "button", "scripted", None])

    def test_lane_level_shape(self):
        got = run_sj(PRELUDE + """
            const d = SJ.parseLevel(SJ.BUILTIN_LEVELS.lane).doc, c = SJ.makeConfig(d);
            console.log(JSON.stringify([c.lanes, c.depth, d.spawners.length, d.scripts.oneway.slice(0, 8), d.source]));
        """)
        self.assertEqual(got, [16, 4, 6, "OM YM GM", "button"])

    def test_road_geometry(self):
        got = run_sj(PRELUDE + """
            const r1 = cfgOf('ring', 'oneway'), r2 = cfgOf('ring', 'loop'), l1 = cfgOf('lane', 'oneway'), l2 = cfgOf('lane', 'loop');
            console.log(JSON.stringify([r1.pathLength, r1.adjacency[1], r2.pathLength, r2.adjacency[0],
              l1.pathLength, l1.adjacency[1], l1.adjacency[18], l2.adjacency[0], l2.adjacency[17]]));
        """)
        self.assertEqual(got, [17, [{"lane": 0, "depth": 0}], 19, [{"lane": 0, "depth": 0}],
                               20, [{"lane": 0, "depth": 0}], [{"lane": 8, "depth": 0}],
                               [{"lane": 0, "depth": 0}], [{"lane": 8, "depth": 0}]])

    def test_lot_round_trip_and_config(self):
        got = run_sj(PRELUDE + """
            const src = { layout: 'ring', board: ['GG', 'RR'], source: 'parking',
              lot: { width: 4, height: 3, cars: [{ skill: 'Python', color: 'G', x: 0, y: 1, dir: 'E' },
                                                 { skill: 'C#', color: 'R', x: 3, y: 0, dir: 'S' }] } };
            const d = SJ.parseLevel(src).doc, json = SJ.levelToJson(d);
            const again = SJ.levelToJson(SJ.parseLevel(json).doc), c = SJ.makeConfig(d);
            console.log(JSON.stringify([json === again, json.indexOf('"lot": {"width": 4, "height": 3, "cars": [') >= 0,
              c.lot.cars[0], c.source]));
        """)
        self.assertTrue(got[0])
        self.assertTrue(got[1])
        self.assertEqual(got[2], {"id": 0, "skill": "Python", "size": 1, "color": 0, "x": 0, "y": 1, "dir": "E"})
        self.assertEqual(got[3], "parking")

    def test_scripts_round_trip(self):
        got = run_sj(PRELUDE + """
            const s = SJ.scriptFromString('GL  YM\\nRS'), back = SJ.scriptToString(s.script);
            console.log(JSON.stringify([s.script.map(v => [v.color, v.size, v.capacity]), back, SJ.scriptFromString('GX').error]));
        """)
        self.assertEqual(got[0], [[0, 2, 9], [1, 1, 6], [3, 0, 3]])
        self.assertEqual(got[1], "GL YM RS")
        self.assertIn('bad vehicle "GX"', got[2])

    def test_level_key_ignores_name(self):
        got = run_sj(PRELUDE + """
            const a = SJ.parseLevel(SJ.BUILTIN_LEVELS.ring).doc;
            const b = Object.assign({}, a, { name: 'Renamed' });
            const c = Object.assign({}, a, { board: a.board.map((r, i) => i ? r : 'P' + r.slice(1)) });
            console.log(JSON.stringify([SJ.levelKey(a) === SJ.levelKey(b), SJ.levelKey(a) === SJ.levelKey(c), SJ.countStones(a)]));
        """)
        self.assertEqual(got, [True, False, 60])


@needs_node
class Labels(unittest.TestCase):
    def test_scripted_cars_get_skill_labels(self):
        # Each size cycles through its own skills, so labels stay put from queue to road.
        got = run_sj(PRELUDE + """
            const c = SJ.makeConfig(SJ.parseLevel({ layout: 'ring', board: ['GG'], scripts: { oneway: 'GS GS GM GL GS' } }).doc);
            console.log(JSON.stringify(c.vehicles.map(v => v.skill)));
        """)
        self.assertEqual(got, ["C", "R", "Unity", "Linux shell", "C#"])

    def test_endless_cars_get_skill_labels(self):
        got = run_sj(PRELUDE + """
            const cfg = cfgOf('ring', 'oneway', { supply: 'endless' }), m = new SJ.GameModel(cfg), s = SJ.makeSupply(cfg, m);
            const a = s.peek(); s.pop(); const b = s.peek();
            console.log(JSON.stringify([typeof a.skill, SJ.skillSize(a.skill) === a.size, SJ.skillSize(b.skill) === b.size]));
        """)
        self.assertEqual(got, ["string", True, True])

    def test_lot_car_spec_carries_its_id(self):
        got = run_sj(PRELUDE + """
            const cfg = SJ.makeConfig(SJ.parseLevel({ layout: 'ring', board: ['GGG'], source: 'parking',
              lot: { width: 3, height: 3, cars: [{ skill: 'C', color: 'G', x: 1, y: 1, dir: 'N' }] } }).doc);
            const m = new SJ.GameModel(cfg), src = SJ.createSource(cfg, m);
            src.request(0); src.tick(0, m);
            console.log(JSON.stringify(m.vehicles[0].spec.lotCar));
        """)
        self.assertEqual(got, 0)


@needs_node
class Smoke(unittest.TestCase):
    def test_parking_level_without_lot_gets_an_empty_one(self):
        got = run_sj(PRELUDE + """
            console.log(JSON.stringify(SJ.parseLevel({ layout: 'ring', board: ['GG'], source: 'parking' }).doc.lot));
        """)
        self.assertEqual(got, {"width": 6, "height": 6, "cars": []})

    def test_every_source_runs_from_a_minimal_level(self):
        # parse -> config -> source -> model ticks, for every car source, from the smallest file.
        got = run_sj(PRELUDE + """
            const out = {};
            ['button', 'timed', 'queue', 'parking'].forEach(source => {
              try {
                const doc = SJ.parseLevel({ layout: 'ring', board: ['GGGG'], source, scripts: { oneway: 'GS GS' } }).doc;
                const cfg = SJ.makeConfig(doc), m = new SJ.GameModel(cfg), src = SJ.createSource(cfg, m);
                for (let i = 0; i < 600 && m.result === 'playing'; i++) {
                  if (src.request) src.request(source === 'queue' ? 0 : source === 'parking' ? 0 : undefined);
                  src.tick(DT, m); m.tick(DT);
                }
                out[source] = m.result;
              } catch (e) { out[source] = 'THREW: ' + e.message; }
            });
            console.log(JSON.stringify(out));
        """)
        for source, result in got.items():
            with self.subTest(source=source):
                self.assertNotIn("THREW", result)


@needs_node
class Rejects(unittest.TestCase):
    CASES = [
        ("bad_layout", '{"layout": "hex", "board": ["GG"]}', '"layout"'),
        ("bad_colour", '{"layout": "ring", "board": ["GX"]}', "bad color letter 'X'"),
        ("unequal_rings", '{"layout": "ring", "board": ["GGG", "GG"]}', "same length"),
        ("odd_lanes", '{"layout": "lane", "board": ["GG", "GG", "GG"]}', "even number"),
        ("spawner_range", '{"layout": "lane", "board": ["GG", "GG"], "spawners": [{"lane": 5, "pool": "B"}]}', "out of range"),
        ("bad_script", '{"layout": "ring", "board": ["GG"], "scripts": {"loop": "GL GX"}}', 'bad vehicle "GX"'),
        ("unknown_skill", '{"layout": "ring", "board": ["GG"], "lot": {"width": 4, "height": 4, "cars": [{"skill": "Rust", "color": "G", "x": 0, "y": 0, "dir": "E"}]}}', 'unknown skill "Rust"'),
        ("car_outside", '{"layout": "ring", "board": ["GG"], "lot": {"width": 4, "height": 4, "cars": [{"skill": "Python", "color": "G", "x": 3, "y": 0, "dir": "E"}]}}', "car 0 is outside the lot"),
        ("cars_overlap", '{"layout": "ring", "board": ["GG"], "lot": {"width": 4, "height": 4, "cars": [{"skill": "Python", "color": "G", "x": 0, "y": 0, "dir": "E"}, {"skill": "C", "color": "R", "x": 1, "y": 0, "dir": "N"}]}}', "cars 0 and 1 overlap"),
        ("bad_dir", '{"layout": "ring", "board": ["GG"], "lot": {"width": 4, "height": 4, "cars": [{"skill": "C", "color": "G", "x": 0, "y": 0, "dir": "Q"}]}}', '"dir" must be N, E, S or W'),
        ("ring_too_big", '{"layout": "ring", "board": ["' + "G" * 31 + '"]}', "at most 30"),
        ("lot_too_big", '{"layout": "ring", "board": ["GG"], "lot": {"width": 40, "height": 4, "cars": []}}', "lot"),
        ("not_object", "[1, 2]", "JSON object"),
        ("broken_json", '{"layout": "ring", "board": ["GG"', "JSON syntax error"),
        ("wrong_types", '{"layout": "ring", "board": "GG", "slots": "five"}', '"slots"'),   # reported in field order
        ("null_input", "null", "JSON object"),
    ]

    def test_rejects_with_readable_errors(self):
        import json
        got = run_sj(PRELUDE + "console.log(JSON.stringify(" + json.dumps([c[1] for c in self.CASES]) + ".map(errorOf)))")
        for (name, _, part), error in zip(self.CASES, got):
            with self.subTest(case=name):
                self.assertIsNotNone(error)
                self.assertNotIn("THREW", error)
                self.assertIn(part, error)


@needs_node
class Skills(unittest.TestCase):
    def test_skill_sizes(self):
        got = run_sj(PRELUDE + "console.log(JSON.stringify(['C#', 'Python', 'Project management', 'Rust'].map(SJ.skillSize)))")
        self.assertEqual(got, [0, 1, 2, -1])

    def test_skill_sizes_follow_name_length(self):
        # The user's rule: a skill's car is as long as its name.
        got = run_sj(PRELUDE + "console.log(JSON.stringify(SJ.SKILLS))")
        self.assertEqual(len(got), 20)
        for s in got:
            with self.subTest(skill=s["name"]):
                n = len(s["name"])
                self.assertEqual(s["size"], 0 if n <= 3 else 1 if n <= 6 else 2)
        zh = {s["name"]: s["zh"] for s in got}
        self.assertEqual(zh["Project management"], "项目管理")
        self.assertEqual(zh["Robotics (basic)"], "机器人（基础）")


@needs_node
class RealBoards(unittest.TestCase):
    def test_levels_win_with_their_car_lists(self):
        got = run_sj(PRELUDE + """
            console.log(JSON.stringify([['ring', 'loop'], ['ring', 'oneway'], ['lane', 'loop'], ['lane', 'oneway']]
              .map(([n, p]) => runTimed(cfgOf(n, p), 300))));
        """)
        self.assertEqual([g["result"] for g in got], ["win"] * 4)
        self.assertTrue(all(g["slotsOk"] for g in got))
        self.assertEqual([g["time"] for g in got], [20.3, 21.6, 32.5, 32.1])

    def test_endless_supply_peek_stable_and_clears(self):
        got = run_sj(PRELUDE + """
            const cfg = cfgOf('ring', 'oneway', { supply: 'endless' }), m = new SJ.GameModel(cfg), s = SJ.makeSupply(cfg, m);
            const a = s.peek(), b = s.peek();
            const runs = [['ring', 'loop'], ['ring', 'oneway'], ['lane', 'loop'], ['lane', 'oneway']]
              .map(([n, p]) => runTimed(cfgOf(n, p, { supply: 'endless' }), 600).result);
            console.log(JSON.stringify([s.exhausted(), s.remaining(), a === b, a.color, runs]));
        """)
        self.assertEqual(got[:3], [False, -1, True])
        self.assertIn(got[3], [0, 1])          # the inner ring is only green and yellow
        self.assertEqual(got[4], ["win"] * 4)

    def test_loop_deadlock_with_red_cars(self):
        got = run_sj(PRELUDE + """
            const cfg = cfgOf('ring', 'loop'); cfg.vehicles = [0, 1, 2, 3, 4].map(() => SJ.makeVehicle(R, 2));
            console.log(JSON.stringify(runTimed(cfg, 300)));
        """)
        self.assertEqual((got["result"], got["reason"]), ("lose", "deadlock"))

    def test_loop_vehicle_circles_until_full(self):
        got = run_sj(PRELUDE + """
            const cfg = cfgOf('ring', 'loop'), m = new SJ.GameModel(cfg), r = recorder();
            m.addObserver(r);
            m.accept(SJ.makeVehicle(R, 0));
            for (let i = 0; i < 60 * 15; i++) m.tick(DT);
            const early = [r.left, m.usedSlots()];
            m.accept(SJ.makeVehicle(G, 0));
            let t = 0;
            while (r.left === 0 && t < 30) { m.tick(DT); t += DT; }
            const d = r.departed[0];
            console.log(JSON.stringify([early, r.left, d.load >= d.spec.capacity, d.spec.color, t < m.exitPos() / cfg.timing.vehicleSpeed]));
        """)
        self.assertEqual(got, [[0, 1], 1, True, 0, True])

    def test_unfilled_vehicle_leaves_at_exit(self):
        got = run_sj(PRELUDE + """
            const cfg = cfgOf('ring', 'oneway'), m = new SJ.GameModel(cfg), r = recorder();
            m.addObserver(r);
            const a = m.accept(SJ.makeVehicle(R, 2)), b = m.accept(SJ.makeVehicle(G, 2));
            let t = 0;
            while (r.left === 0 && t < 30) { m.tick(DT); t += DT; }
            const d = r.departed[0];
            console.log(JSON.stringify([a, b, r.left, m.usedSlots(), t <= m.exitPos() / cfg.timing.vehicleSpeed + 2 * DT,
              d.spec.color, d.spec.size, d.load, m.result]));
        """)
        self.assertEqual(got, [True, False, 1, 0, True, 3, 2, 0, "playing"])

    def test_full_vehicle_drives_to_exit(self):
        got = run_sj(PRELUDE + """
            const cfg = cfgOf('ring', 'oneway'), m = new SJ.GameModel(cfg), r = recorder();
            m.addObserver(r);
            m.accept(SJ.makeVehicle(G, 0));
            let t = 0;
            while (r.left === 0 && t < 30) { m.tick(DT); t += DT; }
            console.log(JSON.stringify([r.removed, r.departed[0].load, t >= m.exitPos() / cfg.timing.vehicleSpeed - DT]));
        """)
        self.assertEqual(got, [3, 3, True])

    def test_source_exhausted_loses_both_paths(self):
        got = run_sj(PRELUDE + """
            console.log(JSON.stringify(['loop', 'oneway'].map(p => {
              const cfg = cfgOf('ring', p); cfg.vehicles = [SJ.makeVehicle(G, 2)];
              return runTimed(cfg, 300).result;
            })));
        """)
        self.assertEqual(got, ["lose", "lose"])

    def test_determinism(self):
        got = run_sj(PRELUDE + """
            const a = runTimed(cfgOf('lane', 'oneway'), 300).time, b = runTimed(cfgOf('lane', 'oneway'), 300).time;
            const c = runTimed(cfgOf('lane', 'loop', { supply: 'endless' }), 600).time;
            const d = runTimed(cfgOf('lane', 'loop', { supply: 'endless' }), 600).time;
            console.log(JSON.stringify([a === b, c === d]));
        """)
        self.assertEqual(got, [True, True])


if __name__ == "__main__":
    unittest.main()
