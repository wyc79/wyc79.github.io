"""Agent Bricks rules (scripts/bricks/rules.js): the pixel font, the word-cloud
wall of agent skill names, the ball and bar, breaking names, and how long a
good player takes to clear the wall."""

import json
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RULES = ROOT / "scripts" / "bricks" / "rules.js"
NODE = shutil.which("node")
needs_node = unittest.skipUnless(NODE, "node not installed")

NAMES = ["oa-practice", "code-winnow", "cheatsheet-creator", "research-viz",
         "calendar-creator", "agent-delegation", "then-me", "skill-skill"]
# Twice as many, for when more skills are added.
MORE = NAMES + ["prompt-lint", "eval-harness", "doc-weaver", "trace-viewer",
                "data-wrangler", "unity-helper", "ue5-blueprints", "playtest-notes"]


def run_bk(body: str, timeout: int = 120):
    prog = ("globalThis.self = globalThis;\nrequire(" + json.dumps(str(RULES)) + ");\n"
            "const BK = globalThis.AgentBricks;\nconst NAMES = " + json.dumps(NAMES) + ";\n"
            "const MORE = " + json.dumps(MORE) + ";\n" + body)
    out = subprocess.run([NODE, "-e", prog], capture_output=True, text=True, timeout=timeout, encoding="utf-8")
    if out.returncode != 0:
        raise AssertionError("node failed:\n" + out.stderr[-3000:])
    return json.loads(out.stdout)


# A good player: the bar is always under the ball, aimed a little differently each time.
AUTOPLAY = """
function autoplay(seed, limit, names) {
  const g = BK.createGame(names || NAMES);
  let s = seed >>> 0, aim = 0, hits = 0, spoken = 0;
  const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  BK.start(g);
  while (g.state !== 'won' && g.time < (limit || 600)) {
    BK.setPaddle(g, g.ball.x + aim);
    BK.step(g, 1 / 60).forEach(e => {
      if (e.type === 'bounce') { hits++; aim = (rnd() - 0.5) * 90; }
      if (e.type === 'spoken') spoken++;
    });
  }
  return { state: g.state, time: Math.round(g.time), misses: g.misses, hits, spoken };
}
"""


@needs_node
class Font(unittest.TestCase):
    def test_every_glyph_is_three_by_five(self):
        got = run_bk("""
            const keys = Object.keys(BK.FONT);
            const bad = keys.filter(k => BK.FONT[k].length !== 5 || BK.FONT[k].some(r => !/^[01]{3}$/.test(r)));
            const shapes = new Set(keys.map(k => BK.FONT[k].join('')));
            console.log(JSON.stringify([keys.length, bad, shapes.size]));
        """)
        self.assertGreaterEqual(got[0], 37)            # A-Z, 0-9 and '-'
        self.assertEqual(got[1], [])
        self.assertEqual(got[2], got[0])               # no two glyphs alike

    def test_word_pixels(self):
        got = run_bk("""
            const a = BK.wordPixels('then-me'), b = BK.wordPixels('THEN-ME');
            const lit = 'then-me'.toUpperCase().split('').reduce((n, ch) => n + BK.FONT[ch].join('').split('1').length - 1, 0);
            console.log(JSON.stringify([a.cols, a.rows, a.lit.length === lit, JSON.stringify(a) === JSON.stringify(b)]));
        """)
        self.assertEqual(got, [27, 5, True, True])     # 7 letters, 3 wide with 1 between

    def test_names_stay_on_one_line_unless_too_wide(self):
        got = run_bk("""
            const two = BK.wordPixels(['cheatsheet-', 'creator']);
            console.log(JSON.stringify([NAMES.map(n => BK.nameLines(n)), BK.nameLines('cheatsheet-creator', 43),
              BK.nameLines('agent-delegation', 43), two.cols, two.rows]));
        """)
        self.assertEqual(got[0], [[n] for n in NAMES])
        self.assertEqual(got[1], ["cheatsheet-", "creator"])   # only a name wider than the row splits, at a hyphen
        self.assertEqual(got[2], ["agent-", "delegation"])
        self.assertEqual(got[3:], [43, 11])            # 11 letters wide; two lines of 5 with 1 between


@needs_node
class Wall(unittest.TestCase):
    FITS = """
        function audit(names) {
            const built = BK.buildWall(names), ws = built.words, W = built.wall, bad = [];
            const CLEAR = 2 * BK.BALL.r + 1, inner = { x0: BK.FRAME, y0: BK.FRAME, x1: BK.STAGE_W - BK.FRAME };
            const box = w => ({ x: w.x, y: w.y, w: w.cols * w.p, h: w.rows * w.p });
            ws.forEach((w, i) => {
              const r = box(w);
              if (r.x < W.x - 1e-6 || r.y < W.y - 1e-6 || r.x + r.w > W.x + W.w + 1e-6 || r.y + r.h > W.y + W.h + 1e-6) bad.push('out ' + i);
              // The ball fits between a name and the frame, so it can get behind the wall.
              if (r.x - inner.x0 < CLEAR || inner.x1 - r.x - r.w < CLEAR || r.y - inner.y0 < CLEAR) bad.push('against the frame ' + i);
              ws.forEach((v, j) => {
                if (j <= i) return;
                const s = box(v);
                const dx = Math.max(s.x - r.x - r.w, r.x - s.x - s.w), dy = Math.max(s.y - r.y - r.h, r.y - s.y - s.h);
                if (dx < CLEAR && dy < CLEAR) bad.push((dx < 0 && dy < 0 ? 'overlap ' : 'tight ') + i + ' ' + j);
              });
            });
            return [ws.map(w => w.text), bad, Math.min(...ws.map(w => w.p)), W.h];
        }
    """

    def test_every_name_fits_on_the_wall_with_room_for_the_ball(self):
        got = run_bk(self.FITS + "console.log(JSON.stringify(audit(NAMES)));")
        self.assertEqual(got[0], NAMES)                # same order as the list
        self.assertEqual(got[1], [])
        self.assertGreaterEqual(got[2], 5)             # every name stays readable

    def test_more_skills_grow_the_wall_and_keep_the_letter_size(self):
        got = run_bk(self.FITS + """
            const few = BK.createGame(NAMES), many = BK.createGame(MORE), one = audit(['solo-skill']);
            console.log(JSON.stringify([audit(NAMES), audit(MORE), one,
              [few.stage.h, many.stage.h, many.paddle.y - many.wall.y - many.wall.h === few.paddle.y - few.wall.y - few.wall.h]]));
        """)
        few, many, one, stage = got
        self.assertEqual(many[0], MORE)
        self.assertEqual(many[1], [])
        self.assertEqual(many[2], few[2])              # no longer name, so the same letters
        self.assertGreater(many[3], few[3])            # a taller wall
        self.assertEqual(one[1], [])
        self.assertGreater(stage[1], stage[0])         # and a taller stage, with the same room to play below

    def test_one_grid_under_every_name(self):
        # One pixel size, so every name is set in the same letters, each on the
        # board's grid; the same layout every time.
        got = run_bk("""
            const b = BK.buildWall(NAMES), W = b.wall, ws = b.words, again = BK.buildWall(NAMES);
            const onGrid = v => Math.abs(v - Math.round(v)) < 1e-9;
            console.log(JSON.stringify([[...new Set(ws.map(w => w.p))].length, ws[0].p === W.p,
              ws.every(w => onGrid((w.x - W.x) / W.p) && onGrid((w.y - W.y) / W.p)),
              W.cols * W.p === W.w && W.rows * W.p === W.h,
              JSON.stringify(b) === JSON.stringify(again)]));
        """)
        self.assertEqual(got, [1, True, True, True, True])

    def test_long_names_run_along_a_row_and_short_ones_are_small(self):
        got = run_bk("""
            const b = BK.buildWall(NAMES), W = b.wall, ws = b.words;
            const share = n => ws[NAMES.indexOf(n)].cols * W.p / W.w;
            console.log(JSON.stringify([ws.map(w => w.rows), share('cheatsheet-creator'), share('then-me')]));
        """)
        self.assertEqual(got[0], [5] * len(NAMES))     # every name on one line
        self.assertGreaterEqual(got[1], 0.5)           # the longest takes most of a row
        self.assertLessEqual(got[1], 0.95)
        self.assertLess(got[2], 0.3)                   # a short one is a small block

    def test_rows_are_staggered(self):
        # Names share rows, and the rows don't all line up at the same column.
        got = run_bk("""
            const ws = BK.buildWall(NAMES).words;
            console.log(JSON.stringify([new Set(ws.map(w => w.y)).size, new Set(ws.map(w => w.x)).size]));
        """)
        rows, starts = got
        self.assertLess(rows, len(NAMES))
        self.assertGreaterEqual(starts, 4)


@needs_node
class Play(unittest.TestCase):
    def test_the_ball_is_slow_enough_to_follow(self):
        self.assertEqual(run_bk("console.log(BK.BALL.speed)"), 400)

    def test_ball_waits_on_the_bar_until_started(self):
        got = run_bk("""
            const g = BK.createGame(NAMES);
            BK.setPaddle(g, 200); BK.step(g, 0.5);
            const before = [g.state, Math.round(g.ball.x), g.time];
            BK.start(g); BK.step(g, 0.1);
            console.log(JSON.stringify([before, g.state, g.ball.vy < 0]));
        """)
        self.assertEqual(got, [["ready", 200, 0], "playing", True])

    def test_bar_sends_the_ball_by_where_it_lands(self):
        got = run_bk("""
            const out = [-1, 0, 1].map(side => {
              const g = BK.createGame(NAMES); BK.start(g);
              BK.setPaddle(g, 360);
              g.ball.x = 360 + side * BK.PADDLE.w * 0.45; g.ball.y = g.paddle.y - 30; g.ball.vx = 0; g.ball.vy = BK.BALL.speed;
              const ev = []; for (let i = 0; i < 20; i++) ev.push(...BK.step(g, 1 / 60));
              return [Math.sign(Math.round(g.ball.vx)), g.ball.vy < 0, Math.round(Math.hypot(g.ball.vx, g.ball.vy)), ev.some(e => e.type === 'bounce')];
            });
            console.log(JSON.stringify(out));
        """)
        speed = run_bk("console.log(BK.BALL.speed)")
        self.assertEqual(got, [[-1, True, speed, True], [0, True, speed, True], [1, True, speed, True]])

    def test_ball_and_bar_stay_inside_the_drawn_frame(self):
        # The frame is drawn on the stage; the ball turns where it meets it.
        got = run_bk("""
            const g = BK.createGame(NAMES); BK.start(g);
            const fx = BK.FRAME + BK.BALL.r;
            // One unit from the frame, heading into it; a step of two units, short enough to be a single move.
            const dt = 2 / BK.BALL.speed;
            g.ball.x = fx + 1; g.ball.y = g.paddle.y - 60; g.ball.vx = -BK.BALL.speed; g.ball.vy = 0;
            BK.step(g, dt);
            const left = [Math.abs(g.ball.x - fx) < 1e-6, g.ball.vx > 0];
            g.ball.x = fx; g.ball.y = fx + 1; g.ball.vx = 0; g.ball.vy = -BK.BALL.speed;   // in the free lane by the frame
            BK.step(g, dt);
            const top = [Math.abs(g.ball.y - fx) < 1e-6, g.ball.vy > 0];
            BK.setPaddle(g, -100); const barL = g.paddle.x;
            BK.setPaddle(g, 9999); const barR = g.paddle.x;
            console.log(JSON.stringify([BK.FRAME >= 3, left, top,
              barL === BK.FRAME + BK.PADDLE.w / 2, barR === g.stage.w - BK.FRAME - BK.PADDLE.w / 2]));
        """)
        self.assertEqual(got, [True, [True, True], [True, True], True, True])

    def test_a_miss_counts_and_serves_again(self):
        got = run_bk("""
            const g = BK.createGame(NAMES); BK.start(g);
            BK.setPaddle(g, 100);
            g.ball.x = 600; g.ball.y = g.paddle.y + 20; g.ball.vx = 0; g.ball.vy = BK.BALL.speed;
            const ev = []; for (let i = 0; i < 30; i++) ev.push(...BK.step(g, 1 / 60));
            const served = [g.misses, g.state, ev.filter(e => e.type === 'miss').length];
            for (let i = 0; i < 40; i++) BK.step(g, 1 / 60);       // the serve delay has passed
            console.log(JSON.stringify([served, g.state, g.misses]));
        """)
        self.assertEqual(got, [[1, "serve", 1], "playing", 1])

    def test_hitting_a_name_knocks_out_a_blast_of_bricks(self):
        got = run_bk("""
            const g = BK.createGame(NAMES); BK.start(g);
            const w = g.words[0], before = w.left;
            // Aim the ball straight up into the middle of the first name's bottom row.
            let c = -1; for (let i = 0; i < w.cols; i++) if (w.alive[4 * w.cols + i]) { c = i; if (i > w.cols / 3) break; }
            g.ball.x = w.x + (c + 0.5) * w.p; g.ball.y = w.y + w.rows * w.p + 8; g.ball.vx = 0; g.ball.vy = -BK.BALL.speed;
            // Right after the step that hits it, before the ball can reach the row below.
            let hit = null; for (let i = 0; i < 60 && !hit; i++) hit = BK.step(g, 1 / 480).find(e => e.type === 'break');
            console.log(JSON.stringify([!!hit, hit && hit.word, before - w.left > 1, g.ball.vy > 0]));
        """)
        self.assertEqual(got, [True, 0, True, True])

    def test_a_name_is_broken_once_90_percent_of_it_is_gone(self):
        # So nobody has to chase the last few pixels; the rest crumble.
        got = run_bk("""
            const g = BK.createGame(NAMES); BK.start(g);
            const w = g.words[6], keep = Math.floor(w.total * 0.1);
            // Knock bricks out one at a time until one more than 10% is left, then one more.
            const cells = []; for (let i = 0; i < w.alive.length; i++) if (w.alive[i]) cells.push(i);
            const take = i => { w.alive[i] = 0; w.left--; };
            cells.slice(0, cells.length - keep - 1).forEach(take);
            const before = BK.settle(g, 6);
            const still = [w.left === keep + 1, w.spoken];
            take(cells[cells.length - keep - 1]);
            const after = BK.settle(g, 6);
            console.log(JSON.stringify([BK.BREAK_AT, still, before.length, w.spoken, w.left, Array.from(w.alive).every(a => !a), after.map(e => e.type)]));
        """)
        self.assertEqual(got, [0.9, [True, False], 0, True, 0, True, ["spoken"]])

    def test_breaking_every_name_wins_once(self):
        got = run_bk("""
            const g = BK.createGame(NAMES); BK.start(g);
            const types = [];
            g.words.forEach((w, i) => { w.alive.fill(0); w.left = 0; types.push(...BK.settle(g, i).map(e => e.type)); });
            types.push(...BK.step(g, 1 / 60).map(e => e.type));
            console.log(JSON.stringify([g.state, types.filter(t => t === 'spoken').length, types.filter(t => t === 'win').length]));
        """)
        self.assertEqual(got, ["won", 8, 1])


@needs_node
class Pace(unittest.TestCase):
    def test_a_good_player_clears_the_wall_in_a_few_minutes(self):
        got = run_bk(AUTOPLAY + "console.log(JSON.stringify([11, 29, 47].map(s => autoplay(s))));", timeout=300)
        for run in got:
            with self.subTest(run=run):
                self.assertEqual(run["state"], "won")
                self.assertEqual(run["spoken"], 8)
                self.assertGreaterEqual(run["time"], 60)
                self.assertLessEqual(run["time"], 300)

    def test_twice_the_skills_is_still_winnable(self):
        got = run_bk(AUTOPLAY + "console.log(JSON.stringify(autoplay(11, 900, MORE)));", timeout=300)
        self.assertEqual(got["state"], "won")
        self.assertEqual(got["spoken"], 16)

    def test_same_play_same_game(self):
        got = run_bk(AUTOPLAY + "console.log(JSON.stringify([autoplay(5, 40), autoplay(5, 40)]));")
        self.assertEqual(got[0], got[1])


if __name__ == "__main__":
    unittest.main()
