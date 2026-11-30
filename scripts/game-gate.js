// The gate over each mini game (Skill Jam, Agent Bricks, the flip cards): a
// pale overlay until the player clicks it, so the page scrolls and clicks as
// usual until then. Leaving the game stops it again: a click anywhere off
// its board (except on the game's own controls), scrolling it mostly out of
// view, another tab, or Escape. Before any play
// the overlay asks to start; during play it offers Continue or Restart.
//
// GameGate.next and GameGate.leaves are the pure part (tests/test_game_gate.py
// runs them in node);
// GameGate.create puts a gate on a page's game.
(function (GG) {
  'use strict';

  // state:    'idle'    waiting for a first click
  //           'active'  the game runs and takes input
  //           'paused'  stopped during play: Continue or Restart
  //           'off'     the game has taken over (Skill Jam's editor)
  // progress: 'fresh' (nothing played yet), 'playing' or 'over' (its result showing).
  function next(state, event, progress) {
    switch (event) {
      case 'start': case 'continue': case 'restart':
        return state === 'off' ? 'off' : 'active';
      case 'leave':
        if (state !== 'active' || progress === 'over') return state;
        return progress === 'fresh' ? 'idle' : 'paused';
      case 'reset':      // the game went back to its start while stopped
        return state === 'paused' && progress === 'fresh' ? 'idle' : state;
      case 'suspend': return 'off';
      case 'resume': return 'active';
    }
    return state;
  }
  GG.next = next;

  // Whether a press or focus here stops a running game: anywhere off the board
  // does, except the game's own controls (Restart, speed, level...), which
  // change the game rather than leave it.
  // where: 'stage' | 'control' (a control in the game's block) | 'game' (the rest of its block) | 'page'
  function leaves(where) { return where === 'game' || where === 'page'; }
  GG.leaves = leaves;
  if (typeof document === 'undefined') return;

  var TEXT = {
    start: ['Click to play', '点击开始'],
    paused: ['Paused', '已暂停'],
    go: ['Continue', '继续'],
    restart: ['Restart', '重来']
  };
  function both(pair) { return '<span data-lang="en">' + pair[0] + '</span><span data-lang="zh">' + pair[1] + '</span>'; }
  var VISIBLE = 0.35;   // less than this much of the stage on screen counts as scrolled away

  // o: { region: the game's whole block, whose controls don't stop it,
  //      stage: the positioned box the overlay covers,
  //      progress(): 'fresh' | 'playing' | 'over',
  //      onPlay(), onPause(), onRestart(),
  //      focus: an element to focus on play, or a function returning one }
  GG.create = function (o) {
    var state = 'idle';
    var box = document.createElement('div');
    box.className = 'gg game-veil';
    box.innerHTML =
      '<button type="button" class="gg-start">' + both(TEXT.start) + '</button>' +
      '<div class="gg-paused game-card">' +
        '<p class="game-card-title">' + both(TEXT.paused) + '</p>' +
        '<p class="gg-actions">' +
          '<button type="button" class="toggle toggle--primary gg-go">' + both(TEXT.go) + '</button>' +
          '<button type="button" class="toggle gg-restart">' + both(TEXT.restart) + '</button>' +
        '</p>' +
      '</div>';
    o.stage.appendChild(box);
    // i18n shows one language by inline style when it switches; match it now,
    // since this was built after the page's first pass.
    var lang = window.YCI18N && window.YCI18N.current() === 'zh' ? 'zh' : 'en';
    box.querySelectorAll('[data-lang]').forEach(function (n) { n.style.display = n.getAttribute('data-lang') === lang ? '' : 'none'; });

    function go(event) {
      var before = state;
      state = next(state, event, o.progress());
      box.setAttribute('data-state', state);
      box.hidden = state === 'active' || state === 'off';
      if (before === 'active' && state !== 'active') o.onPause();
      if (state === 'active' && before !== 'active') {
        o.onPlay();
        var f = typeof o.focus === 'function' ? o.focus() : o.focus;
        if (f) f.focus({ preventScroll: true });
      }
    }

    box.querySelector('.gg-start').addEventListener('click', function () { go('start'); });
    box.querySelector('.gg-go').addEventListener('click', function () { go('continue'); });
    box.querySelector('.gg-restart').addEventListener('click', function () { o.onRestart(); go('restart'); });

    // Leaving: a press or focus off the board, Escape inside it, another tab.
    var CONTROL = 'button, select, input, textarea, label, summary';
    function where(t) {
      if (!t || !t.nodeType) return 'page';
      if (o.stage.contains(t)) return 'stage';
      if (!o.region.contains(t)) return 'page';
      return t.closest && t.closest(CONTROL) ? 'control' : 'game';
    }
    function outside(e) { if (state === 'active' && leaves(where(e.target))) go('leave'); }
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    o.region.addEventListener('keydown', function (e) { if (e.key === 'Escape' && state === 'active') go('leave'); });
    document.addEventListener('visibilitychange', function () { if (document.hidden) go('leave'); });
    // Scrolled away: measured against what could be on screen, so a stage
    // taller than the window still counts as in view.
    if ('IntersectionObserver' in window) {
      var steps = [];
      for (var i = 0; i <= 20; i++) steps.push(i / 20);
      new IntersectionObserver(function (entries) {
        var e = entries[entries.length - 1], room = e.rootBounds ? e.rootBounds.height : window.innerHeight;
        var shown = e.intersectionRect.height / Math.max(1, Math.min(e.boundingClientRect.height, room));
        if (state === 'active' && shown < VISIBLE) go('leave');
      }, { threshold: steps }).observe(o.stage);
    }

    go('reset');
    return {
      play: function () { go('start'); },
      stop: function () { go('leave'); },
      refresh: function () { go('reset'); },        // call after the game restarts itself
      suspend: function (on) { go(on ? 'suspend' : 'resume'); },
      state: function () { return state; }
    };
  };
})(globalThis.GameGate = globalThis.GameGate || {});
