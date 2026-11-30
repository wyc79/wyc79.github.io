"""The stone EXP bar (scripts/stone-exp.js) and the narrow-screen menu.

The economy core is pure and exported to node, so these tests run the real
script (skipped when node is missing). Static checks cover how pages load it
and how the masthead hosts it.
"""

import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "stone-exp.js"
PAGES = [ROOT / "index.html", *sorted((ROOT / "pages").glob("*.html"))]
NODE = shutil.which("node")
TOOLS = ["pickaxe", "paddle", "printer", "cannon", "laser"]


def run_core(body: str):
    """Run `body` in node with the core bound to `X`; it must print JSON."""
    prog = "const X = require(" + json.dumps(str(SCRIPT)) + ");\n" + body
    out = subprocess.run([NODE, "-e", prog], capture_output=True, text=True, timeout=30, encoding="utf-8")
    if out.returncode != 0:
        raise AssertionError("node failed:\n" + out.stderr)
    return json.loads(out.stdout)


@unittest.skipUnless(NODE, "node not installed")
class Levels(unittest.TestCase):
    def test_level_costs_are_100_200_300_then_one_and_a_half_times(self):
        got = run_core("console.log(JSON.stringify([1,2,3,4,5].map(X.reqFor)))")
        self.assertEqual(got, [100, 200, 300, 450, 675])

    def test_first_three_levels_take_the_same_time_on_level_income(self):
        # Level n earns n/s, so cost/level is the seconds a level takes.
        got = run_core("console.log(JSON.stringify([1,2,3,4].map(n => X.reqFor(n) / n)))")
        self.assertEqual(got[:3], [100, 100, 100])
        self.assertGreater(got[3], 100)

    def test_level_info_from_lifetime_exp(self):
        got = run_core("console.log(JSON.stringify([0, 99.9, 100, 285, 600].map(X.levelInfo)))")
        self.assertEqual([g["level"] for g in got], [1, 1, 2, 2, 4])
        self.assertAlmostEqual(got[3]["into"], 185)
        self.assertEqual(got[3]["need"], 200)

    def test_income_is_level_plus_tools(self):
        got = run_core("""
            const s = X.fresh(); s.exp = 285; s.tools.pickaxe = 3; s.tools.printer = 2;
            console.log(JSON.stringify(X.income(s)));
        """)
        self.assertEqual(got, 2 + 3 * 1 + 2 * 8)


@unittest.skipUnless(NODE, "node not installed")
class Earning(unittest.TestCase):
    def test_earning_adds_to_both_counters(self):
        got = run_core("""
            const s = X.fresh(); X.earn(s, 40);
            console.log(JSON.stringify([s.exp, s.stones]));
        """)
        self.assertEqual(got, [40, 40])

    def test_seconds_of_income(self):
        got = run_core("""
            const s = X.fresh(); s.exp = 285; s.tools.pickaxe = 1;  // Lv 2 + 1 = 3/s
            const paid = X.earnSeconds(s, X.CONFIG.chatSeconds);
            console.log(JSON.stringify([paid, s.stones]));
        """)
        self.assertEqual(got, [45, 45])


@unittest.skipUnless(NODE, "node not installed")
class Shop(unittest.TestCase):
    def test_tool_price_grows_15_percent_per_owned_copy(self):
        got = run_core("console.log(JSON.stringify([0,1,2].map(n => X.toolCost('pickaxe', n))))")
        self.assertEqual(got, [60, 69, 80])   # ceil(60 * 1.15^n)

    def test_buying_spends_stones_but_never_exp(self):
        got = run_core("""
            const s = X.fresh(); X.earn(s, 100);
            const ok = X.buy(s, 'pickaxe');
            console.log(JSON.stringify([ok, s.stones, s.exp, s.tools.pickaxe]));
        """)
        self.assertEqual(got, [True, 40, 100, 1])

    def test_cannot_buy_without_enough_stones(self):
        got = run_core("""
            const s = X.fresh(); X.earn(s, 59);
            console.log(JSON.stringify([X.buy(s, 'pickaxe'), s.stones, s.tools.pickaxe]));
        """)
        self.assertEqual(got, [False, 59, 0])

    def test_locked_tools_cannot_be_bought(self):
        got = run_core("""
            const s = X.fresh(); X.earn(s, 1e6);
            console.log(JSON.stringify([X.buy(s, 'printer'), s.tools.printer]));
        """)
        self.assertEqual(got, [False, 0])

    def test_the_five_tools_in_order_and_the_pickaxe_is_the_starter(self):
        got = run_core("console.log(JSON.stringify(X.liveTools().map(t => [t.id, t.game, t.rate, t.base])))")
        self.assertEqual(got, [["pickaxe", None, 1, 60], ["paddle", "bricks", 3, 200], ["printer", "flip", 8, 600],
                               ["cannon", "jam-default", 50, 6000], ["laser", "jam-custom", 300, 60000]])


@unittest.skipUnless(NODE, "node not installed")
class GameWins(unittest.TestCase):
    def test_first_win_unlocks_the_tool_and_gives_one_free(self):
        got = run_core("""
            const s = X.fresh();
            const r = X.gameWin(s, 'flip');
            console.log(JSON.stringify([r, s.unlocked.printer, s.tools.printer, s.stones, s.exp]));
        """)
        self.assertEqual(got, [{"tool": "printer", "firstTime": True}, True, 1, 0, 0])

    def test_repeat_wins_give_another_free_tool(self):
        got = run_core("""
            const s = X.fresh(); X.gameWin(s, 'flip');
            const r = X.gameWin(s, 'flip');
            console.log(JSON.stringify([r, s.tools.printer, X.toolCost('printer', s.tools.printer)]));
        """)
        self.assertEqual(got, [{"tool": "printer", "firstTime": False}, 2, 794])  # free copies raise the price

    def test_unknown_game_does_nothing(self):
        got = run_core("""
            const s = X.fresh();
            console.log(JSON.stringify([X.gameWin(s, 'nope'), s.tools]));
        """)
        self.assertIsNone(got[0])
        self.assertEqual(set(got[1].values()), {0})

    def test_bricks_win_maps_to_the_paddle(self):
        got = run_core("const s = X.fresh(); console.log(JSON.stringify([X.gameWin(s, 'bricks'), s.tools.paddle]));")
        self.assertEqual(got, [{"tool": "paddle", "firstTime": True}, 1])

    def test_skill_jam_wins_map_to_cannon_and_laser_cannon(self):
        got = run_core("""
            const s = X.fresh();
            console.log(JSON.stringify([X.gameWin(s, 'jam-default').tool, X.gameWin(s, 'jam-custom').tool]));
        """)
        self.assertEqual(got, ["cannon", "laser"])


@unittest.skipUnless(NODE, "node not installed")
class Storage(unittest.TestCase):
    def test_normalize_repairs_bad_or_missing_fields(self):
        got = run_core("""
            const s = X.normalize({ v: 2, exp: 'x', stones: -5, tools: { pickaxe: 2.7, bogus: 4 }, unlocked: { printer: 1 } });
            console.log(JSON.stringify(s));
        """)
        self.assertEqual(got["exp"], 0)
        self.assertEqual(got["stones"], 0)
        self.assertEqual(got["tools"]["pickaxe"], 2)
        self.assertNotIn("bogus", got["tools"])
        self.assertTrue(got["unlocked"]["printer"])

    def test_normalize_of_nothing_is_a_fresh_state(self):
        got = run_core("console.log(JSON.stringify([X.normalize(null), X.fresh()]))")
        self.assertEqual(got[0], got[1])

    def test_saves_from_the_first_tool_set_carry_over_tier_for_tier(self):
        # chisel, mallet, pickaxe, pile driver became pickaxe, 3D printer, cannon, laser cannon.
        got = run_core("""
            const s = X.normalize({ v: 1, exp: 5, stones: 7, tools: { chisel: 2, mallet: 1, pickaxe: 3, piledriver: 1 },
              unlocked: { mallet: true, pickaxe: true } });
            console.log(JSON.stringify([s.v, s.exp, s.stones, s.tools, s.unlocked]));
        """)
        self.assertEqual(got, [2, 5, 7, {"pickaxe": 2, "paddle": 0, "printer": 1, "cannon": 3, "laser": 1},
                               {"printer": True, "cannon": True}])

    def test_current_saves_are_kept_as_they_are(self):
        got = run_core("""
            const s = X.normalize({ v: 2, tools: { pickaxe: 2, cannon: 1 }, unlocked: { cannon: true } });
            console.log(JSON.stringify([s.tools, s.unlocked]));
        """)
        self.assertEqual(got, [{"pickaxe": 2, "paddle": 0, "printer": 0, "cannon": 1, "laser": 0}, {"cannon": True}])

    def test_format_numbers(self):
        got = run_core("console.log(JSON.stringify([0, 12.7, 999, 1234, 15000, 2500000].map(X.fmt)))")
        self.assertEqual(got, ["0", "12", "999", "1.2K", "15K", "2.5M"])


class PagesLoadTheBar(unittest.TestCase):
    def test_every_page_loads_the_bar_once_deferred(self):
        for page in PAGES:
            with self.subTest(page=page.name):
                html = page.read_text(encoding="utf-8")
                tags = re.findall(r'<script\b[^>]*src="[^"]*stone-exp\.js"[^>]*>', html)
                self.assertEqual(len(tags), 1)
                self.assertIn("defer", tags[0])

    def test_masthead_hosts_the_bar_and_a_menu_button(self):
        src = (ROOT / "scripts" / "page-header.js").read_text(encoding="utf-8")
        self.assertIn("data-exp-slot", src)
        self.assertIn('aria-controls="mast-menu"', src)
        self.assertIn('aria-expanded="false"', src)

    def test_games_and_chat_announce_through_events(self):
        flip = (ROOT / "scripts" / "flip-game.js").read_text(encoding="utf-8")
        chat = (ROOT / "scripts" / "chat-widget.js").read_text(encoding="utf-8")
        self.assertIn("'yc-game-win'", flip)
        self.assertIn("'ycchat-send'", chat)


@unittest.skipUnless(NODE, "node not installed")
class Facts(unittest.TestCase):
    """The workshop's Facts: one short fact about me at a time."""

    def test_a_pool_of_short_facts_in_both_languages(self):
        got = run_core("console.log(JSON.stringify(X.FACTS))")
        wide = re.compile("[　-鿿＀-￯]")      # Chinese characters and full-width punctuation
        self.assertGreaterEqual(len(got), 12)
        for f in got:
            with self.subTest(fact=f["en"]):
                self.assertEqual(set(f), {"en", "zh"})
                self.assertLessEqual(len(f["en"]), 80)       # a line in the workshop, two at most
                width = sum(1 if wide.match(ch) else 0.5 for ch in f["zh"])
                self.assertLessEqual(width, 36)              # in Chinese characters; Latin ones are about half as wide
                self.assertRegex(f["zh"], "[一-鿿]")
        self.assertEqual(len({f["en"] for f in got}), len(got))

    def test_each_fact_stays_about_as_long_as_it_takes_to_read(self):
        got = run_core("""
            const ms = X.FACTS.map(f => [X.factMs(f.en), X.factMs(f.zh)]).flat();
            console.log(JSON.stringify([Math.min(...ms), Math.max(...ms),
              X.factMs('Short.') < X.factMs('A much longer fact that takes a while longer to read through.')]));
        """)
        self.assertGreaterEqual(got[0], 6000)
        self.assertLessEqual(got[1], 10000)
        self.assertTrue(got[2])


class Browser(unittest.TestCase):
    """The browser half, read as text: it isn't exported to node."""

    JS = SCRIPT.read_text(encoding="utf-8")

    def test_skill_jam_unlock_hints_link_to_the_game_on_the_skills_page(self):
        self.assertNotIn("skill-jam.html", self.JS)
        self.assertEqual(self.JS.count("'skills.html#skill-jam'"), 4)   # cannon and laser cannon, en and zh

    def test_paddle_hint_links_to_the_bricks_on_the_agents_page(self):
        self.assertEqual(self.JS.count("'agents.html#agent-bricks'"), 2)   # en and zh

    def test_paddle_bounces_a_ball_between_the_stone_and_bricks(self):
        art = re.search(r"\n\s+paddle: '(.*?)(?=\n\s+\w+: '|\n\s+\};)", self.JS, re.S).group(1)
        for part in ("xp-bar", "xp-ball", "xp-brick"):
            self.assertIn(part, art)

    def test_every_tool_has_art_and_names(self):
        for tool in TOOLS:
            self.assertRegex(self.JS, r"\n\s+" + tool + r": '<", tool)                         # TOOL_ART entry
        for name in ("pickaxe: 'Pickaxe'", "paddle: 'Paddle'", "printer: '3D printer'", "cannon: 'Cannon'",
                     "laser: 'Laser cannon'", "pickaxe: '镐'", "paddle: '挡板'", "printer: '3D 打印机'",
                     "cannon: '大炮'", "laser: '激光炮'"):
            self.assertIn(name, self.JS)

    def test_facts_sit_above_the_tools_in_the_workshop(self):
        build = self.JS[self.JS.index("function build("):]
        self.assertLess(build.index("xp-facts"), build.index("t.toolsTitle"))
        self.assertIn("factsTitle: 'Facts'", self.JS)

    def test_a_countdown_line_runs_for_as_long_as_the_fact_stays(self):
        build = self.JS[self.JS.index("function build("):]
        self.assertIn("xp-fact-time", build[:build.index("t.toolsTitle")])
        self.assertRegex(self.JS, r"xp-fact-count ' \+ ms")             # the line's duration is the fact's
        self.assertIn("@keyframes xp-fact-count", CSS)

    def test_click_and_question_bonuses_float_up_off_the_bar(self):
        wiring = self.JS[self.JS.index("function init("):]
        click = wiring[wiring.index("clickEveryMs"):wiring.index("'ycchat-send'")]
        chat = wiring[wiring.index("'ycchat-send'"):wiring.index("'yc-game-win'")]
        self.assertIn("floatGain(", click)
        self.assertIn("floatGain(", chat)
        self.assertIn("@keyframes xp-gain", CSS)

    def test_old_tool_names_only_survive_in_the_save_carry_over(self):
        for old in ("chisel", "mallet", "piledriver"):
            self.assertEqual(self.JS.count(old), 1, old)
        self.assertNotIn("Chisel", self.JS)
        self.assertNotIn("Mallet", self.JS)

    def test_cannons_fire_car_blocks(self):
        # The Skill Jam tools shoot little cars, like the ones that earned them.
        shot = re.search(r"var CAR_SHOT = (.*?);\n", self.JS, re.S)
        self.assertIsNotNone(shot)
        self.assertIn('class="xp-car"', shot.group(1))
        for tool in ("cannon", "laser"):
            art = re.search(r"\n\s+" + tool + r": '(.*?)(?=\n\s+\w+: '|\n\s+\};)", self.JS, re.S)
            self.assertIsNotNone(art, tool)
            self.assertIn("CAR_SHOT", art.group(1), tool)


CSS = (ROOT / "styles.css").read_text(encoding="utf-8")
STONE = [(3, 44), (6, 36), (15, 33), (22, 37), (21, 45)]     # the stone every tool works, from toolSvg
NUM = r"(-?[\d.]+)"


def keyframes(name):
    """@keyframes `name` as {percent: declarations}."""
    start = CSS.index("@keyframes " + name + " {") + len("@keyframes " + name + " {")
    depth, i = 1, start
    while depth:
        depth += {"{": 1, "}": -1}.get(CSS[i], 0)
        i += 1
    frames = {}
    for sel, decl in re.findall(r"([^{}]+)\{([^}]*)\}", CSS[start:i - 1]):
        for part in sel.split(","):
            part = part.strip()
            frames[{"from": 0.0, "to": 100.0}.get(part) if part in ("from", "to") else float(part.rstrip("%"))] = decl
    return dict(sorted(frames.items()))


def to_stone(x, y):
    """Distance from (x, y) to the stone's outline; negative inside it."""
    best = 1e9
    for (ax, ay), (bx, by) in zip(STONE, STONE[1:] + STONE[:1]):
        t = max(0, min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)))
        best = min(best, ((x - ax - t * (bx - ax)) ** 2 + (y - ay - t * (by - ay)) ** 2) ** 0.5)
    inside = False
    for (ax, ay), (bx, by) in zip(STONE, STONE[1:] + STONE[:1]):
        if (ay > y) != (by > y) and x < ax + (y - ay) * (bx - ax) / (by - ay):
            inside = not inside
    return -best if inside else best


def translate(decl):
    m = re.search(r"translate\(" + NUM + r"px,\s*" + NUM + r"px\)", decl)
    return (float(m.group(1)), float(m.group(2))) if m else (0.0, 0.0)


class ToolMotion(unittest.TestCase):
    """The icons' motion (styles.css) against their art (scripts/stone-exp.js):
    each tool reaches the stone at the same point of its cycle, and that is
    when the spark flies."""

    JS = SCRIPT.read_text(encoding="utf-8")
    IMPACT = 60.0

    def art(self, tool):
        return re.search(r"\n\s+" + tool + r": '(.*?)(?=\n\s+\w+: '|\n\s+\};)", self.JS, re.S).group(1)

    def test_pickaxe_swings_about_the_end_of_its_handle(self):
        art = self.art("pickaxe")
        origin = re.search(r"transform-origin:" + NUM + "px " + NUM + "px", art).groups()
        handle = re.search(r'<path d="M' + NUM + " " + NUM + " ", art).groups()
        self.assertEqual(origin, handle)
        strike = keyframes("xp-strike")
        self.assertFalse([d for d in strike.values() if "translate" in d])     # it turns, it doesn't push
        turns = [float(a) for d in strike.values() for a in re.findall(r"rotate\(" + NUM + r"deg\)", d)]
        self.assertGreaterEqual(max(turns), 20)                                # a real swing

    def test_pickaxe_rests_its_tip_on_the_stone(self):
        tip = re.search(r'class="xp-head-stroke" d="M[\d. ]+Q[\d. ]+? ' + NUM + " " + NUM + '"', self.art("pickaxe"))
        self.assertLessEqual(abs(to_stone(float(tip.group(1)), float(tip.group(2)))), 1.0)

    def test_the_spark_flies_as_each_tool_reaches_the_stone(self):
        spark = keyframes("xp-spark")
        lit = [p for p, d in spark.items() if "opacity: 1" in d]
        self.assertEqual(lit[0], self.IMPACT)
        self.assertGreater(max(p for p, d in spark.items() if p < self.IMPACT), self.IMPACT - 1)   # all at once
        # The pickaxe comes down from a raised swing onto the stone.
        strike = keyframes("xp-strike")
        self.assertIn("transform: none", strike[self.IMPACT])
        before = [d for p, d in strike.items() if p < self.IMPACT][-1]
        self.assertGreaterEqual(float(re.search(r"rotate\(" + NUM + r"deg\)", before).group(1)), 20)
        # The paddle's ball lands on the stone.
        cx, cy = re.search(r'class="xp-ball" cx="' + NUM + '" cy="' + NUM + '" r="' + NUM, self.art("paddle")).groups()[:2]
        r = float(re.search(r'class="xp-ball"[^>]* r="' + NUM, self.art("paddle")).group(1))
        dx, dy = translate(keyframes("xp-ball")[self.IMPACT])
        self.assertAlmostEqual(to_stone(float(cx) + dx, float(cy) + dy), r, delta=0.6)
        # The cannons' car block noses into it.
        car = re.search(r'class="xp-car" x="' + NUM + '" y="' + NUM + '" width="' + NUM + '" height="' + NUM, self.JS)
        x, y, w, h = map(float, car.groups())
        shot = keyframes("xp-shot")[self.IMPACT]
        self.assertIn("opacity: 1", shot)
        dx, dy = translate(shot)
        self.assertLessEqual(to_stone(x + dx, y + h + dy), 0.5)               # its front corner is at the stone

    def test_no_tool_shifts_its_spark_off_its_hit(self):
        for sel, decl in re.findall(r"([^{}]+)\{([^}]*)\}", CSS):
            if ".xp-spark" in sel:
                self.assertNotIn("animation-delay", decl, sel.strip())


if __name__ == "__main__":
    unittest.main()
