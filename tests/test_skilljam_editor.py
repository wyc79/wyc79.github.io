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


@needs_node
class CarEditing(unittest.TestCase):
    """Parking a car near the clicked cell when the exact spot can't hold it,
    and changing a parked car's skill, colour or facing in place."""

    LOT = PRELUDE + """
        // 4 x 4 lot:  . . C .   (C: one cell)
        //             J . . .   (J: Java, two cells, upright)
        //             J . . .
        //             . . . .
        const lot = SJ.editPlaceCar(SJ.editPlaceCar(parkDoc, { skill: 'C', color: 'G', x: 2, y: 0, dir: 'E' }),
                                    { skill: 'Java', color: 'Y', x: 0, y: 1, dir: 'S' });
        // 3 x 3 lot with one free cell, at (2, 2).
        const full = SJ.parseLevel({ layout: 'ring', board: ['GG'], source: 'parking', lot: { width: 3, height: 3, cars: [
          { skill: 'Python', color: 'G', x: 0, y: 0, dir: 'E' }, { skill: 'C', color: 'G', x: 2, y: 0, dir: 'E' },
          { skill: 'Python', color: 'G', x: 0, y: 1, dir: 'E' }, { skill: 'C', color: 'G', x: 2, y: 1, dir: 'E' },
          { skill: 'Python', color: 'G', x: 0, y: 2, dir: 'E' }] } }).doc;
        const last = d => { const c = d.lot.cars[d.lot.cars.length - 1]; return [c.skill, c.color, c.x, c.y, c.dir]; };
        const car = (d, i) => { const c = d.lot.cars[i]; return [c.skill, c.color, c.x, c.y, c.dir]; };
    """

    def test_place_near_shifts_back_along_the_car(self):
        # Python facing east at (3, 2) would hang off the lot; one cell back it fits.
        got = run_sj(self.LOT + """
            const d = SJ.editPlaceCarNear(lot, { skill: 'Python', color: 'B', x: 3, y: 2, dir: 'E' });
            console.log(JSON.stringify([last(d), d.lot.cars.length]));
        """)
        self.assertEqual(got, [["Python", "B", 2, 2, "E"], 3])

    def test_place_near_turns_the_car_when_its_facing_cannot_fit(self):
        # At (3, 0) east is off the lot or into C, so it parks facing south.
        got = run_sj(self.LOT + """
            console.log(JSON.stringify(last(SJ.editPlaceCarNear(lot, { skill: 'Python', color: 'B', x: 3, y: 0, dir: 'E' }))));
        """)
        self.assertEqual(got, ["Python", "B", 3, 0, "S"])

    def test_place_near_fails_on_a_taken_cell_or_no_room(self):
        got = run_sj(self.LOT + """
            const before = freeze(full);
            console.log(JSON.stringify([
              SJ.editPlaceCarNear(lot, { skill: 'R', color: 'B', x: 2, y: 0, dir: 'E' }),
              SJ.editPlaceCarNear(full, { skill: 'Python', color: 'B', x: 2, y: 2, dir: 'E' }),
              last(SJ.editPlaceCarNear(full, { skill: 'R', color: 'B', x: 2, y: 2, dir: 'N' })),
              freeze(full) === before]));
        """)
        self.assertEqual(got, [None, None, ["R", "B", 2, 2, "N"], True])

    def test_change_colour_keeps_the_car_where_it_is(self):
        got = run_sj(self.LOT + """
            const before = freeze(lot);
            const d = SJ.editChangeCar(lot, 1, { color: 'P' });
            console.log(JSON.stringify([car(d, 1), car(lot, 1), freeze(lot) === before]));
        """)
        self.assertEqual(got, [["Java", "P", 0, 1, "S"], ["Java", "Y", 0, 1, "S"], True])

    def test_change_skill_to_a_longer_car_shifts_it_back_to_fit(self):
        got = run_sj(self.LOT + """
            const a = SJ.editPlaceCar(lot, { skill: 'C', color: 'R', x: 3, y: 1, dir: 'E' });
            console.log(JSON.stringify([car(SJ.editChangeCar(a, 2, { skill: 'Python' }), 2),
              car(SJ.editChangeCar(lot, 1, { skill: 'Project management' }), 1)]));
        """)
        self.assertEqual(got, [["Python", "R", 2, 1, "E"], ["Project management", "Y", 0, 1, "S"]])

    def test_change_that_cannot_fit_returns_null(self):
        got = run_sj(self.LOT + """
            console.log(JSON.stringify([SJ.editChangeCar(full, 1, { skill: 'Python' }), SJ.editChangeCar(full, 9, { color: 'R' })]));
        """)
        self.assertEqual(got, [None, None])

    def test_change_facing_turns_the_car_in_place(self):
        got = run_sj(self.LOT + """
            console.log(JSON.stringify([car(SJ.editChangeCar(lot, 1, { dir: 'E' }), 1), car(SJ.editChangeCar(lot, 1, { dir: 'N' }), 1)]));
        """)
        self.assertEqual(got, [["Java", "Y", 0, 1, "E"], ["Java", "Y", 0, 1, "N"]])


if __name__ == "__main__":
    unittest.main()
