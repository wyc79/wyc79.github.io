// Skill Jam's level editor. Edit mode stops the game clock and shows the
// level as it starts; the tools paint stones, park, edit and turn cars, or erase.
// Every change is a new level (scripts/skilljam/edit.js), so undo is a stack.
// The level is saved in this browser as "My level", and a Web Worker checks
// after each change whether it can be cleared (scripts/skilljam/worker.js).
(function (SJ) {
  'use strict';

  var SAVE_KEY = 'yc-skilljam-level';
  var TEXT = {
    en: {
      colors: ['Green', 'Yellow', 'Orange', 'Red', 'Blue', 'Purple'],
      sizes: ['Short (holds 3)', 'Medium (holds 6)', 'Long (holds 9)'],
      dirs: { E: 'East →', S: 'South ↓', W: 'West ←', N: 'North ↑' },
      hint: {
        stone: 'Click or drag on the board to place stones of the chosen colour.',
        car: 'Click an empty lot cell to park a car with the colour, skill and facing chosen here. Click a parked car to edit it.',
        erase: 'Click stones or cars to remove them.'
      },
      editing: function (name) { return 'Editing ' + name + ': change its colour, skill or facing here. Click it again to turn it.'; },
      noLot: 'Switch the car source to Parking lot to park cars.',
      doesntFit: function (name, n) { return 'No room there for ' + name + ' (' + n + (n > 1 ? ' cells' : ' cell') + ' long). Pick a shorter skill or clear some space.'; },
      noRoom: 'No room for that change where the car stands.',
      checking: 'Checking…',
      timedOk: function (s) { return 'Clears in ' + s + ' s with this car list.'; },
      timedNo: "Doesn't clear with this car list.",
      solvable: function (n) { return 'Solvable (' + n + ' branches searched).'; },
      unsolvable: 'No order of cars clears this level.',
      unknown: "Couldn't decide (search budget used up).",
      endless: 'Endless cars: no check needed.',
      cap: ['Colour', 'Stones', 'Car room', ''],
      ok: 'enough', short: 'too little', maybe: 'depends on luck',
      autofillNone: 'No car list clears this board within 10 minutes.',
      autofilled: function (n) { return 'Filled in ' + n + ' cars.'; },
      copied: 'Level JSON copied.', copyFailed: 'Copy failed: your browser blocked the clipboard.',
      imported: 'Level imported.', importFailed: function (e) { return "Couldn't import: " + e; },
      saved: 'Saved in this browser as "My level".'
    },
    zh: {
      colors: ['绿', '黄', '橙', '红', '蓝', '紫'],
      sizes: ['短车（装 3）', '中车（装 6）', '长车（装 9）'],
      dirs: { E: '朝东 →', S: '朝南 ↓', W: '朝西 ←', N: '朝北 ↑' },
      hint: {
        stone: '在棋盘上点击或拖动，放下所选颜色的石头。',
        car: '点停车场空格，按这里选的颜色、技能和朝向停一辆车；点已停的车可以修改它。',
        erase: '点石头或车把它删掉。'
      },
      editing: function (name) { return '正在修改' + name + '：在这里改颜色、技能或朝向；再点一次这辆车可以转向。'; },
      noLot: '先把来车方式改成"停车场"，才能停车。',
      doesntFit: function (name, n) { return '那里放不下' + name + '（' + n + ' 格长）。换个短一点的技能，或者先腾出空位。'; },
      noRoom: '车停的位置放不下这样的修改。',
      checking: '校验中…',
      timedOk: function (s) { return '按这份车辆表，' + s + ' 秒通关。'; },
      timedNo: '按这份车辆表无法通关。',
      solvable: function (n) { return '有解（搜索了 ' + n + ' 个分支）。'; },
      unsolvable: '无论按什么顺序出车，都无法通关。',
      unknown: '无法判断（搜索预算用完了）。',
      endless: '车辆无限供应，不需要校验。',
      cap: ['颜色', '石头', '车容量', ''],
      ok: '够用', short: '不够', maybe: '看运气',
      autofillNone: '10 分钟内找不到能通关的车辆表。',
      autofilled: function (n) { return '已填入 ' + n + ' 辆车。'; },
      copied: '关卡 JSON 已复制。', copyFailed: '复制失败：浏览器禁止访问剪贴板。',
      imported: '关卡已导入。', importFailed: function (e) { return '导入失败：' + e; },
      saved: '已保存在本浏览器的"我的关卡"中。'
    }
  };
  function lang() { return window.YCI18N && window.YCI18N.current() === 'zh' ? 'zh' : 'en'; }
  function T() { return TEXT[lang()]; }
  function clamp(v, lo, hi) { v = Number(v); return isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo; }

  function init(page) {
    var root = document.querySelector('.sj');
    var panel = root && root.querySelector('[data-sj-editor]');
    if (!panel) return;
    var how = root.querySelector('.sj-how');
    var canvas = root.querySelector('.sj-canvas');
    var view = page.view;
    var q = function (sel) { return panel.querySelector(sel); };
    var ed = { on: false, doc: null, undo: [], tool: 'stone', color: 'G', skill: 'Python', dir: 'E', sel: -1,
      stroke: false, hover: null, seq: 0, worker: null, timer: 0, lastCell: null };

    // ----- Building the controls that depend on data -----
    function buildPalette() {
      var box = q('[data-sj-palette]');
      box.innerHTML = '';
      SJ.COLORS.split('').forEach(function (letter, i) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'sj-swatch';
        b.setAttribute('data-sj-color', letter);
        b.setAttribute('aria-pressed', letter === ed.color ? 'true' : 'false');
        b.setAttribute('aria-label', T().colors[i]);
        b.style.color = SJ.View.textOn(i);
        var shape = SJ.stoneShape(i, null, !!(page.colorBlind && page.colorBlind()));
        b.innerHTML = '<svg viewBox="-120 -120 240 240" aria-hidden="true" focusable="false"><path fill="' + SJ.View.HEX[i] +
          '" d="' + SJ.stonePath(shape, 118) + '"/></svg><span>' + letter + '</span>';
        box.appendChild(b);
      });
    }
    function buildSkills() {
      var sel = q('[data-sj-skill]');
      sel.innerHTML = '';
      [0, 1, 2].forEach(function (size) {
        var g = document.createElement('optgroup');
        g.label = T().sizes[size];
        SJ.SKILLS.filter(function (s) { return s.size === size; }).forEach(function (s) {
          var o = document.createElement('option');
          o.value = s.name;
          o.textContent = lang() === 'zh' ? s.zh : s.name;
          g.appendChild(o);
        });
        sel.appendChild(g);
      });
      sel.value = ed.skill;
      var dir = q('[data-sj-dir]');
      dir.innerHTML = '';
      'ESWN'.split('').forEach(function (d) {
        var o = document.createElement('option');
        o.value = d;
        o.textContent = T().dirs[d];
        dir.appendChild(o);
      });
      dir.value = ed.dir;
    }

    // ----- The level and its history -----
    function say(text) { q('[data-sj-note]').textContent = text || ''; }

    function save() {
      try { localStorage.setItem(SAVE_KEY, SJ.levelToJson(ed.doc)); } catch (e) { /* private mode */ }
      page.setPicker('mine');
    }

    // merge: part of one drag, so it shares the stroke's single undo step.
    function commit(next, merge) {
      if (!next || next === ed.doc) return;
      if (!merge) {
        ed.undo.push(ed.doc);
        if (ed.undo.length > 100) ed.undo.shift();
      }
      ed.doc = next;
      changed();
    }
    function changed() {
      save();
      syncForm();
      page.preview(ed.doc);
      scheduleCheck();
    }
    function undo() {
      if (!ed.undo.length) return;
      ed.doc = ed.undo.pop();
      ed.sel = -1;
      changed();
    }

    // ----- The selected car (Cars tool): the colour, skill and facing
    // controls show it, and changing them changes it. -----
    function selectedCar() { return ed.sel >= 0 && ed.doc && ed.doc.lot ? ed.doc.lot.cars[ed.sel] || null : null; }
    function select(i) {
      ed.sel = i;
      var c = selectedCar();
      if (!c) ed.sel = -1;
      else { ed.skill = c.skill; ed.color = c.color; ed.dir = c.dir; }
      syncCarPick();
      view.draw(0);
    }
    function changeSelected(changes) {
      if (ed.tool !== 'car' || !selectedCar()) return;
      var next = SJ.editChangeCar(ed.doc, ed.sel, changes);
      if (next) commit(next);
      else say(T().noRoom);
      select(ed.sel);                      // the controls show the car as it now is
    }
    function removeSelected() {
      var c = selectedCar();
      if (!c) return;
      ed.sel = -1;
      commit(SJ.editRemoveAt(ed.doc, c.x, c.y));
    }
    function syncCarPick() {
      var c = selectedCar(), t = T();
      q('[data-sj-skill]').value = ed.skill;
      q('[data-sj-dir]').value = ed.dir;
      panel.querySelectorAll('[data-sj-color]').forEach(function (x) {
        x.setAttribute('aria-pressed', x.getAttribute('data-sj-color') === ed.color ? 'true' : 'false');
      });
      q('[data-sj-act="removecar"]').disabled = !c;
      q('[data-sj-hint]').textContent = ed.tool === 'car' && ed.doc && ed.doc.source !== 'parking' ? t.noLot
        : c ? t.editing(view.label(c)) : t.hint[ed.tool];
    }

    // ----- Edit mode on / off -----
    function setMode(edit) {
      root.querySelectorAll('[data-sj-mode]').forEach(function (b) {
        b.setAttribute('aria-pressed', (b.getAttribute('data-sj-mode') === 'edit') === edit ? 'true' : 'false');
      });
      root.classList.toggle('sj-editing', edit);
      panel.hidden = !edit;
      if (how) how.hidden = edit;
      ed.on = edit;
      page.setEditing(edit);
      view.setOverlay(edit ? overlay : null);
      if (edit) {
        ed.doc = page.current();
        ed.undo = [];
        ed.sel = -1;
        syncForm();
        page.preview(ed.doc);
        scheduleCheck();
      } else {
        page.preview(ed.doc || page.current());   // the picker already points at "My level" once anything changed
      }
    }

    // ----- Canvas tools -----
    function applyAt(cell, merge) {
      if (!cell) return;
      var doc = ed.doc;
      if (cell.kind === 'board') {
        if (ed.tool === 'stone') commit(SJ.editPaint(doc, cell, ed.color), merge);
        else if (ed.tool === 'erase') commit(SJ.editPaint(doc, cell, '.'), merge);
      } else if (cell.kind === 'lot' && !merge) {
        var idx = SJ.carIndexAt(doc, cell.x, cell.y);
        if (ed.tool === 'erase') { commit(SJ.editRemoveAt(doc, cell.x, cell.y)); return; }
        if (ed.tool !== 'car') return;
        if (idx >= 0 && idx === ed.sel) { commit(SJ.editRotateCar(doc, idx)); select(idx); return; }   // a second click turns it
        if (idx >= 0) { select(idx); return; }
        var next = SJ.editPlaceCarNear(doc, { skill: ed.skill, color: ed.color, x: cell.x, y: cell.y, dir: ed.dir });
        if (next) { commit(next); select(next.lot.cars.length - 1); }
        else say(T().doesntFit(view.label({ skill: ed.skill }), SJ.skillSize(ed.skill) + 1));
      }
    }
    function sameCell(a, b) {
      return a && b && a.kind === b.kind && a.lane === b.lane && a.depth === b.depth && a.x === b.x && a.y === b.y;
    }
    canvas.addEventListener('pointerdown', function (e) {
      if (!ed.on) return;
      var cell = view.cellAt(e.clientX, e.clientY);
      ed.stroke = true;
      ed.lastCell = cell;
      say('');
      applyAt(cell, false);
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!ed.on) return;
      var cell = view.cellAt(e.clientX, e.clientY);
      if (!sameCell(cell, ed.hover)) { ed.hover = cell; view.draw(0); }
      if (ed.stroke && cell && cell.kind === 'board' && !sameCell(cell, ed.lastCell)) {
        ed.lastCell = cell;
        applyAt(cell, true);
      }
    });
    ['pointerup', 'pointercancel'].forEach(function (n) { canvas.addEventListener(n, function () { ed.stroke = false; }); });
    canvas.addEventListener('pointerleave', function () { ed.hover = null; if (ed.on) view.draw(0); });

    // Faint outlines of every board cell (so empty spots can be painted), the
    // hovered cell, and where a car would park.
    function overlay(c, L) {
      var cfg = SJ.makeConfig(ed.doc), P = view.palette;
      c.save();
      c.lineWidth = 1;
      c.strokeStyle = P.rule;
      for (var l = 0; l < cfg.lanes; l++) {
        for (var d = 0; d < cfg.depth; d++) {
          var p = L.cellPos({ lane: l, depth: d });
          c.beginPath();
          c.arc(p.x, p.y, L.cellRadius({ lane: l, depth: d }) * 0.9, 0, Math.PI * 2);
          c.stroke();
        }
      }
      var h = ed.hover;
      c.strokeStyle = P.accent;
      c.lineWidth = 2.5;
      if (h && h.kind === 'board') {
        var hp = L.cellPos(h);
        c.beginPath();
        c.arc(hp.x, hp.y, L.cellRadius(h), 0, Math.PI * 2);
        c.stroke();
      } else if (h && h.kind === 'lot' && L.lot) {
        if (ed.tool === 'car' && SJ.carIndexAt(ed.doc, h.x, h.y) < 0) {
          // Where the car would actually park (it may shift or turn to fit); dashed when it can't.
          var ghost = { skill: ed.skill, color: ed.color, x: h.x, y: h.y, dir: ed.dir };
          var placed = SJ.editPlaceCarNear(ed.doc, ghost);
          if (placed) ghost = placed.lot.cars[placed.lot.cars.length - 1];
          c.setLineDash(placed ? [] : [6, 5]);
          carOutline(c, L, ghost, 4);
          c.stroke();
        } else {
          var r = L.lotCellRect(h.x, h.y);
          c.strokeRect(r.x + 2, r.y + 2, r.w - 4, r.h - 4);
        }
      }
      var sel = ed.tool === 'car' && L.lot ? selectedCar() : null;
      if (sel) {
        c.setLineDash([]);
        c.lineWidth = 3.5;
        carOutline(c, L, sel, -3);
        c.stroke();
      }
      c.restore();
    }
    function carOutline(c, L, car, inset) {
      var cells = SJ.lotCells(car), a = L.lotCellRect(cells[0][0], cells[0][1]);
      var z = L.lotCellRect(cells[cells.length - 1][0], cells[cells.length - 1][1]);
      c.beginPath();
      c.rect(a.x + inset, a.y + inset, z.x + z.w - a.x - 2 * inset, z.y + z.h - a.y - 2 * inset);
    }

    // ----- The settings form -----
    function field(name) { return q('[data-sj-f="' + name + '"]'); }

    function syncForm() {
      var d = ed.doc, size = SJ.editSize(d);
      var set = function (name, v) { var f = field(name); if (f && document.activeElement !== f) f.value = v; };
      set('name', d.name);
      set('layout', d.layout);
      set('sizeA', size[0]);
      set('sizeB', size[1]);
      set('path', d.path);
      set('refill', d.refill);
      set('slots', d.slots);
      set('source', d.source);
      set('supply', d.supply);
      set('interval', d.sourceInterval);
      set('speed', d.timing.vehicleSpeed);
      set('lotW', d.lot ? d.lot.width : 6);
      set('lotH', d.lot ? d.lot.height : 6);
      set('spawners', d.spawners.map(function (s) { return s.lane + ' ' + s.mode + ' ' + s.pool + (s.mode === 'random' ? ' ' + s.limit : ''); }).join('\n'));
      set('fixed', d.fixedLanes.join(', '));
      set('script', d.scripts[d.path]);
      var show = {
        ring: d.layout === 'ring', lane: d.layout === 'lane', parking: d.source === 'parking',
        list: d.source !== 'parking' && d.supply === 'scripted', supply: d.source !== 'parking',
        interval: d.source !== 'parking' && d.source !== 'button'
      };
      panel.querySelectorAll('[data-sj-show]').forEach(function (row) {
        row.hidden = !row.getAttribute('data-sj-show').split(' ').every(function (k) { return show[k]; });
      });
      panel.setAttribute('data-layout', d.layout);
      q('[data-sj-carpick]').hidden = ed.tool !== 'car';
      if (!selectedCar()) ed.sel = -1;
      syncCarPick();
      q('[data-sj-act="undo"]').disabled = !ed.undo.length;
    }

    function parseSpawners(text) {
      var out = [];
      text.split('\n').forEach(function (line) {
        var p = line.trim().split(/\s+/);
        if (!p[0]) return;
        out.push({ lane: parseInt(p[0], 10), mode: p[1] === 'random' ? 'random' : 'sequence',
          pool: (p[2] || '').toUpperCase(), limit: parseInt(p[3], 10) || 0 });
      });
      return out;
    }

    function onField(e) {
      var f = e.target.getAttribute('data-sj-f');
      if (!f) return;
      var v = e.target.value, d = ed.doc, size = SJ.editSize(d), ring = d.layout === 'ring';
      var next = null;
      switch (f) {
        case 'name': next = SJ.editSet(d, 'name', v.slice(0, 60)); break;
        case 'layout': next = SJ.editSetLayout(d, v); break;
        case 'sizeA': next = SJ.editResize(d, ring ? clamp(Math.round(v), 2, 30) : clamp(Math.round(v), 1, 12), size[1]); break;
        case 'sizeB': next = SJ.editResize(d, size[0], ring ? clamp(Math.round(v), 1, 8) : clamp(Math.round(v), 1, 10)); break;
        case 'path': case 'refill': case 'supply': next = SJ.editSet(d, f, v); break;
        case 'slots': next = SJ.editSet(d, 'slots', clamp(Math.round(v), 1, 12)); break;
        case 'source': next = SJ.editSetSource(d, v); break;
        case 'interval': next = SJ.editSet(d, 'sourceInterval', clamp(v, 0.1, 30)); break;
        case 'speed': next = SJ.editSet(d, 'timing.vehicleSpeed', clamp(v, 0.5, 12)); break;
        case 'lotW': next = SJ.editLotSize(d, clamp(Math.round(v), 3, 10), d.lot ? d.lot.height : 6); break;
        case 'lotH': next = SJ.editLotSize(d, d.lot ? d.lot.width : 6, clamp(Math.round(v), 3, 10)); break;
        case 'spawners': next = SJ.editSet(d, 'spawners', parseSpawners(v)); break;
        case 'fixed': next = SJ.editSet(d, 'fixedLanes', v.split(/[\s,]+/).filter(Boolean).map(Number)); break;
        case 'script': next = SJ.editSet(d, 'scripts.' + d.path, v.toUpperCase().trim()); break;
      }
      // Hand-typed fields can describe an impossible level; keep the last good one and say why.
      var check = next && SJ.parseLevel(SJ.levelToJson(next));
      if (check && check.error) { renderChecks({ errors: [check.error], capacity: [], verdict: null }); return; }
      if (next && next !== d) ed.sel = -1;     // resizing the lot can drop cars, so a selection may point elsewhere
      commit(next);
    }
    panel.addEventListener('change', onField);

    // ----- Checks (in a Web Worker; only the latest answer counts) -----
    function scheduleCheck() {
      clearTimeout(ed.timer);
      ed.seq++;                            // any answer still on its way is now for an older level
      if (ed.worker && ed.busy) {          // and a search still running for it is wasted work
        ed.worker.terminate();
        ed.worker = null;
      }
      ed.busy = false;
      var v = q('[data-sj-verdict]');
      v.textContent = T().checking;
      v.className = 'sj-verdict';          // no stale ✓ / ✕ while the new answer is on its way
      ed.timer = setTimeout(runCheck, 300);
    }
    function runCheck() {
      var id = ++ed.seq, doc = ed.doc;
      if (ed.worker === null && typeof Worker !== 'undefined') {
        try {
          ed.worker = new Worker('../scripts/skilljam/worker.js');
          ed.worker.onmessage = function (m) {
            ed.busy = false;
            if (m.data.id === ed.seq) renderChecks(m.data.result);
          };
          ed.worker.onerror = function () { ed.worker = false; runCheck(); };
        } catch (e) { ed.worker = false; }
      }
      if (ed.worker) { ed.busy = true; ed.worker.postMessage({ id: id, doc: JSON.parse(SJ.levelToJson(doc)) }); return; }
      setTimeout(function () { if (id === ed.seq) renderChecks(SJ.checkLevel(doc)); }, 0);
    }

    function renderChecks(r) {
      var t = T(), box = q('[data-sj-checks]'), verdict = q('[data-sj-verdict]');
      var v = r.verdict, text = '';
      if (v) {
        if (v.kind === 'timed') text = v.ok ? t.timedOk(v.time) : t.timedNo;
        else if (v.kind === 'endless') text = t.endless;
        else text = v.result === 'solvable' ? t.solvable(v.nodes) : v.result === 'unsolvable' ? t.unsolvable : t.unknown;
      }
      verdict.textContent = text;
      verdict.className = 'sj-verdict' + (v && v.ok === true ? ' is-ok' : v && v.ok === false ? ' is-bad' : '');
      var html = '';
      if (r.errors.length) {
        html += '<ul class="sj-errors">' + r.errors.map(function (e) { return '<li>' + escapeHtml(e) + '</li>'; }).join('') + '</ul>';
      }
      if (r.capacity.length) {
        html += '<table class="sj-cap"><thead><tr>' + t.cap.map(function (h) { return '<th>' + h + '</th>'; }).join('') + '</tr></thead><tbody>';
        r.capacity.forEach(function (row) {
          var i = SJ.COLORS.indexOf(row.color);
          html += '<tr><td><span class="sj-dot" style="background:' + SJ.View.HEX[i] + '"></span>' + t.colors[i] + '</td>' +
            '<td>' + row.board + (row.extra ? ' +' + row.extra : '') + '</td><td>' + (row.cars === null ? '∞' : row.cars) + '</td>' +
            '<td class="is-' + row.ok + '">' + t[row.ok] + '</td></tr>';
        });
        html += '</tbody></table>';
      }
      box.innerHTML = html;
    }
    function escapeHtml(s) {
      return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
    }

    // ----- Buttons -----
    panel.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      if (b.hasAttribute('data-sj-tool')) {
        ed.tool = b.getAttribute('data-sj-tool');
        ed.sel = -1;
        panel.querySelectorAll('[data-sj-tool]').forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
        syncForm();
        view.draw(0);
        return;
      }
      if (b.hasAttribute('data-sj-color')) {
        ed.color = b.getAttribute('data-sj-color');
        panel.querySelectorAll('[data-sj-color]').forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
        changeSelected({ color: ed.color });
        return;
      }
      var act = b.getAttribute('data-sj-act'), t = T();
      if (act === 'undo') undo();
      else if (act === 'play') setMode(false);
      else if (act === 'removecar') removeSelected();
      else if (act === 'reset') { ed.sel = -1; commit(SJ.parseLevel(SJ.BUILTIN_LEVELS.default).doc); }
      else if (act === 'autofill') {
        var g = SJ.generateScript(SJ.makeConfig(ed.doc));
        if (!g) { say(t.autofillNone); return; }
        commit(SJ.editSet(ed.doc, 'scripts.' + ed.doc.path, SJ.scriptToString(g.script)));
        say(t.autofilled(g.script.length));
      } else if (act === 'export') {
        var url = URL.createObjectURL(new Blob([SJ.levelToJson(ed.doc)], { type: 'application/json' }));
        var a = document.createElement('a');
        a.href = url;
        a.download = 'skill-jam-level.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      } else if (act === 'import') {
        q('[data-sj-file]').click();
      } else if (act === 'copy') {
        var json = SJ.levelToJson(ed.doc);
        if (navigator.clipboard) navigator.clipboard.writeText(json).then(function () { say(t.copied); }, function () { say(t.copyFailed); });
        else say(t.copyFailed);
      }
    });
    q('[data-sj-file]').addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      file.text().then(function (text) {
        var p = SJ.parseLevel(text);
        if (p.error) { say(T().importFailed(p.error)); return; }
        try {                                   // a dry run: the rules must be able to start it
          var cfg = SJ.makeConfig(p.doc);
          SJ.createSource(cfg, new SJ.GameModel(cfg));
        } catch (err) { say(T().importFailed(err && err.message ? err.message : String(err))); return; }
        ed.sel = -1;
        commit(p.doc);
        say(T().imported);
      });
    });
    q('[data-sj-skill]').addEventListener('change', function (e) { ed.skill = e.target.value; changeSelected({ skill: ed.skill }); });
    q('[data-sj-dir]').addEventListener('change', function (e) { ed.dir = e.target.value; changeSelected({ dir: ed.dir }); });
    canvas.addEventListener('keydown', function (e) {
      if (ed.on && (e.key === 'Delete' || e.key === 'Backspace') && selectedCar()) { e.preventDefault(); removeSelected(); }
    });

    root.querySelectorAll('[data-sj-mode]').forEach(function (b) {
      b.addEventListener('click', function () {
        var edit = b.getAttribute('data-sj-mode') === 'edit';
        if (edit !== ed.on) setMode(edit);
      });
    });
    // Picking another level while editing starts editing that one.
    root.addEventListener('sj-levelchange', function () {
      if (!ed.on) return;
      ed.doc = page.current();
      ed.undo = [];
      ed.sel = -1;
      syncForm();
      scheduleCheck();
    });
    document.addEventListener('keydown', function (e) {
      if (!ed.on || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z') return;
      var tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      undo();
    });
    root.addEventListener('sj-cbchange', buildPalette);
    window.addEventListener('yc-langchange', function () {
      buildPalette();
      buildSkills();
      if (ed.on) { syncForm(); scheduleCheck(); }
    });

    buildPalette();
    buildSkills();
  }

  function boot() {
    if (window.SkillJamPage) init(window.SkillJamPage);
    else window.addEventListener('sj-ready', function () { init(window.SkillJamPage); }, { once: true });
  }
  if (document.readyState === 'complete') boot();
  else document.addEventListener('DOMContentLoaded', boot);
})(globalThis.SkillJam = globalThis.SkillJam || {});
