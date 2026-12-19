// Skill Jam's page: picks a level, runs the game loop, turns taps and keys
// into car-source actions, keeps the HUD current, shows the result and pays
// out to the stone EXP bar ('yc-game-win', see scripts/stone-exp.js).
// The editor (editor.js) talks to it through window.SkillJamPage.
(function (SJ) {
  'use strict';

  var DT = SJ.f32(1 / 60);
  var LEVEL_KEY = 'yc-skilljam-level';    // the editor's level ("My level")
  var PAID_KEY = 'yc-skilljam-paid';      // custom levels that already paid a Laser cannon
  var CB_KEY = 'yc-skilljam-cb';          // colour-blind mode, remembered in this browser

  var TEXT = {
    en: {
      cleared: 'Cleared', clearedIn: function (s) { return 'Every stone collected in ' + s + ' s.'; },
      outOfCars: 'Out of cars', outOfCarsText: 'No cars are left and some stones are still on the board.',
      gridlock: 'Gridlock', gridlockText: 'The cars left in the lot block each other, so none can get out.',
      deadlock: 'Deadlock', deadlockText: 'Every slot on the road holds a car with nothing left to collect.',
      blocked: function (n) { return 'Blocked by ' + n + '.'; },
      full: 'The road is full. Wait for a car to leave.',
      endless: '∞'
    },
    zh: {
      cleared: '过关', clearedIn: function (s) { return '用时 ' + s + ' 秒，石头全部收完。'; },
      outOfCars: '车用完了', outOfCarsText: '已经没有车了，棋盘上还剩石头。',
      gridlock: '堵死了', gridlockText: '停车场里剩下的车互相挡住，一辆都出不去。',
      deadlock: '卡住了', deadlockText: '道路上每个车位都被收不到东西的车占着。',
      blocked: function (n) { return '被 ' + n + ' 挡住了。'; },
      full: '道路已满，等一辆车离开再试。',
      endless: '∞'
    }
  };

  function lang() { return window.YCI18N && window.YCI18N.current() === 'zh' ? 'zh' : 'en'; }
  function T() { return TEXT[lang()]; }
  function read(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function write(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* private mode: memory only */ } }

  var memoryPaid = [];
  function paidKeys() {
    try {
      var v = JSON.parse(read(PAID_KEY) || '[]');
      return Array.isArray(v) ? v.filter(function (k) { return typeof k === 'string'; }).concat(memoryPaid) : memoryPaid.slice();
    } catch (e) { return memoryPaid.slice(); }
  }
  function remember(key) {
    memoryPaid.push(key);
    var keys = paidKeys().filter(function (k, i, a) { return a.indexOf(k) === i; });
    write(PAID_KEY, JSON.stringify(keys.slice(-200)));
  }

  function savedLevel() {
    var raw = read(LEVEL_KEY);
    if (!raw) return null;
    var p = SJ.parseLevel(raw);
    return p.error ? null : p.doc;
  }

  function init() {
    var root = document.querySelector('.sj');
    if (!root) return;
    var el = {
      canvas: root.querySelector('.sj-canvas'),
      stage: root.querySelector('.sj-stage'),
      level: root.querySelector('[data-sj-level]'),
      restart: root.querySelector('[data-sj-restart]'),
      speed: root.querySelector('[data-sj-speed]'),
      cb: root.querySelector('[data-sj-cb]'),
      cars: root.querySelector('[data-sj-cars]'),
      road: root.querySelector('[data-sj-road]'),
      result: root.querySelector('[data-sj-result]'),
      resultTitle: root.querySelector('[data-sj-result-title]'),
      resultText: root.querySelector('[data-sj-result-text]'),
      retry: root.querySelector('[data-sj-retry]'),
      msg: root.querySelector('[data-sj-msg]')
    };
    var view = new SJ.View(el.canvas);
    var state = { doc: null, cfg: null, model: null, source: null, time: 0, shown: false, speed: 1, acc: 0, focus: -1, paused: true, editing: false, cb: false };
    // Behind a gate (scripts/game-gate.js): the clock runs and taps count
    // only while it is open, or while the editor has the stage.
    var live = false, gate = null;
    function syncPause() {
      state.paused = state.editing || !live;
      last = 0;
      schedule();
    }

    function palette() { view.setPalette(SJ.View.paletteFrom(document.documentElement)); }

    function updateMineOption() {
      var opt = el.level.querySelector('option[value="mine"]');
      if (opt) opt.hidden = !savedLevel();
    }

    // Starts `doc` from the beginning. A level the rules can't run falls back
    // to the default level rather than leaving the page without a game.
    function start(doc) {
      var cfg, model, source;
      try {
        cfg = SJ.makeConfig(doc);
        model = new SJ.GameModel(cfg);
        source = SJ.createSource(cfg, model);
      } catch (e) {
        var def = SJ.parseLevel(SJ.BUILTIN_LEVELS.default).doc;
        if (doc === def || state.fallingBack) throw e;
        state.fallingBack = true;
        try { start(def); } finally { state.fallingBack = false; }
        return;
      }
      state.doc = doc;
      state.cfg = cfg;
      state.model = model;
      state.source = source;
      state.paid = false;
      state.time = 0;
      state.acc = 0;
      state.shown = false;
      state.focus = -1;
      el.result.hidden = true;
      el.msg.textContent = '';
      palette();
      view.setLang(lang());
      view.load(state.cfg, state.model, state.source);
      view.highlight(null);
      hud();
      view.draw(0);
    }

    function levelDoc(name) {
      if (name === 'mine') return savedLevel();
      var builtin = SJ.BUILTIN_LEVELS[name];
      return builtin ? SJ.parseLevel(builtin).doc : null;
    }

    function pick(name) {
      var doc = levelDoc(name);
      if (!doc) { name = 'default'; doc = levelDoc('default'); }
      el.level.value = name;
      try {
        var url = new URL(window.location.href);
        if (name === 'default') url.searchParams.delete('level'); else url.searchParams.set('level', name);
        history.replaceState(null, '', url);
      } catch (e) { /* file:// or old browser */ }
      start(doc);
      root.dispatchEvent(new CustomEvent('sj-levelchange', { detail: { level: name } }));
    }

    function carsLeft() {
      var src = state.source;
      if (src.cars) return src.cars.length;
      if (src.supply && src.supply.remaining() < 0) return T().endless;
      var n = src.supply ? src.supply.remaining() : 0;
      if (src.columns) src.columns.forEach(function (c) { n += c.length; });
      return n;
    }

    function hud() {
      el.cars.textContent = carsLeft();
      el.road.textContent = state.model.usedSlots() + '/' + state.model.totalSlots();
    }

    function say(text) { el.msg.textContent = text; }

    function nameOf(id) {
      var c = state.source.car && state.source.car(id);
      return c ? view.label(c) : '';
    }

    function act(target) {
      if (!target || state.editing || state.model.result !== 'playing') return;
      var src = state.source, model = state.model;
      if (target.kind === 'car') {
        var status = src.check(target.id, model);
        if (status === 'free') { src.request(target.id); say(''); }
        else if (status === 'blocked') { view.bump(target.id); say(T().blocked(nameOf(src.blocker(target.id)))); }
        else if (status === 'full') { view.shake(target.id); say(T().full); }
      } else if (target.kind === 'column') {
        if (!model.canAccept()) say(T().full);
        src.request(target.index);
      } else if (target.kind === 'pick') {
        if (!model.canAccept()) say(T().full);
        src.request(target.index);
      }
    }

    // Pays the stone EXP reward for this game's win, once.
    function payOut() {
      if (state.paid || state.model.result !== 'win') return;
      state.paid = true;
      var pay = SJ.payoutFor(state.doc, paidKeys());
      if (!pay) return;
      if (pay.game === 'jam-custom') remember(pay.key);
      window.dispatchEvent(new CustomEvent('yc-game-win', { detail: { game: pay.game } }));
    }

    function finish() {
      showResult();
      payOut();
    }

    // The result card, in the current language (redrawn when the language changes).
    function showResult() {
      var r = state.model.result, t = T();
      if (r === 'win') {
        el.resultTitle.textContent = t.cleared;
        el.resultText.textContent = t.clearedIn(Math.round(state.time));
      } else {
        var reason = state.model.loseReason || 'outOfCars';
        el.resultTitle.textContent = t[reason];
        el.resultText.textContent = t[reason + 'Text'];
      }
      el.result.hidden = false;
      root.classList.toggle('sj-won', r === 'win');
    }

    // ----- Loop: runs only while the game is live (or being edited), on screen and the tab is visible -----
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
      if (!state.paused && state.model.result === 'playing') {
        state.acc += dt * state.speed;
        while (state.acc >= DT && state.model.result === 'playing') {
          state.acc -= DT;
          state.source.tick(DT, state.model);
          state.model.tick(DT);
          state.time += DT;
        }
      }
      if (!state.paused && state.model.result !== 'playing' && !state.shown) {
        state.shown = true;
        finish();
      }
      view.draw(dt);
      hud();
      schedule();
    }
    function schedule() {
      var on = live || state.editing;
      if (!raf && on && onScreen && !document.hidden) raf = requestAnimationFrame(frame);
      else if (!on || !onScreen || document.hidden) last = 0;
    }
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        onScreen = entries[0].isIntersecting;
        if (onScreen) schedule();
      }).observe(el.stage);
    }
    document.addEventListener('visibilitychange', function () { last = 0; schedule(); });

    // ----- Input -----
    el.canvas.addEventListener('click', function (e) {
      if (!live) return;
      act(view.hitTest(e.clientX, e.clientY));
    });
    el.canvas.addEventListener('keydown', function (e) {
      if (state.editing || !live) return;
      var targets = view.targets();
      if (!targets.length) return;
      var k = e.key;
      if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'ArrowLeft' || k === 'ArrowUp') {
        e.preventDefault();
        var step = k === 'ArrowRight' || k === 'ArrowDown' ? 1 : -1;
        state.focus = (Math.max(state.focus, step > 0 ? -1 : 0) + step + targets.length) % targets.length;
        view.highlight(targets[state.focus]);
      } else if (k === 'Enter' || k === ' ') {
        e.preventDefault();
        if (state.focus < 0) { state.focus = 0; view.highlight(targets[0]); return; }
        act(targets[Math.min(state.focus, targets.length - 1)]);
        var after = view.targets();
        if (state.focus >= after.length) state.focus = after.length - 1;
        view.highlight(after[state.focus] || null);
      }
    });
    el.canvas.addEventListener('blur', function () { view.highlight(null); });

    el.level.addEventListener('change', function () { pick(el.level.value); if (gate) gate.refresh(); });
    el.restart.addEventListener('click', function () { start(state.doc); if (gate) gate.refresh(); });
    el.retry.addEventListener('click', function () { start(state.doc); el.canvas.focus(); });
    el.speed.addEventListener('click', function () {
      state.speed = state.speed === 1 ? 2 : 1;
      el.speed.setAttribute('aria-pressed', state.speed === 2 ? 'true' : 'false');
    });

    // Colour-blind mode: the game goes grey (CSS on .sj-cb) and each colour
    // gets its own stone shape, shown on the cars too.
    function setColorBlind(on) {
      state.cb = !!on;
      root.classList.toggle('sj-cb', state.cb);
      if (el.cb) el.cb.setAttribute('aria-pressed', state.cb ? 'true' : 'false');
      view.setColorBlind(state.cb);
      view.draw(0);
      root.dispatchEvent(new CustomEvent('sj-cbchange', { detail: { on: state.cb } }));
    }
    if (el.cb) {
      el.cb.addEventListener('click', function () {
        setColorBlind(!state.cb);
        write(CB_KEY, state.cb ? '1' : '0');
      });
    }
    setColorBlind(read(CB_KEY) === '1');

    window.addEventListener('yc-langchange', function () { view.setLang(lang()); view.draw(0); if (state.shown) showResult(); });
    // The canvas draws with whatever is loaded, so draw again once the title face is.
    if (document.fonts && document.fonts.load) document.fonts.load('700 16px "Bebas Neue"').then(function () { view.draw(0); });
    new MutationObserver(function () { palette(); view.draw(0); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    // What the editor uses to play the level it is editing (and to stop the
    // clock while editing).
    window.SkillJamPage = {
      play: function (doc) { el.level.value = 'mine'; updateMineOption(); start(doc); },
      current: function () { return state.doc; },
      game: function () { return { model: state.model, source: state.source, cfg: state.cfg }; },
      tap: act,
      setPaused: function (on) { state.paused = !!on; last = 0; },
      colorBlind: function () { return state.cb; },
      // Edit mode: the clock stops, taps go to the editor, the stage shows `doc` as it starts.
      setEditing: function (on) {
        state.editing = !!on;
        if (gate) gate.suspend(state.editing);
        syncPause();
        if (on) view.highlight(null);
      },
      gate: function () { return gate; },
      clock: function () { return state.time; },
      preview: function (doc) { start(doc); },
      setPicker: function (name) { updateMineOption(); el.level.value = name; },
      pick: pick,
      refreshSaved: updateMineOption,
      view: view
    };

    updateMineOption();
    var q = null;
    try { q = new URL(window.location.href).searchParams.get('level'); } catch (e) { /* ignore */ }
    pick(q || 'default');
    gate = window.GameGate && GameGate.create ? GameGate.create({
      region: root, stage: el.stage, focus: el.canvas,
      progress: function () { return state.model.result !== 'playing' ? 'over' : state.time > 0 ? 'playing' : 'fresh'; },
      onPlay: function () { live = true; syncPause(); },
      onPause: function () { live = false; syncPause(); view.highlight(null); view.draw(0); },
      onRestart: function () { start(state.doc); }
    }) : null;
    if (!gate) live = true;
    syncPause();
    window.dispatchEvent(new CustomEvent('sj-ready'));
  }

  var started = false;
  function boot() { if (!started) { started = true; init(); } }
  if (document.readyState === 'complete') boot();
  else {
    document.addEventListener('DOMContentLoaded', boot);
    window.addEventListener('load', boot);
  }
})(globalThis.SkillJam = globalThis.SkillJam || {});
