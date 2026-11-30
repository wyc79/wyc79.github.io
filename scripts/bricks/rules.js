// Agent Bricks, the rules: a pixel font, a wall of the agent skill names set
// on one grid, and a ball bounced off a bar to break them. Only a name's lit
// pixels are bricks. A hit knocks out every brick of that name within BLAST
// of the contact point; once BREAK_AT of a name is gone, the rest crumble and
// the name is "spoken". Speak every name to win.
//
// The names come from the page's own list, so a new skill joins the wall
// with no code change: more names add rows, so the wall (and the stage) grows
// taller and the letters keep their size.
//
// Pure and deterministic: no drawing, no clock, no randomness. The page
// (scripts/bricks/game.js) draws it and feeds it the bar position and time;
// tests/test_bricks.py runs it in node.
(function (BK) {
  'use strict';

  var STAGE_W = 720;
  var FRAME = 4;             // the stage's walls, drawn; the ball turns where it meets them
  var P_MAX = 9, MIN_P = 5;  // one pixel size for every name, within these
  var LONGEST = 2 / 3;       // the longest name spans at most this much of a row
  var CLEAR = 16;            // more than the ball: between names, rows and the frame, so it can pass
  var STAGGER = [0.5, 0.15, 0.85, 0.3, 0.7];      // where each row's spare room goes, row by row
  var PLAY = 212;            // room below the wall: the ball's run-up and the bar
  var PADDLE = { w: 110, h: 12, lift: 40 };       // the bar sits `lift` above the bottom
  var BALL = { r: 7, speed: 400 };
  var BLAST = 5;             // a hit's reach, in pixels of the grid
  var BREAK_AT = 0.9;        // share of a name's bricks gone before it breaks
  var MAX_ANGLE = 60 * Math.PI / 180;
  var SERVE_DELAY = 0.8;     // after a miss, the ball waits on the bar this long

  // 3 x 5 capitals, digits and '-'. Anything else is a gap.
  var FONT = {
    A: ['010', '101', '111', '101', '101'], B: ['110', '101', '110', '101', '110'],
    C: ['011', '100', '100', '100', '011'], D: ['110', '101', '101', '101', '110'],
    E: ['111', '100', '110', '100', '111'], F: ['111', '100', '110', '100', '100'],
    G: ['011', '100', '101', '101', '011'], H: ['101', '101', '111', '101', '101'],
    I: ['111', '010', '010', '010', '111'], J: ['001', '001', '001', '101', '010'],
    K: ['101', '101', '110', '101', '101'], L: ['100', '100', '100', '100', '111'],
    M: ['101', '111', '111', '101', '101'], N: ['110', '101', '101', '101', '101'],
    O: ['010', '101', '101', '101', '010'], P: ['110', '101', '110', '100', '100'],
    Q: ['010', '101', '101', '110', '011'], R: ['110', '101', '110', '101', '101'],
    S: ['011', '100', '010', '001', '110'], T: ['111', '010', '010', '010', '010'],
    U: ['101', '101', '101', '101', '111'], V: ['101', '101', '101', '101', '010'],
    W: ['101', '101', '111', '111', '101'], X: ['101', '101', '010', '101', '101'],
    Y: ['101', '101', '010', '010', '010'], Z: ['111', '001', '010', '100', '111'],
    0: ['111', '101', '101', '101', '111'], 1: ['010', '110', '010', '010', '111'],
    2: ['110', '001', '010', '100', '111'], 3: ['110', '001', '010', '001', '110'],
    4: ['101', '101', '111', '001', '001'], 5: ['111', '100', '110', '001', '110'],
    6: ['011', '100', '111', '101', '111'], 7: ['111', '001', '010', '010', '010'],
    8: ['111', '101', '111', '101', '111'], 9: ['111', '101', '111', '001', '110'],
    '-': ['000', '000', '111', '000', '000']
  };

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  // How a name is set: on one line, unless it is wider than `maxCols` pixels;
  // then it breaks after hyphens (mid-word only if a piece is still too long)
  // into as few lines as fit.
  function nameLines(text, maxCols) {
    text = String(text);
    var most = Math.max(1, Math.floor(((maxCols || Infinity) + 1) / 4));   // letters to a line
    if (text.length <= most) return [text];
    var lines = [], line = '';
    (text.match(/[^-]*-|[^-]+$/g) || [text]).forEach(function (part) {
      while (part.length > most) {
        if (line) { lines.push(line); line = ''; }
        lines.push(part.slice(0, most));
        part = part.slice(most);
      }
      if (line && (line + part).length > most) { lines.push(line); line = ''; }
      line += part;
    });
    if (line) lines.push(line);
    return lines;
  }

  // Lit pixels of one line or several (an array), each line centred: letters
  // 3 wide with a 1-pixel gap, 5 tall, a blank row between lines.
  function wordPixels(lines) {
    if (!Array.isArray(lines)) lines = [lines];
    var widths = lines.map(function (l) { return Math.max(1, String(l).length * 4 - 1); });
    var cols = Math.max.apply(null, widths), lit = [];
    lines.forEach(function (line, n) {
      var x0 = Math.floor((cols - widths[n]) / 2), y0 = n * 6;
      String(line).toUpperCase().split('').forEach(function (ch, k) {
        var g = FONT[ch];
        if (!g) return;
        for (var r = 0; r < 5; r++) for (var c = 0; c < 3; c++) if (g[r][c] === '1') lit.push([x0 + k * 4 + c, y0 + r]);
      });
    });
    return { cols: cols, rows: lines.length * 6 - 1, lit: lit };
  }

  // ----- The wall: one grid, the names set on it in rows -----
  // Every name is set in the same letters on one grid, which the page draws
  // as a faint board. The pixel size is the largest (up to P_MAX) at which the
  // longest name spans no more than LONGEST of a row. Rows are filled longest
  // name first, each into the first row with room; every other row runs the
  // other way and each row's spare room goes somewhere else, so the joins
  // between names don't line up, like a brick wall's.
  function gridFor(widest) {
    for (var p = P_MAX; ; p--) {
      var cols = Math.floor((STAGE_W - 2 * FRAME) / p), clear = Math.ceil(CLEAR / p), room = cols - 2 * clear;
      if (widest <= room * LONGEST || p <= MIN_P) return { p: p, cols: cols, clear: clear, room: room };
    }
  }

  // The wall for these names: { wall: {x, y, w, h, p, cols, rows}, words: [...] in list order }.
  // A word sits at grid cell (col, row) of the wall, at x = wall.x + col * p.
  function buildWall(names) {
    var widest = names.reduce(function (m, t) { return Math.max(m, String(t).length * 4 - 1); }, 1);
    var G = gridFor(widest), p = G.p, gap = G.clear, rows = [];
    var items = names.map(function (text, i) {
      var lines = nameLines(text, G.room);
      return { text: text, i: i, lines: lines, px: wordPixels(lines) };
    });
    items.slice().sort(function (a, b) { return b.px.cols - a.px.cols || a.i - b.i; }).forEach(function (it) {
      var row = rows.filter(function (r) { return r.used + gap + it.px.cols <= G.room; })[0];
      if (!row) rows.push(row = { items: [], used: -gap, h: 0 });
      row.items.push(it);
      row.used += gap + it.px.cols;
      row.h = Math.max(row.h, it.px.rows);
    });
    var y = gap;
    rows.forEach(function (row, r) {
      if (r % 2) row.items.reverse();
      var x = gap + Math.round((G.room - row.used) * STAGGER[r % STAGGER.length]);
      row.items.forEach(function (it) {
        it.col = x;
        it.row = y;
        x += it.px.cols + gap;
      });
      y += row.h + gap;
    });
    var edge = (STAGE_W - 2 * FRAME - G.cols * p) / 2;
    var wall = { x: FRAME + edge, y: FRAME + edge, w: G.cols * p, h: y * p, p: p, cols: G.cols, rows: y };
    var words = items.map(function (it) {
      var px = it.px, alive = new Uint8Array(px.cols * px.rows);
      px.lit.forEach(function (q) { alive[q[1] * px.cols + q[0]] = 1; });
      return { text: it.text, lines: it.lines, col: it.col, row: it.row, x: wall.x + it.col * p, y: wall.y + it.row * p,
        p: p, cols: px.cols, rows: px.rows, alive: alive, total: px.lit.length, left: px.lit.length, spoken: false };
    });
    return { wall: wall, words: words };
  }

  // ----- A game -----
  function createGame(names) {
    var built = buildWall(names), h = built.wall.y + built.wall.h + PLAY;
    var g = { words: built.words, wall: built.wall, stage: { w: STAGE_W, h: h },
      paddle: { x: STAGE_W / 2, y: h - PADDLE.lift }, ball: { x: 0, y: 0, vx: 0, vy: 0 },
      state: 'ready', time: 0, misses: 0, serves: 0, serveTimer: 0 };
    onBar(g);
    return g;
  }

  function onBar(g) {
    g.ball.x = g.paddle.x;
    g.ball.y = g.paddle.y - BALL.r - 1;
    g.ball.vx = 0;
    g.ball.vy = 0;
  }

  // Serves alternate a little left and a little right of straight up.
  function launch(g) {
    var a = (g.serves % 2 ? 1 : -1) * 12 * Math.PI / 180;
    g.serves++;
    g.state = 'playing';
    g.ball.vx = BALL.speed * Math.sin(a);
    g.ball.vy = -BALL.speed * Math.cos(a);
  }

  function start(g) { if (g.state === 'ready' || g.state === 'serve') launch(g); }

  function setPaddle(g, x) {
    g.paddle.x = clamp(x, FRAME + PADDLE.w / 2, g.stage.w - FRAME - PADDLE.w / 2);
    if (g.state === 'ready' || g.state === 'serve') onBar(g);
  }

  // The nearest live brick the ball touches, across every name.
  function findHit(g) {
    var b = g.ball, r = BALL.r, best = null;
    g.words.forEach(function (w, wi) {
      if (w.spoken) return;
      if (b.x + r < w.x || b.x - r > w.x + w.cols * w.p || b.y + r < w.y || b.y - r > w.y + w.rows * w.p) return;
      var c0 = Math.max(0, Math.floor((b.x - r - w.x) / w.p)), c1 = Math.min(w.cols - 1, Math.floor((b.x + r - w.x) / w.p));
      var r0 = Math.max(0, Math.floor((b.y - r - w.y) / w.p)), r1 = Math.min(w.rows - 1, Math.floor((b.y + r - w.y) / w.p));
      for (var row = r0; row <= r1; row++) {
        for (var col = c0; col <= c1; col++) {
          if (!w.alive[row * w.cols + col]) continue;
          var x0 = w.x + col * w.p, y0 = w.y + row * w.p;
          var px = clamp(b.x, x0, x0 + w.p), py = clamp(b.y, y0, y0 + w.p);
          var d2 = (b.x - px) * (b.x - px) + (b.y - py) * (b.y - py);
          if (d2 < r * r && (!best || d2 < best.d2)) best = { wi: wi, px: px, py: py, d2: d2 };
        }
      }
    });
    return best;
  }

  // Knocks out every live brick of name `wi` whose centre is within BLAST of
  // its pixels, so big and small names chip away at the same rate.
  function blast(g, wi, x, y) {
    var w = g.words[wi], cells = [];
    for (var k = 0; k < w.alive.length; k++) {
      if (!w.alive[k]) continue;
      var cx = w.x + (k % w.cols + 0.5) * w.p, cy = w.y + (Math.floor(k / w.cols) + 0.5) * w.p;
      if ((cx - x) * (cx - x) + (cy - y) * (cy - y) <= BLAST * BLAST * w.p * w.p) { w.alive[k] = 0; cells.push(k); }
    }
    w.left -= cells.length;
    return cells;
  }

  // A name with BREAK_AT of it gone crumbles and is spoken; every name spoken wins.
  function settle(g, wi) {
    var w = g.words[wi], ev = [];
    if (!w.spoken && w.left <= w.total * (1 - BREAK_AT) + 1e-9) {
      var cells = [];
      for (var k = 0; k < w.alive.length; k++) if (w.alive[k]) { w.alive[k] = 0; cells.push(k); }
      w.left = 0;
      w.spoken = true;
      ev.push({ type: 'spoken', word: wi, cells: cells });
    }
    if (g.state !== 'won' && g.words.length && g.words.every(function (x) { return x.spoken; })) {
      g.state = 'won';
      ev.push({ type: 'win' });
    }
    return ev;
  }

  function move(g, h, ev) {
    var b = g.ball, r = BALL.r, lo = FRAME + r, hi = g.stage.w - FRAME - r;
    b.x += b.vx * h;
    b.y += b.vy * h;
    if (b.x < lo) { b.x = lo; b.vx = Math.abs(b.vx); }
    if (b.x > hi) { b.x = hi; b.vx = -Math.abs(b.vx); }
    if (b.y < lo) { b.y = lo; b.vy = Math.abs(b.vy); }
    // The bar: where the ball lands on it sets the angle it leaves at.
    var half = PADDLE.w / 2;
    var top = g.paddle.y;
    if (b.vy > 0 && b.y + r >= top && b.y - r <= top + PADDLE.h && Math.abs(b.x - g.paddle.x) <= half + r * 0.5) {
      var a = clamp((b.x - g.paddle.x) / half, -1, 1) * MAX_ANGLE;
      b.vx = BALL.speed * Math.sin(a);
      b.vy = -BALL.speed * Math.cos(a);
      b.y = top - r;
      ev.push({ type: 'bounce' });
      return;
    }
    var hit = findHit(g);
    if (hit) {
      var nx = b.x - hit.px, ny = b.y - hit.py, len = Math.sqrt(hit.d2);
      if (!len) b.vy = -b.vy;
      else if (Math.abs(nx) > Math.abs(ny)) b.vx = (nx > 0 ? 1 : -1) * Math.abs(b.vx);
      else b.vy = (ny > 0 ? 1 : -1) * Math.abs(b.vy);
      if (len) { b.x = hit.px + nx / len * (r + 0.01); b.y = hit.py + ny / len * (r + 0.01); }
      var cells = blast(g, hit.wi, hit.px, hit.py);
      ev.push({ type: 'break', word: hit.wi, x: hit.px, y: hit.py, cells: cells });
      ev.push.apply(ev, settle(g, hit.wi));
      return;
    }
    if (b.y - r > g.stage.h) {
      g.misses++;
      g.state = 'serve';
      g.serveTimer = SERVE_DELAY;
      onBar(g);
      ev.push({ type: 'miss' });
    }
  }

  // Advances the game by dt seconds; returns what happened, in order.
  function step(g, dt) {
    var ev = [];
    if (g.state === 'ready' || g.state === 'won') return ev;
    g.time += dt;
    if (g.state === 'serve') {
      g.serveTimer -= dt;
      onBar(g);
      if (g.serveTimer <= 0) launch(g);
      return ev;
    }
    var n = Math.max(1, Math.ceil(BALL.speed * dt / 3)), h = dt / n;
    for (var i = 0; i < n && g.state === 'playing'; i++) move(g, h, ev);
    return ev;
  }

  BK.STAGE_W = STAGE_W;
  BK.FRAME = FRAME;
  BK.MIN_P = MIN_P;
  BK.PADDLE = PADDLE;
  BK.BALL = BALL;
  BK.BLAST = BLAST;
  BK.BREAK_AT = BREAK_AT;
  BK.FONT = FONT;
  BK.nameLines = nameLines;
  BK.wordPixels = wordPixels;
  BK.buildWall = buildWall;
  BK.createGame = createGame;
  BK.start = start;
  BK.setPaddle = setPaddle;
  BK.settle = settle;
  BK.step = step;
})(globalThis.AgentBricks = globalThis.AgentBricks || {});
