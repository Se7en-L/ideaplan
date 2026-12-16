/* 视图：周复盘。把一周的精力按方向分成 100%，保存后成为看板上"本周投入分布" */
(function (global) {
  'use strict';
  var VD = global.VD;
  var util = VD.util, model = VD.model, store = VD.store, ui = VD.ui;
  var v = (VD.views = VD.views || {}).review = {};
  var ACTIONS = ['委派', '合并', '简化'];
  var drafts = Object.create(null);

  v.reset = function () { drafts = Object.create(null); };

  function parseNote(note) {
    var match = /^(委派|合并|简化) · (I-\d+) · ([^\r\n]+)(?:\r?\n([\s\S]*))?$/.exec(note || '');
    return match
      ? { action: match[1], itemId: match[2], title: match[3], detail: match[4] || '' }
      : { action: ACTIONS[0], itemId: '', title: '', detail: note || '' };
  }

  function actionHTML(options, note, previous) {
    var choices = options.map(function (it) {
      return '<option value="' + util.esc(it.id) + '"' + (it.id === note.itemId ? ' selected' : '') + '>'
        + util.esc(it.title) + '</option>';
    });
    if (note.itemId && !options.some(function (it) { return it.id === note.itemId; })) {
      choices.push('<option value="' + util.esc(note.itemId) + '" selected>' + util.esc(note.title) + '</option>');
    }
    return '<fieldset class="review-action"><legend>下周准备减少哪件事 <span class="muted small">可选</span></legend>'
      + (previous ? '<p class="muted small">上次复盘：' + util.esc(previous).replace(/\r?\n/g, '<br>') + '</p>' : '')
      + '<div class="form-row"><div class="field"><label for="rv-item">事项</label>'
      + '<select id="rv-item" class="input"><option value="">不选事项</option>' + choices.join('') + '</select></div>'
      + '<div class="field"><label for="rv-action">处理方式</label><select id="rv-action" class="input">'
      + ui.options(ACTIONS, note.action) + '</select></div></div>'
      + '<div class="field"><label for="rv-note">具体做法</label><textarea id="rv-note" class="input" rows="2">'
      + util.esc(note.detail) + '</textarea></div></fieldset>';
  }

  v.render = function (el) {
    var state = store.state, dirs = state.settings.directions, week = VD.app.week;
    var saved = model.getInvestment(state, week);
    var activeIds = model.activeIdsInWeek(state, week);
    var sug = model.suggestShares(state, week, activeIds);
    var values = {}, active = {}, candidates = [];
    var draft = drafts[week];
    var note = draft ? draft.note : parseNote(saved && saved.note);
    var previous = model.latestInvestmentBefore(state, week);
    dirs.forEach(function (d) {
      values[d.id] = draft ? (draft.values[d.id] || 0) : saved ? (saved.shares[d.id] || 0) : (sug.shares[d.id] || 0);
      active[d.id] = state.items.filter(function (it) {
        return it.directionId === d.id && activeIds[it.id];
      }).sort(model.sortByPriority);
      if (!d.strategic) candidates = candidates.concat(active[d.id].filter(model.isOpen));
    });
    var cur = util.weekKey(), w = week === cur ? '本周' : '该周';
    var h = '<div class="card"><div class="card-head"><h3>周复盘 · ' + util.weekLabel(week) + (week === cur ? '（本周）' : '') + '</h3>'
      + '<span class="sub">' + (saved ? w + '已复盘，可以随时调整' : '还没复盘，下面是按' + w + '活跃事项数预填的值') + '</span></div>'
      + '<p class="muted small" style="margin-bottom:10px">回想这一周，精力实际花在了哪里。拖动滑块分配，保存时如果不是 100% 会按比例折算。</p>'
      + '<div class="review-grid"><div>';
    dirs.forEach(function (d) {
      h += '<div class="slider-row" data-row-dir="' + d.id + '"><i class="dot" style="background:' + d.color + '"></i>'
        + '<label>' + util.esc(d.name) + '</label>'
        + '<input type="range" min="0" max="100" value="' + values[d.id] + '" data-dir="' + d.id + '">'
        + '<input class="input" type="number" min="0" max="100" value="' + values[d.id] + '" data-dir="' + d.id + '">'
        + '<span class="pct">' + values[d.id] + '%</span></div>';
    });
    h += '<div class="total-line"><span class="muted">合计</span><b id="rv-total">' + sum(values) + '</b></div>'
      + '<div id="rv-stack">' + stackHTML(dirs, values) + '</div>'
      + actionHTML(candidates, note, previous && previous.note)
      + '<div style="margin-top:16px"><button class="btn btn-primary" data-act="save">保存' + w + '复盘</button> '
      + '<button class="btn" data-act="prefill">按事项数重新预填</button></div></div>';
    var right = '';
    dirs.forEach(function (d) {
      if (!active[d.id].length) return;
      right += '<div class="small" style="font-weight:600;margin:8px 0 2px"><i class="dot" style="background:' + d.color + '"></i>' + util.esc(d.name) + ' ' + active[d.id].length + ' 件</div>';
      right += '<ul class="active-list">' + active[d.id].map(function (it) {
        return '<li data-id="' + it.id + '"><span class="badge st-' + ui.statusKey(it.status) + '">' + util.esc(it.status) + '</span>' + util.esc(it.title) + '</li>';
      }).join('') + '</ul>';
    });
    if (!right) right = '<div class="empty">这一周没有活跃事项</div>';
    h += '<div><div class="section-title" style="margin-top:0">' + w + '活跃事项（点开可编辑）</div>' + right + '</div></div></div>';
    el.innerHTML = '<div class="view">' + h + '</div>';
    var root = el.firstChild;

    function readNote() {
      var select = root.querySelector('#rv-item');
      return {
        itemId: select.value,
        action: root.querySelector('#rv-action').value,
        title: select.value ? select.options[select.selectedIndex].textContent : '',
        detail: root.querySelector('#rv-note').value
      };
    }

    function remember() { drafts[week] = { values: values, note: readNote() }; }

    function paint() {
      var total = sum(values);
      dirs.forEach(function (d) {
        var row = root.querySelector('[data-row-dir="' + d.id + '"]');
        if (!row) return;
        var val = +values[d.id] || 0;
        var range = row.querySelector('input[type=range]');
        var num = row.querySelector('input[type=number]');
        var pct = row.querySelector('.pct');
        if (document.activeElement !== range) range.value = val;
        if (document.activeElement !== num) num.value = val;
        pct.textContent = (total ? Math.round(val * 100 / total) : 0) + '%';
      });
      var tot = root.querySelector('#rv-total');
      tot.textContent = total;
      tot.className = total === 100 ? '' : (total ? 'bad' : 'muted');
      root.querySelector('#rv-stack').innerHTML = stackHTML(dirs, values);
    }

    root.addEventListener('input', function (e) {
      var d = e.target.getAttribute && e.target.getAttribute('data-dir');
      if (d) {
        var n = parseInt(e.target.value, 10);
        values[d] = isNaN(n) ? 0 : Math.max(0, Math.min(100, n));
        paint();
      }
      remember();
    });
    root.addEventListener('change', remember);
    root.addEventListener('click', function (e) {
      var t = e.target, act, id;
      while (t && t !== root) {
        if (t.getAttribute) {
          act = t.getAttribute('data-act');
          id = t.getAttribute('data-id');
          if (act === 'save') {
            if (sum(values) <= 0) { util.toast('请先给各方向分配比例'); return; }
            var norm = model.normalize100(values);
            var chosen = readNote();
            var lines = chosen.itemId ? [chosen.action + ' · ' + chosen.itemId + ' · ' + chosen.title.replace(/\s+/g, ' ')] : [];
            if (chosen.detail.trim()) lines.push(chosen.detail.trim());
            model.saveInvestment(state, week, norm, lines.join('\n'));
            delete drafts[week];
            store.save();
            util.toast(sum(values) === 100 ? '已保存' : '已按比例折算成 100% 并保存');
            VD.app.refresh();
            return;
          }
          if (act === 'prefill') {
            var s2 = model.suggestShares(state, week, activeIds).shares;
            dirs.forEach(function (x) { values[x.id] = s2[x.id] || 0; });
            paint();
            remember();
            return;
          }
          if (id) { VD.app.openItem(id); return; }
        }
        t = t.parentNode;
      }
    });
  };

  function sum(values) {
    var t = 0;
    Object.keys(values).forEach(function (k) { t += +values[k] || 0; });
    return t;
  }
  /* 预览条按相对大小画，所以总是填满整条 */
  function stackHTML(dirs, values) {
    var total = sum(values) || 1;
    return ui.stackHTML(dirs.map(function (d) {
      return { value: values[d.id] * 100 / total, color: d.color, label: d.name };
    }), '');
  }
})(typeof window !== 'undefined' ? window : globalThis);
