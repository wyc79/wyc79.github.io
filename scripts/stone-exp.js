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
//   'yc-game-win'  { game: 'flip' | 'bricks' | 'jam-default' | 'jam-custom' }   (Skill Jam: default level / your own level)
//   'ycchat-send'  a question sent to the chat agent (chat-widget.js)
// Loaded deferred, after page-header.js; it waits for DOMContentLoaded so the
// masthead (rendered on that event, registered earlier) exists first.
(function () {
  'use strict';

  // ---------- Economy core ----------

  var CONFIG = {
    firstLevelCosts: [100, 200, 300], // Lv 1, 2, 3 each take 100 s on level income alone
    levelGrowth: 1.5,                // every later level costs 1.5x the one before
    priceGrowth: 1.15,               // each owned copy of a tool raises its price 15%
    clickSeconds: 1,
    clickEveryMs: 1000,
    chatSeconds: 15,
    maxTickSeconds: 2,               // a throttled or sleeping timer never back-fills
    // live: false would hide a tool until the game that unlocks it ships.
    // The pickaxe is the one sensible tool; it gets sillier from there.
    tools: [
      { id: 'pickaxe', rate: 1,   base: 60,    game: null,          live: true },
      { id: 'paddle',  rate: 3,   base: 200,   game: 'bricks',      live: true },
      { id: 'printer', rate: 8,   base: 600,   game: 'flip',        live: true },
      { id: 'cannon',  rate: 50,  base: 6000,  game: 'jam-default', live: true },
      { id: 'laser',   rate: 300, base: 60000, game: 'jam-custom',  live: true }
    ]
  };

  // Saves from before the tools were renamed (v1) carry over tier for tier.
  var V1_TOOLS = { chisel: 'pickaxe', mallet: 'printer', pickaxe: 'cannon', piledriver: 'laser' };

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
    return { v: 2, exp: 0, stones: 0, tools: tools, unlocked: {} };
  }

  function normalize(raw) {
    var s = fresh();
    if (!raw || typeof raw !== 'object') return s;
    var num = function (x) { return (typeof x === 'number' && isFinite(x) && x > 0) ? x : 0; };
    var tools = raw.tools || {}, unlocked = raw.unlocked || {};
    if (raw.v === 1) {
      tools = {};
      unlocked = {};
      Object.keys(V1_TOOLS).forEach(function (old) {
        if (raw.tools && raw.tools[old] !== undefined) tools[V1_TOOLS[old]] = raw.tools[old];
        if (raw.unlocked && raw.unlocked[old]) unlocked[V1_TOOLS[old]] = true;
      });
    }
    s.exp = num(raw.exp);
    s.stones = num(raw.stones);
    CONFIG.tools.forEach(function (t) {
      s.tools[t.id] = Math.floor(num(tools[t.id]));
      if (t.game && unlocked[t.id]) s.unlocked[t.id] = true;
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

  // ----- Facts: short things about me, shown in the workshop one at a time -----
  var FACTS = [
    { en: 'Before games, I studied brain and cognitive science and psychology.', zh: '做游戏之前，我学的是脑与认知科学和心理学。' },
    { en: 'I have a biomedical informatics master\'s from Harvard Medical School.', zh: '我在哈佛医学院读完了生物医学信息学硕士。' },
    { en: 'I\'m doing a CS master\'s in game development at USC, through May 2027.', zh: '我在南加州大学读游戏开发方向的计算机硕士，到 2027 年 5 月。' },
    { en: 'I minored in computer science at the University of Rochester.', zh: '我在罗切斯特大学读本科时辅修了计算机科学。' },
    { en: 'I speak Chinese and English, and a little Japanese and German.', zh: '我说中文和英语，也会一点日语和德语。' },
    { en: 'I\'ve made games in Unreal Engine 5, Unity and Godot.', zh: '我用 Unreal Engine 5、Unity 和 Godot 都做过游戏。' },
    { en: 'Gyrotris was all mine: the design, the Godot code and the pixel art.', zh: 'Gyrotris 从设计、Godot 代码到像素美术，都是我一个人做的。' },
    { en: 'In Cemented Dreams I designed the grapple traversal and the Hive level.', zh: 'Cemented Dreams 里的钩爪位移和 Hive 关卡是我设计的。' },
    { en: 'For Prime Engine I wrote frustum culling and a BVH for big scenes.', zh: '我在 Prime Engine 里写了视锥剔除和面向大场景的 BVH。' },
    { en: 'Hold the Gate\'s barricades run on a physics solver I wrote in plain C#.', zh: 'Hold the Gate 的路障跑在我用纯 C# 写的物理求解器上。' },
    { en: 'Hold the Gate\'s soundtrack? I generated it with ElevenLabs Music.', zh: 'Hold the Gate 的配乐是我用 ElevenLabs Music 生成的。' },
    { en: 'Steam Launch Window records all ~60,000 upcoming Steam games every day.', zh: 'Steam Launch Window 每天记录约 6 万款待发售的 Steam 游戏。' },
    { en: 'I publish a public Steam launch dataset of about 1.9 million rows.', zh: '我公开发布了一个约 190 万行的 Steam 发售数据集。' },
    { en: 'AI Tarot Projection hands your own words back; it isn\'t fortune-telling.', zh: 'AI Tarot Projection 把你自己的话还给你，它不是算命。' },
    { en: 'The AI stone you can ask questions? I built it end to end.', zh: '可以提问的 AI 石头，也是我从头到尾做的。' },
    { en: 'My class team balanced a tabletop game with 200,000 simulated plays.', zh: '我们小组给一款桌游做平衡时，跑了 20 万次模拟对局。' },
    { en: 'I modeled the Aegis Sword from Xenoblade Chronicles 2 in CAD.', zh: '我用 CAD 复刻过 Xenoblade 2 里的 Aegis Sword。' },
    { en: 'I\'m credited on six publications, including NeuroImage and PLOS ONE.', zh: '我署名的学术发表有六项，包括 NeuroImage 和 PLOS ONE。' },
    { en: 'One of my papers is an fMRI study of oxytocin and telling self from other.', zh: '我参与的一篇论文用 fMRI 研究催产素如何影响区分自我与他人。' },
    { en: 'Every car in Skill Jam is one of my skills; longer names, longer cars.', zh: '技能停车场里的每辆车都是我的一项技能，名字越长车越长。' },
    { en: 'The names in the Agent Bricks wall are agent skills I wrote.', zh: '智能体打砖块墙上的名字，都是我写的 Agent 技能。' }
  ];

  // How long a fact stays up: a moment to notice it, then its reading time
  // (about 14 Latin or 6 Chinese characters a second), within 6 to 10 s.
  function factMs(text) {
    var ms = 3000;
    String(text).split('').forEach(function (ch) { ms += /[　-鿿＀-￯]/.test(ch) ? 170 : 70; });
    return Math.max(6000, Math.min(10000, ms));
  }

  var core = {
    CONFIG: CONFIG, reqFor: reqFor, levelInfo: levelInfo, income: income, toolCost: toolCost,
    liveTools: liveTools, fresh: fresh, normalize: normalize, earn: earn, earnSeconds: earnSeconds,
    buy: buy, gameWin: gameWin, fmt: fmt, FACTS: FACTS, factMs: factMs
  };

  if (typeof module === 'object' && module.exports) { module.exports = core; return; }

  // ---------- Browser ----------

  var KEY = 'yc-stone-exp';
  var PREFIX = /\/pages\//.test(window.location.pathname) ? '' : 'pages/';

  var TEXT = {
    en: {
      title: 'Stone workshop', close: 'Close', lv: 'Lv', perSec: '/s', stones: 'stones',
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
      factsTitle: 'Facts',
      toolsTitle: 'Tools',
      each: 'each', owned: 'owned', buy: 'Buy', locked: 'Locked',
      names: { pickaxe: 'Pickaxe', paddle: 'Paddle', printer: '3D printer', cannon: 'Cannon', laser: 'Laser cannon' },
      unlockHow: {
        paddle: ['Clear the ', 'Agent Bricks', ' wall on Agents to unlock.', 'agents.html#agent-bricks'],
        printer: ['Win the ', 'flip game', ' on Projects to unlock.', 'projects.html#flip-game'],
        cannon: ['Clear the ', 'Skill Jam', ' default level on Skills to unlock.', 'skills.html#skill-jam'],
        laser: ['Clear a level you built in the ', 'Skill Jam', ' editor (20+ stones) to unlock.', 'skills.html#skill-jam']
      },
      levelUp: function (lv) { return ['Level ' + lv, 'Income +1/s.']; },
      unlocked: function (name) { return [name + ' unlocked', 'One free ' + lower(name) + ' added; more in the workshop.']; },
      freeTool: function (name) { return ['+1 free ' + lower(name), 'For winning again.']; },
      chat: function (n) { return ['+' + n + ' stones', 'For asking the stone.']; },
      srLabel: 'Stone EXP, open the workshop'
    },
    zh: {
      title: '石坊', close: '关闭', lv: 'Lv', perSec: '/秒', stones: '石头',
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
      factsTitle: '关于我',
      toolsTitle: '工具',
      each: '每个', owned: '已有', buy: '购买', locked: '未解锁',
      names: { pickaxe: '镐', paddle: '挡板', printer: '3D 打印机', cannon: '大炮', laser: '激光炮' },
      unlockHow: {
        paddle: ['在「智能体」页打穿「', '智能体打砖块', '」的砖墙即可解锁。', 'agents.html#agent-bricks'],
        printer: ['在「项目」页赢一局', '翻牌游戏', '即可解锁。', 'projects.html#flip-game'],
        cannon: ['在「技能」页通关「', '技能停车场', '」默认关卡即可解锁。', 'skills.html#skill-jam'],
        laser: ['在「', '技能停车场', '」编辑器里做一关（20 颗石头以上）并通关即可解锁。', 'skills.html#skill-jam']
      },
      levelUp: function (lv) { return ['升到 ' + lv + ' 级', '收益 +1/秒。']; },
      unlocked: function (name) { return ['解锁' + name, '已赠送一个' + name + '，更多可在石坊购买。']; },
      freeTool: function (name) { return ['+1 ' + name, '再赢一次的奖励。']; },
      chat: function (n) { return ['+' + n + ' 石头', '提问的奖励。']; },
      srLabel: '石头经验，打开石坊'
    }
  };

  // "Laser cannon" -> "laser cannon", but "3D printer" stays as it is.
  function lower(name) { return name.charAt(0).toLowerCase() + name.slice(1); }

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
  // A Skill Jam car block, nose first: what the cannons fire.
  var CAR_SHOT = '<g class="xp-shot"><rect class="xp-car" x="19" y="31" width="8.5" height="4.4" rx="1.2"/>' +
    '<path class="xp-car-nose" d="M20.3 33.2l2-1.3v2.6Z"/></g>';
  // Line art in currentColor, each working the same small stone at the lower left.
  //   pickaxe - swings about the end of its handle (.xp-strike) and comes down
  //             with its tip on the stone; the head curves back toward the
  //             handle, like a real one.
  //   paddle  - Agent Bricks' bar: a ball (.xp-ball) goes bar, brick, stone, bar.
  //   printer - a 3D printer: frame, heavy base, a spool, a print head that
  //             sweeps (.xp-nozzle) while the stone appears layer by layer.
  //   cannon  - fires a Skill Jam car block (.xp-shot, .xp-car) and recoils.
  //   laser   - the same carriage, upgraded: coils, and a beam the car rides.
  var TOOL_ART = {
    pickaxe: '<g class="xp-strike" style="transform-origin:41px 7px">' +
      '<path d="M41 7 11 28.8"/><path class="xp-head-stroke" d="M7.7 18.8Q8.4 30.7 19.5 35"/></g>',
    paddle: '<path class="xp-brick" d="M23 5h7v4h-7z"/><path class="xp-brick xp-brick-hit" d="M31.5 5h7v4h-7z"/>' +
      '<path class="xp-brick" d="M40 5h6v4h-6z"/><g class="xp-bar-move"><path class="xp-bar" d="M31 43h12"/></g>' +
      '<circle class="xp-ball" cx="30" cy="26" r="2.3"/>',
    printer: '<path class="xp-thick" d="M2 45.5h28"/><path d="M4 44V9M28 44V9M2 9h28"/>' +
      '<circle cx="39" cy="13" r="5"/><circle cx="39" cy="13" r="1"/><path d="M34.5 15.5Q27 21 17 9"/>' +
      '<g class="xp-nozzle"><path d="M12 9v4h8V9M16 13v4"/></g>' +
      '<g><path class="xp-layer" d="M8 42h16"/><path class="xp-layer" d="M9 39.2h14"/>' +
      '<path class="xp-layer" d="M10 36.4h12"/><path class="xp-layer" d="M12 33.6h8"/></g>',
    cannon: '<circle cx="36" cy="38" r="5.5"/><path d="M36 32.5v11M30.5 38h11"/>' +
      '<g class="xp-recoil"><path class="xp-barrel" d="M29.5 31.5 43 26"/><path d="M28.2 28.4l2.6 6.2"/></g>' +
      CAR_SHOT,
    laser: '<circle cx="36" cy="38" r="5.5"/><circle cx="36" cy="38" r="1.5"/>' +
      '<g class="xp-recoil"><path class="xp-barrel xp-barrel--thin" d="M29.5 31.5 44 25.5"/>' +
      '<path d="M32.2 27.6l2 4.8M35.9 26l2 4.8M39.6 24.5l2 4.8"/><path d="M28.4 28.7l2.2 5.6"/></g>' +
      '<path class="xp-beam" d="M28 32.4 16 35.6"/>' + CAR_SHOT
  };
  // Tools that bring their own stone (the printer prints it).
  var OWN_STONE = { printer: true };
  function toolSvg(id) {
    return '<svg class="xp-art" viewBox="0 0 48 48" aria-hidden="true" focusable="false">' +
      (OWN_STONE[id] ? '' : '<path class="xp-block" d="M3 44 6 36 15 33 22 37 21 45Z"/>' +
        '<path class="xp-spark" d="M19.3 30l-.5-3.5M22 31.5l2.2-3.3M25 33.6l4-1.3"/>') +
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
      '<div class="xp-facts"><p class="xp-kicker">' + t.factsTitle + '</p><p class="xp-fact"></p>' +
        '<span class="xp-fact-time" aria-hidden="true"><span></span></span></div>' +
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
      pBreak: panel.querySelector('.xp-p-break'), fact: panel.querySelector('.xp-fact'),
      factTime: panel.querySelector('.xp-fact-time > span')
    };
  }

  function setOpen(open) {
    if (!els) return;
    var was = !els.panel.hidden;
    els.panel.hidden = !open;
    els.btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    els.wrap.classList.toggle('is-open', open);
    if (open && !was) { showFact(false); runFacts(true); }
    if (!open) {
      runFacts(false);
      if (was) factAt = (factAt + 1) % FACTS.length;   // the next opening starts on a new one
    }
  }

  // ----- Facts: one at a time while the workshop is open -----
  var factAt = Math.floor(Math.random() * FACTS.length), factTimer = 0, factFade = 0;
  function showFact(fade) {
    if (!els) return;
    var node = els.fact, text = FACTS[factAt][lang()];
    clearTimeout(factFade);
    if (!fade) { node.textContent = text; node.classList.remove('is-out'); return; }
    node.classList.add('is-out');
    factFade = setTimeout(function () { node.textContent = text; node.classList.remove('is-out'); }, 250);
  }
  // A thin line under the fact runs down for as long as it stays.
  function countdown(ms) {
    var line = els && els.factTime;
    if (!line) return;
    line.style.animation = 'none';
    void line.offsetWidth;   // restart it
    line.style.animation = 'xp-fact-count ' + ms + 'ms linear forwards';
  }
  function runFacts(on) {
    clearTimeout(factTimer);
    if (!on) return;
    var wait = factMs(FACTS[factAt][lang()]);
    countdown(wait);
    factTimer = setTimeout(function next() {
      factAt = (factAt + 1) % FACTS.length;
      showFact(true);
      var ms = factMs(FACTS[factAt][lang()]);
      countdown(ms);
      factTimer = setTimeout(next, ms);
    }, wait);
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

  // A "+N" that rises off the bar and fades: the click and question bonuses.
  function floatGain(amount) {
    if (!els || !(amount > 0)) return;
    var n = el('span', 'xp-gain', '+' + fmt(amount));
    n.setAttribute('aria-hidden', 'true');
    els.btn.appendChild(n);
    setTimeout(function () { if (n.parentNode) n.parentNode.removeChild(n); }, 1400);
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
      floatGain(update(function (s) { return earnSeconds(s, CONFIG.clickSeconds); }));
    }, true);

    window.addEventListener('ycchat-send', function () {
      var paid = update(function (s) { return earnSeconds(s, CONFIG.chatSeconds); });
      floatGain(paid);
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
