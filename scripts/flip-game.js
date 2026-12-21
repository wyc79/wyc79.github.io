(function () {
  // When the flip game is embedded on a page under /pages/, image paths must
  // climb one directory. Detect this once and prefix every src.
  const IMG_BASE = /\/pages\//.test(location.pathname) ? '../' : '';
  const images = [
    { key: 'nothing', src: IMG_BASE + 'images/nothing_thumbnail.jpg', alt: 'Nothing Can Go Wrong - screenshot' },
    { key: 'gyrotris', src: IMG_BASE + 'images/gyrotris_thumbnail.png', alt: 'Gyrotris - screenshot' },
    { key: 'ad', src: IMG_BASE + 'images/AD_thumbnail.png', alt: 'Automatic Differentiation Toolbox' },
    { key: 'sword', src: IMG_BASE + 'images/sword_thumbnail.png', alt: 'Aegis Sword - render' },
    { key: 'cemented-dreams', src: IMG_BASE + 'images/CD_thumbnail.png', alt: 'Cemented Dreams - screenshot' },
    { key: 'codebreaker', src: IMG_BASE + 'images/codebreaker_thumbnail.png', alt: 'CodeBreaker - screenshot' },
    { key: 'workshop', src: IMG_BASE + 'images/ctin488_thumbnail.png', alt: 'Game Design Workshop' },
    { key: '3Drendering', src: IMG_BASE + 'images/3Drendering_thumbnail.png', alt: '3D Rendering Project Video' },
    { key: 'prime-engine', src: IMG_BASE + 'images/prime_engine_thumbnail.png', alt: 'Prime Engine - Engine Systems Implementation' },
    { key: 'chat-agent', src: IMG_BASE + 'images/chat_agent_thumbnail.png', alt: 'Portfolio Chat Agent - RAG assistant' },
    { key: 'ai-tarot', src: IMG_BASE + 'images/ai_tarot_thumbnail.jpg', alt: 'AI Tarot Projection - a Smith-Waite spread with one card face up' },
    { key: 'steam-launch-window', src: IMG_BASE + 'images/steam_launch_window_thumbnail.jpg', alt: 'Steam Launch Window - the Competition ahead heatmap' },
    { key: 'hold-the-gate', src: IMG_BASE + 'images/hold_the_gate_thumbnail.jpg', alt: 'Hold the Gate - screenshot' },
    { key: 'skill-jam', src: IMG_BASE + 'images/skill_jam_thumbnail.jpg', alt: 'Skill Jam - a ring of coloured stones beside a parking lot of skill-named cars' },
    { key: 'palimtex', src: IMG_BASE + 'images/palimtex/icon.svg', alt: 'PalimTeX - logo' }
  ];

  function initFlipGame() {
    const grid = document.getElementById('flip-grid');
    if (!grid) return;

    const movesEl = document.getElementById('flip-moves');
    const timeEl = document.getElementById('flip-time');
    const resetBtn = document.getElementById('flip-reset');
    const msgEl = document.getElementById('flip-message');
    const doneEn = document.querySelector('[data-flip-done-en]');
    const doneZh = document.querySelector('[data-flip-done-zh]');
    const retryBtn = document.querySelector('[data-flip-retry]');

    let firstCard = null;
    let secondCard = null;
    let lock = false;
    let moves = 0;
    let matchedPairs = 0;
    let started = false;     // a card has been turned
    let elapsed = 0;         // ms played before the current run of the clock
    let runStart = null;     // when the clock last started; null while it is stopped
    let timerId = null;
    // Behind a gate (scripts/game-gate.js): cards turn and the clock runs only while it is open.
    let live = false;
    let gate = null;

    function updateMoves() {
      if (movesEl) movesEl.textContent = moves;
    }

    function updateTime() {
      if (!timeEl) return;
      const ms = elapsed + (runStart ? Date.now() - runStart : 0);
      timeEl.textContent = (ms / 1000).toFixed(2);
    }

    function runTimer() {
      if (timerId || !started || !live || matchedPairs === images.length) return;
      runStart = Date.now();
      timerId = setInterval(updateTime, 10);
      updateTime();
    }

    function startTimerIfNeeded() {
      if (started) return;
      started = true;
      runTimer();
    }

    // Stops the clock and keeps the time played so far.
    function stopTimer() {
      if (timerId) {
        clearInterval(timerId);
        timerId = null;
      }
      if (runStart) {
        elapsed += Date.now() - runStart;
        runStart = null;
      }
      updateTime();
    }

    function shuffle(array) {
      for (let i = array.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [array[i], array[j]] = [array[j], array[i]];
      }
      return array;
    }

    function buildDeck() {
      const pairs = images.flatMap((img) => [{ ...img }, { ...img }]);
      return shuffle(pairs);
    }

    function createCard(cardData) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'flip-card';
      btn.setAttribute('data-key', cardData.key);
      btn.setAttribute('aria-label', 'Hidden card');
      btn.innerHTML =
        '<div class="flip-card-inner">' +
        '<div class="flip-card-front"><span aria-hidden="true">?</span></div>' +
        '<div class="flip-card-back"><img src="' + cardData.src + '" alt="' + cardData.alt + '"></div>' +
        '</div>';
      btn.addEventListener('click', () => onCardClick(btn));
      return btn;
    }

    function resetGame() {
      lock = false;
      firstCard = null;
      secondCard = null;
      moves = 0;
      matchedPairs = 0;
      updateMoves();
      stopTimer();
      started = false;
      elapsed = 0;
      updateTime();
      if (msgEl) msgEl.hidden = true;
      grid.innerHTML = '';
      const deck = buildDeck();
      deck.forEach((data) => grid.appendChild(createCard(data)));
    }

    function onCardClick(btn) {
      if (lock || !live) return;
      if (btn.classList.contains('is-flipped') || btn.classList.contains('is-matched')) return;

      startTimerIfNeeded();
      btn.classList.add('is-flipped');

      if (!firstCard) {
        firstCard = btn;
        return;
      }

      secondCard = btn;
      moves += 1;
      updateMoves();

      const isMatch = firstCard.getAttribute('data-key') === secondCard.getAttribute('data-key');
      if (isMatch) {
        firstCard.classList.add('is-matched');
        secondCard.classList.add('is-matched');
        firstCard.disabled = true;
        secondCard.disabled = true;
        firstCard = null;
        secondCard = null;
        matchedPairs += 1;
        if (matchedPairs === images.length) {
          stopTimer();
          const secs = (elapsed / 1000).toFixed(1);
          if (doneEn) doneEn.textContent = 'In ' + moves + ' moves and ' + secs + ' s.';
          if (doneZh) doneZh.textContent = '用了 ' + moves + ' 步、' + secs + ' 秒。';
          if (msgEl) msgEl.hidden = false;
          // The stone EXP bar (stone-exp.js) pays for wins with a tool.
          window.dispatchEvent(new CustomEvent('yc-game-win', { detail: { game: 'flip' } }));
        }
      } else {
        lock = true;
        setTimeout(() => {
          if (firstCard) firstCard.classList.remove('is-flipped');
          if (secondCard) secondCard.classList.remove('is-flipped');
          firstCard = null;
          secondCard = null;
          lock = false;
        }, 700);
      }
    }

    if (resetBtn) resetBtn.addEventListener('click', () => { resetGame(); if (gate) gate.refresh(); });
    if (retryBtn) retryBtn.addEventListener('click', () => {
      resetGame();
      const first = grid.querySelector('.flip-card');
      if (first) first.focus({ preventScroll: true });
    });
    resetGame();
    const stage = grid.parentNode;
    gate = window.GameGate && GameGate.create ? GameGate.create({
      region: grid.closest('#flip-game') || stage,
      stage: stage,
      focus: () => grid.querySelector('.flip-card:not(:disabled)'),
      progress: () => (matchedPairs === images.length ? 'over' : started ? 'playing' : 'fresh'),
      onPlay: () => { live = true; runTimer(); },
      onPause: () => { live = false; stopTimer(); },
      onRestart: resetGame
    }) : null;
    if (!gate) live = true;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initFlipGame);
  } else {
    initFlipGame();
  }
})();
