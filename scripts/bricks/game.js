// Agent Bricks on the Agents page: draws the rules (scripts/bricks/rules.js),
// moves the bar with the mouse, a finger or the arrow keys, and lets every
// broken name speak: its one-line pitch types out under the wall and its row
// in the list lights up. The names and pitches are read from the list itself,
// so a skill added there joins the wall. A win pays the stone EXP bar
// ('yc-game-win' { game: 'bricks' }, scripts/stone-exp.js). It sits behind
// a gate (scripts/game-gate.js): the first click wakes it, the next serves.
(function (BK) {
  'use strict';

  var TEXT = {
    en: {
      start: 'Click, tap or press Space to serve',
      intro: 'Every name up there is one of the skills above. Break one to hear what it does.',
      cleared: 'Wall cleared',
      clearedIn: function (s, m) { return 'Every name broken in ' + s + ' s, ' + m + (m === 1 ? ' miss.' : ' misses.'); }
    },
    zh: {
      start: '点击、轻触或按空格发球',
      intro: '墙上每个名字都是上面的一项技能，打碎一个，就能听它说说自己是做什么的。',
      cleared: '砖墙打穿了',
      clearedIn: function (s, m) { return '用时 ' + s + ' 秒打碎了所有名字，漏球 ' + m + ' 次。'; }
    }
  };
  var FONT = '"Bebas Neue", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  var KEY_SPEED = 620;       // stage units a second when steering with the arrow keys

  function lang() { return window.YCI18N && window.YCI18N.current() === 'zh' ? 'zh' : 'en'; }
  function T() { return TEXT[lang()]; }

  function init() {
    var root = document.querySelector('.bk');
    if (!root) return;
    var el = {
      canvas: root.querySelector('.bk-canvas'),
      stage: root.querySelector('.bk-stage'),
      say: root.querySelector('[data-bk-say]'),
      names: root.querySelector('[data-bk-names]'),
      time: root.querySelector('[data-bk-time]'),
      misses: root.querySelector('[data-bk-misses]'),
      result: root.querySelector('[data-bk-result]'),
      resultTitle: root.querySelector('[data-bk-result-title]'),
      resultText: root.querySelector('[data-bk-result-text]')
    };
    var ctx = el.canvas.getContext('2d');
    var items = Array.prototype.slice.call(document.querySelectorAll('.agent-item'));
    var names = items.map(function (item) { return item.querySelector('.agent-name').textContent.trim(); });
    if (!names.length) return;
    var reduced = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    var g, dpr, P, bg = null, debris = [], keys = { left: false, right: false }, paid = false, spokenLast = -1, typing = 0;
    var live = false;          // the gate is open: the game runs and takes input
    var hold = 0;              // after Continue, the ball waits this long so the bar can catch up

    function palette() {
      var cs = getComputedStyle(document.documentElement), v = function (n, d) { return cs.getPropertyValue(n).trim() || d; };
      P = { paper: v('--paper', '#F2F0E9'), ink: v('--ink', '#111111'), ink2: v('--ink-2', '#5C5A55'),
        rule: v('--rule-soft', 'rgba(17,17,17,.18)'), accent: v('--accent-ui', '#A51C30'),
        wedge: v('--wedge', '#C4001A'), wedgeBack: v('--wedge-back', '#F38493') };
      bg = null;
    }

    function reset() {
      g = BK.createGame(names);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      el.canvas.width = Math.round(g.stage.w * dpr);
      el.canvas.height = Math.round(g.stage.h * dpr);
      el.canvas.style.aspectRatio = g.stage.w + ' / ' + g.stage.h;
      debris = [];
      paid = false;
      spokenLast = -1;
      bg = null;
      items.forEach(function (item) { item.classList.remove('is-spoken'); });
      el.result.hidden = true;
      clearInterval(typing);
      el.say.textContent = T().intro;
      hud();
      draw();
    }

    function hud() {
      var done = g.words.filter(function (w) { return w.spoken; }).length;
      el.names.textContent = done + '/' + g.words.length;
      el.time.textContent = Math.floor(g.time);
      el.misses.textContent = g.misses;
    }

    // ----- A broken name speaks -----
    function pitchOf(i) {
      var span = items[i].querySelector('.agent-pitch [data-lang="' + lang() + '"]') || items[i].querySelector('.agent-pitch');
      return span ? span.textContent.trim().replace(/\s+/g, ' ') : '';
    }
    function speak(i, instant) {
      spokenLast = i;
      items[i].classList.add('is-spoken');
      var name = names[i], text = pitchOf(i), n = instant || reduced ? text.length : 0;
      clearInterval(typing);
      var show = function () {
        el.say.innerHTML = '';
        var b = document.createElement('b');
        b.textContent = name;
        el.say.appendChild(b);
        el.say.appendChild(document.createTextNode(' ' + text.slice(0, n)));
      };
      show();
      if (n < text.length) {
        typing = setInterval(function () {
          n = Math.min(text.length, n + 2);
          show();
          if (n >= text.length) clearInterval(typing);
        }, 24);
      }
    }

    function crumble(wi, cells, burst) {
      if (reduced) return;
      var w = g.words[wi];
      cells.forEach(function (k) {
        if (debris.length > 500) return;
        var x = w.x + (k % w.cols + 0.5) * w.p, y = w.y + (Math.floor(k / w.cols) + 0.5) * w.p;
        debris.push({ x: x, y: y, vx: (Math.random() - 0.5) * (burst ? 160 : 90), vy: -Math.random() * (burst ? 120 : 60),
          s: w.p * 0.8, life: 0.9 + Math.random() * 0.4, t: 0 });
      });
    }

    function handle(ev) {
      ev.forEach(function (e) {
        if (e.type === 'break') crumble(e.word, e.cells, false);
        else if (e.type === 'spoken') { crumble(e.word, e.cells, true); bg = null; speak(e.word); }
        else if (e.type === 'win') finish();
      });
    }

    function finish() {
      el.resultTitle.textContent = T().cleared;
      el.resultText.textContent = T().clearedIn(Math.round(g.time), g.misses);
      el.result.hidden = false;
      if (paid) return;
      paid = true;
      window.dispatchEvent(new CustomEvent('yc-game-win', { detail: { game: 'bricks' } }));
    }

    // ----- Drawing -----
    // Drawn once per change into its own canvas: the wall's board (one faint
    // grid that every name is set on), the ghosts of spoken names, and the
    // frame the ball bounces off, open at the bottom where a miss goes.
    function inset(p) { return Math.max(0.5, p * 0.09); }
    function background() {
      bg = document.createElement('canvas');
      bg.width = el.canvas.width;
      bg.height = el.canvas.height;
      var c = bg.getContext('2d'), W = g.wall, p = W.p, d = inset(p), F = BK.FRAME, S = g.stage;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.fillStyle = P.rule;
      c.globalAlpha = 0.35;
      for (var r = 0; r < W.rows; r++) for (var col = 0; col < W.cols; col++) {
        c.fillRect(W.x + col * p + d, W.y + r * p + d, p - 2 * d, p - 2 * d);
      }
      c.fillStyle = P.accent;
      c.globalAlpha = 0.28;
      g.words.forEach(function (w) {
        if (!w.spoken) return;
        BK.wordPixels(w.lines).lit.forEach(function (q) { c.fillRect(w.x + q[0] * p + d, w.y + q[1] * p + d, p - 2 * d, p - 2 * d); });
      });
      c.globalAlpha = 1;
      c.fillStyle = P.ink;
      c.fillRect(0, 0, F, S.h);
      c.fillRect(S.w - F, 0, F, S.h);
      c.fillRect(0, 0, S.w, F);
      c.strokeStyle = P.ink2;
      c.lineWidth = 1.5;
      c.setLineDash([6, 6]);
      c.beginPath();
      c.moveTo(F, S.h - 0.75);
      c.lineTo(S.w - F, S.h - 0.75);
      c.stroke();
    }

    // The bar is the site's wedge: flat on top, where the ball lands, cut in at both ends.
    function bar(x, y, color) {
      var w = BK.PADDLE.w, h = BK.PADDLE.h;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y);
      ctx.lineTo(x + w - 9, y + h - 2);
      ctx.lineTo(x + 5, y + h);
      ctx.closePath();
      ctx.fill();
    }

    function draw() {
      if (!bg) background();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = P.paper;
      ctx.fillRect(0, 0, el.canvas.width, el.canvas.height);
      ctx.drawImage(bg, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = P.ink;
      g.words.forEach(function (w) {
        if (w.spoken) return;
        var d = inset(w.p);
        for (var k = 0; k < w.alive.length; k++) {
          if (!w.alive[k]) continue;
          ctx.fillRect(w.x + (k % w.cols) * w.p + d, w.y + Math.floor(k / w.cols) * w.p + d, w.p - 2 * d, w.p - 2 * d);
        }
      });
      debris.forEach(function (d) {
        ctx.globalAlpha = Math.max(0, 1 - d.t / d.life);
        ctx.fillRect(d.x - d.s / 2, d.y - d.s / 2, d.s, d.s);
      });
      ctx.globalAlpha = 1;
      // The bar and the ball.
      bar(g.paddle.x - BK.PADDLE.w / 2 - 3, g.paddle.y + 4, P.wedgeBack);
      bar(g.paddle.x - BK.PADDLE.w / 2, g.paddle.y, P.wedge);
      ctx.fillStyle = P.accent;
      ctx.beginPath();
      ctx.arc(g.ball.x, g.ball.y, BK.BALL.r, 0, Math.PI * 2);
      ctx.fill();
      if (g.state === 'ready' && live) {
        ctx.fillStyle = P.ink2;
        ctx.font = '700 ' + (lang() === 'zh' ? 17 : 24) + 'px ' + FONT;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(T().start, g.stage.w / 2, g.paddle.y - 56);
      }
    }

    // ----- Loop: runs only while the game is live, on screen and the tab is visible -----
    var onScreen = true, last = 0, raf = 0;
    // 30 frames a second when the browser draws on the CPU (asked of the
    // site's WebGL module, scripts/stone-renderer.js); otherwise every frame.
    var stone = window.YCStone;
    var slow = !!(stone && stone.softwareGL && stone.softwareGL());
    var due = stone && stone.frameDue ? stone.frameDue : function () { return true; };
    function frame(now) {
      raf = 0;
      if (!due(now, last, slow)) { schedule(); return; }
      var dt = last ? Math.min((now - last) / 1000, 0.05) : 0;
      last = now;
      if (keys.left !== keys.right) BK.setPaddle(g, g.paddle.x + (keys.right ? 1 : -1) * KEY_SPEED * dt);
      if (hold > 0) hold -= dt; else handle(BK.step(g, dt));
      for (var i = debris.length - 1; i >= 0; i--) {
        var d = debris[i];
        d.t += dt;
        d.vy += 520 * dt;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        if (d.t >= d.life) debris.splice(i, 1);
      }
      draw();
      hud();
      schedule();
    }
    function schedule() {
      if (!raf && live && onScreen && !document.hidden) raf = requestAnimationFrame(frame);
      else if (!live || !onScreen || document.hidden) last = 0;
    }
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        onScreen = entries[0].isIntersecting;
        if (onScreen) schedule();
      }).observe(el.stage);
    }
    document.addEventListener('visibilitychange', function () { last = 0; schedule(); });

    // ----- Input -----
    function toStageX(clientX) {
      var r = el.canvas.getBoundingClientRect();
      return (clientX - r.left) / r.width * g.stage.w;
    }
    // The mouse steers from anywhere on the page, so leaving the frame doesn't
    // leave the bar behind (only a click outside pauses, scripts/game-gate.js).
    // A finger steers on the board only, so it can still scroll the page.
    document.addEventListener('pointermove', function (e) {
      if (live && e.pointerType === 'mouse') BK.setPaddle(g, toStageX(e.clientX));
    });
    el.canvas.addEventListener('pointermove', function (e) { if (live && e.pointerType !== 'mouse') BK.setPaddle(g, toStageX(e.clientX)); });
    el.canvas.addEventListener('pointerdown', function (e) {
      if (!live) return;
      BK.setPaddle(g, toStageX(e.clientX));
      BK.start(g);
    });
    el.canvas.addEventListener('keydown', function (e) {
      if (!live) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        keys[e.key === 'ArrowLeft' ? 'left' : 'right'] = true;
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        BK.start(g);
      }
    });
    el.canvas.addEventListener('keyup', function (e) {
      if (e.key === 'ArrowLeft') keys.left = false;
      if (e.key === 'ArrowRight') keys.right = false;
    });
    el.canvas.addEventListener('blur', function () { keys.left = keys.right = false; });
    root.querySelector('[data-bk-restart]').addEventListener('click', function () { reset(); if (gate) gate.refresh(); });
    root.querySelector('[data-bk-retry]').addEventListener('click', function () { reset(); el.canvas.focus(); });

    window.addEventListener('yc-langchange', function () {
      if (spokenLast >= 0) speak(spokenLast, true); else el.say.textContent = T().intro;
      if (!el.result.hidden) finish();
      draw();
    });
    new MutationObserver(function () { palette(); draw(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    palette();
    reset();
    var gate = window.GameGate && GameGate.create ? GameGate.create({
      region: root, stage: el.stage, focus: el.canvas,
      progress: function () { return g.state === 'won' ? 'over' : g.serves > 0 ? 'playing' : 'fresh'; },
      onPlay: function () { live = true; last = 0; hold = g.state === 'playing' ? 0.5 : 0; draw(); schedule(); },
      onPause: function () { live = false; keys.left = keys.right = false; draw(); },
      onRestart: reset
    }) : null;
    if (!gate) live = true;
    schedule();
    // For checks in the browser: the game being played.
    window.AgentBricksPage = { game: function () { return g; }, gate: function () { return gate; } };
  }

  // Deferred scripts run before DOMContentLoaded; wait for it (and for the
  // masthead and the list it reads) unless the page has already loaded.
  var started = false;
  function boot() { if (!started) { started = true; init(); } }
  if (document.readyState === 'complete') boot();
  else {
    document.addEventListener('DOMContentLoaded', boot);
    window.addEventListener('load', boot);
  }
})(globalThis.AgentBricks = globalThis.AgentBricks || {});
