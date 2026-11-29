"""Skill Jam's editing operations: every edit returns a new level and never
changes the one it was given."""

import unittest

from sj_harness import needs_node, run_sj

PRELUDE = """
const ringDoc = SJ.parseLevel({ layout: 'ring', board: ['GG', 'YY'] }).doc;
const laneDoc = SJ.parseLevel({ layout: 'lane', board: ['GG', 'YY'], spawners: [{ lane: 1, pool: 'B' }], fixedLanes: [1] }).doc;
const parkDoc = SJ.parseLevel({ layout: 'ring', board: ['GG'], source: 'parking', lot: { width: 4, height: 4, cars: [] } }).doc;
const freeze = d => JSON.stringify(d);
"""


@needs_node
class Board(unittest.TestCase):
    def test_paint_and_resize_keep_colours_ring(self):
        got = run_sj(PRELUDE + """
            const before = freeze(ringDoc);
            const a = SJ.editPaint(ringDoc, { lane: 1, depth: 0 }, 'R');
            const b = SJ.editResize(a, 3, 3);
            const c = SJ.editResize(b, 2, 1);
            console.log(JSON.stringify([a.board, b.board, c.board, freeze(ringDoc) === before]));
        """)
        self.assertEqual(got, [["GR", "YY"], ["GR.", "YY.", "..."], ["GR"], True])

    def test_paint_and_resize_keep_colours_lane(self):
        got = run_sj(PRELUDE + """
            const a = SJ.editPaint(laneDoc, { lane: 1, depth: 1 }, 'R');
            const b = SJ.editResize(a, 2, 3);
            console.log(JSON.stringify([a.board, b.board, b.spawners.map(s => s.lane), b.fixedLanes]));
        """)
        # One row per side becomes two: the right side's lane 1 moves to lane 2.
        self.assertEqual(got, [["GG", "YR"], ["GG.", "...", "YR.", "..."], [2], [2]])

    def test_resize_drops_spawners_that_fall_off(self):
        got = run_sj(PRELUDE + """
            const big = SJ.parseLevel({ layout: 'lane', board: ['G', 'G', 'G', 'G'], spawners: [{ lane: 1, pool: 'B' }, { lane: 3, pool: 'B' }] }).doc;
            console.log(JSON.stringify(SJ.editResize(big, 1, 1).spawners.map(s => s.lane)));
        """)
        self.assertEqual(got, [])

    def test_set_layout_switches_to_a_fresh_board(self):
        got = run_sj(PRELUDE + """
            const lane = SJ.editSetLayout(ringDoc, 'lane'), ring = SJ.editSetLayout(lane, 'ring');
            console.log(JSON.stringify([lane.layout, lane.board.length, lane.board[0].length, ring.layout, ring.board.length, ring.board[0].length,
              SJ.parseLevel(lane).error || null, SJ.parseLevel(ring).error || null]));
        """)
        self.assertEqual(got, ["lane", 16, 4, "ring", 4, 15, None, None])


@needs_node
class Lot(unittest.TestCase):
    def test_place_car_rejects_overlap_and_out_of_lot(self):
        got = run_sj(PRELUDE + """
            const out = SJ.editPlaceCar(parkDoc, { skill: 'Python', color: 'G', x: 3, y: 0, dir: 'E' });
            const a = SJ.editPlaceCar(parkDoc, { skill: 'Python', color: 'G', x: 0, y: 0, dir: 'E' });
            const clash = SJ.editPlaceCar(a, { skill: 'C', color: 'R', x: 1, y: 0, dir: 'N' });
            console.log(JSON.stringify([out, a.lot.cars.length, clash, parkDoc.lot.cars.length]));
        """)
        self.assertEqual(got, [None, 1, None, 0])

    def test_place_car_creates_a_lot_when_missing(self):
        got = run_sj(PRELUDE + """
            const d = SJ.editPlaceCar(ringDoc, { skill: 'C', color: 'G', x: 0, y: 0, dir: 'N' });
            console.log(JSON.stringify([d.lot.width, d.lot.height, d.lot.cars.length]));
        """)
        self.assertEqual(got, [6, 6, 1])

    def test_rotate_skips_facings_that_do_not_fit(self):
        got = run_sj(PRELUDE + """
            const a = SJ.editPlaceCar(parkDoc, { skill: 'Python', color: 'G', x: 0, y: 3, dir: 'E' });
            const b = SJ.editRotateCar(a, 0);              // S would leave the lot: skipped
            const c = SJ.editRotateCar(SJ.editPlaceCar(parkDoc, { skill: 'C', color: 'G', x: 1, y: 1, dir: 'E' }), 0);
            console.log(JSON.stringify([b.lot.cars[0].dir, c.lot.cars[0].dir, a.lot.cars[0].dir]));
        """)
        self.assertEqual(got, ["W", "S", "E"])

    def test_remove_at(self):
        got = run_sj(PRELUDE + """
            const a = SJ.editPlaceCar(parkDoc, { skill: 'Python', color: 'G', x: 0, y: 3, dir: 'E' });
            console.log(JSON.stringify([SJ.editRemoveAt(a, 1, 3).lot.cars.length, SJ.editRemoveAt(a, 2, 2).lot.cars.length, SJ.carIndexAt(a, 1, 3)]));
        """)
        self.assertEqual(got, [0, 1, 0])

    def test_resize_lot_drops_cars_that_no_longer_fit(self):
        got = run_sj(PRELUDE + """
            let a = SJ.editPlaceCar(parkDoc, { skill: 'C', color: 'G', x: 0, y: 0, dir: 'N' });
            a = SJ.editPlaceCar(a, { skill: 'C', color: 'R', x: 3, y: 3, dir: 'N' });
            console.log(JSON.stringify(SJ.editLotSize(a, 3, 3).lot));
        """)
        self.assertEqual(got, {"width": 3, "height": 3, "cars": [{"skill": "C", "color": "G", "x": 0, "y": 0, "dir": "N"}]})


@needs_node
class Settings(unittest.TestCase):
    def test_set_source_parking_creates_lot(self):
        got = run_sj(PRELUDE + """
            const p = SJ.editSetSource(ringDoc, 'parking'), q = SJ.editSetSource(p, 'queue');
            console.log(JSON.stringify([p.source, p.lot, q.source, q.lot !== null, ringDoc.source]));
        """)
        self.assertEqual(got, ["parking", {"width": 6, "height": 6, "cars": []}, "queue", True, "button"])

    def test_edited_levels_stay_valid(self):
        got = run_sj(PRELUDE + """
            let d = SJ.editSetSource(ringDoc, 'parking');
            d = SJ.editPlaceCar(d, { skill: 'Project management', color: 'Y', x: 0, y: 5, dir: 'E' });
            d = SJ.editResize(d, 10, 2);
            d = SJ.editPaint(d, { lane: 9, depth: 1 }, 'P');
            console.log(JSON.stringify(SJ.parseLevel(SJ.levelToJson(d)).error || null));
        """)
        self.assertIsNone(got)


if __name__ == "__main__":
    unittest.main()
