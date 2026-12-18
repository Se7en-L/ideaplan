/* 价值档案：从台账整理成果，引用原有进展和来源，供汇报时复用。 */
(function (global) {
  'use strict';
  var VD = global.VD;
  var util = VD.util, model = VD.model, store = VD.store, ui = VD.ui, value = VD.value;
  var view = (VD.views = VD.views || {}).value = {};
  var PAGE_SIZE = 24;
  var STATES = [['ready', '档案及候选'], ['saved', '已归档'], ['candidate', '待归档'], ['all', '全部事项']];
  var FILTERS = ['q', 'direction', 'period', 'state', 'use'];
  var root, filters, drafts, currentId, page;

  view.reset = function () {
    root = null;
    filters = { q: '', direction: '', period: '', state: 'ready', use: '' };
    drafts = Object.create(null);
    currentId = '';
    page = 0;
  };
  view.reset();

  function options(choices, selected) {
    return choices.map(function (choice) {
      return '<option value="' + util.esc(choice[0]) + '"' + (choice[0] === selected ? ' selected' : '') + '>'
        + util.esc(choice[1]) + '</option>';
    }).join('');
  }

  function originOptions(state, index) {
    var months = new Set(), weeks = new Set();
    state.items.forEach(function (item) {
      var origin = model.itemOrigin(state, item, index.sourcesById, index.logsByItem);
      if (origin.month) months.add(origin.month);
      if (origin.week) weeks.add(origin.week);
    });
    if (!months.has(filters.period) && !weeks.has(filters.period)) filters.period = '';
    function sorted(values) { return Array.from(values).sort().reverse(); }
    return options([['', '全部归属时期']], filters.period)
      + '<optgroup label="归属月">' + options(sorted(months).map(function (month) {
        return [month, util.monthLabel(month)];
      }), filters.period) + '</optgroup>'
      + '<optgroup label="归属周">' + options(sorted(weeks).map(function (week) {
        return [week, week + ' · ' + util.weekLabel(week)];
      }), filters.period) + '</optgroup>';
  }

  function select(name, label, choices) {
    return '<select class="input" aria-label="' + label + '" id="value-' + name + '">' + choices + '</select>';
  }

  view.render = function (el, params) {
    root = el;
    var state = store.state;
    if (params && model.itemById(state, params.itemId)) currentId = params.itemId;
    var directions = state.settings.directions.map(function (direction) { return [direction.id, direction.name]; });
    if (!directions.some(function (row) { return row[0] === filters.direction; })) filters.direction = '';
    var uses = value.USES.map(function (label) { return [label, label]; });
    el.innerHTML = '<div class="view">'
      + '<div class="card value-intro"><h1>价值档案</h1><p class="muted">可从已完成或已填价值描述的候选事项开始，也可从任意事项详情新增档案。</p></div>'
      + '<div id="value-editor"></div><section class="card value-list" aria-labelledby="value-results-title">'
      + '<div class="filters">'
      + '<input class="input w-q" id="value-q" aria-label="搜索价值档案" placeholder="搜索事项或成果" value="' + util.esc(filters.q) + '">'
      + select('state', '档案状态', options(STATES, filters.state))
      + select('direction', '方向', options([['', '全部方向']].concat(directions), filters.direction))
      + select('period', '归属时期', originOptions(state, value.index(state)))
      + select('use', '材料用途', options([['', '全部用途']].concat(uses), filters.use))
      + '<span class="spacer"></span><button type="button" class="btn" data-value-act="download">导出筛选档案</button>'
      + '</div><div id="value-results"></div></section></div>';
    var container = el.firstChild;
    container.addEventListener('click', onClick);
    container.addEventListener('input', onInput);
    container.addEventListener('change', onInput);
    container.addEventListener('submit', onSave);
    drawList();
    drawEditor();
  };

  function rows(state, index) {
    var q = util.norm(filters.q), matches = [];
    state.items.forEach(function (item) {
      if (filters.direction && item.directionId !== filters.direction) return;
      var record = value.get(item), candidate = value.isCandidate(item);
      if (filters.state === 'candidate' && (record || !candidate)) return;
      if (filters.state === 'saved' && !record) return;
      if (filters.state === 'ready' && !record && !candidate) return;
      if (filters.use && (!record || record.uses.indexOf(filters.use) < 0)) return;
      var text = [item.id, item.title, item.valueTech, item.valueBiz];
      if (record) text.push(record.problem, record.contribution, record.outcome);
      if (q && util.norm(text.join(' ')).indexOf(q) < 0) return;
      var origin = model.itemOrigin(state, item, index.sourcesById, index.logsByItem);
      if (filters.period && filters.period !== origin.month && filters.period !== origin.week) return;
      var date = (record && record.updatedAt) || item.doneAt || origin.date;
      matches.push({ item: item, record: record, origin: origin, date: date });
    });
    return matches.sort(function (a, b) {
      return Number(!!b.record) - Number(!!a.record) || b.date.localeCompare(a.date) || a.item.id.localeCompare(b.item.id);
    });
  }

  function rowHTML(state, row, index) {
    var item = row.item, record = row.record;
    var labels = [model.dir(state, item.directionId).name, item.status];
    if (row.origin.week) labels.push('归属 ' + row.origin.week + ' · ' + row.origin.month);
    if (item.doneAt) labels.push('完成 ' + item.doneAt);
    if (record && record.updatedAt) labels.push('整理 ' + record.updatedAt);
    var hint = item.valueBiz || item.valueTech || '';
    if (record) {
      var evidence = value.evidence(state, item, index);
      var missing = evidence.missingLogIds.length + evidence.missingSourceIds.length;
      labels.push('关联证据 ' + (evidence.logs.length + evidence.sources.length) + ' 条');
      if (missing) labels.push(missing + ' 条证据不可用');
      hint = record.outcome || record.contribution || record.problem || hint;
    }
    return '<li class="value-row"><div class="value-row-body"><h3>' + util.esc(item.title) + '</h3>'
      + '<div class="muted small">' + util.esc([item.id].concat(labels).join(' · ')) + '</div>'
      + (hint ? '<p class="value-preview">' + util.esc(hint) + '</p>' : '')
      + (record && record.uses.length ? '<div class="value-tags">' + record.uses.map(function (tag) {
        return '<span class="tag">' + util.esc(tag) + '</span>';
      }).join('') + '</div>' : '')
      + '</div><button type="button" class="btn" data-value-act="edit" data-id="' + util.esc(item.id) + '">'
      + (record ? '查看档案' : '整理成果') + '</button></li>';
  }

  function drawList() {
    var state = store.state, index = value.index(state), matches = rows(state, index);
    var pageCount = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
    page = Math.min(pageCount - 1, page);
    var result = root.querySelector('#value-results');
    var saved = matches.filter(function (row) { return row.record; }).length;
    root.querySelector('[data-value-act="download"]').disabled = !saved;
    result.innerHTML = '<div class="card-head ledger-results"><h2 id="value-results-title" tabindex="-1">成果记录</h2>'
      + '<span class="muted small" aria-live="polite">共 ' + matches.length + ' 项 · 已归档 ' + saved + ' 项</span></div>'
      + (matches.length ? '<ul class="value-rows">' + matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(function (row) {
        return rowHTML(state, row, index);
      }).join('') + '</ul>' : '<div class="empty">没有符合条件的事项。可切换到全部事项，或从事项详情打开价值档案。</div>')
      + (pageCount > 1 ? '<div class="ledger-pager value-pager">'
        + '<button type="button" class="btn btn-sm" data-value-act="prev"' + (page === 0 ? ' disabled' : '') + '>上一页</button>'
        + '<span class="muted small">' + (page + 1) + ' / ' + pageCount + '</span>'
        + '<button type="button" class="btn btn-sm" data-value-act="next"' + (page + 1 === pageCount ? ' disabled' : '') + '>下一页</button></div>' : '');
  }

  function check(name, id, label, selected, detail) {
    return '<label class="value-option"><input type="checkbox" data-value-' + name + '="' + util.esc(id) + '"'
      + (selected.indexOf(id) >= 0 ? ' checked' : '') + '><span>' + util.esc(label)
      + (detail ? '<span class="value-evidence-text">' + util.esc(detail) + '</span>' : '') + '</span></label>';
  }

  function evidenceHTML(state, item, draft) {
    var index = value.index(state), available = value.options(state, item, index);
    var optionLogIds = new Set(available.logs.map(function (log) { return log.id; }));
    var optionSourceIds = new Set(available.sources.map(function (source) { return source.id; }));
    var logs = available.logs.map(function (log) {
      var source = index.sourcesById[log.sourceId];
      return check('log', log.id, log.date + (source ? ' · ' + (source.name || source.id) : ''), draft.logIds, log.text);
    }).concat(draft.logIds.filter(function (id) { return !optionLogIds.has(id); }).map(function (id) {
      return check('log', id, '已无法找到进展记录 ' + id, draft.logIds);
    }));
    var sources = available.sources.map(function (source) {
      return check('source', source.id, source.name || source.id, draft.sourceIds);
    }).concat(draft.sourceIds.filter(function (id) { return !optionSourceIds.has(id); }).map(function (id) {
      return check('source', id, '已无法找到来源文件 ' + id, draft.sourceIds);
    }));
    return '<div class="value-evidence">'
      + '<fieldset><legend>进展记录</legend><div class="value-evidence-list">'
      + (logs.join('') || '<p class="muted small">暂无进展记录，可在事项详情添加。</p>') + '</div></fieldset>'
      + '<fieldset><legend>来源文件</legend><div class="value-evidence-list">'
      + (sources.join('') || '<p class="muted small">暂无关联的导入来源。</p>') + '</div></fieldset></div>';
  }

  function drawEditor(focus) {
    var state = store.state, item = model.itemById(state, currentId);
    var panel = root.querySelector('#value-editor');
    if (!item) { panel.innerHTML = ''; return; }
    var record = value.get(item), draft = drafts[item.id] || record || { uses: [], logIds: [], sourceIds: [] };
    var fields = value.FIELDS.map(function (field) {
      return '<div class="field"><label for="value-' + field[0] + '">' + field[1] + '</label><textarea rows="3" class="input" id="value-'
        + field[0] + '">\n' + util.esc(draft[field[0]]) + '</textarea></div>';
    });
    var previous = [item.valueTech && '科技价值 ' + item.valueTech, item.valueBiz && '业务增量 ' + item.valueBiz].filter(Boolean);
    panel.innerHTML = '<form class="card value-edit" id="value-form" data-item-id="' + util.esc(item.id) + '">'
      + '<div class="card-head value-editor-head"><div><h2 id="value-heading" tabindex="-1">' + util.esc(item.title) + '</h2>'
      + '<span class="muted small">' + util.esc(item.id + ' · ' + model.dir(state, item.directionId).name) + '</span></div>'
      + '<div class="value-actions"><button type="button" class="btn" data-value-act="details">事项详情</button>'
      + '<button type="button" class="btn" data-value-act="close">收起档案</button></div></div>'
      + (previous.length ? '<p class="value-previous muted small">' + util.esc(previous.join('\n')) + '</p>' : '')
      + '<div class="value-fields">' + fields.join('') + '</div>'
      + '<fieldset><legend>材料用途</legend><div class="value-uses">' + value.USES.map(function (label) {
        return check('use', label, label, draft.uses);
      }).join('') + '</div></fieldset>'
      + evidenceHTML(state, item, draft)
      + '<div class="value-actions">'
      + '<button type="submit" class="btn btn-primary" data-value-act="save">保存档案</button>'
      + (record ? '<button type="button" class="btn" data-value-act="copy">复制已保存档案</button>'
        + '<button type="button" class="btn btn-danger" data-value-act="remove">删除档案</button>' : '') + '</div></form>';
    if (focus) panel.querySelector('#value-heading').focus();
  }

  function readForm(form) {
    function checked(name) {
      var attr = 'data-value-' + name;
      return Array.from(form.querySelectorAll('[' + attr + ']:checked'), function (input) { return input.getAttribute(attr); });
    }
    return {
      problem: form.querySelector('#value-problem').value,
      contribution: form.querySelector('#value-contribution').value,
      outcome: form.querySelector('#value-outcome').value,
      logIds: checked('log'), sourceIds: checked('source'), uses: checked('use')
    };
  }

  function onInput(e) {
    var form = e.target.closest('#value-form');
    if (form) {
      drafts[form.getAttribute('data-item-id')] = readForm(form);
      return;
    }
    var key = e.target.id.replace(/^value-/, '');
    if (FILTERS.indexOf(key) < 0 || filters[key] === e.target.value) return;
    filters[key] = e.target.value;
    page = 0;
    drawList();
  }

  function onSave(e) {
    e.preventDefault();
    var state = store.state, id = e.target.getAttribute('data-item-id'), item = model.itemById(state, id);
    if (!item) return;
    if (!value.save(state, item, readForm(e.target))) {
      util.toast('请填写一项成果内容或选择证据');
      return;
    }
    delete drafts[id];
    store.save();
    drawList();
    drawEditor(true);
    util.toast('价值档案已保存');
  }

  function onClick(e) {
    var button = e.target.closest('[data-value-act]');
    if (!button) return;
    var state = store.state, item = model.itemById(state, currentId);
    switch (button.getAttribute('data-value-act')) {
      case 'edit': currentId = button.getAttribute('data-id'); drawEditor(true); break;
      case 'close': currentId = ''; drawEditor(); root.querySelector('#value-q').focus(); break;
      case 'details': if (item) VD.app.openItem(item.id); break;
      case 'prev':
      case 'next':
        page += button.getAttribute('data-value-act') === 'prev' ? -1 : 1;
        drawList();
        root.querySelector('#value-results-title').focus();
        break;
      case 'copy':
        if (item) util.copyText(value.text(state, item), function (ok) { util.toast(ok ? '已复制档案' : '复制失败，可使用导出'); });
        break;
      case 'remove':
        if (!item || !global.confirm('删除这份价值档案？原事项、进展和来源仍保留。')) break;
        delete item.achievement;
        delete drafts[item.id];
        store.save();
        drawList();
        drawEditor(true);
        util.toast('价值档案已删除');
        break;
      case 'download':
        var index = value.index(state);
        var docs = rows(state, index).filter(function (row) { return row.record; }).map(function (row) {
          return value.text(state, row.item, index);
        });
        if (docs.length) util.download('价值档案-' + util.nowKey() + '.txt', docs.join('\r\n\r\n──────────\r\n\r\n').replace(/\r?\n/g, '\r\n'));
        break;
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
