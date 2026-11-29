// Stone EXP: a small idle game layered on every page.
//
// Two counters share one income. Lifetime EXP sets the level and never goes
// down; stones are the same amount, but spendable on tools in the workshop.
// Income per second = level + every owned tool's rate. It accrues only while
// the tab is visible, plus short bursts for clicking around (1 s of income,
// at most once a second) and asking the AI stone a question (15 s).
// Games pay in tools, not stones: the first win unlocks a tool and gives one
// free, and every repeat win gives another free one.
//
// The economy core below is pure and exported to node for the tests
// (tests/test_stone_exp.py). The browser half renders into the masthead's
// [data-exp-slot] (scripts/page-header.js) and listens for:
//   'yc-game-win'  { game: 'flip' | 'jam-default' | 'jam-custom' }   (Skill Jam: default level / your own level)
//   'ycchat-send'  a question sent to the chat agent (chat-widget.js)
// Loaded deferred, after page-header.js; it waits for DOMContentLoaded so the
// masthead (rendered on that event, registered earlier) exists first.
(function () {
  'use strict';

  // ---------- Economy core ----------

  var CONFIG = {
    firstLevelCosts: [90, 180, 270], // Lv 1, 2, 3 each take 90 s on level income alone
    levelGrowth: 1.5,                // every later level costs 1.5x the one before
    priceGrowth: 1.15,               // each owned copy of a tool raises its price 15%
    clickSeconds: 1,
    clickEveryMs: 1000,
    chatSeconds: 15,
    maxTickSeconds: 2,               // a throttled or sleeping timer never back-fills
    // live: false would hide a tool until the game that unlocks it ships.
    tools: [
      { id: 'chisel',  rate: 1,   base: 60,    game: null,           live: true },
      { id: 'mallet',  rate: 8,   base: 600,   game: 'flip',         live: true },
      { id: 'pickaxe', rate: 50,  base: 6000,  game: 'jam-default',  live: true },
      { id: 'piledriver', rate: 300, base: 60000, game: 'jam-custom', live: true }
    ]
  };

  function toolById(id) {
    for (var i = 0; i < CONFIG.tools.length; i++) if (CONFIG.tools[i].id === id) return CONFIG.tools[i];
    return null;
  }

  function reqFor(level) {
    var first = CONFIG.firstLevelCosts;
    if (level <= first.length) return first[level - 1];
    return first[first.length - 1] * Math.pow(CONFIG.levelGrowth, level - first.length);
  }

  function levelInfo(exp) {
    var level = 1, rest = exp > 0 ? exp : 0;
    while (rest >= reqFor(level)) { rest -= reqFor(level); level++; }
    return { level: level, into: rest, need: reqFor(level) };
  }

  function income(s) {
    var total = levelInfo(s.exp).level;
    for (var i = 0; i < CONFIG.tools.length; i++) total += s.tools[CONFIG.tools[i].id] * CONFIG.tools[i].rate;
    return total;
  }

  function toolCost(id, owned) {
    // The epsilon keeps float noise (60 * 1.15 = 69.00000000000001) from rounding up a whole stone.
    return Math.ceil(toolById(id).base * Math.pow(CONFIG.priceGrowth, owned) - 1e-9);
  }

  function isUnlocked(s, tool) { return !tool.game || !!s.unlocked[tool.id]; }

  function liveTools() { return CONFIG.tools.filter(function (t) { return t.live; }); }

  function fresh() {
    var tools = {};
    CONFIG.tools.forEach(function (t) { tools[t.id] = 0; });
    return { v: 1, exp: 0, stones: 0, tools: tools, unlocked: {} };
  }

  function normalize(raw) {
    var s = fresh();
    if (!raw || typeof raw !== 'object') return s;
    var num = function (x) { return (typeof x === 'number' && isFinite(x) && x > 0) ? x : 0; };
    s.exp = num(raw.exp);
    s.stones = num(raw.stones);
    CONFIG.tools.forEach(function (t) {
      s.tools[t.id] = Math.floor(num(raw.tools && raw.tools[t.id]));
      if (t.game && raw.unlocked && raw.unlocked[t.id]) s.unlocked[t.id] = true;
    });
    return s;
  }

  function earn(s, amount) {
    if (!(amount > 0)) return 0;
    s.exp += amount;
    s.stones += amount;
    return amount;
  }

  function earnSeconds(s, seconds) { return earn(s, income(s) * seconds); }

  function buy(s, id) {
    var tool = toolById(id);
    if (!tool || !tool.live || !isUnlocked(s, tool)) return false;
    var cost = toolCost(id, s.tools[id]);
    if (s.stones < cost) return false;
    s.stones -= cost;
    s.tools[id] += 1;
    return true;
  }

  function gameWin(s, game) {
    var tool = null;
    for (var i = 0; i < CONFIG.tools.length; i++) if (CONFIG.tools[i].game === game) tool = CONFIG.tools[i];
    if (!tool) return null;
    var firstTime = !s.unlocked[tool.id];
    s.unlocked[tool.id] = true;
    s.tools[tool.id] += 1;
    return { tool: tool.id, firstTime: firstTime };
  }

  // 0 / 12 / 999 / 1.2K / 15K / 2.5M - floored, so a shown amount is always affordable.
  function fmt(n) {
    n = Math.floor(n > 0 ? n : 0);
    var units = [['T', 1e12], ['B', 1e9], ['M', 1e6], ['K', 1e3]];
    for (var i = 0; i < units.length; i++) {
      var v = n / units[i][1];
      if (v >= 1) return (v < 10 ? Math.floor(v * 10) / 10 : Math.floor(v)) + units[i][0];
    }
    return String(n);
  }

  var core = {
    CONFIG: CONFIG, reqFor: reqFor, levelInfo: levelInfo, income: income, toolCost: toolCost,
    liveTools: liveTools, fresh: fresh, normalize: normalize, earn: earn, earnSeconds: earnSeconds,
    buy: buy, gameWin: gameWin, fmt: fmt
  };

  if (typeof module === 'object' && module.exports) { module.exports = core; return; }

  // ---------- Browser ----------

  var KEY = 'yc-stone-exp';
  var PREFIX = /\/pages\//.test(window.location.pathname) ? '' : 'pages/';

  var TEXT = {
    en: {
      title: 'Stone workshop', close: 'Close', lv: 'LV', perSec: '/S', stones: 'stones',
      expOf: 'EXP', breakdown: function (lv, tools) { return 'Level ' + lv + ' + tools ' + tools; },
      howTitle: 'How to earn',
      how: [
        'Stay on the site: your income every second, while this tab is visible.',
        'Click anything: +1 s of income (once a second).',
        'Ask the AI stone a question: +15 s of income.',
        'Win a game: unlocks a tool and gives one free. Every repeat win gives another.'
      ],
      note: 'Level n earns n per second. Stones are spent on tools; spending never lowers your EXP or level.',
      tipMore: 'Click to open the workshop.',
      toolsTitle: 'Tools',
      each: 'each', owned: 'owned', buy: 'Buy', locked: 'Locked',
      names: { chisel: 'Chisel', mallet: 'Mallet', pickaxe: 'Pickaxe', piledriver: 'Pile driver' },
      unlockHow: {
        mallet: ['Win the ', 'flip game', ' on Projects to unlock.', 'projects.html#flip-game'],
        pickaxe: ['Clear the ', 'Skill Jam', ' default level on Skills to unlock.', 'skills.html#skill-jam'],
        piledriver: ['Clear a level you built in the ', 'Skill Jam', ' editor (20+ stones) to unlock.', 'skills.html#skill-jam']
      },
      levelUp: function (lv) { return ['Level ' + lv, 'Income +1/s.']; },
      unlocked: function (name) { return [name + ' unlocked', 'One free ' + name.toLowerCase() + ' added; more in the workshop.']; },
      freeTool: function (name) { return ['+1 free ' + name.toLowerCase(), 'For winning again.']; },
      chat: function (n) { return ['+' + n + ' stones', 'For asking the stone.']; },
      srLabel: 'Stone EXP, open the workshop'
    },
    zh: {
      title: '石坊', close: '关闭', lv: 'LV', perSec: '/秒', stones: '石头',
      expOf: '经验', breakdown: function (lv, tools) { return '等级 ' + lv + ' + 工具 ' + tools; },
      howTitle: '怎么获得',
      how: [
        '停留在网站上：每秒获得当前收益（仅在本页可见时）。',
        '随便点点：+1 秒收益（每秒最多一次）。',
        '向 AI 石头提问：+15 秒收益。',
        '赢下小游戏：解锁一种工具并赠送一个，之后每赢一次再送一个。'
      ],
      note: '等级 n 每秒获得 n。石头用来买工具，花掉石头不会降低经验和等级。',
      tipMore: '点击打开石坊。',
      toolsTitle: '工具',
      each: '每个', owned: '已有', buy: '购买', locked: '未解锁',
      names: { chisel: '凿子', mallet: '木槌', pickaxe: '镐', piledriver: '打桩机' },
      unlockHow: {
        mallet: ['在「项目」页赢一局', '翻牌游戏', '即可解锁。', 'projects.html#flip-game'],
        pickaxe: ['在「技能」页通关「', '技能停车场', '」默认关卡即可解锁。', 'skills.html#skill-jam'],
        piledriver: ['在「', '技能停车场', '」编辑器里做一关（20 颗石头以上）并通关即可解锁。', 'skills.html#skill-jam']
      },
      levelUp: function (lv) { return ['升到 ' + lv + ' 级', '收益 +1/秒。']; },
      unlocked: function (name) { return ['解锁' + name, '已赠送一个' + name + '，更多可在石坊购买。']; },
      freeTool: function (name) { return ['+1 ' + name, '再赢一次的奖励。']; },
      chat: function (n) { return ['+' + n + ' 石头', '提问的奖励。']; },
      srLabel: '石头经验，打开石坊'
    }
  };

  function lang() {
    var l = window.YCI18N ? window.YCI18N.current() : document.documentElement.getAttribute('lang');
    return l === 'zh' ? 'zh' : 'en';
  }
  function T() { return TEXT[lang()]; }

  // ----- State: read-modify-write every change, so several tabs and page
  // loads add to one total instead of overwriting each other. -----
  var memory = null;
  var storageOk = true;
  function load() {
    if (!storageOk) return normalize(memory);
    var raw;
    try { raw = localStorage.getItem(KEY); } catch (e) { storageOk = false; return normalize(memory); }
    // A corrupt value reads as a fresh start; the next save overwrites it.
    try { return normalize(JSON.parse(raw)); } catch (e) { return normalize(memory); }
  }
  function save(s) {
    memory = s;
    if (!storageOk) return;
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { storageOk = false; }
  }
  function update(fn) {
    var s = load();
    var before = levelInfo(s.exp).level;
    var result = fn(s);
    save(s);
    var after = levelInfo(s.exp).level;
    render(s);
    if (after > before) celebrateLevel(after);
    return result;
  }

  // ----- SVG -----
  // A filled rock silhouette: outlines read as a "no entry" sign at 12px.
  var STONE_GLYPH = '<svg class="xp-glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false">' +
    '<path d="M1.5 12.5 3 6.5 7 3l5 .5 2.5 4.5-1 5.5Z"/></svg>';
  // Line tools in currentColor. Each strikes the same small block at the lower left:
  // .xp-strike rotates a hand tool about its grip so the head travels to the block;
  // the pile driver's ram (.xp-pound) drops down its rails onto the pile instead.
  var TOOL_ART = {
    chisel: '<g class="xp-strike" style="transform-origin:38px 10px">' +
      '<path d="M33 6l8 8-5 5-8-8z"/><path d="M30.5 13.5 16 28l-2.5 4.5L18 30l14.5-14.5"/></g>',
    mallet: '<g class="xp-strike" style="transform-origin:40px 8px">' +
      '<path d="M40 8 25.8 22.2"/><path d="M25.8 33.5 31.5 27.8 20.2 16.5 14.5 22.2Z"/></g>',
    pickaxe: '<g class="xp-strike" style="transform-origin:40px 8px">' +
      '<path d="M40 8 21.4 24.6"/><path class="xp-head-stroke" d="M10.1 20.3Q25 21 25.7 35.9"/></g>',
    piledriver: '<path d="M6 31V3M18 31V3M4 3h16M20 4l9 18"/><path d="M10.5 34v-9.5h3V34"/>' +
      '<path d="M28 22h14v11H28z"/><path d="M36.5 24.5l-3 4h3l-2 3"/><circle cx="31" cy="36.5" r="2"/><circle cx="39" cy="36.5" r="2"/>' +
      '<g class="xp-pound"><path d="M8 12h8v9H8z"/></g>'
  };
  function toolSvg(id) {
    return '<svg class="xp-art" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
      '<path class="xp-block" d="M3 44 6 36 15 33 22 37 21 45Z"/>' +
      '<path class="xp-spark" d="M18 30l3-3M14 28.5l-.5-4M21.5 33.5l4-1"/>' +
      TOOL_ART[id] + '</svg>';
  }

  // ----- DOM -----
  var els = null;

  function el(tag, cls, html) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }

  function build(slot) {
    var t = T();
    slot.innerHTML = '';
    var wrap = el('div', 'xp');

    var btn = el('button', 'xp-btn');
    btn.type = 'button';
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', 'xp-panel');
    btn.setAttribute('aria-describedby', 'xp-tip');
    btn.innerHTML =
      '<span class="sr-only">' + t.srLabel + ': </span>' +
      '<span class="xp-bar" aria-hidden="true"><span class="xp-fill"></span></span>' +
      '<span class="xp-line"><span class="xp-lv"></span><span class="xp-rate"></span></span>' +
      '<span class="xp-line xp-line--sub"><span class="xp-stones">' + STONE_GLYPH + '<span class="xp-stones-n"></span></span>' +
      '<span class="xp-exp"></span></span>';

    var tip = el('div', 'xp-tip');
    tip.id = 'xp-tip';
    tip.setAttribute('role', 'tooltip');
    tip.innerHTML = '<p class="xp-kicker">' + t.howTitle + '</p><ul class="xp-how">' +
      t.how.map(function (h) { return '<li>' + h + '</li>'; }).join('') + '</ul>' +
      '<p class="xp-note">' + t.tipMore + '</p>';

    var panel = el('div', 'xp-panel');
    panel.id = 'xp-panel';
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', t.title);
    panel.innerHTML =
      '<div class="xp-head"><p class="xp-kicker">' + t.title + '</p>' +
        '<button type="button" class="xp-close" aria-label="' + t.close + '">&times;</button></div>' +
      '<div class="xp-stats">' +
        '<p class="xp-big"><span class="xp-p-lv"></span><span class="xp-p-exp"></span></p>' +
        '<span class="xp-bar xp-bar--big" aria-hidden="true"><span class="xp-fill"></span></span>' +
        '<p class="xp-row"><span class="xp-stones">' + STONE_GLYPH + '<span class="xp-p-stones"></span></span>' +
          '<span class="xp-p-rate"></span></p>' +
        '<p class="xp-note xp-p-break"></p>' +
      '</div>' +
      '<p class="xp-kicker">' + t.toolsTitle + '</p>' +
      '<ul class="xp-tools"></ul>' +
      '<details class="xp-more"><summary class="xp-kicker">' + t.howTitle + '</summary><ul class="xp-how">' +
        t.how.map(function (h) { return '<li>' + h + '</li>'; }).join('') + '</ul>' +
        '<p class="xp-note">' + t.note + '</p></details>';

    var list = panel.querySelector('.xp-tools');
    var rows = {};
    liveTools().forEach(function (tool) {
      var name = t.names[tool.id];
      var li = el('li', 'xp-tool');
      var how = t.unlockHow[tool.id];
      var howHtml = '';
      if (how) {
        howHtml = how.length === 4
          ? how[0] + '<a href="' + PREFIX + how[3] + '">' + how[1] + '</a>' + how[2]
          : how[0];
      }
      li.innerHTML =
        '<span class="xp-icon">' + toolSvg(tool.id) + '</span>' +
        '<span class="xp-tool-main">' +
          '<span class="xp-tool-name">' + name + ' <span class="xp-tool-count"></span></span>' +
          '<span class="xp-tool-rate">+' + tool.rate + t.perSec + ' ' + t.each + '</span>' +
          '<span class="xp-tool-how">' + howHtml + '</span>' +
        '</span>' +
        '<button type="button" class="xp-buy"></button>';
      var buyBtn = li.querySelector('.xp-buy');
      buyBtn.addEventListener('click', function () { update(function (s) { buy(s, tool.id); }); });
      list.appendChild(li);
      rows[tool.id] = { li: li, count: li.querySelector('.xp-tool-count'), buy: buyBtn };
    });

    wrap.appendChild(btn);
    wrap.appendChild(tip);
    wrap.appendChild(panel);
    slot.appendChild(wrap);

    btn.addEventListener('click', function () { setOpen(panel.hidden); });
    panel.querySelector('.xp-close').addEventListener('click', function () { setOpen(false); btn.focus(); });

    els = {
      slot: slot, wrap: wrap, btn: btn, panel: panel, rows: rows,
      fills: wrap.querySelectorAll('.xp-fill'),
      lv: btn.querySelector('.xp-lv'), rate: btn.querySelector('.xp-rate'),
      stones: btn.querySelector('.xp-stones-n'), exp: btn.querySelector('.xp-exp'),
      pLv: panel.querySelector('.xp-p-lv'), pExp: panel.querySelector('.xp-p-exp'),
      pStones: panel.querySelector('.xp-p-stones'), pRate: panel.querySelector('.xp-p-rate'),
      pBreak: panel.querySelector('.xp-p-break')
    };
  }

  function setOpen(open) {
    if (!els) return;
    els.panel.hidden = !open;
    els.btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    els.wrap.classList.toggle('is-open', open);
  }

  function render(s) {
    if (!els) return;
    var t = T();
    var info = levelInfo(s.exp);
    var inc = income(s);
    var pct = Math.min(100, info.into / info.need * 100);
    for (var i = 0; i < els.fills.length; i++) els.fills[i].style.width = pct.toFixed(2) + '%';
    els.lv.textContent = t.lv + ' ' + info.level;
    els.rate.textContent = '+' + fmt(inc) + t.perSec;
    els.stones.textContent = fmt(s.stones);
    els.exp.textContent = fmt(info.into) + '/' + fmt(info.need);
    els.pLv.textContent = t.lv + ' ' + info.level;
    els.pExp.textContent = fmt(info.into) + ' / ' + fmt(info.need) + ' ' + t.expOf;
    els.pStones.textContent = fmt(s.stones) + ' ' + t.stones;
    els.pRate.textContent = '+' + fmt(inc) + t.perSec;
    els.pBreak.textContent = t.breakdown(info.level, fmt(inc - info.level));

    Object.keys(els.rows).forEach(function (id) {
      var row = els.rows[id];
      var tool = toolById(id);
      var open = isUnlocked(s, tool);
      var owned = s.tools[id];
      var cost = toolCost(id, owned);
      row.li.classList.toggle('is-locked', !open);
      row.li.classList.toggle('is-working', owned > 0);
      row.count.textContent = owned ? '×' + owned : '';
      row.buy.hidden = !open;
      row.buy.disabled = s.stones < cost;
      var label = t.buy + ' ' + STONE_GLYPH + fmt(cost);
      if (row.label !== label) { row.buy.innerHTML = label; row.label = label; }
      row.buy.setAttribute('aria-label', t.buy + ' ' + t.names[id] + ', ' + fmt(cost) + ' ' + t.stones);
    });
  }

  // ----- Feedback -----
  var toasts = null;
  function toast(pair) {
    if (!toasts) {
      toasts = el('div', 'xp-toasts');
      toasts.setAttribute('role', 'status');
      toasts.setAttribute('aria-live', 'polite');
      document.body.appendChild(toasts);
    }
    var n = el('div', 'xp-toast');
    n.innerHTML = '<span class="xp-toast-title">' + STONE_GLYPH + pair[0] + '</span><span class="xp-toast-text">' + pair[1] + '</span>';
    toasts.appendChild(n);
    while (toasts.children.length > 3) toasts.removeChild(toasts.firstChild);
    setTimeout(function () { n.classList.add('is-leaving'); }, 3600);
    setTimeout(function () { if (n.parentNode) n.parentNode.removeChild(n); }, 4000);
  }

  function celebrateLevel(level) {
    if (els) {
      els.wrap.classList.remove('is-levelup');
      void els.wrap.offsetWidth;   // restart the flash when levels come quickly
      els.wrap.classList.add('is-levelup');
    }
    toast(T().levelUp(level));
  }

  // ----- Wiring -----
  function init() {
    var slot = document.querySelector('[data-exp-slot]');
    if (slot) build(slot);
    render(load());

    var last = Date.now();
    setInterval(function () {
      var now = Date.now();
      var dt = Math.min((now - last) / 1000, CONFIG.maxTickSeconds);
      last = now;
      if (document.hidden || dt <= 0) return;
      update(function (s) { earn(s, income(s) * dt); });
    }, 1000);
    document.addEventListener('visibilitychange', function () { last = Date.now(); });

    var lastClick = 0;
    document.addEventListener('click', function () {
      var now = Date.now();
      if (now - lastClick < CONFIG.clickEveryMs) return;
      lastClick = now;
      update(function (s) { earnSeconds(s, CONFIG.clickSeconds); });
    }, true);

    window.addEventListener('ycchat-send', function () {
      var paid = update(function (s) { return earnSeconds(s, CONFIG.chatSeconds); });
      toast(T().chat(fmt(paid)));
    });

    window.addEventListener('yc-game-win', function (e) {
      var game = e.detail && e.detail.game;
      var r = update(function (s) { return gameWin(s, game); });
      if (!r) return;
      var name = T().names[r.tool];
      toast(r.firstTime ? T().unlocked(name) : T().freeTool(name));
    });

    // Another tab (or page) changed the total.
    window.addEventListener('storage', function (e) { if (e.key === KEY) render(load()); });

    window.addEventListener('yc-langchange', function () {
      if (!els) return;
      var wasOpen = !els.panel.hidden;
      build(els.slot);
      render(load());
      setOpen(wasOpen);
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && els && !els.panel.hidden) { setOpen(false); els.btn.focus(); }
    });
    // The click's path is fixed when it is dispatched, so a node re-rendered
    // under the pointer (by the capture-phase click reward above) still counts as inside.
    document.addEventListener('click', function (e) {
      if (!els || els.panel.hidden) return;
      var path = e.composedPath ? e.composedPath() : [];
      if (path.indexOf(els.wrap) < 0 && !els.wrap.contains(e.target)) setOpen(false);
    });
  }

  // A deferred script runs at readyState 'interactive', before
  // DOMContentLoaded, so 'loading' is the wrong test: wait for the event
  // (the masthead renders on it) unless the page has fully loaded already.
  var started = false;
  function start() { if (!started) { started = true; init(); } }
  if (document.readyState === 'complete') start();
  else {
    document.addEventListener('DOMContentLoaded', start);
    window.addEventListener('load', start);
  }
})();
