"""Skill Jam's page: how it loads, the default level's puzzle, and which wins
pay out to the stone EXP bar."""

import re
import unittest
from pathlib import Path

from sj_harness import needs_node, run_sj

ROOT = Path(__file__).resolve().parents[1]
PAGE = ROOT / "pages" / "skill-jam.html"


def script_srcs(html):
    return re.findall(r'<script\b[^>]*\bsrc="([^"]+)"[^>]*>', html)


class PageLoads(unittest.TestCase):
    def test_page_loads_scripts_in_order(self):
        html = PAGE.read_text(encoding="utf-8")
        srcs = script_srcs(html)
        ours = [s.rsplit("/", 1)[-1] for s in srcs if "/skilljam/" in s]
        self.assertEqual(ours, ["core.js", "level.js", "sources.js", "solver.js", "layout.js",
                                "levels.js", "view.js", "edit.js", "editor.js", "page.js"])
        for tag in re.findall(r'<script\b[^>]*src="[^"]*/skilljam/[^"]*"[^>]*>', html):
            self.assertIn("defer", tag)
        names = [s.rsplit("/", 1)[-1] for s in srcs]
        for shared in ("page-header.js", "i18n.js", "theme.js", "stone-renderer.js", "chat-widget.js", "stone-exp.js"):
            self.assertEqual(names.count(shared), 1, shared)

    def test_stage_markup(self):
        html = PAGE.read_text(encoding="utf-8")
        for needle in ('class="sj-canvas"', 'tabindex="0"', 'data-sj-level', 'data-sj-restart', 'data-sj-speed',
                       'aria-live="polite"', 'class="project-hero"'):
            self.assertIn(needle, html)


@needs_node
class DefaultLevel(unittest.TestCase):
    def test_default_level_is_a_solvable_jam(self):
        got = run_sj("""
            const doc = SJ.parseLevel(SJ.BUILTIN_LEVELS.default).doc, cfg = SJ.makeConfig(doc);
            const src = new SJ.ParkingSource(cfg.lot), r = SJ.checkParking(cfg);
            console.log(JSON.stringify({ source: doc.source, verdict: r.verdict, time: r.time, free: src.freeCars().length,
              sizes: Array.from(new Set(cfg.lot.cars.map(c => c.size))).sort(),
              skills: cfg.lot.cars.map(c => c.skill), capacity: SJ.capacityTable(doc).map(x => x.ok) }));
        """, timeout=300)
        self.assertEqual(got["source"], "parking")
        self.assertEqual(got["verdict"], "solvable")
        self.assertGreaterEqual(got["free"], 2)
        self.assertLessEqual(got["free"], 4)          # almost every car starts boxed in
        self.assertEqual(got["sizes"], [0, 1, 2])
        self.assertIn("Project management", got["skills"])
        self.assertTrue(all(ok == "ok" for ok in got["capacity"]))
        # Mechanical clear time (the solver taps instantly); a person thinking takes 1-2 minutes.
        self.assertGreaterEqual(got["time"], 18)
        self.assertLessEqual(got["time"], 120)

    PLAYER = """
        // Plays the default level n times. smart: tap a free car whose colour is
        // most exposed and least claimed (ties at random); otherwise any free car.
        function play(n, smart, seed) {
          const cfg = SJ.makeConfig(SJ.parseLevel(SJ.BUILTIN_LEVELS.default).doc);
          const rng = new SJ.MT19937(seed), DT = SJ.f32(1 / 60);
          let wins = 0;
          for (let k = 0; k < n; k++) {
            const m = new SJ.GameModel(cfg), src = new SJ.ParkingSource(cfg.lot);
            let t = 0, since = 1.2;
            while (m.result === 'playing' && t < 600) {
              let free = src.freeCars();
              if (smart && free.length) {
                const ex = [0, 0, 0, 0, 0, 0], pend = [0, 0, 0, 0, 0, 0];
                m.board.forEachFruit((c, f) => { if (c.depth === 0) ex[f.color]++; });
                m.vehicles.forEach(v => { pend[v.spec.color] += v.spec.capacity - v.load; });
                const score = id => ex[src.car(id).color] - pend[src.car(id).color];
                const best = Math.max(...free.map(score));
                free = free.filter(id => score(id) === best);
              }
              if (free.length && m.canAccept() && since >= 1.2) { src.request(free[SJ.uniformInt(rng, 0, free.length - 1)]); since = 0; }
              src.tick(DT, m); m.tick(DT); t += DT; since += DT;
            }
            if (m.result === 'win') wins++;
          }
          return wins;
        }
    """

    def test_default_level_order_matters(self):
        # Tapping free cars at random must usually lose, or it isn't a puzzle.
        self.assertLess(run_sj(self.PLAYER + "console.log(play(20, false, 42))", timeout=300), 10)

    def test_default_level_sensible_play_wins(self):
        # Sending the colours that are showing wins most of the time, so it stays fair.
        self.assertGreaterEqual(run_sj(self.PLAYER + "console.log(play(10, true, 7))", timeout=300), 5)

    def test_builtin_ring_and_lane_check_ok(self):
        got = run_sj("""
            console.log(JSON.stringify(['ring', 'lane'].map(k => SJ.checkLevel(SJ.BUILTIN_LEVELS[k]).verdict.ok)));
        """, timeout=300)
        self.assertEqual(got, [True, True])


@needs_node
class Payouts(unittest.TestCase):
    PRELUDE = """
        const def = SJ.parseLevel(SJ.BUILTIN_LEVELS.default).doc;
        const ring = SJ.parseLevel(SJ.BUILTIN_LEVELS.ring).doc;
        const edited = Object.assign({}, def, { board: def.board.map((r, i) => i ? r : 'P' + r.slice(1)) });
        const small = SJ.parseLevel({ layout: 'ring', board: ['GGGGG'], source: 'parking',
          lot: { width: 3, height: 3, cars: [{ skill: 'Python', color: 'G', x: 0, y: 0, dir: 'N' }] } }).doc;
        const pay = (doc, paid) => { const p = SJ.payoutFor(doc, paid || []); return p ? p.game : null; };
    """

    def test_default_pays_pickaxe(self):
        got = run_sj(self.PRELUDE + """
            console.log(JSON.stringify([pay(def), pay(Object.assign({}, def, { name: 'Mine' })), pay(def, [SJ.levelKey(def)])]));
        """)
        self.assertEqual(got, ["jam-default", "jam-default", "jam-default"])

    def test_built_in_ring_and_lane_pay_nothing(self):
        got = run_sj(self.PRELUDE + "console.log(JSON.stringify([pay(ring), pay(SJ.parseLevel(SJ.BUILTIN_LEVELS.lane).doc)]))")
        self.assertEqual(got, [None, None])

    def test_edited_level_pays_once(self):
        got = run_sj(self.PRELUDE + """
            const key = SJ.payoutFor(edited, []).key;
            console.log(JSON.stringify([pay(edited), pay(edited, [key]), pay(Object.assign({}, edited, { name: 'Renamed' }), [key]),
              key === SJ.levelKey(edited)]));
        """)
        self.assertEqual(got, ["jam-custom", None, None, True])

    def test_small_level_pays_nothing(self):
        got = run_sj(self.PRELUDE + "console.log(JSON.stringify([SJ.countStones(small), pay(small)]))")
        self.assertEqual(got, [5, None])


if __name__ == "__main__":
    unittest.main()


class Published(unittest.TestCase):
    """What ships with the page: the project card, the hero and flip-game
    pictures, the write-up and the README entry."""

    def test_projects_page_links_skill_jam(self):
        html = (ROOT / "pages" / "projects.html").read_text(encoding="utf-8")
        card = re.search(r'<article class="project-card">\s*<a class="card-cover" href="skill-jam.html".*?</article>', html, re.S)
        self.assertIsNotNone(card)
        img = re.search(r'<img src="\.\./([^"]+)"', card.group(0)).group(1)
        self.assertTrue((ROOT / img).exists(), img)

    def test_flip_game_has_skill_jam_image(self):
        js = (ROOT / "scripts" / "flip-game.js").read_text(encoding="utf-8")
        m = re.search(r"key: 'skill-jam', src: IMG_BASE \+ '([^']+)'", js)
        self.assertIsNotNone(m)
        self.assertTrue((ROOT / m.group(1)).exists())

    def test_hero_image_exists(self):
        html = PAGE.read_text(encoding="utf-8")
        m = re.search(r'<figure class="project-hero__media"><img src="\.\./([^"]+)"', html)
        self.assertIsNotNone(m)
        self.assertTrue((ROOT / m.group(1)).exists())

    def test_write_up_sections(self):
        html = PAGE.read_text(encoding="utf-8")
        for heading in ("What", "How it&rsquo;s built", "My contributions", "Highlights"):
            self.assertIn('<span data-lang="en">' + heading + "</span>", html)

    def test_readme_lists_skill_jam(self):
        self.assertIn("Skill Jam", (ROOT / "README.md").read_text(encoding="utf-8"))
