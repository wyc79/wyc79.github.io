// Portfolio chat agent — normally a thin client over the backend's own
// retrieval (Task 29); falls back to client-side RAG over the static index
// when there is no backend (light mode) or it's unreachable (degraded mode).
//
// Architecture (see chat/README.md):
//   chat/data/meta.json         small metadata sidecar (build-time, Python) —
//                              gate_threshold/gate_stat/gate_remote/model/
//                              query_prefix/chunks_file. Fetched on every load.
//   chat/data/{meta.chunks_file}  precomputed chunk vectors for the CONFIGURED
//                              model (chunks_e5.json in production). Fetched
//                              ONLY when the vendored in-browser model matches
//                              meta.model (light mode / a `--model minilm`
//                              build) — normal mode's retrieval happens
//                              server-side, and degraded mode never uses this
//                              file (see chat/data/chunks_en_minilm.json below).
//   chat/data/gate_en_minilm.json    English off-topic gate vectors (MiniLM,
//                              knowledge/about_en.md). Fetched only in
//                              degraded mode (backend unreachable).
//   chat/data/chunks_en_minilm.json  degraded mode's own retrieval corpus:
//                              the SAME 192 English chunks as chunks_e5.json's
//                              lang=="en" entries, re-embedded with MiniLM so
//                              the self-hosted model can score real chunk
//                              records — resolved by id, never by borrowing a
//                              position from an unrelated array (Task 29
//                              Part 2; this is the fix for the degraded-mode
//                              source links Task 24 broke). Fetched only in
//                              degraded mode.
//   chat/models/           self-hosted MiniLM ONNX — the SAME weights the
//                          build pipeline used, so query and document vectors
//                          share one embedding space
//   scripts/vendor/        self-hosted transformers.js runtime + ORT WASM
//   WORKER_URL             optional backend for LLM answers; leave empty for
//                          retrieval-only demo mode (no API key). Server-side
//                          retrieval is the Tencent SCF function
//                          (chat/functions/tencent) -- the only backend this
//                          widget speaks to.
//
// Everything the widget logs (every user input, retrieval result and answer)
// goes to console.debug, to Google Analytics when present, and — once the
// function is deployed — to the function's server-side log.
(function () {
  'use strict';

  // Loaded twice (or re-run), the widget would add a second launcher and a
  // second panel; the first copy owns the page.
  if (window.YCChat) return;

  // ── Config ────────────────────────────────────────────────────────────
  // Backend base URL (Tencent SCF 函数URL). Set it here
  // after deploying — see chat/functions/tencent/DEPLOY.md. A page may also
  // predefine window.YC_CHAT_WORKER_URL before this script loads.
  var WORKER_URL = (window.YC_CHAT_WORKER_URL || 'https://1302480548-79ajhb3iyj.ap-guangzhou.tencentscf.com').replace(/\/+$/, '');
  var TOP_K = 4;
  var MIN_SCORE = 0.18;  // per-source display floor
  // Off-topic gate: statistic + threshold are calibrated per embedding model
  // at build time and shipped in meta.json (gate_stat, gate_threshold) —
  // see chat/src/portfolio_rag/gate_calibration.py, mirrored in
  // chat/tests/test_gate.py. These constants are only the fallback for old
  // builds: raw top-score >= 0.22 (the MiniLM calibration).
  var OFFTOPIC_GATE = 0.22;

  // Every backend call gets a deadline, held until the response BODY is
  // fully read, not just the headers -- fetch() itself settles as soon as
  // headers arrive, so a deadline that stopped there would let a backend
  // that stalls mid-body reproduce the same forever-spinner one step later.
  // Without one, a connection that is accepted and then goes silent leaves
  // the thinking bubble animating forever: every fallback in this widget
  // (degraded mode, the error message, the offline-search offer) runs only
  // when a fetch actually settles.
  var EMBED_TIMEOUT_MS = 20000;
  var CHAT_TIMEOUT_MS = 65000; // just past index.py's own call_llm urlopen(timeout=60)

  // Returns { res: <Response>, done: <clears the timer> } instead of the
  // bare Response -- the caller still has a body to read, and clearing the
  // timer here (as a plain .finally on the fetch) armed it only until the
  // headers arrived. The timer stays live until the caller's done() says the
  // body read is over; on a rejection (abort/network error) there is no body
  // to read, so the timer is cleared immediately.
  function fetchWithTimeout(url, opts, ms) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, ms);
    var merged = {};
    for (var k in opts) { if (Object.prototype.hasOwnProperty.call(opts, k)) merged[k] = opts[k]; }
    merged.signal = ctrl.signal;
    return fetch(url, merged).then(function (res) {
      return { res: res, done: function () { clearTimeout(timer); } };
    }, function (err) {
      clearTimeout(timer);
      throw err;
    });
  }

  // A cold container's model load was once assumed to be slow enough to need
  // its own longer per-attempt deadline (COLD_START_BUDGET_MS, 75000ms,
  // removed here) -- production has since measured the real number: two
  // cold starts logged at "Init Report Coldstart: 2552ms" and "...2645ms"
  // (functions/tencent/index.py's own startup report, three ONNX models
  // plus the chunk index, loaded before the port even binds). 2.5-2.6s is
  // well inside EMBED_TIMEOUT_MS's 20000ms, so the separate budget was
  // guarding a failure mode that does not happen; its only live effect was
  // letting a genuinely dead backend take ~96s to reach degraded mode
  // instead of ~41s (two EMBED_TIMEOUT_MS attempts + the retry pause). One
  // flat EMBED_TIMEOUT_MS now covers both attempts (see embedQuery below).

  // A slow first call is otherwise indistinguishable from a hung one --
  // silent animated dots either way. Below this, send() swaps the thinking
  // bubble's text to say the backend is waking up.
  var WARMING_NOTICE_MS = 3000;

  // How long a failed /embed suppresses further backend attempts. This used to
  // be a sticky boolean: one SCF cold start that outlasted both attempts sent
  // every later question in the tab to the offline-model prompt for the rest
  // of the session, long after the function had warmed up.
  var REMOTE_DOWN_TTL_MS = 60000;

  function remoteEmbedDown() {
    return state.remoteEmbedDownAt != null
      && (Date.now() - state.remoteEmbedDownAt) < REMOTE_DOWN_TTL_MS;
  }

  function gateThreshold() {
    return (state.meta && state.meta.gate_threshold) || OFFTOPIC_GATE;
  }

  function statValue(stats, kind) {
    if (kind === 'contrast') return stats.top - stats.mean;
    if (kind === 'zscore') return (stats.top - stats.mean) / (stats.std + 1e-6);
    return stats.top;
  }

  function gateValue(stats) {
    return statValue(stats, (state.meta && state.meta.gate_stat) || 'top');
  }
  // Name-dropping inflates similarity ("Yuanchen Wang tell me a joke" scores
  // 0.61), so when the question mentions the name, the gate is applied to the
  // question WITHOUT the name — unless what remains is a bio-intent stub
  // ("who is", "tell me about", empty), which is a legitimate question about
  // YC himself. Retrieval/display still use the full question.
  // Name-blind gate covers both the English name AND 王元辰 (the Chinese gate
  // is otherwise just as easy to fool: "王元辰给我讲个笑话" scores high on the
  // name alone). CJK has no word boundaries, so 王元辰 is matched literally.
  var NAME_TEST_RE = /\b(yuanchen|wang|yc)(?:'s)?\b|王元辰/i;
  var NAME_STRIP_RE = /\b(yuanchen|wang|yc)(?:'s)?\b|王元辰/gi;
  // What remains after removing the name is a legitimate bio question (don't
  // strip — gate on the full text) when it's just a bio-intent phrase. English
  // stubs match at the start; the zh stubs (介绍/简介/谁是/是谁/关于) match
  // anywhere so "用一段话介绍一下" and "…是谁" survive. Mirrored by
  // chat/tests/test_gate.py — keep the two in sync.
  var BIO_STUB_RE = /^(who\s+is|who'?s|about|tell\s+me\s+(?:more\s+)?about|introduce|what\s+about|more\s+about)\b|^$|介绍|简介|谁是|是谁|关于|(?:都会什么|会做什么|会什么|擅长什么)[?？。!！\s]*$|有(?:哪些|什么)?技能/i;
  var MODEL_ID = 'Xenova/all-MiniLM-L6-v2';

  // CJK detection — one definition, mirrors index.py CJK_RE: hiragana/katakana
  // + CJK unified + compatibility ideographs. Used both for the offline
  // English-only notice and to route name-normalization by the question's
  // language. (Explicit \u escapes: the literal compat-range start char is a
  // homoglyph of the unified one and easy to mistype.)
  var CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;

  // Name-blind gate input: the remainder after stripping YC's name, or null
  // when the name should be KEPT (no name mentioned at all, or what's left
  // after stripping is just a bio-intent stub -- see BIO_STUB_RE above).
  // Mirrors runtime.py's strip_name(). Extracted into a named function (was
  // formerly inlined in send()) so chat/tests/test_implementation_sync.py can
  // execute it directly instead of a second, re-typed copy of this logic.
  function stripName(question) {
    if (!NAME_TEST_RE.test(question)) return null;
    var remainder = question.replace(NAME_STRIP_RE, ' ')
      .replace(/\s+/g, ' ').trim()
      .replace(/^[\s:;,.!?—-]+|[\s:;,.!?—-]+$/g, '');
    return BIO_STUB_RE.test(remainder) ? null : remainder;
  }

  // Gate input. When the name was stripped (off-topic detection), gate on the
  // remainder. When it was KEPT (a bio question), normalize the name to the
  // gate's own language — so a Chinese question that uses "YC", or an English
  // one that uses 王元辰, still matches the corpus (which is single-language per
  // gate). Retrieval always uses the original, unmodified question.
  function gateForm(question, stripped) {
    if (stripped != null) return stripped;
    return CJK_RE.test(question)
      ? question.replace(NAME_STRIP_RE, '王元辰')
      : question.replace(/王元辰/g, 'YC');
  }

  // Both of these answer "where is the site root from here", and they used to
  // answer it with two different rules: PREFIX tested the pathname for /pages/,
  // while currentPageUrl stripped leading slashes to build a site-root-absolute
  // url. Under a base path (a project site rather than a user site) those
  // disagree -- PREFIX keeps working while currentPageUrl returns
  // "repo/pages/x.html", which matches no chunk url, and page-awareness stops
  // silently. Deriving PREFIX from currentPageUrl's own output leaves one rule
  // with one source of truth. Safe at this point in the file: currentPageUrl is
  // a hoisted function declaration.
  var PREFIX = currentPageUrl().indexOf('pages/') === 0 ? '../' : '';

  // ── i18n: the widget follows the site's 中/EN toggle (scripts/i18n.js) ──
  // Reads the active language on open and re-localizes on the 'yc-langchange'
  // event i18n.js fires. Only UI chrome is localized here; role label/tagline/
  // starters come from roles.json (each role's optional zh:{} block).
  function lang() {
    try { return (window.YCI18N && window.YCI18N.current()) || 'en'; }
    catch (e) { return 'en'; }
  }
  var STR = {
    en: {
      askBtn: 'Ask AI',
      askLabel: 'Ask AI',
      openAria: 'Ask AI about YC',
      panelAria: 'Chat with an AI about YC',
      header: 'Ask AI',
      chooseRole: 'choose role',
      roleChipTitle: 'Change visitor role',
      closeAria: 'Close chat',
      placeholder: 'Ask about projects, skills…',
      send: 'Send',
      summarizePage: 'Summarize this page',
      summarizePageAria: 'Summarize the page you are reading',
      topProjects: 'What should I look at?',
      topProjectsAria: 'Recommend the projects most relevant to my role',
      loadingGeneric: 'Loading…',
      loadingModel: 'Loading the on-device search model (~23 MB, cached after the first visit)…',
      loadingModelPct: function (pct) { return 'Loading the on-device search model… ' + pct + '%'; },
      assetsFail: function (msg) { return 'Could not load the chat assets (' + msg + ').'; },
      fileProtocol: 'The chat can\'t run from a file:// page (browsers block the model and index from loading). Serve the site locally instead:\n\npython -m http.server 8000\n\nthen open http://localhost:8000, or just use the live site.',
      greeting: 'Hi! I answer questions about YC from the pages of this site. Who\'s visiting?',
      viewingAs: function (label) { return 'Viewing as: ' + label + '. Ask me anything about YC. Answers link back to the relevant pages.'; },
      refused: 'That doesn\'t look like a question about YC. I can only help with his projects, skills, education, and publications. Try one of these:',
      degradedCJK: 'The AI answer service is unreachable right now, and offline search only covers English. Here are some pages you can browse in the meantime:',
      degradedLoading: function (pct) { return 'Backend unreachable. Loading offline search (' + pct + '%)…'; },
      degradedSources: 'The AI answer service is unreachable right now, but these pages look most relevant to your question:',
      // Task 24 broke this claim by pointing the (then single, dual-purpose)
      // fallback file's retrieval half at a curated corpus that no longer
      // chunk-order-aligned with the full index. Task 29 Part 2 fixed it for
      // real, not just reworded it: chat/data/chunks_en_minilm.json is now a
      // genuine retrieval corpus (real chunk records, resolved by id -- see
      // retrieveFallback), so degradedSources is accurate again. Kept as a
      // SEPARATE string from degradedNoSources (below) rather than merged
      // back into one, because that case -- gate passed, but nothing
      // individually cleared MIN_SCORE -- is still real and still deserves
      // its own honest wording.
      degradedNoSources: 'The AI answer service is unreachable right now. Offline search confirms this is something I can help with, but can\'t reliably point to a specific page yet. Here are some pages you can browse:',
      backendDown: 'The chat backend is unreachable right now. Please try again in a minute.',
      retrievalOnly: 'The demo is in retrieval-only mode (no LLM connected yet), but here\'s what the semantic index found for that:',
      somethingWrong: function (msg) { return 'Something went wrong (' + msg + '). Please try again.'; },
      offlineConsent: 'The AI answer service is unreachable. I can download a small on-device search model (~23 MB, cached after this) to still find relevant pages, or you can just browse the site.',
      offlineUse: 'Use offline search (~23 MB)',
      offlineBrowse: 'Just browse the site',
      offlineDeclined: 'No problem. Here are some pages to explore. Ask again anytime to turn on offline search.',
      clearLabel: 'Clear',
      clearTitle: 'Clear this conversation',
      interrupted: 'That last question didn\'t get an answer. Ask it again?',
      // No trailing ellipsis: the ycchat-dots class this bubble already has
      // animates one via CSS ::after, so a string that also ends in one
      // would render two.
      warming: 'Waking the server up. The first question can take a moment',
      // The server button (serverStatus). The word shows only while cut off.
      srvOn: 'Ready: the server is online. Click to disconnect and try offline mode',
      srvOld: 'Outdated: the server has a different version of this site\'s content, so answers may miss recent changes. Click to disconnect and try offline mode',
      srvWait: 'Getting ready: connecting to the server…',
      srvDown: 'Offline: the server isn\'t answering. Click for offline mode',
      srvOff: 'Offline: you disconnected. Click to reconnect',
      srvOffWord: 'Offline',
      backWait: 'Reconnecting to the server…',
      backOn: 'Connected again. Answers come from the AI service.',
      backOld: 'Connected again. The server has a different version of this site\'s content, so answers may miss recent changes.',
      backDown: 'The server isn\'t answering yet. You can still ask, and the chat will try it again.',
      cutIntro: 'You disconnected the chat server. Questions now stay in your browser.',
      cutReady: 'Offline search is ready, and works even with no network at all. It finds the most relevant pages instead of writing an answer, and only understands English. Try one of these:',
      cutFail: 'The offline search model didn\'t download. Check the network and try again.',
      // <key>Cut replaces <key> after a deliberate disconnect (see t()): nothing
      // is wrong with the service then, so nothing may say that it is.
      degradedCJKCut: 'Offline search only understands English. Ask in English, or browse these pages:',
      degradedLoadingCut: function (pct) { return 'Loading offline search (' + pct + '%)…'; },
      degradedSourcesCut: 'From offline search, the pages closest to your question:',
      degradedNoSourcesCut: 'Offline search can tell this is something the site covers, but no page matches closely enough. Here are some to browse:',
      backendDownCut: 'Offline search couldn\'t load. Check the network and ask again, or reconnect with the server button above.',
      offlineConsentCut: 'Offline mode needs a small search model (~23 MB) that isn\'t on this device yet. Download it now? It stays in the browser\'s cache.',
      offlineUseCut: 'Download (~23 MB)',
      offlineBrowseCut: 'Not now',
      offlineDeclinedCut: 'No problem. Without it, offline mode can only point to these pages. Ask anything to get the download offer again, or reconnect with the server button above.',
    },
    zh: {
      askBtn: '问 AI',
      askLabel: '问 AI',
      openAria: '问 AI：关于王元辰',
      panelAria: '与 AI 聊王元辰的作品集',
      header: '问 AI',
      chooseRole: '选择身份',
      roleChipTitle: '切换访客身份',
      closeAria: '关闭聊天',
      placeholder: '问问项目、技能…',
      send: '发送',
      summarizePage: '总结一下这个页面',
      summarizePageAria: '总结你正在阅读的页面',
      topProjects: '有哪些值得先看？',
      topProjectsAria: '推荐最符合我身份的项目',
      loadingGeneric: '加载中…',
      loadingModel: '正在加载本地检索模型（约 23 MB，首次访问后会缓存）…',
      loadingModelPct: function (pct) { return '正在加载本地检索模型… ' + pct + '%'; },
      assetsFail: function (msg) { return '无法加载聊天所需资源（' + msg + '）。'; },
      fileProtocol: '聊天无法在 file:// 页面运行（浏览器会阻止模型和索引加载）。请在本地起一个服务器：\n\npython -m http.server 8000\n\n然后打开 http://localhost:8000，或者直接访问线上站点。',
      greeting: '你好！我可以回答关于王元辰的问题，内容都来自本站页面。请问你是？',
      viewingAs: function (label) { return '当前身份：' + label + '。关于王元辰的问题都可以问我，回答下方会附上相关页面链接。'; },
      refused: '这看起来不像是关于王元辰的问题。我只能回答他的项目、技能、教育和论文，可以试试这些：',
      degradedCJK: 'AI 回答服务暂时无法连接，而离线检索目前只支持英文。你可以先浏览这些页面：',
      degradedLoading: function (pct) { return '后端暂时无法连接，正在加载离线检索（' + pct + '%）…'; },
      degradedSources: 'AI 回答服务暂时无法连接，不过这些页面看起来和你的问题最相关：',
      degradedNoSources: 'AI 回答服务暂时无法连接。离线检索确认这是我能回答的话题，但目前还说不准是哪个页面，你可以先看看这些：',
      backendDown: '聊天后端暂时无法连接，请过一会儿再试。',
      retrievalOnly: '演示目前处于「仅检索」模式（还没接入 LLM），不过语义索引为这个问题找到了这些内容：',
      somethingWrong: function (msg) { return '出错了（' + msg + '）。请再试一次。'; },
      offlineConsent: 'AI 回答服务暂时无法连接。我可以下载一个很小的本地检索模型（约 23 MB，之后会缓存）来帮你找相关页面，你也可以直接浏览站点。',
      offlineUse: '使用离线检索（约 23 MB）',
      offlineBrowse: '直接浏览站点',
      offlineDeclined: '没问题，这里有一些页面可以看看。你随时可以再问一次来启用离线检索。',
      clearLabel: '清空',
      clearTitle: '清空当前对话',
      interrupted: '上一个问题还没得到回答，要再问一次吗？',
      warming: '正在唤醒服务器，第一个问题可能要等一会儿',
      srvOn: '已就绪：服务器在线。点击断开，试试离线模式',
      srvOld: '版本不一致：服务器的内容和网页不是同一个版本，回答可能漏掉最近的更新。点击断开，试试离线模式',
      srvWait: '准备中：正在连接服务器…',
      srvDown: '离线：服务器没有回应。点击进入离线模式',
      srvOff: '离线：已主动断开。点击重新连接',
      srvOffWord: '离线',
      backWait: '正在重新连接服务器…',
      backOn: '已重新连接，之后由 AI 服务回答。',
      backOld: '已重新连接，但服务器的内容和网页不是同一个版本，回答可能漏掉最近的更新。',
      backDown: '服务器还没有回应。可以照常提问，到时会再试一次。',
      cutIntro: '已断开聊天服务器。从现在起，你的提问只留在浏览器里。',
      cutReady: '离线检索准备好了，完全断网也能用。它只找出最相关的页面，不会写回答，而且只支持英文提问。可以试试这些：',
      cutFail: '离线检索模型没有下载成功，请检查网络后再试。',
      degradedCJKCut: '离线检索只支持英文提问。可以换成英文再问，或者先看看这些页面：',
      degradedLoadingCut: function (pct) { return '正在加载离线检索（' + pct + '%）…'; },
      degradedSourcesCut: '离线检索找到了这些最相关的页面：',
      degradedNoSourcesCut: '离线检索判断本站有相关内容，但没有哪一页足够接近，可以先看看这些：',
      backendDownCut: '离线检索没能加载出来。请检查网络后再问一次，或者点上面的服务器按钮重新连接。',
      offlineConsentCut: '离线模式需要一个约 23 MB 的检索模型，这台设备上还没有。现在下载吗？下载后会留在浏览器缓存里。',
      offlineUseCut: '下载（约 23 MB）',
      offlineBrowseCut: '先不用',
      offlineDeclinedCut: '没问题。不下载的话，离线模式只能给出这些页面。下次提问时会再次询问是否下载，也可以点上面的服务器按钮重新连接。',
    },
  };
  function t(key) {
    var table = STR[lang()] || STR.en;
    var v = (state.offline && table[key + 'Cut']) || table[key];
    if (v === undefined) v = STR.en[key];
    if (typeof v === 'function') return v.apply(null, Array.prototype.slice.call(arguments, 1));
    return v;
  }
  // Localized role field: role[lang][field] (e.g. role.zh.label) when present,
  // else the top-level English value. English stays top-level for the function.
  function L(obj, field) {
    if (!obj) return undefined;
    var lz = lang();
    if (lz !== 'en' && obj[lz] && obj[lz][field] != null) return obj[lz][field];
    return obj[field];
  }

  // ── State ─────────────────────────────────────────────────────────────
  var state = {
    open: false,
    role: null,
    roles: null,
    meta: null, // chat/data/meta.json — gate_threshold/gate_stat/gate_remote/model/query_prefix/chunks_file
    chunks: null, // chat/data/{meta.chunks_file}'s chunk array — fetched only when localModelMatchesIndex()
    degradedGate: null, // chat/data/gate_en_minilm.json — fetched lazily, degraded mode only
    degradedChunks: null, // chat/data/chunks_en_minilm.json — fetched lazily, degraded mode only
    extractor: null,
    loading: null, // Promise while core assets load
    extractorLoading: null, // Promise while the local model loads
    remoteEmbedDownAt: null, // ms timestamp of the last /embed give-up, or null
    prewarmed: false, // prewarm() has fired this page load (at most once, or once per reconnect)
    connecting: false, // a prewarm request is out: the server button shows its pending ring
    serverVersion: null, // index_version from the backend's health check; '' if it sent none, null if not known
    offline: false, // the visitor cut the connection with the server button; kept for the tab
    backendWarm: false, // a /embed (or prewarm) has already succeeded this session -- gates the warming notice in send() (see WARMING_NOTICE_MS)
    busy: false,
    session: (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()),
    history: [], // [{role:'user'|'assistant', content}], alias of transcripts[role].history
    offlineConsent: null, // null = undecided; true/false = this session's choice (TODO#5)
    transcripts: {}, // TODO#3: {roleId: {history:[...], log:[...]}} persisted in sessionStorage
  };

  // ── Session memory (TODO#3): per-role transcripts persist across page
  // navigations WITHIN the tab (sessionStorage, deliberately NOT localStorage,
  // so nothing survives closing the tab). We persist the session id too, so the
  // server-side logs correlate the same visitor across pages by sid. `log` is a
  // replayable record of rendered turns; `history` is the {role,content} pairs
  // fed back to /chat (capped when sent). ──────────────────────────────────
  var STORE_KEY = 'yc-chat-session';
  var HISTORY_CAP = 40; // stored user+assistant entries kept per role (sent is capped separately)

  function saveSession() {
    try {
      sessionStorage.setItem(STORE_KEY, JSON.stringify({
        v: 1,
        session: state.session,
        role: state.role,
        offline: state.offline,
        transcripts: state.transcripts,
      }));
    } catch (e) { /* private mode / quota: memory just won't persist */ }
  }

  function loadSession() {
    try {
      var data = JSON.parse(sessionStorage.getItem(STORE_KEY) || 'null');
      if (!data || data.v !== 1) return;
      if (data.session) state.session = data.session;
      state.transcripts = data.transcripts || {};
      state.role = data.role || null;
      state.offline = !!data.offline;
      if (state.role && state.transcripts[state.role]) {
        state.history = state.transcripts[state.role].history || [];
      }
    } catch (e) { /* corrupt store: start fresh */ }
  }

  function transcript(id) {
    if (!state.transcripts[id]) state.transcripts[id] = { history: [], log: [] };
    return state.transcripts[id];
  }

  // Append a replayable entry to the active role's transcript and persist.
  function pushLog(entry) {
    if (!state.role) return;
    transcript(state.role).log.push(entry);
    saveSession();
  }

  // Minimal source data needed to re-render a sources block after navigation.
  function sourcesForLog(results) {
    return dedupeForDisplay(results).map(function (r) {
      return {
        chunk: {
          url: r.chunk.url, anchor: r.chunk.anchor,
          page_title: r.chunk.page_title, section_title: r.chunk.section_title,
          text: r.chunk.text, id: r.chunk.id,
        },
        score: r.score,
      };
    });
  }

  // A turn whose answer never arrived persists as a trailing `user` entry:
  // pushLog records the bot reply only once the turn completes, so navigating
  // away mid-flight (clicking a source card does exactly that) stores the
  // question and nothing else. Structural check on the transcript, not a guess
  // about the text.
  function lastTurnInterrupted(log) {
    var last = log[log.length - 1];
    return !!(last && last.type === 'user');
  }

  // Replay a role's stored transcript into the body (on open / role switch /
  // page load). Messages keep the language they were written in; interactive
  // starters re-render in the current language.
  function renderLog() {
    els.body.textContent = '';
    var tr = state.transcripts[state.role];
    if (!tr) return;
    tr.log.forEach(function (e) {
      if (e.type === 'user' || e.type === 'bot' || e.type === 'note') addMsg(e.type, e.text);
      else if (e.type === 'sources') addSources(e.results);
      else if (e.type === 'pagelinks') addPageLinks();
      // Offline, offlineIntro() ends with starters of its own.
      else if (e.type === 'starters' && !state.offline && state.roles && state.roles.roles[state.role]) addStarters(state.roles.roles[state.role]);
    });
    // Derived on replay, never pushed to the log: if the turn is later
    // completed in another tab or re-asked, the stored transcript stays clean.
    if (lastTurnInterrupted(tr.log)) addMsg('note', t('interrupted'));
    if (state.offline) offlineIntro();
    els.body.scrollTop = els.body.scrollHeight;
  }

  // Static page suggestions for the "just browse" path — no model, no embedding.
  var SUGGESTED_PAGES = [
    { url: 'pages/projects.html', en: 'Projects', zh: '项目' },
    { url: 'pages/skills.html', en: 'Skills', zh: '技能' },
    { url: 'pages/education.html', en: 'Education', zh: '教育' },
    { url: 'pages/publications.html', en: 'Publications', zh: '论文' },
    { url: 'pages/agents.html', en: 'Agents', zh: '智能体' },
  ];

  // ── Logging (everything in, everything out) ───────────────────────────
  function logTurn(record) {
    record.ts = new Date().toISOString();
    record.session = state.session;
    record.page = window.location.pathname;
    console.debug('[yc-chat]', record);
    if (typeof window.gtag === 'function') {
      window.gtag('event', 'chat_turn', {
        chat_role: record.role || '',
        // Disconnected on purpose: not an outage, and the visitor was told
        // the question stays in the browser.
        chat_mode: (state.offline ? 'manual-' : '') + (record.mode || ''),
        chat_question: state.offline ? '' : (record.question || '').slice(0, 100),
      });
    }
    // Server-side logging: /chat turns are logged by the worker itself; send
    // the rest (retrieval-only turns, errors) to /log when a worker exists.
    if (WORKER_URL && !state.offline && record.mode !== 'llm') {
      try {
        fetch(WORKER_URL + '/log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(record),
        }).catch(function () {});
      } catch (e) { /* logging must never break the chat */ }
    }
  }

  // ── Lazy asset loading ────────────────────────────────────────────────
  // Core (roles + meta) always loads on open — it's ~10KB, not the 1.4MB
  // chunk index (Task 29). The chunk index itself loads only when the
  // vendored in-browser model can actually use it (light mode / the local
  // half of degraded mode) — normal mode's retrieval happens server-side.
  // The 23MB local model loads separately, only when actually needed.
  function loadCore() {
    if (state.loading) return state.loading;
    state.loading = (async function () {
      // no-cache = revalidate with the server (cheap 304 when unchanged), so
      // visitors never see a stale index/roles after a rebuild is deployed.
      var rolesRes = fetch(PREFIX + 'chat/data/roles.json', { cache: 'no-cache' }).then(function (r) {
        if (!r.ok) throw new Error('roles.json ' + r.status);
        return r.json();
      });
      var metaRes = fetch(PREFIX + 'chat/data/meta.json', { cache: 'no-cache' }).then(function (r) {
        if (!r.ok) throw new Error('meta.json ' + r.status);
        return r.json();
      });
      state.roles = await rolesRes;
      state.meta = await metaRes;
      showServer(); // the backend may have answered first: its version can be judged only now
      if (localModelMatchesIndex()) {
        // chunks_file (Task 29 Part 2) names the retrieval corpus for
        // WHATEVER preset actually built this meta.json -- fetched by name,
        // never inferred from `model` here.
        var indexRes = fetch(PREFIX + 'chat/data/' + state.meta.chunks_file, { cache: 'no-cache' }).then(function (r) {
          if (!r.ok) throw new Error(state.meta.chunks_file + ' ' + r.status);
          return r.json();
        });
        state.chunks = (await indexRes).chunks || [];
      } else {
        state.chunks = [];
      }
    })();
    return state.loading;
  }

  // The vendored in-browser model only matches indexes built with MiniLM —
  // an e5-built index needs the backend's own retrieval (Task 29) and has no
  // local fallback.
  function localModelMatchesIndex() {
    return !state.meta || /all-MiniLM-L6-v2/.test(state.meta.model || '');
  }

  function ensureExtractor(onProgress) {
    if (state.extractor) return Promise.resolve();
    if (state.extractorLoading) return state.extractorLoading;
    state.extractorLoading = (async function () {
      var T = await import(new URL(PREFIX + 'scripts/vendor/transformers.min.js', window.location.href).href);
      T.env.allowRemoteModels = false;
      T.env.localModelPath = new URL(PREFIX + 'chat/models/', window.location.href).href;
      T.env.backends.onnx.wasm.wasmPaths = new URL(PREFIX + 'scripts/vendor/', window.location.href).href;
      T.env.backends.onnx.wasm.numThreads = 1;
      state.extractor = await T.pipeline('feature-extraction', MODEL_ID, {
        quantized: true,
        progress_callback: function (p) {
          if (onProgress && p.status === 'progress' && /model_quantized/.test(p.file || '') && p.total) {
            onProgress(Math.round((p.loaded / p.total) * 100));
          }
        },
      });
    })();
    // A failed download must not be remembered as the answer to every retry.
    state.extractorLoading.catch(function () { state.extractorLoading = null; });
    return state.extractorLoading;
  }

  // Whether the model is already on this device. transformers.js keeps what it
  // loads in the Cache API under the file's own URL.
  function modelDownloaded() {
    if (state.extractor) return Promise.resolve(true);
    if (!window.caches) return Promise.resolve(false);
    var url = new URL(PREFIX + 'chat/models/' + MODEL_ID + '/onnx/model_quantized.onnx', window.location.href).href;
    return window.caches.match(url).then(Boolean, function () { return false; });
  }

  // Embed `text` with the vendored in-browser model. Used only on the local
  // path: light mode (no backend, or the index matches the local model) and
  // the "classic local gate" branch in send(), which always needs a genuine
  // local vector regardless of whether the backend is otherwise reachable.
  async function localEmbed(text) {
    await ensureExtractor(null);
    var out = await state.extractor((state.meta.query_prefix || '') + text, { pooling: 'mean', normalize: true });
    return out.data; // Float32Array(384), unit norm
  }

  // Returns {vector, gate, rid}. Task 29: the backend is only ever asked for
  // a GATE decision now (gate_only: true) — normal-mode retrieval moved
  // server-side into /chat, so there is no more use for a remotely-computed
  // query vector. `vector` is therefore populated only via the local
  // in-browser model (light mode, or the local half of degraded mode); gate
  // is non-null only when the backend embeds AND has the gate model packaged
  // — it judges gateText (the name-stripped question) with MiniLM, since e5
  // can't separate on/off-topic.
  async function embedQuery(text, gateText) {
    // Preferred: the backend judges the gate (no client download). One retry
    // with a pause covers cold starts and transient hiccups before we give
    // up on the backend for this session.
    if (WORKER_URL && !remoteEmbedDown()) {
      for (var attempt = 0; attempt < 2; attempt++) {
        try {
          // Flat deadline for both attempts -- see EMBED_TIMEOUT_MS's comment above
          // for why the first attempt needs no larger budget.
          var r = await fetchWithTimeout(WORKER_URL + '/embed', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: text, gate_text: gateText || text, gate_only: true }),
          }, EMBED_TIMEOUT_MS);
          try {
            var res = r.res;
            if (res.ok) {
              state.backendWarm = true; // suppress the "waking the server up" notice once the backend has answered at least once this session
              var data = await res.json();
              return { vector: null, gate: data.gate || null, rid: data.rid || null };
            }
            if (res.status === 429) throw new Error('rate limited, please wait a minute and try again');
          } finally { r.done(); }
        } catch (e) {
          if (String(e && e.message).indexOf('rate limited') === 0) throw e;
        }
        if (attempt === 0) await new Promise(function (r) { setTimeout(r, 1500); });
      }
      state.remoteEmbedDownAt = Date.now();
      logTurn({ event: 'remote_embed_fallback' });
    }
    if (!localModelMatchesIndex()) {
      throw new Error('embedding service unavailable (the search index needs the server-side model)');
    }
    return { vector: await localEmbed(text), gate: null, rid: null };
  }

  // Dot-product retrieval + gate stats. vecAt(i) yields the i-th chunk vector,
  // chunkAt(i) the chunk it maps to — the only thing that differs between the
  // primary (state.chunks) and degraded (state.degradedChunks) paths. Both
  // paths index vecAt/chunkAt into the SAME array at the SAME position i, so
  // this is never a cross-array positional guess — see retrieveFallback below
  // for why that distinction matters.
  function scoreChunks(count, queryVec, vecAt, chunkAt) {
    var scored = [], sum = 0, sumSq = 0;
    for (var i = 0; i < count; i++) {
      var v = vecAt(i), s = 0;
      for (var j = 0; j < v.length; j++) s += v[j] * queryVec[j];
      scored.push({ chunk: chunkAt(i), score: s });
      sum += s;
      sumSq += s * s;
    }
    var n = scored.length || 1, mean = sum / n;
    scored.sort(function (a, b) { return b.score - a.score; });
    return {
      results: scored.slice(0, TOP_K).filter(function (r) { return r.score >= MIN_SCORE; }),
      stats: {
        top: scored.length ? scored[0].score : 0,
        mean: mean,
        std: Math.sqrt(Math.max(sumSq / n - mean * mean, 0)),
      },
    };
  }

  function retrieve(queryVec) {
    var chunks = state.chunks;
    return scoreChunks(chunks.length, queryVec,
      function (i) { return chunks[i].vector; }, function (i) { return chunks[i]; });
  }

  // Destinations that carry no information beyond "this site": index.html has
  // no section ids at all (its only <section> is the landing menu, so every
  // link lands on the sphere), and pages/projects.html is a listing. Several
  // curated knowledge/about_en.md chunks deliberately link: to both, and their
  // TEXT is good grounding -- so this is display-only. dedupeForDisplay,
  // sourcesForLog and record.retrieved all keep the full ranked list.
  var HUB_URLS = { 'index.html': 1, 'pages/projects.html': 1 };

  function displayableSources(results) {
    return results.filter(function (r) { return !HUB_URLS[r.chunk.url]; });
  }

  function dedupeForDisplay(results) {
    var seen = {}, out = [];
    results.forEach(function (r) {
      var key = r.chunk.url + '|' + r.chunk.section_title;
      if (!seen[key]) { seen[key] = true; out.push(r); }
    });
    return out;
  }

  // ── Degraded mode: backend down + e5 index (Task 29 Part 2) ───────────
  // Two SEPARATE single-purpose files now, never one file doing both jobs:
  //   chat/data/gate_en_minilm.json    — MiniLM vectors over knowledge/
  //                                      about_en.md's ~55 curated sections.
  //                                      GATE ONLY: no chunk records, so
  //                                      there is nothing here to resolve a
  //                                      source link from.
  //   chat/data/chunks_en_minilm.json  — the SAME 192 English chunks as the
  //                                      normal-mode retrieval corpus's
  //                                      lang=="en" entries (same ids, same
  //                                      order, same text), re-embedded with
  //                                      MiniLM. RETRIEVAL ONLY: real chunk
  //                                      records, each carrying its own real
  //                                      id/url/anchor/page_title/
  //                                      section_title/text.
  //
  // Task 24 broke degraded-mode source links by pointing the (then single,
  // dual-purpose) gate file at a curated corpus that no longer order-aligned
  // with the full chunk index, while retrieveFallback kept mapping
  // fb.vectors[i] -> state.index.chunks[i] positionally across those two
  // now-unrelated arrays. The fix here is not a rename: gate scoring and
  // retrieval now run against two INDEPENDENT arrays, and retrieveFallback
  // below resolves each result from chunks_en_minilm.json's OWN chunk
  // record at that SAME position — never a position borrowed from a
  // different array. That is exactly the "resolve by id, never by a
  // position borrowed from an unrelated array" property this split exists
  // to restore; addSources/dedupeForDisplay/sourcesForLog/record.retrieved
  // all read real chunk ids again, same as normal mode.
  function loadDegradedGate() {
    if (state.degradedGate) return Promise.resolve(state.degradedGate);
    return fetch(PREFIX + 'chat/data/gate_en_minilm.json', { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('offline gate unavailable');
      return r.json();
    }).then(function (g) { state.degradedGate = g; return g; });
  }

  function loadDegradedChunks() {
    if (state.degradedChunks) return Promise.resolve(state.degradedChunks);
    return fetch(PREFIX + 'chat/data/chunks_en_minilm.json', { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('offline search index unavailable');
      return r.json();
    }).then(function (c) { state.degradedChunks = c; return c; });
  }

  // Identical shape to retrieve() above, parameterized on WHICH chunk array
  // to score — chunks_en_minilm.json's real chunk records, not fb.vectors'
  // curated gate corpus. vecAt/chunkAt both index the SAME array at the
  // SAME position, so this is never a cross-array positional guess.
  function retrieveFallback(chunks, queryVec) {
    return scoreChunks(chunks.length, queryVec,
      function (i) { return chunks[i].vector; }, function (i) { return chunks[i]; });
  }

  async function degradedTurn(question, stripped, thinking, record) {
    record.mode = 'degraded-local';
    if (CJK_RE.test(question)) {
      // The local fallback model is English-only — be honest for CJK, never
      // download it for a question it can't serve, but still offer static page
      // links (localized) so a Chinese visitor isn't left at a dead end.
      thinking.classList.remove('ycchat-dots');
      thinking.textContent = t('degradedCJK');
      addPageLinks();
      pushLog({ type: 'bot', text: thinking.textContent });
      pushLog({ type: 'pagelinks' });
      record.mode = 'degraded-cjk';
      record.answer = thinking.textContent;
      logTurn(record);
      return;
    }
    // TODO#5: never auto-download the ~23MB in-browser model. Ask once per
    // session; remember the choice; declining shows static page links only.
    if (state.offlineConsent === false) return offlineDeclined(thinking, record);
    if (state.offlineConsent === true) return runOfflineSearch(question, stripped, thinking, record);

    offerDownload(thinking, function () {
      runOfflineSearch(question, stripped, thinking, record);
    }, function () { offlineDeclined(thinking, record); });
  }

  // Ask before downloading the offline model, in the bubble `el`.
  function offerDownload(el, accepted, declined) {
    el.classList.remove('ycchat-dots');
    el.textContent = t('offlineConsent');
    var choices = h('div', 'ycchat-starters');
    var yes = h('button', 'ycchat-starter', t('offlineUse'));
    var no = h('button', 'ycchat-starter', t('offlineBrowse'));
    yes.type = 'button';
    no.type = 'button';
    yes.addEventListener('click', function () {
      state.offlineConsent = true;
      choices.remove();
      logTurn({ event: 'offline_consent', consent: true });
      accepted();
    });
    no.addEventListener('click', function () {
      // Someone who disconnected on purpose is asked again at the next
      // question; in an outage the answer holds for the session.
      state.offlineConsent = state.offline ? null : false;
      choices.remove();
      logTurn({ event: 'offline_consent', consent: false });
      declined();
    });
    choices.appendChild(yes);
    choices.appendChild(no);
    els.body.appendChild(choices);
    els.body.scrollTop = els.body.scrollHeight;
  }

  // Declined offline search: static page links, no model, no embedding.
  function offlineDeclined(thinking, record) {
    thinking.classList.remove('ycchat-dots');
    thinking.textContent = t('offlineDeclined');
    addPageLinks();
    pushLog({ type: 'bot', text: thinking.textContent });
    pushLog({ type: 'pagelinks' });
    record.mode = 'degraded-declined';
    record.answer = thinking.textContent;
    logTurn(record);
  }

  // Consent granted: pull the MiniLM model and do local fallback retrieval.
  async function runOfflineSearch(question, stripped, thinking, record) {
    try {
      var gate = await loadDegradedGate();
      var chunks = await loadDegradedChunks();
      thinking.classList.add('ycchat-dots');
      await ensureExtractor(function (pct) {
        thinking.textContent = t('degradedLoading', pct);
        thinking.classList.remove('ycchat-dots');
      });
      var embedLocal = async function (q, prefix) {
        var out = await state.extractor((prefix || '') + q, { pooling: 'mean', normalize: true });
        return out.data;
      };
      var retrieved = retrieveFallback(chunks.chunks, await embedLocal(question, chunks.query_prefix));
      // The degradedSources branch below must test what will actually be ON
      // SCREEN, not the raw retrieved count: addSources drops hub-only cards
      // (Task 6), so an all-hub result set has retrieved.results.length > 0
      // but renders zero cards -- the "these pages look most relevant"
      // sentence with nothing under it. shownDegraded is display-only; the
      // FULL retrieved.results still goes to addSources/sourcesForLog below.
      var shownDegraded = displayableSources(retrieved.results);
      // Gate on gateForm()'s output, not on `stripped ? stripped : question`.
      // Those differ when the name was KEPT (a bio question): gateForm then
      // normalizes the name to the gate corpus's own language, which the raw
      // question does not. runtime.py and functions/tencent/index.py both gate
      // on gateForm's output, so the shortcut was a silent third divergence —
      // the same class as BIO_STUB_RE's, which has already drifted twice.
      var degradedGateText = gateForm(question, stripped);
      var gateVec = await embedLocal(degradedGateText, gate.query_prefix);
      var gateStats = scoreChunks(
        gate.vectors.length, gateVec,
        function (i) { return gate.vectors[i]; }, function () { return null; }
      ).stats;
      var gateScore = statValue(gateStats, gate.gate_stat || 'top');
      thinking.classList.remove('ycchat-dots');
      // No declared-intent bypass here, unlike send()'s gate, and that is not
      // an oversight: the bypass exists because the backend HONORS the intent
      // (answering from page chunks or the catalogue instead of retrieving),
      // and there is no backend here. Letting a chip label through would rank
      // "What should I look at?" against the local corpus and show four
      // unrelated cards. Refusing is the worse message but the better answer,
      // and it still offers starters as a way forward.
      if (gateScore < (gate.gate_threshold || OFFTOPIC_GATE)) {
        thinking.textContent = t('refused');
        addStarters(state.roles.roles[state.role]);
        pushLog({ type: 'bot', text: thinking.textContent });
        pushLog({ type: 'starters' });
      } else if (shownDegraded.length) {
        // Task 29 Part 2: retrieved.results now names REAL chunks from
        // chunks_en_minilm.json (see retrieveFallback above), so degraded
        // mode can show real source links again, same as normal mode.
        thinking.textContent = t('degradedSources');
        addSources(retrieved.results);
        pushLog({ type: 'bot', text: thinking.textContent });
        pushLog({ type: 'sources', results: sourcesForLog(retrieved.results) });
      } else {
        // Gate passed (on-topic) but nothing cleared MIN_SCORE -- genuinely
        // no reliable source to point to, so fall back to the static,
        // curated page-link list degradedCJK/offlineDeclined already use.
        thinking.textContent = t('degradedNoSources');
        addPageLinks();
        pushLog({ type: 'bot', text: thinking.textContent });
        pushLog({ type: 'pagelinks' });
      }
      // record.retrieved carries real chunk ids again (Task 29 Part 2) --
      // contrast the old fallback-corpus-position ids this used to log.
      record.retrieved = retrieved.results.map(function (r) { return { id: r.chunk.id, score: +r.score.toFixed(3) }; });
      record.answer = thinking.textContent;
      logTurn(record);
    } catch (err2) {
      thinking.classList.remove('ycchat-dots');
      thinking.textContent = t('backendDown');
      pushLog({ type: 'bot', text: thinking.textContent });
      logTurn({ event: 'error', role: state.role, question: question, error: String(err2) });
    }
  }

  // ── The server button ─────────────────────────────────────────────────
  // In the header, beside the title: whether the backend is there, and a way
  // to cut the connection and see that the chat still works without it.
  //   on    it has answered, and not failed since
  //   old   the same, but its index was built from other content than this
  //         site's: a site update went out and the function package did not
  //   wait  a prewarm is out (a cold start takes seconds)
  //   down  it did not answer
  //   off   the visitor disconnected: no request goes to the backend at all
  function serverStatus() {
    if (state.offline) return 'off';
    if (state.connecting) return 'wait';
    if (!state.backendWarm || remoteEmbedDown()) return 'down';
    var site = state.meta && state.meta.index_version;
    return site && state.serverVersion != null && state.serverVersion !== site ? 'old' : 'on';
  }

  function showServer() {
    if (!els.server) return;
    var s = serverStatus();
    var tip = t({ on: 'srvOn', old: 'srvOld', wait: 'srvWait', down: 'srvDown', off: 'srvOff' }[s]);
    els.server.setAttribute('data-state', s);
    els.server.setAttribute('data-tip', tip);
    els.server.setAttribute('aria-label', tip);
    els.server.disabled = state.busy; // not in the middle of an answer
    els.serverWord.textContent = t('srvOffWord');
    // The page chip is answered by the backend; offline there is nothing behind it.
    els.pageActionBtn.style.display = s === 'off' ? 'none' : '';
    if (els.backNote) els.backNote.textContent = t({ on: 'backOn', old: 'backOld', wait: 'backWait', down: 'backDown' }[s]);
  }

  function setOffline(off) {
    state.offline = off;
    state.offlineConsent = null;
    state.remoteEmbedDownAt = null;
    state.backendWarm = false;
    state.serverVersion = null;
    state.prewarmed = false;
    els.backNote = null;
    saveSession();
    if (state.roles) { if (state.role) renderLog(); else showRolePicker(); }
    if (!off) {
      els.backNote = addMsg('note', t('backWait'));
      prewarm();
    }
    showServer();
    logTurn({ event: off ? 'server_cut' : 'server_reconnect' });
  }

  // What the visitor sees on disconnecting, and again whenever the body is
  // redrawn offline: where things stand, then the model - loaded if this
  // device has it, offered as a download if not.
  function offlineIntro() {
    var el = els.offlineNote = addMsg('note', t('cutIntro'));
    function current() { return state.offline && els.offlineNote === el; }
    modelDownloaded().then(function (have) {
      if (!current()) return;
      var msg = addMsg('bot', '');
      if (have || state.extractorLoading) return load(msg);
      offerDownload(msg, function () { load(msg); }, function () {
        msg.textContent = t('offlineDeclined');
        addPageLinks();
      });
    });

    function load(msg) {
      msg.textContent = t('degradedLoading', 0);
      Promise.all([loadDegradedGate(), loadDegradedChunks(), ensureExtractor(function (pct) {
        if (current()) msg.textContent = t('degradedLoading', pct);
      })]).then(function () {
        if (!current()) return;
        state.offlineConsent = true;
        msg.textContent = t('cutReady');
        if (state.role) addStarters(state.roles.roles[state.role]);
      }, function () {
        if (!current()) return;
        state.offlineConsent = null;
        offerDownload(msg, function () { load(msg); }, function () { addPageLinks(); });
        msg.textContent = t('cutFail');
      });
    }
  }

  // ── LLM call via worker ───────────────────────────────────────────────
  // Task 29: the client no longer sends contexts — the function retrieves
  // from its own bundled index and returns the chunks it used as `sources`.
  // The page the visitor is reading, in the same site-relative form the index
  // uses for chunk urls ('index.html', 'pages/skills.html'). The server
  // matches this against its own chunk records verbatim, so the shape matters:
  // a leading slash or a bare directory would simply select nothing.
  // Takes only the last path segment and re-roots it, rather than stripping a
  // leading slash off the whole pathname: the index's urls are site-relative
  // ("index.html", "pages/skills.html"), so any base path in front of them has
  // to come off. A directory url (no dot in the last segment, or none at all)
  // means index.html. PREFIX above is derived from this, so the two cannot
  // drift apart again.
  function currentPageUrl() {
    var segs = window.location.pathname.split('/').filter(Boolean);
    var file = segs.length ? segs[segs.length - 1] : '';
    if (!file || file.indexOf('.') === -1) file = 'index.html';
    return /\/pages\//.test(window.location.pathname) ? 'pages/' + file : file;
  }

  // Extracted as a named function so chat/tests/test_chat_contract_sync.py can
  // execute the REAL request builder. It used to brace-match the object
  // literal out of askWorker's body, which stops working the moment the
  // literal calls anything from the surrounding scope -- as it now does.
  //
  // `page` carries a url and nothing else, deliberately: the page title the
  // system prompt mentions is read off the server's own chunk records, so no
  // client-supplied string reaches the prompt through page-awareness.
  function chatRequestBody(question, embedRid, intent, gateFailed) {
    return {
      session: state.session,
      role: state.role,
      lang: lang(),
      question: question,
      page: { url: currentPageUrl() },
      embed_rid: embedRid || undefined,
      // A fixed enum, never free text -- the server validates it against its
      // own list and ignores anything else, so this adds no surface a typed
      // question does not already have. Absent for an ordinary question.
      intent: intent || undefined,
      // Set only when the local gate refused a question that has a
      // conversation behind it. The server re-gates the rewrite it derives, so
      // this can only ever ADD a check -- a client that lies gains nothing and
      // pays for a rewrite call. Absent otherwise, so the server's own
      // `body.get("gate_failed")` test means what it says.
      gate_failed: gateFailed || undefined,
      history: state.history.slice(-6),
    };
  }

  async function askWorker(question, embedRid, intent, gateFailed) {
    var r = await fetchWithTimeout(WORKER_URL + '/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chatRequestBody(question, embedRid, intent, gateFailed)),
    }, CHAT_TIMEOUT_MS);
    try {
      var res = r.res;
      // A rate limit and an LLM that answered with empty content are both
      // cases where the backend IS reachable and responding -- neither means
      // "the backend is down," so both must reach send()'s outer catch
      // (t('somethingWrong')) instead of prompting degraded mode's 23MB
      // offline-model download. Marking the thrown error `passThrough` (read
      // by send()'s chatErr handler below) is one rule for that, instead of a
      // growing set of message-string prefix checks -- see chatErr below.
      // Same rate-limit message /embed's remote branch throws (see embedQuery)
      // -- that path answers to a different handler (embErr) and is untouched.
      if (res.status === 429) {
        var rateLimited = new Error('rate limited, please wait a minute and try again');
        rateLimited.passThrough = true;
        throw rateLimited;
      }
      if (res.status === 502) {
        // index.py returns 502 for two different reasons: a genuine LLM call
        // failure (degraded mode is the honest answer for that) and an LLM
        // that answered but with EMPTY content (index.py's usable_answer()
        // guard) -- the second is not a backend outage. The body may not even
        // be JSON (a raw gateway 502 has no body of index.py's making at all),
        // so parsing it must not itself throw -- a gateway 502 keeps falling
        // through to the generic `worker 502` below, exactly as before.
        var body = null;
        try { body = await res.json(); } catch (parseErr) { body = null; }
        if (body && body.error === 'llm returned an empty answer') {
          // Identical message to send()'s own client-side empty-answer guard
          // (the `if (!answer) throw ...` below the normalizeAnswer call), so
          // both halves of Task 3 -- server-detected and client-detected --
          // produce the exact same visitor-facing text.
          var emptyAnswer = new Error('the model returned an empty answer');
          emptyAnswer.passThrough = true;
          throw emptyAnswer;
        }
      }
      if (!res.ok) throw new Error('worker ' + res.status);
      return await res.json(); // {answer, model, rid, sources[], refused?}
    } finally { r.done(); }
  }

  // Rebuilds the widget's internal {chunk, score} shape (what addSources,
  // dedupeForDisplay, sourcesForLog and record.retrieved all expect) from
  // /chat's `sources` array — the read-side equivalent of what retrieve()
  // used to return, now that retrieval happens server-side (Task 29).
  function resultsFromSources(sources) {
    return (sources || []).map(function (s) {
      // Guard at the boundary where server-supplied data becomes the widget's
      // internal {chunk, score} shape. Three states, not two, since /chat
      // gained a path that ranks nothing:
      //   a real number  -> a measured similarity, rendered
      //   absent         -> nothing was ranked (the top_projects
      //                     recommendation cards), so there is NO score to
      //                     report and undefined is carried through rather
      //                     than a fabricated 0.00
      //   present but malformed -> 0, the original defensive case: a backend
      //                     sending garbage must not throw inside rendering
      // Readers of a server-supplied score must therefore test typeof before
      // calling toFixed. There are exactly two (addSources, and send()'s
      // record.retrieved) and both do; the client-side retrieval paths get
      // their scores from scoreChunks' numeric loop and are unaffected.
      var score = s.score === undefined || s.score === null
        ? undefined
        : (typeof s.score === 'number' && isFinite(s.score) ? s.score : 0);
      return {
        chunk: {
          id: s.id, url: s.url, anchor: s.anchor,
          page_title: s.page_title, section_title: s.section_title, text: s.text,
        },
        score: score,
      };
    });
  }

  // The UI renders plain text, so strip stray markdown emphasis the LLM may
  // emit despite the prompt (e.g. **Prime Engine**). Returns '' when there is
  // nothing to render: `resp.answer` can legitimately be empty (a reasoner
  // model puts its text in reasoning_content, a content-filter stop returns
  // "") or missing, and both used to land in the bubble as-is -- an empty bot
  // bubble with the dots gone and no error anywhere.
  function normalizeAnswer(raw) {
    return String(raw == null ? '' : raw)
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/^#+\s+/gm, '')
      .trim();
  }

  // ── UI ────────────────────────────────────────────────────────────────
  var els = {};

  function h(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function injectStyles() {
    // Presentation follows the site's tokens (styles.css); the
    // fallbacks keep it legible on a page that does not load styles.css.
    var INK = 'var(--ink,#111)', PAPER = 'var(--paper,#F2F0E9)', INK2 = 'var(--ink-2,#5C5A55)';
    var RULE = 'var(--rule-soft,rgba(17,17,17,.16))', FIRM = 'var(--rule-firm,rgba(17,17,17,.45))', ACCENT = 'var(--accent-ui,#A51C30)';
    var FONT = 'var(--font,"Inter","Helvetica Neue",Helvetica,Arial,"Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif)';
    var LABEL = 'font-weight:600;font-size:13px;line-height:1.2;';
    var CHIP = 'font:inherit;font-size:.8125rem;color:' + INK + ';border:1px solid ' + RULE + ';border-radius:0;' +
      'padding:.2rem .55rem;cursor:pointer;background:transparent;';
    var css = [
      '.ycchat-btn{position:fixed;left:1.1rem;bottom:1.1rem;z-index:1200;border:1px solid ' + INK + ';',
      ' background:' + INK + ';color:' + PAPER + ';border-radius:0;padding:.75rem 1rem;cursor:pointer;',
      ' font-family:' + FONT + ';' + LABEL + 'box-shadow:none;}',
      '.ycchat-btn:hover{background:' + ACCENT + ';border-color:' + ACCENT + ';color:' + PAPER + ';}',
      '.ycchat-btn:focus-visible,.ycchat-panel :focus-visible{outline:2px solid ' + ACCENT + ';outline-offset:2px;}',
      // The stone launcher (YCStone.ambient, stone-renderer.js). Until the
      // stone has drawn - or if it never can - the button above is what
      // shows. Only the stone itself and the label take clicks: the empty
      // corners of the canvas stay with the page underneath.
      '.ycchat-btn canvas{display:none;}',
      '.ycchat-btn.is-stone{left:calc(.5rem + env(safe-area-inset-left,0px));bottom:calc(.25rem + env(safe-area-inset-bottom,0px));',
      ' display:flex;flex-direction:column;align-items:center;padding:0;border:0;background:transparent;color:' + INK + ';pointer-events:none;}',
      '.ycchat-btn.is-stone:hover{background:transparent;color:' + INK + ';}',
      // Label stacked above the stone; the canvas tucks up only into its own
      // empty, unclickable top band, so the two never overlap visibly.
      '.ycchat-btn.is-stone canvas{display:block;width:84px;height:84px;margin-top:-11px;clip-path:inset(17% 0);pointer-events:auto;cursor:pointer;}',
      '.ycchat-btn.is-stone .ycchat-btn-label{position:relative;z-index:1;pointer-events:auto;cursor:pointer;padding:.2rem .4rem;background:' + PAPER + ';}',
      '.ycchat-btn.is-stone:hover .ycchat-btn-label{text-decoration:underline;text-decoration-color:' + ACCENT + ';text-underline-offset:.35em;}',
      '.ycchat-btn.is-stone:focus-visible{outline:none;}',
      '.ycchat-btn.is-stone:focus-visible .ycchat-btn-label{outline:2px solid ' + ACCENT + ';outline-offset:2px;}',
      // Chat open: the words are the panel's title now (labelToTitle).
      '.ycchat-btn.is-stone[aria-expanded="true"] .ycchat-btn-label{visibility:hidden;}',
      '.ycchat-btn.is-stone[aria-expanded="true"]:focus-visible{outline:2px solid ' + ACCENT + ';outline-offset:2px;}',
      '.ycchat-fly{position:fixed;z-index:1201;margin:0;white-space:nowrap;pointer-events:none;color:' + INK + ';font-family:' + FONT + ';' + LABEL + '}',
      // Narrow or portrait screens have no margin to hold the stone: it sits on
      // a paper disc in the lower right (the label stays as the button's
      // aria-label) and steps aside while the page is read downwards (.is-away).
      '@media (max-width:1023px),(orientation:portrait){',
      '.ycchat-btn.is-stone{left:auto;right:calc(1rem + env(safe-area-inset-right,0px));bottom:calc(1rem + env(safe-area-inset-bottom,0px));',
      ' width:60px;height:60px;justify-content:center;border:1px solid ' + RULE + ';border-radius:50%;background:' + PAPER + ';pointer-events:auto;',
      ' transition:transform .2s cubic-bezier(.22,1,.36,1),opacity .2s;}',
      '.ycchat-btn.is-stone:hover{background:' + PAPER + ';}',
      '.ycchat-btn.is-stone canvas{width:56px;height:56px;margin:0;clip-path:none;}',
      '.ycchat-btn.is-stone .ycchat-btn-label{display:none;}',
      '.ycchat-btn.is-stone:focus-visible{outline:2px solid ' + ACCENT + ';outline-offset:2px;}',
      '.ycchat-btn.is-stone.is-away:not(:focus-visible){transform:translateY(5rem);opacity:0;pointer-events:none;}}',
      '.ycchat-panel{position:fixed;left:1.1rem;bottom:4.4rem;z-index:1200;width:min(400px,calc(100vw - 2rem));',
      ' height:min(560px,calc(100vh - 7rem));display:flex;flex-direction:column;background:' + PAPER + ';',
      ' color:' + INK + ';border:1px solid ' + FIRM + ';border-radius:0;',
      ' box-shadow:none;overflow:hidden;font:14px/1.5 ' + FONT + ';}',
      '.ycchat-head{display:flex;align-items:center;gap:.5rem;padding:.7rem .9rem;border-bottom:1px solid ' + RULE + ';}',
      '.ycchat-head b{flex:none;' + LABEL + '}',
      // The server button. Its mark is green when ready, a ring while waking,
      // a yellow "!" when outdated and red when there is no answer; the whole
      // button turns red, with the word, while the visitor has it disconnected.
      '.ycchat-server{' + CHIP + 'position:relative;flex:none;display:flex;align-items:center;gap:.4rem;height:26px;padding:0 .4rem;}',
      '.ycchat-server:hover{border-color:' + INK + ';}',
      '.ycchat-server:disabled{cursor:default;border-color:' + RULE + ';}',
      '.ycchat-server svg{display:block;}',
      '.ycchat-server i{box-sizing:border-box;width:9px;height:9px;border-radius:50%;}',
      '.ycchat-server[data-state="on"] i{background:#2F7D4A;background:light-dark(#2F7D4A,#6FC08A);}',
      '.ycchat-server[data-state="down"] i{background:' + ACCENT + ';}',
      '.ycchat-server[data-state="old"] i{display:grid;place-items:center;width:15px;height:15px;margin:0 -2px;background:#F2BE22;color:#111;font:700 11px/1 ' + FONT + ';}',
      '.ycchat-server[data-state="old"] i::before{content:"!";}',
      '.ycchat-server[data-state="wait"] i{width:13px;height:13px;margin:0 -2px;border:2px solid ' + RULE + ';border-top-color:' + INK + ';animation:ycchat-spin .8s linear infinite;}',
      '.ycchat-server span{display:none;}',
      '.ycchat-server[data-state="off"]{background:' + ACCENT + ';border-color:' + ACCENT + ';color:' + PAPER + ';}',
      '.ycchat-server[data-state="off"] i{display:none;}',
      '.ycchat-server[data-state="off"] span{display:inline;font-weight:600;}',
      '@keyframes ycchat-spin{to{transform:rotate(1turn)}}',
      '@media (prefers-reduced-motion:reduce){.ycchat-server[data-state="wait"] i{animation-duration:2.4s;}}',
      '.ycchat-server::after{content:attr(data-tip);position:absolute;left:-1px;top:calc(100% + 6px);z-index:2;width:max-content;max-width:15rem;',
      ' padding:.35rem .55rem;background:' + INK + ';color:' + PAPER + ';font-size:.75rem;font-weight:400;line-height:1.4;text-align:left;',
      ' visibility:hidden;opacity:0;transition:opacity .12s;pointer-events:none;}',
      '.ycchat-server:focus-visible::after{visibility:visible;opacity:1;}',
      '@media (hover:hover){.ycchat-server:hover::after{visibility:visible;opacity:1;}}',
      '.ycchat-rolechip{margin-left:auto;' + CHIP + 'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.ycchat-rolechip:hover{border-color:' + INK + ';}',
      '.ycchat-actions{display:flex;align-items:center;gap:.5rem;padding:.45rem .9rem;',
      ' border-bottom:1px solid ' + RULE + ';}',
      '.ycchat-actionchip{' + CHIP + '}',
      '.ycchat-actionchip:hover{border-color:' + INK + ';}',
      '.ycchat-clearchip{margin-left:auto;' + CHIP + 'color:' + INK2 + ';}',
      '.ycchat-clearchip:hover{border-color:' + INK + ';color:' + INK + ';}',
      '.ycchat-x{border:0;background:none;color:' + INK + ';font-size:1rem;cursor:pointer;padding:.2rem .4rem;}',
      '.ycchat-x:hover{color:' + ACCENT + ';}',
      '.ycchat-body{flex:1;overflow-y:auto;padding:.9rem;display:flex;flex-direction:column;gap:.75rem;}',
      '.ycchat-msg{max-width:88%;padding:.55rem .75rem;border-radius:0;white-space:pre-wrap;word-wrap:break-word;}',
      '.ycchat-msg.user{align-self:flex-end;background:' + INK + ';color:' + PAPER + ';}',
      '.ycchat-msg.bot{align-self:flex-start;background:transparent;border-left:1px solid ' + FIRM + ';padding-left:.75rem;}',
      '.ycchat-msg.note{align-self:stretch;background:none;color:' + INK2 + ';font-size:.78rem;padding:0;}',
      '.ycchat-srcs{align-self:flex-start;display:flex;flex-direction:column;max-width:88%;border-top:1px solid ' + RULE + ';}',
      '.ycchat-src{display:block;text-decoration:none;border:0;border-bottom:1px solid ' + RULE + ';border-radius:0;padding:.45rem 0;',
      ' background:transparent;color:' + INK + ';font-size:.8rem;}',
      '.ycchat-src:hover b{color:' + ACCENT + ';text-decoration:underline;}',
      '.ycchat-src b{color:' + INK + ';display:block;font-size:.8rem;}',
      '.ycchat-src span{color:' + INK2 + ';display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.ycchat-roles{display:flex;flex-direction:column;padding:.4rem 0;}',
      '.ycchat-role{border:0;border-top:1px solid ' + RULE + ';border-radius:0;background:transparent;color:' + INK + ';',
      ' padding:.6rem 0;cursor:pointer;text-align:left;font:inherit;}',
      '.ycchat-role:last-child{border-bottom:1px solid ' + RULE + ';}',
      '.ycchat-role:hover b{color:' + ACCENT + ';}',
      '.ycchat-role b{display:block;} .ycchat-role span{color:' + INK2 + ';font-size:.78rem;}',
      '.ycchat-starters{display:flex;flex-wrap:wrap;gap:.35rem;}',
      '.ycchat-starter{' + CHIP + 'font-size:.75rem;padding:.3rem .6rem;text-align:left;}',
      '.ycchat-starter:hover{border-color:' + INK + ';}',
      '.ycchat-foot{display:flex;padding:.7rem;border-top:1px solid ' + RULE + ';}',
      '.ycchat-in{flex:1;min-width:0;border:1px solid ' + FIRM + ';border-right:0;border-radius:0;padding:.5rem .7rem;font:inherit;',
      ' background:transparent;color:' + INK + ';}',
      '.ycchat-in:focus-visible{outline:2px solid ' + ACCENT + ';outline-offset:-2px;}',
      '.ycchat-send{border:1px solid ' + INK + ';background:' + INK + ';color:' + PAPER + ';border-radius:0;',
      ' padding:.5rem .9rem;cursor:pointer;font-family:' + FONT + ';' + LABEL + '}',
      '.ycchat-send:hover:not(:disabled){background:' + ACCENT + ';border-color:' + ACCENT + ';color:' + PAPER + ';}',
      '.ycchat-send:disabled{opacity:.4;cursor:default;}',
      '.ycchat-dots::after{content:"…";animation:ycchat-b 1.2s infinite;}',
      '@keyframes ycchat-b{0%{opacity:.2}50%{opacity:1}100%{opacity:.2}}',
    ].join('');
    var style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
  }

  function addMsg(kind, text) {
    var el = h('div', 'ycchat-msg ' + kind, text);
    els.body.appendChild(el);
    els.body.scrollTop = els.body.scrollHeight;
    return el;
  }

  function addSources(results) {
    var shown = dedupeForDisplay(displayableSources(results));
    if (!shown.length) return; // after filtering, so an all-hub set adds no empty wrapper
    var wrap = h('div', 'ycchat-srcs');
    shown.forEach(function (r) {
      var href = PREFIX + r.chunk.url + (r.chunk.anchor ? '#' + r.chunk.anchor : '');
      var a = h('a', 'ycchat-src');
      a.href = href;
      var sec = r.chunk.section_title || '';
      var titleText = (!sec || sec === r.chunk.page_title || sec.indexOf(r.chunk.page_title) === 0)
        ? (sec || r.chunk.page_title)
        : r.chunk.page_title + ' — ' + sec;
      var title = h('b', null, titleText);
      // score is absent on a recommendation card: nothing was ranked, so
      // there is no similarity to report and a fabricated 1.00 would make the
      // number meaningless on the retrieval cards too.
      var tail = typeof r.score === 'number' ? '…  (' + r.score.toFixed(2) + ')' : '…';
      var snippet = h('span', null, r.chunk.text.slice(0, 110) + tail);
      a.appendChild(title);
      a.appendChild(snippet);
      wrap.appendChild(a);
    });
    els.body.appendChild(wrap);
    els.body.scrollTop = els.body.scrollHeight;
  }

  function addPageLinks() {
    var wrap = h('div', 'ycchat-srcs');
    SUGGESTED_PAGES.forEach(function (p) {
      var a = h('a', 'ycchat-src');
      a.href = PREFIX + p.url;
      a.appendChild(h('b', null, lang() === 'zh' ? p.zh : p.en));
      wrap.appendChild(a);
    });
    els.body.appendChild(wrap);
    els.body.scrollTop = els.body.scrollHeight;
  }

  function showRolePicker() {
    els.body.textContent = '';
    addMsg('note', t('greeting'));
    var wrap = h('div', 'ycchat-roles');
    Object.keys(state.roles.roles).forEach(function (id) {
      var role = state.roles.roles[id];
      var btn = h('button', 'ycchat-role');
      btn.type = 'button';
      btn.appendChild(h('b', null, L(role, 'label')));
      btn.appendChild(h('span', null, L(role, 'tagline')));
      btn.addEventListener('click', function () { pickRole(id); });
      wrap.appendChild(btn);
    });
    els.body.appendChild(wrap);
    if (state.offline) offlineIntro();
    updateClearVisibility();
  }

  // TODO#3: on open / page load, restore the remembered role and its transcript
  // instead of forcing the role picker. Falls back to the picker when no role
  // was chosen yet (or the stored role no longer exists after a rebuild).
  function restoreView() {
    if (state.role && state.roles && state.roles.roles[state.role]) {
      var role = state.roles.roles[state.role];
      els.roleChip.textContent = L(role, 'label');
      var tr = transcript(state.role);
      if (!tr.log.length) {
        pushLog({ type: 'note', text: t('viewingAs', L(role, 'label')) });
        pushLog({ type: 'starters' });
      }
      state.history = tr.history;
      renderLog();
      updateClearVisibility();
    } else {
      showRolePicker();
    }
  }

  // TODO#3: picking a role restores that role's stored transcript instead of
  // wiping history. Switching between two roles hops between two conversations;
  // switching to a fresh role starts one. The active role is remembered too.
  function pickRole(id) {
    state.role = id;
    var tr = transcript(id);
    state.history = tr.history;
    var role = state.roles.roles[id];
    els.roleChip.textContent = L(role, 'label');
    logTurn({ event: 'role_selected', role: id });
    if (!tr.log.length) {
      pushLog({ type: 'note', text: t('viewingAs', L(role, 'label')) });
      pushLog({ type: 'starters' });
    }
    renderLog();
    updateClearVisibility();
    saveSession();
    // Pages that adapt to the role (project-order.js) listen for this.
    window.dispatchEvent(new CustomEvent('ycchat-role', { detail: { role: id } }));
    els.input.focus();
  }

  // Wipe the active role's conversation and start it over (the "clear chat"
  // affordance). Only the current role is cleared; other roles keep theirs.
  function clearChat() {
    if (!state.role) return;
    var tr = transcript(state.role);
    tr.log = [];
    tr.history.length = 0;
    logTurn({ event: 'chat_cleared', role: state.role });
    var role = state.roles.roles[state.role];
    pushLog({ type: 'note', text: t('viewingAs', L(role, 'label')) });
    pushLog({ type: 'starters' });
    renderLog();
    els.input.focus();
  }

  // What the action chip does depends on where the visitor is standing, and
  // three callers need to agree on it: the row that builds the chip, applyLang
  // which relabels it on the 中/EN toggle, and its click handler. On a hub page
  // "summarize this page" would disappoint -- index.html carries two chunks and
  // projects.html three, so the summary is barely shorter than the page. There
  // the useful question is which of the seventeen pages fits the role the
  // visitor picked. HUB_URLS already marks exactly those two: it suppresses
  // them as source cards for the same reason, that landing on them tells a
  // visitor nothing.
  //
  // Both intent strings are literals here rather than built from a variable --
  // the two sides hold this closed set with no build step between them, and
  // test_the_widget_only_ever_declares_intents_the_backend_accepts reads them
  // straight out of this function's source to check index.py would accept them.
  function pageAction() {
    return HUB_URLS[currentPageUrl()]
      ? { key: 'topProjects', intent: 'top_projects' }
      : { key: 'summarizePage', intent: 'summarize_page' };
  }

  function updateClearVisibility() {
    // The row goes as a unit: before a role is picked the panel is showing the
    // role picker, and neither Clear nor the action chip has anything to act on.
    if (els.actions) els.actions.style.display = state.role ? '' : 'none';
  }

  function addStarters(role) {
    var starters = h('div', 'ycchat-starters');
    // Starters are gated like anything else a visitor could have typed, and
    // deliberately so: they ARE questions about YC, so one of them failing the
    // gate is a calibration bug worth seeing rather than papering over
    // (test_every_role_starter_passes_the_gate holds that contract). This is
    // the opposite call from the action chip, whose label is not a question at
    // all -- see send()'s `if (intent)` branch. That asymmetry is also why
    // clicking the chip and typing its label are no longer the same turn:
    // typing "What should I look at?" goes through the gate like any other
    // input, and the English gate refuses it.
    // Offline search only understands English, so offline they are too.
    ((state.offline ? role.starters : L(role, 'starters')) || []).forEach(function (q) {
      var chip = h('button', 'ycchat-starter', q);
      chip.type = 'button';
      chip.addEventListener('click', function () { send(q); });
      starters.appendChild(chip);
    });
    els.body.appendChild(starters);
    els.body.scrollTop = els.body.scrollHeight;
  }

  async function send(question, intent) {
    question = (question || els.input.value).trim();
    if (!question || state.busy || !state.role) return;
    els.input.value = '';
    state.busy = true;
    els.send.disabled = true;
    showServer();
    addMsg('user', question);
    pushLog({ type: 'user', text: question }); // TODO#3: persist as it happens
    window.dispatchEvent(new CustomEvent('ycchat-send')); // the stone EXP bar pays for questions
    var thinking = addMsg('bot', '');
    thinking.classList.add('ycchat-dots');

    try {
      // Name-blind gate input: strip YC's name unless the remainder is a
      // bio-intent stub (a genuine question about him).
      var stripped = stripName(question);

      var record = { event: 'turn', role: state.role, question: question };
      if (state.offline) {
        await degradedTurn(question, stripped, thinking, record);
        return;
      }
      var gateText = gateForm(question, stripped);
      var emb;
      // A slow first call is otherwise indistinguishable from a hung one --
      // tell the visitor rather than leave silent animated dots. Only
      // scheduled when this session hasn't proven the backend warm yet;
      // cleared in `finally` below however embedQuery settles, so the notice
      // never lingers into the answer bubble.
      var wakeTimer = null;
      if (WORKER_URL && !state.backendWarm) {
        wakeTimer = setTimeout(function () { thinking.textContent = t('warming'); }, WARMING_NOTICE_MS);
      }
      var embFailed = false;
      try {
        emb = await embedQuery(question, gateText);
      } catch (embErr) {
        if (String(embErr && embErr.message).indexOf('embedding service unavailable') !== 0) throw embErr;
        embFailed = true;
      } finally {
        clearTimeout(wakeTimer);
      }
      if (embFailed) {
        await degradedTurn(question, stripped, thinking, record);
        return;
      }
      record.embed_rid = emb.rid || undefined; // correlate with the server /embed log

      // emb.vector is populated only on the LOCAL embedding path (light
      // mode, or backend-down-but-local-model-matches) — normal mode's
      // retrieval now happens server-side inside /chat (Task 29), so there
      // is nothing to score locally there; results come from /chat's
      // `sources` instead, once the gate (below) has passed.
      var localRetrieval = emb.vector ? retrieve(emb.vector) : null;
      if (localRetrieval) {
        record.retrieved = localRetrieval.results.map(function (r) { return { id: r.chunk.id, score: +r.score.toFixed(3) }; });
      }

      // Off-topic gate: refuse before any retrieval/LLM call. Four cases: the
      // widget wrote the question itself (a declared intent), the backend
      // judged it (server-side gate_only /embed call), the index expects a
      // remote gate that wasn't available (fail open — the LLM prompt still
      // refuses), or the classic local gate on this browser's own in-memory
      // index.
      var refused = false;
      var escalated = false;
      if (intent) {
        // A declared intent means this text came from the widget, not from a
        // visitor: the action chip sends its own i18n label as the question
        // (see the click handler that calls send(t(a.key), a.intent)), so a
        // gate whose job is judging what a visitor typed has nothing to judge.
        // Not merely unnecessary — actively wrong: t('topProjects') is "What
        // should I look at?", which carries no topical content BY DESIGN, so
        // the English gate refuses it, while 有哪些值得先看？ clears the zh gate
        // on corpus luck rather than on correctness. Gating a string we
        // authored made the same button work in one language and not the
        // other. index.py already treats a declared intent as the
        // no-retrieval path for the same underlying reason (a deictic label
        // is not a query), and INTENTS there is a closed set validated on both
        // sides, so this cannot widen into a general gate-off switch.
        record.gate = { bypassed: intent };
      } else if (emb.gate) {
        refused = !emb.gate.pass;
        record.gate = { remote: true, value: emb.gate.value, reason: emb.gate.reason, stripped: stripped || undefined };
        // A failed gate stops being terminal when there is a conversation
        // behind it: the gate judges one string in isolation, so "is there any
        // optimization work" asked right after a Prime Engine turn refuses on
        // an artifact of that isolation rather than on being off-topic. Hand it
        // to /chat, which condenses the history into a standalone question and
        // re-judges THAT, server-side. Empty history means there is nothing to
        // resolve against, so the free client-side fast-reject stands. A
        // declared intent already bypassed the gate above and never reaches
        // here.
        if (refused && state.history.length) {
          refused = false;
          escalated = true;
          record.gate.escalated = true;
        }
      } else if (state.meta.gate_remote) {
        record.gate = { remote: true, unavailable: true };
      } else {
        // Gate on gateForm()'s output via its OWN local embedding (may differ
        // from `question` itself when the name was stripped/normalized) —
        // mirrors runtime.py / functions/tencent/index.py's gate_form. Always
        // a genuine local embedding (not embedQuery), so this works even in
        // the edge case where the backend is reachable enough to answer
        // gate_only /embed calls but has no gate model packaged.
        var gateScore = gateValue(retrieve(await localEmbed(gateText)).stats);
        if (stripped) record.gate = { stripped: stripped, score: +gateScore.toFixed(3) };
        refused = gateScore < gateThreshold();
      }
      if (refused) {
        record.mode = 'off_topic_refused';
        thinking.classList.remove('ycchat-dots');
        thinking.textContent = t('refused');
        addStarters(state.roles.roles[state.role]);
        pushLog({ type: 'bot', text: thinking.textContent });
        pushLog({ type: 'starters' });
        record.answer = thinking.textContent;
        logTurn(record);
        return;
      }

      var answer, results;
      if (WORKER_URL) {
        record.mode = 'llm';
        var resp;
        try {
          resp = await askWorker(question, emb.rid, intent, escalated);
        } catch (chatErr) {
          // askWorker marks an error `passThrough` for a rate limit or an
          // empty-but-successful LLM answer (see askWorker above) -- the
          // backend was reachable and responding in both cases, so neither
          // is honestly "the backend is down." Let it bubble to send()'s
          // outer catch (t('somethingWrong')) instead of falling into
          // degraded mode below.
          if (chatErr && chatErr.passThrough) throw chatErr;
          // Log before falling into degradedTurn -- otherwise a /chat
          // failure left no diagnostic anywhere (degradedTurn's own
          // logTurn calls describe the offline-consent flow, not why this
          // turn ended up there).
          logTurn({ event: 'error', role: state.role, question: question, error: String(chatErr) });
          // A gate_only /embed call can succeed even when /chat itself is
          // down or misconfigured (e.g. an old zip with no bundled index,
          // Task 29) — treat that the same as an unreachable backend.
          await degradedTurn(question, stripped, thinking, record);
          return;
        }
        record.rid = resp.rid || undefined; // server /chat log id, for correlation
        // /chat's `refused` field (Task 29): the function's own retrieval
        // found nothing above MIN_SCORE, so it answered 200 with a canned
        // refusal and never called the LLM. askWorker's return comment has
        // always declared this field; nothing read it, so the visitor got
        // index.py's REFUSAL -- a hardcoded ENGLISH string -- even with
        // lang() === 'zh', with no starters and no page links (a dead end),
        // and record.mode stayed 'llm' so neither GA nor the transcript
        // could tell a refusal from an answer. This is the same situation
        // degraded mode already handles honestly (degradedNoSources +
        // addPageLinks); handle it here the way the client-side gate
        // refusal below does, in the visitor's own language.
        if (resp.refused) {
          record.mode = 'off_topic_refused';
          // Two unrelated server-side causes produce `refused: true`:
          // retrieval came back empty, or the authoritative re-gate rejected a
          // rewrite on the escalated follow-up path. They look identical to the
          // visitor and need different fixes, so the server names which one.
          // An old deployed function omits `reason` -- fall back to the literal
          // this branch used before the field existed.
          record.refused_by = resp.reason || 'server_retrieval_empty';
          thinking.classList.remove('ycchat-dots');
          thinking.textContent = t('refused');
          addStarters(state.roles.roles[state.role]);
          pushLog({ type: 'bot', text: thinking.textContent });
          pushLog({ type: 'starters' });
          record.answer = thinking.textContent;
          logTurn(record);
          return;
        }
        results = resultsFromSources(resp.sources);
        record.retrieved = results.map(function (r) {
          // score is absent on a recommendation card -- see resultsFromSources.
          return typeof r.score === 'number'
            ? { id: r.chunk.id, score: +r.score.toFixed(3) }
            : { id: r.chunk.id };
        });
        answer = normalizeAnswer(resp.answer);
        if (!answer) throw new Error('the model returned an empty answer');
        thinking.classList.remove('ycchat-dots');
        thinking.textContent = answer;
      } else {
        record.mode = 'retrieval-only';
        results = localRetrieval ? localRetrieval.results : [];
        thinking.classList.remove('ycchat-dots');
        thinking.textContent = t('retrievalOnly');
        answer = thinking.textContent;
      }
      addSources(results);
      state.history.push({ role: 'user', content: question }, { role: 'assistant', content: answer });
      if (state.history.length > HISTORY_CAP) state.history.splice(0, state.history.length - HISTORY_CAP);
      pushLog({ type: 'bot', text: answer });
      if (results.length) pushLog({ type: 'sources', results: sourcesForLog(results) });
      record.answer = answer;
      logTurn(record);
    } catch (err) {
      thinking.classList.remove('ycchat-dots');
      thinking.textContent = t('somethingWrong', (err && err.message || err));
      pushLog({ type: 'bot', text: thinking.textContent }); // keep the transcript paired
      logTurn({ event: 'error', role: state.role, question: question, error: String(err) });
    } finally {
      state.busy = false;
      els.send.disabled = false;
      els.backNote = null; // the reconnect is old news once a question has run
      showServer();
      els.input.focus();
    }
  }

  function buildPanel() {
    els.panel = h('div', 'ycchat-panel');
    els.panel.id = 'ycchat-panel';
    els.panel.setAttribute('role', 'dialog');
    els.panel.setAttribute('aria-label', t('panelAria'));

    var head = h('div', 'ycchat-head');
    els.header = h('b', null, t('header'));
    head.appendChild(els.header);
    if (WORKER_URL) {
      els.server = h('button', 'ycchat-server');
      els.server.type = 'button';
      els.server.innerHTML = '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">' +
        '<path d="M1.7 2.2h12.6v4.6H1.7zM1.7 9.2h12.6v4.6H1.7zM4 4.5h1.6M4 11.5h1.6M8.6 4.5H12M8.6 11.5H12"/></svg><i aria-hidden="true"></i>';
      els.serverWord = h('span', null, '');
      els.server.appendChild(els.serverWord);
      els.server.addEventListener('click', function () { setOffline(!state.offline); });
      head.appendChild(els.server);
    }
    els.roleChip = h('button', 'ycchat-rolechip', t('chooseRole'));
    els.roleChip.type = 'button';
    els.roleChip.title = t('roleChipTitle');
    els.roleChip.addEventListener('click', function () { if (state.roles) showRolePicker(); });
    head.appendChild(els.roleChip);
    var x = h('button', 'ycchat-x', '✕');
    els.closeBtn = x;
    x.type = 'button';
    x.setAttribute('aria-label', t('closeAria'));
    x.addEventListener('click', function () { setOpen(false); });
    head.appendChild(x);

    // Second row: the actions. Kept OUT of the starters row on purpose --
    // starters are example questions a visitor could have typed, and a button
    // that performs something is a different kind of thing. Sitting one row
    // under the header also balances the panel: the role label is the longest
    // element up there ("Client dev recruiter"), so pairing Clear with the
    // action chip below it evens the two rows out.
    els.actions = h('div', 'ycchat-actions');
    els.pageActionBtn = h('button', 'ycchat-actionchip', t(pageAction().key));
    els.pageActionBtn.type = 'button';
    els.pageActionBtn.setAttribute('aria-label', t(pageAction().key + 'Aria'));
    els.pageActionBtn.addEventListener('click', function () {
      var a = pageAction();
      if (state.role) send(t(a.key), a.intent);
    });
    els.actions.appendChild(els.pageActionBtn);
    els.clearBtn = h('button', 'ycchat-clearchip', t('clearLabel')); // TODO#3
    els.clearBtn.type = 'button';
    els.clearBtn.title = t('clearTitle');
    els.clearBtn.addEventListener('click', function () { if (state.role) clearChat(); });
    els.actions.appendChild(els.clearBtn);

    els.body = h('div', 'ycchat-body');
    els.body.setAttribute('aria-live', 'polite');

    var foot = h('div', 'ycchat-foot');
    els.input = h('input', 'ycchat-in');
    els.input.type = 'text';
    els.input.placeholder = t('placeholder');
    els.input.maxLength = 500;
    els.input.addEventListener('keydown', function (e) { if (e.key === 'Enter') send(); });
    els.send = h('button', 'ycchat-send', t('send'));
    els.send.type = 'button';
    els.send.addEventListener('click', function () { send(); });
    foot.appendChild(els.input);
    foot.appendChild(els.send);

    els.panel.appendChild(head);
    els.panel.appendChild(els.actions);
    els.panel.appendChild(els.body);
    els.panel.appendChild(foot);

    // Keys typed inside the chat belong to the chat: stop them from reaching
    // page-level shortcuts (the landing page navigates on Enter / arrows).
    els.panel.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') setOpen(false);
      e.stopPropagation();
    });

    showServer();
    document.body.appendChild(els.panel);
    els.btn.setAttribute('aria-controls', els.panel.id);

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && state.open) setOpen(false);
    });
  }

  // Cold-start prewarm (see EMBED_TIMEOUT_MS's comment above for the measured
  // cold-start numbers). Still worth it even though EMBED_TIMEOUT_MS alone
  // covers a cold start: opening the panel is the earliest signal a question
  // is coming, so this spends the visitor's role-picking time on the spin-up
  // instead of adding it to their first question's wait. Nothing waits on
  // this and failures are ignored -- a hint to the platform, not a request
  // we need answered.
  function prewarm() {
    if (state.prewarmed || state.offline || !WORKER_URL) return;
    state.prewarmed = true;
    state.connecting = true;
    showServer();
    try {
      fetchWithTimeout(WORKER_URL + '/', { method: 'GET' }, EMBED_TIMEOUT_MS)
        .then(function (r) {
          if (!r.res.ok) return r.done();
          state.backendWarm = true;
          return r.res.json()
            .then(function (health) { state.serverVersion = health.index_version || ''; })
            .then(r.done, r.done);
        })
        .catch(function () {})
        .then(function () { state.connecting = false; showServer(); });
    } catch (e) { /* prewarming must never break the chat */ }
  }

  // The panel opens beside the control that opened it. Homepage
  // (data-ycchat-side="right"): just left of the large stone, level with it,
  // so the stone stays in view and a second tap on it closes the chat; only
  // when there is no room there does it sit over the stone. Everywhere else:
  // above the lower-left launcher. Narrow screens get a full-width panel
  // above the launcher whatever the side.
  function positionPanel() {
    if (!els.panel || !els.btn) return;
    var EDGE = 16, GAP = 8;
    var vw = window.innerWidth, vh = window.innerHeight;
    var r = els.btn.getBoundingClientRect();
    var w = Math.min(400, vw - 2 * EDGE), h, bottom, ps = els.panel.style;
    if (els.side === 'right' && vw >= 700) {
      ps.left = 'auto';
      h = Math.min(560, vh - 2 * EDGE);
      if (r.left - GAP - w >= EDGE) {
        ps.right = Math.round(vw - r.left + GAP) + 'px';
        var top = Math.max(EDGE, Math.min(vh - h - EDGE, r.top + r.height / 2 - h / 2));
        bottom = Math.round(vh - top - h);
      } else {
        ps.right = Math.max(EDGE, Math.round(vw - r.right)) + 'px';
        bottom = EDGE;
      }
    } else {
      ps.right = 'auto';
      ps.left = (vw < 560 ? EDGE : Math.max(EDGE, Math.min(Math.round(r.left), vw - w - EDGE))) + 'px';
      bottom = r.height ? Math.round(vh - r.top + GAP) : 70;
      bottom = Math.min(bottom, vh - 240 - EDGE);
      h = Math.max(240, Math.min(560, vh - bottom - EDGE));
    }
    ps.bottom = bottom + 'px';
    ps.height = h + 'px';
  }

  // The one place the panel opens or closes. Every control - the launcher,
  // the panel's close button, Escape, window.YCChat - comes through here, so
  // the launcher's aria-expanded and the 'ycchat-change' event never
  // disagree with what is on screen.
  function setOpen(open) {
    open = !!open;
    if (open === state.open || !els.btn) return;
    if (!els.panel) buildPanel();
    state.open = open;
    els.panel.style.display = open ? 'flex' : 'none';
    els.btn.setAttribute('aria-expanded', String(open));
    if (open) positionPanel();
    else if (els.panel.contains(document.activeElement)) els.btn.focus({ preventScroll: true });
    window.dispatchEvent(new CustomEvent('ycchat-change', { detail: { open: open } }));
    if (!open) return;
    prewarm();

    if (!state.roles) {
      els.body.textContent = '';
      // file:// blocks module imports and fetch — the widget needs a web
      // server. Explain instead of failing with a cryptic import error.
      if (window.location.protocol === 'file:') {
        addMsg('note', t('fileProtocol'));
        return;
      }
      var needLocalModel = !WORKER_URL; // backend embeds server-side when configured
      var status = addMsg('note', needLocalModel ? t('loadingModel') : t('loadingGeneric'));
      var ready = loadCore();
      if (needLocalModel) {
        ready = ready.then(function () {
          return ensureExtractor(function (pct) {
            status.textContent = t('loadingModelPct', pct);
          });
        });
      }
      ready.then(function () {
        logTurn({ event: 'assets_loaded', remote_embed: !!WORKER_URL });
        restoreView();
      }).catch(function (err) {
        status.textContent = t('assetsFail', (err && err.message || err));
        logTurn({ event: 'error', error: String(err) });
      });
    }
  }

  // Re-localize every already-rendered piece of chrome when the site toggle
  // fires. Live conversation messages keep their original language; only the
  // role picker (if that's the current view) re-renders.
  function toggle() { setOpen(!state.open); }

  function applyLang() {
    if (els.btn) els.btn.setAttribute('aria-label', t('openAria'));
    if (els.btnLabel) els.btnLabel.textContent = t(els.stone ? 'askLabel' : 'askBtn');
    if (!els.panel) return;
    els.panel.setAttribute('aria-label', t('panelAria'));
    if (els.header) els.header.textContent = t('header');
    els.roleChip.title = t('roleChipTitle');
    els.roleChip.textContent = (state.role && state.roles)
      ? L(state.roles.roles[state.role], 'label')
      : t('chooseRole');
    if (els.clearBtn) { els.clearBtn.textContent = t('clearLabel'); els.clearBtn.title = t('clearTitle'); }
    if (els.pageActionBtn) {
      els.pageActionBtn.textContent = t(pageAction().key);
      els.pageActionBtn.setAttribute('aria-label', t(pageAction().key + 'Aria'));
    }
    updateClearVisibility();
    showServer();
    if (els.closeBtn) els.closeBtn.setAttribute('aria-label', t('closeAria'));
    els.input.placeholder = t('placeholder');
    els.send.textContent = t('send');
    if (state.open && state.roles && !state.role) showRolePicker();
  }

  // The launcher on pages without one of their own: the small stone with an
  // ASK AI label, lower left. It starts as the plain text button and turns
  // into the stone only once the stone has actually initialised, so a page
  // without WebGL (or without stone-renderer.js) keeps a working button.
  function buildLauncher() {
    var btn = h('button', 'ycchat-btn');
    btn.type = 'button';
    var canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    els.btnLabel = h('span', 'ycchat-btn-label', t('askBtn'));
    btn.appendChild(els.btnLabel);
    btn.appendChild(canvas);
    document.body.appendChild(btn);
    els.btn = btn;
    els.side = 'left';
    var toText = function () {
      if (els.stone) { els.stone.destroy(); els.stone = null; }
      btn.classList.remove('is-stone');
      els.btnLabel.textContent = t('askBtn');
    };
    els.stone = window.YCStone ? window.YCStone.ambient(canvas, { hoverTarget: btn, onLost: toText }) : null;
    if (els.stone) {
      btn.classList.add('is-stone');
      els.btnLabel.textContent = t('askLabel');
    }
  }

  // Opening the chat takes "Ask AI" off the stone (CSS, by aria-expanded) and
  // makes it the panel's title; a copy of the words travels between the two.
  function labelToTitle() {
    var label = els.btnLabel || els.btn.querySelector('.p3-stone-label');
    if (!label || getComputedStyle(label).visibility !== 'hidden' || !els.header.animate) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var from = label.getBoundingClientRect(), to = els.header.getBoundingClientRect();
    if (!from.width) return; // narrow screens: the stone has no label
    var copy = h('b', 'ycchat-fly', els.header.textContent);
    copy.setAttribute('aria-hidden', 'true');
    copy.style.left = to.left + 'px';
    copy.style.top = to.top + 'px';
    document.body.appendChild(copy);
    els.header.style.visibility = 'hidden';
    var dx = from.left + from.width / 2 - to.left - to.width / 2, dy = from.top + from.height / 2 - to.top - to.height / 2;
    var done = function () { copy.remove(); els.header.style.visibility = ''; };
    var flight = copy.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'none' }],
      { duration: 360, easing: 'cubic-bezier(.22,1,.36,1)' });
    flight.onfinish = flight.oncancel = done;
    window.addEventListener('ycchat-change', function () { flight.cancel(); }, { once: true });
  }

  // Narrow screens only (the CSS ignores .is-away elsewhere): the floating
  // stone leaves while the page scrolls down and returns on the way up, at the
  // end of the page, or with the chat open.
  function stepAside() {
    var last = window.scrollY;
    window.addEventListener('scroll', function () {
      var y = window.scrollY, end = y + window.innerHeight >= document.documentElement.scrollHeight - 80;
      if (Math.abs(y - last) < 8 && !end) return;
      els.btn.classList.toggle('is-away', y > last && !end && !state.open);
      last = y;
    }, { passive: true });
  }

  function init() {
    loadSession(); // TODO#3: restore per-role transcripts + session id for this tab
    injectStyles();
    // A page can bring its own launcher (the homepage stone); otherwise the
    // widget adds one. Either way there is exactly one.
    var own = document.querySelector('[data-ycchat-launcher]');
    if (own) {
      els.btn = own;
      els.side = own.getAttribute('data-ycchat-side') || 'left';
    } else {
      buildLauncher();
      stepAside();
    }
    els.btn.setAttribute('aria-expanded', 'false');
    els.btn.setAttribute('aria-haspopup', 'dialog');
    els.btn.setAttribute('aria-label', t('openAria'));
    els.btn.addEventListener('click', toggle);
    window.addEventListener('yc-langchange', applyLang);
    window.addEventListener('ycchat-change', function (e) { if (e.detail.open) labelToTitle(); });
    window.addEventListener('resize', function () { if (state.open) positionPanel(); });
  }

  // The supported way for the rest of the site to drive the chat. State
  // changes are announced as a 'ycchat-change' event ({ open }).
  window.YCChat = {
    open: function () { setOpen(true); },
    close: function () { setOpen(false); },
    toggle: toggle,
    isOpen: function () { return !!state.open; }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
