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
            const s = b.sendButton, sh = b.cellAt(s.x + s.w / 2, s.y + s.h / 2);
            console.log(JSON.stringify([qc.every(r => r.w > 60 && r.h > 100), hit, sh, !!q.sendButton]));
        """)
        self.assertTrue(got[0])
        self.assertEqual(got[1], {"kind": "column", "index": 1})
        self.assertEqual(got[2], {"kind": "send"})
        self.assertFalse(got[3])

    def test_path_point_interpolates_and_clamps(self):
        got = run_sj(PRELUDE + """
            const L = SJ.layout(withPath('ring', 'oneway')), a = L.points[2], b = L.points[3], m = L.pathPoint(2.5);
            const end = L.pathPoint(999), last = L.points[L.points.length - 1];
            console.log(JSON.stringify([Math.abs(m.x - (a.x + b.x) / 2) < 1e-6, end.x === last.x && end.y === last.y,
              typeof L.pathAngle(3)]));
        """)
        self.assertEqual(got, [True, True, "number"])


if __name__ == "__main__":
    unittest.main()
