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


def run_core(body: str):
    """Run `body` in node with the core bound to `X`; it must print JSON."""
    prog = "const X = require(" + json.dumps(str(SCRIPT)) + ");\n" + body
    out = subprocess.run([NODE, "-e", prog], capture_output=True, text=True, timeout=30, encoding="utf-8")
    if out.returncode != 0:
        raise AssertionError("node failed:\n" + out.stderr)
    return json.loads(out.stdout)


@unittest.skipUnless(NODE, "node not installed")
class Levels(unittest.TestCase):
    def test_level_costs_are_90_180_270_then_one_and_a_half_times(self):
        got = run_core("console.log(JSON.stringify([1,2,3,4,5].map(X.reqFor)))")
        self.assertEqual(got, [90, 180, 270, 405, 607.5])

    def test_first_three_levels_take_the_same_time_on_level_income(self):
        # Level n earns n/s, so cost/level is the seconds a level takes.
        got = run_core("console.log(JSON.stringify([1,2,3,4].map(n => X.reqFor(n) / n)))")
        self.assertEqual(got[:3], [90, 90, 90])
        self.assertGreater(got[3], 90)

    def test_level_info_from_lifetime_exp(self):
        got = run_core("console.log(JSON.stringify([0, 89.9, 90, 255, 540].map(X.levelInfo)))")
        self.assertEqual([g["level"] for g in got], [1, 1, 2, 2, 4])
        self.assertAlmostEqual(got[3]["into"], 165)
        self.assertEqual(got[3]["need"], 180)

    def test_income_is_level_plus_tools(self):
        got = run_core("""
            const s = X.fresh(); s.exp = 255; s.tools.chisel = 3; s.tools.mallet = 2;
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
            const s = X.fresh(); s.exp = 255; s.tools.chisel = 1;  // Lv 2 + 1 = 3/s
            const paid = X.earnSeconds(s, X.CONFIG.chatSeconds);
            console.log(JSON.stringify([paid, s.stones]));
        """)
        self.assertEqual(got, [45, 45])


@unittest.skipUnless(NODE, "node not installed")
class Shop(unittest.TestCase):
    def test_tool_price_grows_15_percent_per_owned_copy(self):
        got = run_core("console.log(JSON.stringify([0,1,2].map(n => X.toolCost('chisel', n))))")
        self.assertEqual(got, [60, 69, 80])   # ceil(60 * 1.15^n)

    def test_buying_spends_stones_but_never_exp(self):
        got = run_core("""
            const s = X.fresh(); X.earn(s, 100);
            const ok = X.buy(s, 'chisel');
            console.log(JSON.stringify([ok, s.stones, s.exp, s.tools.chisel]));
        """)
        self.assertEqual(got, [True, 40, 100, 1])

    def test_cannot_buy_without_enough_stones(self):
        got = run_core("""
            const s = X.fresh(); X.earn(s, 59);
            console.log(JSON.stringify([X.buy(s, 'chisel'), s.stones, s.tools.chisel]));
        """)
        self.assertEqual(got, [False, 59, 0])

    def test_locked_tools_cannot_be_bought(self):
        got = run_core("""
            const s = X.fresh(); X.earn(s, 1e6);
            console.log(JSON.stringify([X.buy(s, 'mallet'), s.tools.mallet]));
        """)
        self.assertEqual(got, [False, 0])

    def test_all_four_tools_are_live(self):
        got = run_core("console.log(JSON.stringify(X.liveTools().map(t => t.id)))")
        self.assertEqual(got, ["chisel", "mallet", "pickaxe", "piledriver"])


@unittest.skipUnless(NODE, "node not installed")
class GameWins(unittest.TestCase):
    def test_first_win_unlocks_the_tool_and_gives_one_free(self):
        got = run_core("""
            const s = X.fresh();
            const r = X.gameWin(s, 'flip');
            console.log(JSON.stringify([r, s.unlocked.mallet, s.tools.mallet, s.stones, s.exp]));
        """)
        self.assertEqual(got, [{"tool": "mallet", "firstTime": True}, True, 1, 0, 0])

    def test_repeat_wins_give_another_free_tool(self):
        got = run_core("""
            const s = X.fresh(); X.gameWin(s, 'flip');
            const r = X.gameWin(s, 'flip');
            console.log(JSON.stringify([r, s.tools.mallet, X.toolCost('mallet', s.tools.mallet)]));
        """)
        self.assertEqual(got, [{"tool": "mallet", "firstTime": False}, 2, 794])  # free copies raise the price

    def test_unknown_game_does_nothing(self):
        got = run_core("""
            const s = X.fresh();
            console.log(JSON.stringify([X.gameWin(s, 'nope'), s.tools]));
        """)
        self.assertIsNone(got[0])
        self.assertEqual(set(got[1].values()), {0})

    def test_skill_jam_wins_map_to_pickaxe_and_pile_driver(self):
        got = run_core("""
            const s = X.fresh();
            console.log(JSON.stringify([X.gameWin(s, 'jam-default').tool, X.gameWin(s, 'jam-custom').tool]));
        """)
        self.assertEqual(got, ["pickaxe", "piledriver"])


@unittest.skipUnless(NODE, "node not installed")
class Storage(unittest.TestCase):
    def test_normalize_repairs_bad_or_missing_fields(self):
        got = run_core("""
            const s = X.normalize({ exp: 'x', stones: -5, tools: { chisel: 2.7, bogus: 4 }, unlocked: { mallet: 1 } });
            console.log(JSON.stringify(s));
        """)
        self.assertEqual(got["exp"], 0)
        self.assertEqual(got["stones"], 0)
        self.assertEqual(got["tools"]["chisel"], 2)
        self.assertNotIn("bogus", got["tools"])
        self.assertTrue(got["unlocked"]["mallet"])

    def test_normalize_of_nothing_is_a_fresh_state(self):
        got = run_core("console.log(JSON.stringify([X.normalize(null), X.fresh()]))")
        self.assertEqual(got[0], got[1])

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


if __name__ == "__main__":
    unittest.main()


class Browser(unittest.TestCase):
    """The browser half, read as text: it isn't exported to node."""

    JS = (Path(__file__).resolve().parents[1] / "scripts" / "stone-exp.js").read_text(encoding="utf-8")

    def test_skill_jam_unlock_hints_link_to_the_game_on_the_skills_page(self):
        self.assertNotIn("skill-jam.html", self.JS)
        self.assertEqual(self.JS.count("'skills.html#skill-jam'"), 4)   # pickaxe and pile driver, en and zh

    def test_every_tool_has_art_and_names(self):
        for tool in ("chisel", "mallet", "pickaxe", "piledriver"):
            self.assertRegex(self.JS, r"\n\s+" + tool + r": '<", tool)                         # TOOL_ART entry
            self.assertEqual(len(re.findall(r"\b" + tool + r": '[^<']", self.JS)), 2, tool)   # en + zh names
        self.assertIn("piledriver: 'Pile driver'", self.JS)
        self.assertIn("piledriver: '打桩机'", self.JS)
        self.assertNotIn("mason", self.JS.lower())
