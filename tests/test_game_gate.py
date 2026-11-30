"""The gate over each mini game (scripts/game-gate.js): a pale overlay until
the player clicks it, so the page scrolls and clicks as usual until then.
Leaving the game (a click outside it, scrolling it away, another tab, Escape)
stops it again: before any play the overlay asks to start, during play it
offers Continue or Restart. The transitions are pure and run in node; the
pages are checked for loading the gate and using it."""

import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GATE = ROOT / "scripts" / "game-gate.js"
NODE = shutil.which("node")
GAMES = {   # page: the script that runs its game
    "skills": "skilljam/page.js",
    "agents": "bricks/game.js",
    "projects": "flip-game.js",
}


def run_next(cases):
    """GameGate.next(state, event, progress) for each case."""
    prog = ("require(" + json.dumps(str(GATE)) + ");\nconst G = globalThis.GameGate;\n"
            "console.log(JSON.stringify(" + json.dumps(cases) + ".map(c => G.next(c[0], c[1], c[2]))));")
    out = subprocess.run([NODE, "-e", prog], capture_output=True, text=True, timeout=30, encoding="utf-8")
    if out.returncode != 0:
        raise AssertionError("node failed:\n" + out.stderr[-3000:])
    return json.loads(out.stdout)


@unittest.skipUnless(NODE, "node not installed")
class Transitions(unittest.TestCase):
    def test_a_click_on_the_overlay_starts_the_game(self):
        self.assertEqual(run_next([["idle", "start", "fresh"]]), ["active"])

    def test_leaving_before_any_play_asks_to_start_again(self):
        self.assertEqual(run_next([["active", "leave", "fresh"]]), ["idle"])

    def test_leaving_during_play_offers_continue_or_restart(self):
        self.assertEqual(run_next([["active", "leave", "playing"], ["paused", "continue", "playing"],
                                   ["paused", "restart", "fresh"]]), ["paused", "active", "active"])

    def test_a_finished_game_is_left_alone(self):
        # Its own result card is showing; there is nothing to pause.
        self.assertEqual(run_next([["active", "leave", "over"]]), ["active"])

    def test_leaving_a_stopped_game_changes_nothing(self):
        self.assertEqual(run_next([["idle", "leave", "fresh"], ["paused", "leave", "playing"]]), ["idle", "paused"])

    def test_a_reset_while_paused_goes_back_to_click_to_play(self):
        self.assertEqual(run_next([["paused", "reset", "fresh"], ["active", "reset", "fresh"],
                                   ["idle", "reset", "fresh"]]), ["idle", "active", "idle"])

    def test_a_press_anywhere_off_the_board_pauses_except_on_the_games_own_controls(self):
        prog = ("require(" + json.dumps(str(GATE)) + ");\nconst G = globalThis.GameGate;\n"
                "console.log(JSON.stringify(['stage', 'control', 'game', 'page'].map(G.leaves)));")
        out = subprocess.run([NODE, "-e", prog], capture_output=True, text=True, timeout=30, encoding="utf-8")
        self.assertEqual(json.loads(out.stdout), [False, False, True, True], out.stderr[-2000:])

    def test_the_editor_takes_over_and_hands_back_a_running_game(self):
        self.assertEqual(run_next([["active", "suspend", "playing"], ["idle", "suspend", "fresh"],
                                   ["off", "leave", "playing"], ["off", "start", "fresh"],
                                   ["off", "resume", "fresh"]]), ["off", "off", "off", "off", "active"])


class Pages(unittest.TestCase):
    def test_every_game_page_loads_the_gate_before_its_game(self):
        for page, script in GAMES.items():
            with self.subTest(page=page):
                html = (ROOT / "pages" / (page + ".html")).read_text(encoding="utf-8")
                srcs = re.findall(r'<script\b[^>]*\bsrc="([^"]+)"', html)
                names = [s.split("scripts/", 1)[-1] for s in srcs]
                self.assertIn("game-gate.js", names)
                self.assertLess(names.index("game-gate.js"), names.index(script))

    def test_every_game_goes_through_the_gate(self):
        for script in GAMES.values():
            with self.subTest(script=script):
                self.assertIn("GameGate.create(", (ROOT / "scripts" / script).read_text(encoding="utf-8"))

    def test_every_end_screen_sits_on_the_same_veil_as_the_pause_card(self):
        results = {"skills": "data-sj-result", "agents": "data-bk-result", "projects": 'id="flip-message"'}
        for page, marker in results.items():
            with self.subTest(page=page):
                html = (ROOT / "pages" / (page + ".html")).read_text(encoding="utf-8")
                tag = re.search(r"<div\b[^>]*" + re.escape(marker) + r"[^>]*>\s*<div\b[^>]*>", html)
                self.assertIsNotNone(tag, marker)
                self.assertIn('class="game-veil"', tag.group(0))
                self.assertIn('class="game-card"', tag.group(0))
                self.assertIn('data-lang="zh"', html[tag.end():tag.end() + 600])   # in both languages
        gate = GATE.read_text(encoding="utf-8")
        self.assertIn("game-veil", gate)
        self.assertIn("game-card", gate)

    def test_the_gate_stops_on_outside_clicks_scrolling_tabs_and_escape(self):
        js = GATE.read_text(encoding="utf-8")
        for needle in ("'pointerdown'", "IntersectionObserver", "'visibilitychange'", "'Escape'"):
            self.assertIn(needle, js)


if __name__ == "__main__":
    unittest.main()
