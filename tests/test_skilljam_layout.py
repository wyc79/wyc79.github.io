"""Skill Jam's stage geometry: where the road, stones and car area go."""

import unittest

from sj_harness import needs_node, run_sj

PRELUDE = """
function cfgFrom(level) { const p = SJ.parseLevel(level); if (p.error) throw new Error(p.error); return SJ.makeConfig(p.doc); }
function withPath(name, path, extra) { return cfgFrom(Object.assign({}, SJ.BUILTIN_LEVELS[name], { path }, extra || {})); }
const LOT = { width: 6, height: 6, cars: [{ skill: 'Python', color: 'G', x: 0, y: 0, dir: 'E' }] };
function cells(cfg) { const out = []; for (let l = 0; l < cfg.lanes; l++) for (let d = 0; d < cfg.depth; d++) out.push({ lane: l, depth: d }); return out; }
function inside(L, x, y, r) { return x - r >= 0 && y - r >= 0 && x + r <= L.width && y + r <= L.height; }
function audit(cfg) {
  const L = SJ.layout(cfg), bad = [];
  cells(cfg).forEach(c => {
    const p = L.cellPos(c), r = L.cellRadius(c);
    if (!inside(L, p.x, p.y, r)) bad.push('outside ' + c.lane + ',' + c.depth);
    const hit = L.cellAt(p.x, p.y);
    if (!hit || hit.kind !== 'board' || hit.lane !== c.lane || hit.depth !== c.depth) bad.push('cellAt ' + c.lane + ',' + c.depth);
  });
  L.points.forEach((p, i) => { if (!inside(L, p.x, p.y, 0)) bad.push('road ' + i); });
  const area = r => r && (!inside(L, r.x, r.y, 0) || !inside(L, r.x + r.w, r.y + r.h, 0) || r.y < L.boardBottom);
  if (area(L.row)) bad.push('row');
  if (L.queueColumn && [0, 1, 2].some(i => area(L.queueColumn(i)))) bad.push('queue');
  if (L.lot) {
    if (!inside(L, L.lot.x, L.lot.y, 0) || !inside(L, L.lot.x + L.lot.cell * L.lot.width, L.lot.y + L.lot.cell * L.lot.height, 0)) bad.push('lot');
    for (let y = 0; y < L.lot.height; y++) for (let x = 0; x < L.lot.width; x++) {
      const r = L.lotCellRect(x, y), hit = L.cellAt(r.x + r.w / 2, r.y + r.h / 2);
      if (!hit || hit.kind !== 'lot' || hit.x !== x || hit.y !== y) bad.push('lot cellAt ' + x + ',' + y);
    }
  }
  return { bad, L };
}
"""


@needs_node
class Layout(unittest.TestCase):
    def test_path_points_match_path_length(self):
        got = run_sj(PRELUDE + """
            const out = [];
            ['ring', 'lane'].forEach(n => ['oneway', 'loop'].forEach(p => {
              const cfg = withPath(n, p); out.push([SJ.layout(cfg).points.length, cfg.pathLength]);
            }));
            console.log(JSON.stringify(out));
        """)
        for pts, length in got:
            self.assertEqual(pts, length)

    def test_builtins_fit_and_hit_test(self):
        got = run_sj(PRELUDE + """
            const out = {};
            ['ring', 'lane'].forEach(n => ['oneway', 'loop'].forEach(p => {
              out[n + '-' + p] = audit(withPath(n, p)).bad;
              out[n + '-' + p + '-parking'] = audit(withPath(n, p, { source: 'parking', lot: LOT })).bad;
            }));
            console.log(JSON.stringify(out));
        """)
        for name, bad in got.items():
            with self.subTest(level=name):
                self.assertEqual(bad, [])

    def test_extreme_boards_fit(self):
        got = run_sj(PRELUDE + """
            const levels = {
              tinyRing: { layout: 'ring', board: ['GG'] },
              tallRing: { layout: 'ring', board: ['GGGG', 'GGGG', 'GGGG', 'GGGG', 'GGGG', 'GGGG', 'GGGG', 'GGGG'] },
              wideRing: { layout: 'ring', board: ['G'.repeat(30)] },
              bigLane: { layout: 'lane', board: Array(24).fill('G'.repeat(10)) },
              tinyLane: { layout: 'lane', board: ['G', 'G'] },
              bigLot: { layout: 'ring', board: ['GGG'], source: 'parking', lot: { width: 10, height: 10, cars: [] } },
              smallLot: { layout: 'ring', board: ['GGG'], source: 'parking', lot: { width: 3, height: 3, cars: [] } },
              queue: { layout: 'ring', board: ['GGG'], source: 'queue' },
              button: { layout: 'ring', board: ['GGG'], source: 'button' }
            };
            const out = {};
            Object.keys(levels).forEach(k => { out[k] = audit(cfgFrom(levels[k])).bad; });
            console.log(JSON.stringify(out));
        """)
        for name, bad in got.items():
            with self.subTest(level=name):
                self.assertEqual(bad, [])

    def test_lot_below_board_and_entry_on_road(self):
        got = run_sj(PRELUDE + """
            const cfg = withPath('ring', 'oneway', { source: 'parking', lot: LOT }), L = SJ.layout(cfg);
            let maxY = 0;
            cells(cfg).forEach(c => { maxY = Math.max(maxY, L.cellPos(c).y + L.cellRadius(c)); });
            const p0 = L.pathPoint(0);
            console.log(JSON.stringify([L.lot.y > maxY, L.width, L.lotEntry.x === p0.x && L.lotEntry.y === p0.y, L.height > L.lot.y]));
        """)
        self.assertEqual(got, [True, 720, True, True])

    def test_source_areas(self):
        got = run_sj(PRELUDE + """
            const q = SJ.layout(withPath('ring', 'oneway')), b = SJ.layout(withPath('lane', 'oneway'));
            const qc = [0, 1, 2].map(i => q.queueColumn(i));
            const hit = q.cellAt(qc[1].x + qc[1].w / 2, qc[1].y + 10);
            const r = b.row, rh = b.cellAt(r.x + 4, r.y + r.h / 2);
            console.log(JSON.stringify([qc.every(r => r.w > 60 && r.h > 100), hit, rh, !!q.row, 'sendButton' in b]));
        """)
        self.assertTrue(got[0])
        self.assertEqual(got[1], {"kind": "column", "index": 1})
        self.assertEqual(got[2], {"kind": "row"})
        self.assertFalse(got[3])
        self.assertFalse(got[4])                       # no SEND CAR button: you pick from the row

    def test_row_boxes_show_car_sizes(self):
        got = run_sj(PRELUDE + """
            const L = SJ.layout(withPath('lane', 'oneway')), r = L.row;
            const five = L.rowBoxes([0, 0, 0, 0, 0]), two = L.rowBoxes([2, 2]), mix = L.rowBoxes([0, 1, 2]);
            const end = bs => bs[bs.length - 1].x + bs[bs.length - 1].w;
            const inRow = bs => bs.every(b => b.x >= r.x - 1e-6 && b.x + b.w <= r.x + r.w + 1e-6 && b.y >= r.y && b.y + b.h <= r.y + r.h);
            const apart = bs => bs.every((b, i) => !i || b.x > bs[i - 1].x + bs[i - 1].w);
            console.log(JSON.stringify([Math.abs(end(five) - (r.x + r.w)) < 1e-6, Math.abs(end(two) - (r.x + r.w)) < 1e-6,
              mix[0].w < mix[1].w && mix[1].w < mix[2].w, inRow(five) && inRow(two) && inRow(mix), apart(five) && apart(mix),
              L.rowAt(mix[1].x + 2, mix[1].y + 2, [0, 1, 2]), L.rowAt(end(mix) + 5, mix[0].y + 2, [0, 1, 2])]));
        """)
        # A full row of short cars and a row of two long ones both fill the width exactly.
        self.assertEqual(got, [True, True, True, True, True, 1, -1])

    def test_queue_boxes_show_car_sizes(self):
        got = run_sj(PRELUDE + """
            const L = SJ.layout(withPath('ring', 'oneway')), col = L.queueColumn(1);
            const big = L.queueBoxes(1, [2, 2, 2, 2]), mix = L.queueBoxes(1, [0, 1, 2, 0]);
            const inCol = bs => bs.every(b => b.x >= col.x && b.x + b.w <= col.x + col.w && b.y >= col.y - 1e-6 && b.y + b.h <= col.y + col.h + 1e-6);
            const apart = bs => bs.every((b, i) => !i || b.y > bs[i - 1].y + bs[i - 1].h);
            console.log(JSON.stringify([inCol(big) && inCol(mix), apart(big) && apart(mix),
              mix[0].h < mix[1].h && mix[1].h < mix[2].h, mix[3].h === mix[0].h,
              mix[3].y + mix[3].h < col.y + col.h - 50]));
        """)
        # Four long cars fill a column; shorter cars leave part of it empty.
        self.assertEqual(got, [True, True, True, True, True])

    def test_path_point_interpolates_and_clamps(self):
        got = run_sj(PRELUDE + """
            const L = SJ.layout(withPath('ring', 'oneway')), a = L.points[2], b = L.points[3], m = L.pathPoint(2.5);
            const end = L.pathPoint(999), last = L.points[L.points.length - 1];
            console.log(JSON.stringify([Math.abs(m.x - (a.x + b.x) / 2) < 1e-6, end.x === last.x && end.y === last.y,
              typeof L.pathAngle(3)]));
        """)
        self.assertEqual(got, [True, True, "number"])


@needs_node
class StoneShapes(unittest.TestCase):
    """Every stone is a pebble, each a little different (seeded by its id, so
    it never flickers). Colour-blind mode gives each colour its own shape."""

    SHAPES = """
        const shapes = [];
        for (const cb of [false, true]) for (let c = 0; c < 6; c++) for (let seed = 1; seed <= 40; seed++)
          shapes.push({ c, seed, cb, s: SJ.stoneShape(c, seed, cb) });
        const longAxis = s => { let best = s.points[0]; s.points.forEach(p => { if (Math.hypot(...p) > Math.hypot(...best)) best = p; });
          return ((Math.atan2(best[1], best[0]) * 180 / Math.PI) + 360) % 180; };
    """

    def test_every_colour_is_a_pebble(self):
        got = run_sj(self.SHAPES + """
            console.log(JSON.stringify(shapes.filter(x => !x.cb).every(x => x.s.points.length === 10 && x.s.smooth)));
        """)
        self.assertTrue(got)

    def test_pebbles_lie_every_which_way(self):
        # Long axes spread round the half-turn, not all lying flat.
        got = run_sj(self.SHAPES + """
            const axes = shapes.filter(x => !x.cb && x.c === 1).map(x => longAxis(x.s));
            console.log(JSON.stringify([Math.min(...axes), Math.max(...axes)]));
        """)
        self.assertGreater(got[1] - got[0], 120)

    def test_colour_blind_mode_has_one_shape_per_colour(self):
        got = run_sj(self.SHAPES + """
            console.log(JSON.stringify([0, 1, 2, 3, 4, 5].map(c => { const s = SJ.stoneShape(c, 1, true); return [s.points.length, s.smooth]; })));
        """)
        # triangle, diamond, square, round pebble, hexagon, octagon
        self.assertEqual(got, [[3, False], [4, False], [4, False], [10, True], [6, False], [8, False]])

    def test_square_and_diamond_keep_their_orientation(self):
        # Corner angles: a square's first corner sits near 45 degrees, a diamond's near 90 (straight down).
        got = run_sj(self.SHAPES + """
            const ang = s => { const p = s.points[0]; return Math.atan2(p[1], p[0]) * 180 / Math.PI; };
            const sq = shapes.filter(x => x.cb && x.c === 2).map(x => ang(x.s)), di = shapes.filter(x => x.cb && x.c === 1).map(x => ang(x.s));
            console.log(JSON.stringify([Math.min(...sq), Math.max(...sq), Math.min(...di), Math.max(...di)]));
        """)
        self.assertGreater(got[0], 30)
        self.assertLess(got[1], 60)
        self.assertGreater(got[2], 75)
        self.assertLess(got[3], 105)

    def test_same_seed_same_stone_and_seeds_differ(self):
        got = run_sj(self.SHAPES + """
            const same = shapes.every(x => JSON.stringify(SJ.stoneShape(x.c, x.seed, x.cb)) === JSON.stringify(x.s));
            const distinct = [false, true].map(cb => [0, 1, 2, 3, 4, 5].map(c =>
              new Set(shapes.filter(x => x.cb === cb && x.c === c).map(x => JSON.stringify(x.s))).size));
            console.log(JSON.stringify([same, distinct]));
        """)
        self.assertTrue(got[0])
        self.assertEqual(got[1], [[40] * 6, [40] * 6])

    def test_stones_stay_inside_their_cell(self):
        # Unit radius: no corner pokes far past the cell (triangles reach a little further
        # to look as big as the rest), none collapses toward the middle.
        got = run_sj(self.SHAPES + """
            let lo = 9, hi = 0;
            shapes.forEach(x => x.s.points.forEach(p => { const r = Math.hypot(p[0], p[1]); lo = Math.min(lo, r); hi = Math.max(hi, r); }));
            console.log(JSON.stringify([lo, hi]));
        """)
        self.assertGreater(got[0], 0.6)
        self.assertLessEqual(got[1], 1.2)

    def test_no_seed_draws_the_plain_shape(self):
        # Badges on cars and the editor's swatches use the shape without the jitter.
        got = run_sj("""
            const sq = SJ.stoneShape(2, null, true).points;
            console.log(JSON.stringify([sq.map(p => Math.round(Math.atan2(p[1], p[0]) * 180 / Math.PI)),
              new Set(sq.map(p => Math.hypot(p[0], p[1]).toFixed(9))).size]));
        """)
        self.assertEqual(got, [[45, 135, -135, -45], 1])

    def test_stone_path_for_svg_and_canvas(self):
        got = run_sj("""
            const round = SJ.stonePath(SJ.stoneShape(0, 3), 10), tri = SJ.stonePath(SJ.stoneShape(0, null, true), 10);
            console.log(JSON.stringify([round[0], /Q/.test(round), /L/.test(round), tri[0], (tri.match(/L/g) || []).length, tri.slice(-1)]));
        """)
        self.assertEqual(got, ["M", True, False, "M", 2, "Z"])


@needs_node
class Ground(unittest.TestCase):
    def test_ring_ground_covers_every_stone(self):
        # The fan behind a ring reaches past the end stones, out to the outer ring's edge.
        got = run_sj(PRELUDE + """
            const levels = [SJ.BUILTIN_LEVELS.default, SJ.BUILTIN_LEVELS.ring,
              { layout: 'ring', board: ['GGGG', 'GGGG', 'GGGG', 'GGGG', 'GGGG', 'GGGG', 'GGGG', 'GGGG'] },
              { layout: 'ring', board: ['G'.repeat(30), 'G'.repeat(30)] }, { layout: 'ring', board: ['GG'] }];
            const bad = [];
            levels.forEach((lv, k) => {
              const cfg = cfgFrom(lv), L = SJ.layout(cfg), g = L.ground[0];
              cells(cfg).forEach(c => {
                const p = L.cellPos(c), r = L.cellRadius(c), d = Math.hypot(p.x - g.x, p.y - g.y);
                const a = Math.atan2(-(p.y - g.y), p.x - g.x), half = Math.asin(Math.min(1, r / d));
                let ang = a; if (ang < g.a1 - 1e-9) ang += 2 * Math.PI;   // the fan runs from a0 down to a1
                if (d - r < g.r0 - 1e-6 || d + r > g.r1 + 1e-6) bad.push(k + ' radial ' + c.lane + ',' + c.depth);
                if (ang + half > g.a0 + 1e-6 || ang - half < g.a1 - 1e-6) bad.push(k + ' angle ' + c.lane + ',' + c.depth);
              });
              // ... and the fan itself stays on the stage, above the car area.
              for (let t = 0; t <= 60; t++) {
                const a = g.a0 + (g.a1 - g.a0) * t / 60;
                [g.r0, g.r1].forEach(r => {
                  const x = g.x + Math.cos(a) * r, y = g.y - Math.sin(a) * r;
                  if (x < 0 || x > L.width || y < 0 || y > L.boardBottom + 1) bad.push(k + ' fan off stage');
                });
              }
            });
            console.log(JSON.stringify(Array.from(new Set(bad))));
        """)
        self.assertEqual(got, [])


if __name__ == "__main__":
    unittest.main()
