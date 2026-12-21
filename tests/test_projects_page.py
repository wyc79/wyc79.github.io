"""The Projects page leads its games group with Only Fights, as a major card
linking to a page that exists."""

import re
import unittest
from pathlib import Path

PAGES = Path(__file__).resolve().parents[1] / "pages"


class ProjectsPage(unittest.TestCase):
    HTML = (PAGES / "projects.html").read_text(encoding="utf-8")

    def test_only_fights_is_the_first_game(self):
        group = re.search(r'<div class="project-group" data-group="game">(.*?)</div>\s*</div>', self.HTML, re.S).group(1)
        first = re.search(r'<article class="([^"]+)">\s*<a class="card-cover" href="([^"]+)"', group)
        self.assertEqual(first.group(2), "only-fights.html")
        self.assertIn("project-card--2x2", first.group(1))
        self.assertTrue((PAGES / "only-fights.html").exists())

    def test_palimtex_is_the_first_agentic_project(self):
        group = re.search(r'<div class="project-group" data-group="agentic">(.*?)</div>\s*</div>', self.HTML, re.S).group(1)
        first = re.search(r'<article class="([^"]+)">\s*<a class="card-cover" href="([^"]+)"', group)
        self.assertEqual(first.group(2), "palimtex.html")
        self.assertIn("project-card--2x2", first.group(1))
        self.assertTrue((PAGES / "palimtex.html").exists())


if __name__ == "__main__":
    unittest.main()
