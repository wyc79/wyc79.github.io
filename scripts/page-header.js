// Shared masthead for every page - injects the brand, the section list,
// contact links and the language / theme toggles into
// <header class="page-head" data-page-header></header>. A host marked
// data-no-nav gets no section list (the landing page's P3 menu is that list).
// Every other page also gets the contact links in its footer, because its
// one-row masthead has no room for them.
// Must load BEFORE theme.js so its DOMContentLoaded handler registers first and
// the #themeToggle button exists when theme.js wires it up. Load i18n.js AFTER
// this file so the injected header (with its data-lang spans) is present when
// i18n's DOMContentLoaded handler translates and wires #languageToggle.
//
// Below 1264px the section list, contacts and toggles fold behind a menu
// button (.mast-menu is display: contents on wide screens, so its children
// stay items of the masthead grid). [data-exp-slot] hosts the stone EXP bar
// (scripts/stone-exp.js).
(function () {
  'use strict';

  // Section order follows the landing menu (scripts/p3-menu.js). game: true marks a page with a mini game
  // (flip cards, Skill Jam, Agent Bricks) with a "*".
  var SECTIONS = [
    { file: 'projects.html',     en: 'Projects',     zh: '项目', game: true },
    { file: 'skills.html',       en: 'Skills',       zh: '技能', game: true },
    { file: 'agents.html',       en: 'Agents',       zh: '智能体', game: true },
    { file: 'education.html',    en: 'Education',    zh: '教育' },
    { file: 'publications.html', en: 'Publications', zh: '论文' },
    { file: 'toolbox.html',      en: 'Toolbox',      zh: '工具箱' }
  ];
  var GAME_TIP = { en: 'Has a mini game', zh: '有小游戏' };

  var CONTACTS =
    '<a href="mailto:ywang217@usc.edu">Email</a>' +
    '<a href="https://www.linkedin.com/in/yuanchen-wang-9b1854271" target="_blank" rel="noopener">LinkedIn</a>' +
    '<a href="https://github.com/wyc79" target="_blank" rel="noopener">GitHub</a>' +
    '<a href="https://space.bilibili.com/3747569427548260" target="_blank" rel="noopener">Bilibili</a>';

  function render() {
    var host = document.querySelector('[data-page-header]');
    if (!host) return;

    // Pages under /pages/ need ../ to reach site-root assets; anything at the
    // root (e.g. future top-level pages reusing this include) uses no prefix.
    var inSubpage = /\/pages\//.test(window.location.pathname);
    var prefix = inSubpage ? '../' : '';
    var pagesPrefix = inSubpage ? '' : 'pages/';

    // A project detail page belongs to the Projects section.
    var file = window.location.pathname.split('/').pop() || 'index.html';
    var inProject = !!document.querySelector('.project-hero');

    var withNav = !host.hasAttribute('data-no-nav');
    var nav = SECTIONS.map(function (s) {
      var current = s.file === file ? ' aria-current="page"'
        : (inProject && s.file === 'projects.html' ? ' aria-current="true"' : '');
      var tip = s.game ? ' title="' + GAME_TIP.en + '" data-ti-en="' + GAME_TIP.en + '" data-ti-zh="' + GAME_TIP.zh + '"' : '';
      var mark = s.game ? '<span class="mast-game" aria-hidden="true">*</span><span class="sr-only">' +
        '<span data-lang="en"> (' + GAME_TIP.en.toLowerCase() + ')</span><span data-lang="zh">（' + GAME_TIP.zh + '）</span></span>' : '';
      return '<li><a href="' + pagesPrefix + s.file + '"' + current + tip + '>' +
        '<span data-lang="en">' + s.en + '</span><span data-lang="zh">' + s.zh + '</span>' + mark +
        '</a></li>';
    }).join('');

    host.innerHTML = [
      '<div class="mast', withNav ? '' : ' mast--no-nav', '">',
        '<a class="mast-brand" href="', prefix, 'index.html" aria-label="Back to landing page">',
          '<img class="mast-logo" src="', prefix, 'images/wyc.png" alt="Yuanchen Wang logo" />',
          '<span>',
            '<span class="mast-name">Yuanchen Wang</span>',
            '<span class="mast-sub">',
              '<span data-lang="en">Game developer, USC MSCS</span>',
              '<span data-lang="zh">游戏开发者，USC 计算机科学硕士生</span>',
            '</span>',
          '</span>',
        '</a>',
        '<div class="mast-exp" data-exp-slot></div>',
        '<button type="button" class="mast-burger" aria-expanded="false" aria-controls="mast-menu" aria-label="Menu" data-al-en="Menu" data-al-zh="菜单">',
          '<span class="mast-burger-box" aria-hidden="true"><span></span><span></span><span></span></span>',
        '</button>',
        '<div class="mast-menu" id="mast-menu">',
        withNav ? '<nav class="mast-nav" aria-label="Sections"><ol>' + nav + '</ol></nav>' : '',
        '<div class="mast-links">', CONTACTS, '</div>',
        '<div class="mast-utils">',
          // data-fixed-label: i18n.js leaves this label alone; CSS marks the
          // active option from <html lang>.
          '<button type="button" id="languageToggle" class="mast-toggle" data-fixed-label aria-label="Change language" data-al-en="Change language" data-al-zh="切换语言">',
            '<span data-opt="en" lang="en">EN</span><span class="mast-slash" aria-hidden="true">/</span><span data-opt="zh" lang="zh">中文</span>',
          '</button>',
          '<button type="button" id="themeToggle" class="mast-toggle" aria-label="Toggle theme" data-al-en="Toggle theme" data-al-zh="切换主题">',
            '<span data-opt="light"><span data-lang="en">Light</span><span data-lang="zh">浅色</span></span>',
            '<span class="mast-slash" aria-hidden="true">/</span>',
            '<span data-opt="dark"><span data-lang="en">Dark</span><span data-lang="zh">深色</span></span>',
          '</button>',
        '</div>',
        '</div>',
      '</div>'
    ].join('');

    wireMenu(host.querySelector('.mast'));
    if (withNav) footerContacts(host.parentNode);
  }

  function footerContacts(wrap) {
    var foot = wrap.querySelector(':scope > footer') || wrap.appendChild(document.createElement('footer'));
    var links = document.createElement('p');
    links.className = 'foot-links';
    links.innerHTML = CONTACTS;
    foot.insertBefore(links, foot.firstChild);
  }

  // The menu button only shows below 1264px; growing past that closes the
  // menu so a wide layout never inherits an open state.
  function wireMenu(mast) {
    var btn = mast.querySelector('.mast-burger');
    var wide = window.matchMedia('(min-width: 1264px)');
    function setOpen(open) {
      mast.classList.toggle('is-open', open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    btn.addEventListener('click', function () { setOpen(!mast.classList.contains('is-open')); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && mast.classList.contains('is-open')) { setOpen(false); btn.focus(); }
    });
    document.addEventListener('click', function (e) {
      if (mast.classList.contains('is-open') && !mast.contains(e.target)) setOpen(false);
    });
    var onWide = function () { if (wide.matches) setOpen(false); };
    if (wide.addEventListener) wide.addEventListener('change', onWide);
    else wide.addListener(onWide);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', render);
  } else {
    render();
  }
})();
