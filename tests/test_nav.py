"""Section order: the masthead's list (page-header.js) and the landing menu
(p3-menu.js) agree, pages with a mini game are marked with a "*", and each
page's title can draw its wedge."""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ORDER = ["projects", "skills", "agents", "education", "publications", "toolbox"]
GAMES = {"projects", "skills", "agents"}       # flip cards, Skill Jam, Agent Bricks


class Navigation(unittest.TestCase):
    def test_masthead_order_and_mini_game_marks(self):
        js = (ROOT / "scripts" / "page-header.js").read_text(encoding="utf-8")
        rows = re.findall(r"\{ file: '(\w+)\.html',[^}]*\}", js)
        self.assertEqual(rows, ORDER)
        for row in re.findall(r"\{ file: '\w+\.html',[^}]*\}", js):
            name = re.search(r"file: '(\w+)", row).group(1)
            self.assertEqual("game: true" in row, name in GAMES, name)
        self.assertIn('class="mast-game"', js)

    def test_landing_menu_follows_the_same_order(self):
        js = (ROOT / "scripts" / "p3-menu.js").read_text(encoding="utf-8")
        ids = re.findall(r"\{ id: '(\w+)',", js)
        self.assertEqual(ids[:len(ORDER)], ORDER)
        for row in re.findall(r"\{ id: '\w+',[^\n]*", js):
            name = re.search(r"id: '(\w+)'", row).group(1)
            self.assertEqual("game: true" in row, name in GAMES, name)

    def test_wedge_titles_carry_their_own_text(self):
        # The white letters on the wedge are drawn from data-t (styles.css), so it must match.
        for name in ORDER:
            with self.subTest(page=name):
                html = (ROOT / "pages" / (name + ".html")).read_text(encoding="utf-8")
                title = re.search(r'<h2 class="wedge-title">(.*?)</h2>', html).group(1)
                spans = re.findall(r'<span data-lang="(\w+)" data-t="([^"]+)">([^<]+)</span>', title)
                self.assertEqual([s[0] for s in spans], ["en", "zh"])
                for _, copy, text in spans:
                    self.assertEqual(copy, text)

    def test_each_game_is_titled_as_a_mini_game(self):
        # Where it is played, and on the Mini Games write-up; one spelling throughout.
        titles = {
            "skills": ("Skill Jam Mini Game", "技能停车场小游戏"),
            "agents": ("Agent Bricks Mini Game", "智能体打砖块小游戏"),
            "projects": ("Flip Card Mini Game", "翻牌小游戏"),
        }
        writeup = (ROOT / "pages" / "mini-games.html").read_text(encoding="utf-8")
        for page, (en, zh) in titles.items():
            with self.subTest(page=page):
                html = (ROOT / "pages" / (page + ".html")).read_text(encoding="utf-8")
                for text in (html, writeup):
                    self.assertRegex(text, r'<h3[^>]*><span data-lang="en">' + re.escape(en) + "</span>")
                self.assertIn('<span data-lang="zh">' + zh + "</span></h3>", html)
                self.assertNotIn("Minigame", html)
        self.assertNotIn("Minigame", writeup)

    def test_the_other_language_stays_hidden_while_the_page_loads(self):
        # Until i18n.js runs, only this rule hides the other language. A stylesheet rule that sets
        # display on a [data-lang] span must not win, or both show: the wedge title drew both
        # words side by side, a triangle twice as wide, for the first frames.
        i18n = (ROOT / "scripts" / "i18n.js").read_text(encoding="utf-8")
        self.assertRegex(i18n, r"'\[data-lang=\"' \+ other \+ '\"\]\{display:none !important\}'")

    def test_the_title_rule_leaves_the_other_language_hidden(self):
        # The same, for a visitor whose browser still has an older i18n.js cached.
        css = (ROOT / "styles.css").read_text(encoding="utf-8")
        rules = re.findall(r"\.wedge-title > span \{([^}]*)\}", css)
        self.assertTrue(rules)
        for rule in rules:
            self.assertNotIn("display", rule)

    def test_tooltips_follow_the_language(self):
        i18n = (ROOT / "scripts" / "i18n.js").read_text(encoding="utf-8")
        self.assertIn("data-ti-en", i18n)


if __name__ == "__main__":
    unittest.main()
