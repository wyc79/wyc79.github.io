"""Section order: the masthead index (page-header.js), the landing menu
(p3-menu.js) and each page's section number agree, and pages with a mini
game are marked with a "*"."""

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

    def test_section_numbers_match_the_order(self):
        for i, name in enumerate(ORDER, 1):
            with self.subTest(page=name):
                html = (ROOT / "pages" / (name + ".html")).read_text(encoding="utf-8")
                self.assertRegex(html, r'class="page-section" data-index="%02d"' % i)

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

    def test_tooltips_follow_the_language(self):
        i18n = (ROOT / "scripts" / "i18n.js").read_text(encoding="utf-8")
        self.assertIn("data-ti-en", i18n)


if __name__ == "__main__":
    unittest.main()
