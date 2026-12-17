"""The Agents page lists every agent skill, each with a repository link, an
install command and an English and Chinese pitch."""

import re
import unittest
from pathlib import Path

PAGE = Path(__file__).resolve().parents[1] / "pages" / "agents.html"


def items(html):
    return re.findall(r'<details class="agent-item">(.*?)</details>', html, re.S)


class AgentsPage(unittest.TestCase):
    HTML = PAGE.read_text(encoding="utf-8")

    def test_new_skills_are_listed_with_their_install_commands(self):
        expected = {
            "then-me": "npx skills add https://github.com/wyc79/then-me-skill --skill '*'",
            "skill-skill": "npx skills add wyc79/skill-skill",
            "build-essential": "npx skills add wyc79/build-essential-skill",
            "palimtex": "npx skills add wyc79/palimtex --skill palimtex-review",
        }
        found = {}
        for body in items(self.HTML):
            name = re.search(r'class="agent-name"[^>]*>([^<]+)</a>', body).group(1)
            install = re.search(r"<code data-install>(.*?)</code>", body)
            found[name] = install.group(1) if install else None
        for name, command in expected.items():
            self.assertEqual(found.get(name), command, name)

    def test_every_skill_has_a_repo_link_and_both_languages(self):
        for body in items(self.HTML):
            with self.subTest(item=body[:80]):
                self.assertRegex(body, r'href="https://github\.com/wyc79/[\w-]+"')
                pitch = re.search(r'<span class="agent-pitch">(.*?)</span>\s*</summary>', body, re.S).group(1)
                self.assertIn('data-lang="en"', pitch)
                self.assertIn('data-lang="zh"', pitch)

    def test_skills_are_grouped_by_what_they_are_for(self):
        groups = re.findall(r'<section class="agent-group"[^>]*>\s*<h3[^>]*><span data-lang="en">(.*?)</span>'
                            r'<span data-lang="zh">(.*?)</span></h3>\s*<div class="agent-list">(.*?)</div>\s*</section>',
                            self.HTML, re.S)
        got = [(en, zh, re.findall(r'class="agent-name"[^>]*>([^<]+)</a>', body)) for en, zh, body in groups]
        self.assertEqual(got, [
            ("Meta", "元技能", ["skill-skill", "build-essential", "agent-delegation"]),
            ("Problem solving", "解决问题", ["oa-practice", "code-winnow", "cheatsheet-creator", "research-viz",
                                         "palimtex", "calendar-creator"]),
            ("Exploring &amp; fun", "探索与趣味", ["then-me"]),
        ])
        self.assertEqual(sum(len(g[2]) for g in got), len(items(self.HTML)))   # every skill is in a group

    def test_numbering_runs_on_across_the_groups(self):
        css = (PAGE.parents[1] / "styles.css").read_text(encoding="utf-8")
        self.assertIn("#agents { counter-reset: agent; }", css)
        self.assertNotRegex(css, r"\.agent-(list|group)[^{]*\{[^}]*counter-reset")

    def test_description_mentions_the_new_skills(self):
        meta = re.search(r'<meta name="description" content="([^"]+)" data-zh="([^"]+)"', self.HTML)
        self.assertIn("past self", meta.group(1))
        self.assertIn("evaluat", meta.group(1))
        self.assertIn("repositories for coding agents", meta.group(1))
        self.assertIn("LaTeX", meta.group(1))
        self.assertIn("过去的自己", meta.group(2))
        self.assertIn("LaTeX", meta.group(2))


class AgentBricksOnThePage(unittest.TestCase):
    HTML = PAGE.read_text(encoding="utf-8")

    def test_game_sits_below_the_list(self):
        html = self.HTML
        self.assertLess(html.index('class="agent-list"'), html.index('<section class="bk" id="agent-bricks"'))
        for needle in ('class="bk-canvas" tabindex="0"', 'data-bk-restart', 'data-bk-say', 'aria-live="polite"',
                       'data-bk-result', 'href="mini-games.html#agent-bricks"'):
            self.assertIn(needle, html)

    def test_scripts_load_deferred_in_order(self):
        tags = re.findall(r'<script\b[^>]*src="([^"]*bricks/[^"]+)"[^>]*>', self.HTML)
        self.assertEqual([t.rsplit("/", 1)[-1] for t in tags], ["rules.js", "game.js"])
        for tag in re.findall(r'<script\b[^>]*src="[^"]*bricks/[^"]*"[^>]*>', self.HTML):
            self.assertIn("defer", tag)

    def test_the_mouse_steers_the_bar_from_anywhere_on_the_page(self):
        # Leaving the frame doesn't drop the bar; only a click outside pauses (scripts/game-gate.js).
        js = (PAGE.parents[1] / "scripts" / "bricks" / "game.js").read_text(encoding="utf-8")
        handler = re.search(r"document\.addEventListener\('pointermove', function \(e\) \{(.*?)\}\);", js, re.S)
        self.assertIsNotNone(handler)
        self.assertIn("'mouse'", handler.group(1))     # a finger only steers on the board, so it can still scroll the page

    def test_the_write_up_covers_it(self):
        html = (PAGE.parent / "mini-games.html").read_text(encoding="utf-8")
        self.assertIn('id="agent-bricks"', html)
        self.assertIn('href="agents.html#agent-bricks"', html)


if __name__ == "__main__":
    unittest.main()
