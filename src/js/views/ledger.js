/* 事项台账：组合筛选、保存视图和分页。导出筛选结果时包含所有匹配页。 */
(function (global) {
  'use strict';
  var VD = global.VD;
  var util = VD.util, model = VD.model, store = VD.store, ui = VD.ui;
  var v = (VD.views = VD.views || {}).ledger = {};
  var STORAGE_KEY = 'vd.workbench.ledger-views.v1';
  var PAGE_SIZE = 40;
  var FOCUSES = [
    ['','全部事项'], ['open','全部在办'], ['strategic','战略方向在办'], ['attention','需要协调'],
    ['this-week','本周到期'], ['overdue','已逾期'], ['stale','超过两周未更新'],
    ['completed','已完成'], ['new','已创建'], ['missing-value','已完成且缺价值描述']
  ];
  var DATES = [['updatedAt','更新日期'], ['dueDate','截止日期'], ['createdAt','创建日期'], ['doneAt','完成日期'], ['originDate','归属日期']];
  var SORTS = [['updatedAt','最近更新'], ['dueDate','最早到期'], ['createdAt','最近创建'], ['doneAt','最近完成'], ['originDate','最近归属']];
  var filters, currentView = '', page = 0;
  var originMode = 'week', originOpen = false;

  function dateKey(value) {
    var date = util.parseDate(value);
    return date ? util.toDateKey(date) : '';
  }

  function hasOption(options, value) {
    return options.some(function (option) { return option[0] === value; });
  }

  function periodMode(key) { return key.indexOf('-W') >= 0 ? 'week' : 'month'; }

  function validOriginPeriod(key) {
    if (/^\d{4}-W\d{2}$/.test(key)) return util.weekKey(util.weekStart(key)) === key;
    return /^\d{4}-(0[1-9]|1[0-2])$/.test(key);
  }

  function cleanFilters(input) {
    var defaults = { q: '', directionId: '', status: '', role: '', category: '', owner: '', from: '', to: '',
      focus: '', dateField: 'updatedAt', sort: 'updatedAt', originPeriod: '' };
    if (!input) return defaults;
    Object.keys(defaults).forEach(function (key) {
      if (typeof input[key] === 'string') defaults[key] = input[key];
    });
    if (!hasOption(FOCUSES, defaults.focus)) defaults.focus = '';
    if (!hasOption(DATES, input.dateField)) defaults.dateField = focusDate(defaults.focus) || 'updatedAt';
    if (!hasOption(SORTS, defaults.sort)) defaults.sort = 'updatedAt';
    if (!validOriginPeriod(defaults.originPeriod)) defaults.originPeriod = '';
    defaults.from = dateKey(defaults.from);
    defaults.to = dateKey(defaults.to);
    return defaults;
  }

  function focusDate(focus) {
    if (focus === 'completed') return 'doneAt';
    if (focus === 'new') return 'createdAt';
    if (focus === 'this-week' || focus === 'overdue') return 'dueDate';
    return '';
  }

  /* 看板带来的筛选替换当前临时视图，已保存的条件留在本机。 */
  v.applyFilter = function (input) {
    filters = cleanFilters(input);
    currentView = '';
    page = 0;
    if (filters.originPeriod) {
      originOpen = true;
      originMode = periodMode(filters.originPeriod);
    }
  };
  v.reset = function () { v.applyFilter(); };
  v.reset();

  function readViews() {
    try {
      var rows = JSON.parse(global.localStorage.getItem(STORAGE_KEY) || '[]');
      if (!Array.isArray(rows)) return [];
      return rows.filter(function (row) {
        return row && typeof row.id === 'string' && row.id && typeof row.name === 'string' && row.name.trim();
      });
    } catch (error) {
      return [];
    }
  }

  function writeViews(views) {
    try {
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(views));
      return true;
    } catch (error) {
      util.toast('无法保存视图，请检查浏览器本地存储');
      return false;
    }
  }

  function invalidDates() {
    return filters.from && filters.to && filters.from > filters.to;
  }

  function dateValue(item, field, lookup) {
    return field === 'originDate' ? lookup.origin(item).date : item[field];
  }

  function matchingRows(state, lookup) {
    if (invalidDates()) return [];
    var q = util.norm(filters.q);
    var staleSince = util.toDateKey(util.addDays(util.today(), -14));
    var week = util.weekRange(util.weekKey());
    var weekStart = util.toDateKey(week.start), weekEnd = util.toDateKey(week.end);
    var directions = Object.create(null);
    state.settings.directions.forEach(function (direction) { directions[direction.id] = direction; });
    return state.items.filter(function (it) {
      if (filters.directionId && it.directionId !== filters.directionId) return false;
      if (filters.status && it.status !== filters.status) return false;
      if (filters.role && it.role !== filters.role) return false;
      if (filters.category && it.category !== filters.category) return false;
      if (filters.owner && it.owner !== filters.owner) return false;
      if (filters.originPeriod && lookup.origin(it)[periodMode(filters.originPeriod)] !== filters.originPeriod) return false;
      if (filters.from || filters.to) {
        var date = dateValue(it, filters.dateField, lookup);
        if (!date || (filters.from && date < filters.from) || (filters.to && date > filters.to)) return false;
      }
      switch (filters.focus) {
        case 'open': if (!model.isOpen(it)) return false; break;
        case 'strategic':
          if (!model.isOpen(it) || !directions[it.directionId] || !directions[it.directionId].strategic) return false;
          break;
        case 'attention': if (!model.needsAttention(it)) return false; break;
        case 'overdue': if (!model.isOverdue(it)) return false; break;
        case 'stale': if (!model.isStale(it, staleSince)) return false; break;
        case 'this-week':
          if (!model.isOpen(it) || !it.dueDate || it.dueDate < weekStart || it.dueDate > weekEnd) return false;
          break;
        case 'completed': if (!it.doneAt) return false; break;
        case 'new': if (!it.createdAt) return false; break;
        case 'missing-value':
          if (it.status !== '已完成' || (it.valueTech && it.valueBiz)) return false;
          break;
      }
      return !q || lookup.search(it).indexOf(q) >= 0;
    }).sort(function (a, b) {
      var x = dateValue(a, filters.sort, lookup), y = dateValue(b, filters.sort, lookup);
      if (!x && !y) return a.id.localeCompare(b.id);
      if (!x) return 1;
      if (!y) return -1;
      if (x === y) return a.id.localeCompare(b.id);
      var order = x < y ? -1 : 1;
      return filters.sort === 'dueDate' ? order : -order;
    });
  }

  function createLookup(state) {
    var lookup = null, items, itemCount, logs, logCount, sources, sourceCount;
    return function () {
      /* 事项编辑会重绘台账。记录替换或新增后重建共有的查阅索引。 */
      if (lookup && state.items === items && state.items.length === itemCount &&
          state.logs === logs && state.logs.length === logCount &&
          state.sources === sources && state.sources.length === sourceCount) return lookup;
      items = state.items;
      itemCount = items.length;
      logs = state.logs;
      logCount = logs.length;
      sources = state.sources;
      sourceCount = sources.length;
      var grouped = model.indexLogs(state);
      var indexedSources = model.indexSources(state);
      var origins = Object.create(null), terms = Object.create(null);
      lookup = {
        logs: grouped,
        sources: indexedSources,
        origin: function (item) {
          if (!origins[item.id]) origins[item.id] = model.itemOrigin(state, item, indexedSources, grouped);
          return origins[item.id];
        },
        search: function (item) {
          if (terms[item.id] === undefined) {
            var texts = (grouped[item.id] || []).map(function (log) { return log.text; });
            terms[item.id] = util.norm([item.id, item.title, item.nextStep, item.valueTech, item.valueBiz].concat(texts).join(' '));
          }
          return terms[item.id];
        }
      };
      return lookup;
    };
  }

  function optionsHTML(options, selected) {
    return options.map(function (option) {
      return '<option value="' + util.esc(option[0]) + '"' + (option[0] === selected ? ' selected' : '') + '>'
        + util.esc(option[1]) + '</option>';
    }).join('');
  }

  function filterSelect(label, key, options, allowUnavailable) {
    var selected = filters[key];
    if (allowUnavailable && selected && !hasOption(options, selected)) {
      options = options.concat([[selected, selected + '（暂无匹配）']]);
    }
    return '<select class="input w-s" aria-label="' + label + '" data-f="' + key + '">'
      + optionsHTML(options, selected) + '</select>';
  }

  function simpleOptions(label, options) {
    return [['', label]].concat(options.map(function (value) { return [value, value]; }));
  }

  function dateFilter(name, label) {
    return '<label class="filter-date">' + label + ' <input class="input" type="date" data-f="' + name + '" value="'
      + util.esc(filters[name]) + '"></label>';
  }

  function viewsHTML(views) {
    var selected = views.find(function (view) { return view.id === currentView; });
    if (!selected) currentView = '';
    var choices = [['', '临时筛选']].concat(views.map(function (view) { return [view.id, view.name]; }));
    return '<div class="filters ledger-saved"><label for="ld-saved">常用视图</label>'
      + '<select id="ld-saved" class="input w-s">' + optionsHTML(choices, currentView) + '</select>'
      + '<input id="ld-view-name" class="input" maxlength="40" aria-label="视图名称" placeholder="视图名称" value="'
      + util.esc(selected ? selected.name : '') + '">'
      + '<button type="button" class="btn" data-act="save-view">保存为新视图</button>'
      + (selected ? '<button type="button" class="btn" data-act="update-view">更新视图</button>'
        + '<button type="button" class="btn" data-act="delete-view">删除视图</button>' : '')
      + '</div>';
  }

  v.render = function (el, params) {
    if (params) v.applyFilter(params);
    var state = store.state, s = state.settings;
    var owners = Object.create(null);
    state.items.forEach(function (it) { if (it.owner) owners[it.owner] = true; });
    var dirs = [['', '全部方向']].concat(s.directions.map(function (direction) { return [direction.id, direction.name]; }));
    el.innerHTML = '<div class="view">'
      + viewsHTML(readViews())
      + '<div class="filters">'
      + '<input class="input w-q" data-f="q" aria-label="搜索台账" placeholder="搜索标题、下一步、进展记录" value="' + util.esc(filters.q) + '">'
      + filterSelect('方向', 'directionId', dirs, true)
      + filterSelect('状态', 'status', simpleOptions('全部状态', s.statuses), true)
      + filterSelect('角色', 'role', simpleOptions('全部角色', s.roles), true)
      + filterSelect('类别', 'category', simpleOptions('全部类别', model.categoryNames(s)), true)
      + filterSelect('负责人', 'owner', simpleOptions('全部负责人', Object.keys(owners).sort()), true)
      + '<span class="spacer"></span><button type="button" class="btn" data-act="new">新建事项</button>'
      + '</div><div class="filters ledger-focus">'
      + filterSelect('常用筛选', 'focus', FOCUSES)
      + filterSelect('日期类型', 'dateField', DATES)
      + dateFilter('from', '起日') + dateFilter('to', '止日')
      + filterSelect('结果排序', 'sort', SORTS)
      + '<button type="button" class="btn" data-act="clear-filters">重置筛选</button>'
      + '<span class="spacer"></span>'
      + '<button type="button" class="btn" data-act="csv">导出筛选结果</button>'
      + '<button type="button" class="btn" data-act="csv-all">导出全部</button>'
      + '</div><details class="ledger-origin" id="ld-origin"' + (originOpen ? ' open' : '') + '>'
      + '<summary>归属概览<span class="muted small" id="ld-origin-current"></span></summary><div id="ld-origin-content"></div></details>'
      + '<div class="card" id="ld-body"></div></div>';
    var root = el.firstChild, box = root.querySelector('#ld-body');
    var overview = root.querySelector('#ld-origin'), getLookup = createLookup(state);
    var currentRows, currentLookup;
    var searchTimer, composing = false;

    function repaint() {
      clearTimeout(searchTimer);
      currentLookup = getLookup();
      currentRows = matchingRows(state, currentLookup);
      paint(box, state, currentRows, currentLookup);
      paintOrigin(overview, currentRows, currentLookup);
    }

    overview.addEventListener('toggle', function () {
      if (el.firstChild !== root) return;
      originOpen = overview.open;
      paintOrigin(overview, currentRows, currentLookup);
    });

    function deferSearch(e) {
      if (e.target.getAttribute('data-f') !== 'q' || composing || e.isComposing) return;
      filters.q = e.target.value;
      page = 0;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        if (el.firstChild === root) repaint();
      }, 100);
    }

    root.addEventListener('compositionstart', function (e) {
      if (e.target.getAttribute('data-f') === 'q') composing = true;
    });
    root.addEventListener('compositionend', function (e) {
      composing = false;
      deferSearch(e);
    });
    root.addEventListener('input', deferSearch);
    root.addEventListener('change', function (e) {
      if (e.target.id === 'ld-saved') {
        var selection = e.target.value;
        var view = readViews().find(function (entry) { return entry.id === selection; });
        clearTimeout(searchTimer);
        if (view) {
          v.applyFilter(view.filters);
          currentView = view.id;
        } else {
          currentView = '';
        }
        v.render(el);
        el.querySelector('#ld-saved').focus();
        return;
      }
      var key = e.target.getAttribute('data-f');
      if (!key) return;
      filters[key] = e.target.value;
      page = 0;
      if (key === 'focus' && !filters.from && !filters.to && focusDate(filters.focus)) {
        filters.dateField = focusDate(filters.focus);
        root.querySelector('[data-f="dateField"]').value = filters.dateField;
      }
      repaint();
    });
    root.addEventListener('click', function (e) {
      var t = e.target;
      while (t && t !== root) {
        if (t.getAttribute) {
          var period = t.getAttribute('data-origin');
          if (period) {
            filters.originPeriod = filters.originPeriod === period ? '' : period;
            page = 0;
            repaint();
            var focusedPeriod = overview.querySelector('[data-origin="' + period + '"]');
            (focusedPeriod || overview.querySelector('summary')).focus();
            return;
          }
          var act = t.getAttribute('data-act');
          if (act) {
            if (act === 'new') VD.app.openItem('');
            if (act === 'csv-all') exportCSV(null, getLookup());
            if (act === 'csv') {
              if (invalidDates()) util.toast('起日不能晚于止日');
              else {
                var lookup = getLookup();
                exportCSV(matchingRows(state, lookup), lookup);
              }
            }
            if (act === 'origin-week' || act === 'origin-month') {
              originMode = act === 'origin-week' ? 'week' : 'month';
              paintOrigin(overview, currentRows, currentLookup);
              overview.querySelector('[data-act="' + act + '"]').focus();
            }
            if (act === 'clear-origin') {
              filters.originPeriod = '';
              page = 0;
              repaint();
              overview.querySelector('summary').focus();
            }
            if (act === 'clear-filters') {
              clearTimeout(searchTimer);
              v.reset();
              v.render(el);
              el.querySelector('[data-f="q"]').focus();
            }
            if (act === 'ledger-prev' || act === 'ledger-next') {
              page += act === 'ledger-prev' ? -1 : 1;
              repaint();
              var next = box.querySelector('[data-act="' + act + '"]:not(:disabled)') || box.querySelector('.ledger-count');
              next.focus();
            }
            if (act === 'save-view' || act === 'update-view' || act === 'delete-view') {
              var input = root.querySelector('#ld-view-name'), name = input.value.trim();
              if (updateViews(act, name)) {
                clearTimeout(searchTimer);
                v.render(el);
                el.querySelector('#ld-saved').focus();
              } else if (act !== 'delete-view') {
                input.focus();
              }
            }
            return;
          }
          var id = t.getAttribute('data-id');
          if (id) { VD.app.openItem(id); return; }
        }
        t = t.parentNode;
      }
    });
    repaint();
  };

  function updateViews(action, name) {
    var views = readViews();
    var index = views.findIndex(function (view) { return view.id === currentView; });
    if (action === 'delete-view') {
      if (index < 0 || !global.confirm('删除视图「' + views[index].name + '」？')) return false;
      views.splice(index, 1);
      if (!writeViews(views)) return false;
      currentView = '';
      util.toast('已删除视图');
      return true;
    }
    if (action === 'update-view' && index < 0) {
      util.toast('该视图已不存在');
      return false;
    }
    if (!name || name.length > 40) { util.toast('请输入 1 至 40 字的视图名称'); return false; }
    if (invalidDates()) { util.toast('起日不能晚于止日'); return false; }
    if (views.some(function (view, i) { return view.name === name && (action !== 'update-view' || i !== index); })) {
      util.toast('已有同名视图，请修改名称或选择该视图更新');
      return false;
    }
    var id = action === 'update-view' ? views[index].id : Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    var entry = { id: id, name: name, filters: cleanFilters(filters) };
    if (action === 'update-view') views[index] = entry;
    else views.push(entry);
    if (!writeViews(views)) return false;
    currentView = id;
    util.toast(action === 'update-view' ? '已更新视图' : '已保存视图');
    return true;
  }

  function originSource(origin) {
    return origin.basis + (origin.sourceName ? '（' + origin.sourceName + '）' : '');
  }

  function weekDates(key) {
    var range = util.weekRange(key);
    return range ? util.toDateKey(range.start) + ' 至 ' + util.toDateKey(range.end) : '';
  }

  function paintOrigin(overview, list, lookup) {
    var active = filters.originPeriod;
    overview.querySelector('#ld-origin-current').textContent = active ? '　已筛选 ' + active : '';
    if (!overview.open) return;
    var counts = Object.create(null), unknown = 0;
    list.forEach(function (item) {
      var key = lookup.origin(item)[originMode];
      if (key) counts[key] = (counts[key] || 0) + 1;
      else unknown++;
    });
    var groups = Object.keys(counts).sort().reverse();
    var totals = groups.map(function (key) {
      return '<button type="button" class="btn btn-sm" data-origin="' + util.esc(key) + '" aria-pressed="' + (active === key) + '"'
        + (originMode === 'week' ? ' title="' + util.esc(weekDates(key)) + '"' : '')
        + '>' + util.esc(key) + ' <span>' + counts[key] + ' 件</span></button>';
    }).join('');
    overview.querySelector('#ld-origin-content').innerHTML = '<div class="ledger-origin-tools">'
      + '<div class="seg-toggle" role="group" aria-label="归属汇总单位">'
      + '<button type="button" data-act="origin-week" aria-pressed="' + (originMode === 'week') + '"' + (originMode === 'week' ? ' class="on"' : '') + '>按周</button>'
      + '<button type="button" data-act="origin-month" aria-pressed="' + (originMode === 'month') + '"' + (originMode === 'month' ? ' class="on"' : '') + '>按月</button></div>'
      + '<span class="muted small" role="status">当前筛选共 ' + list.length + ' 件，含未显示页</span>'
      + (active ? '<button type="button" class="text-button" data-act="clear-origin">取消归属筛选</button>' : '')
      + '</div><div class="ledger-origin-groups">' + (totals || '<span class="muted small">没有可汇总的归属日期</span>')
      + (unknown ? '<span class="muted small">日期未知 ' + unknown + ' 件</span>' : '') + '</div>';
  }

  function originCell(origin) {
    if (!origin.date) return '<td class="ledger-origin-cell nowrap muted">—</td>';
    return '<td class="ledger-origin-cell nowrap" title="' + util.esc(weekDates(origin.week) + ' · ' + originSource(origin)) + '">'
      + util.esc(origin.week) + '<span class="muted small">' + util.esc(origin.date) + '</span></td>';
  }

  function paint(box, state, list, lookup) {
    var pageCount = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    page = Math.max(0, Math.min(page, pageCount - 1));
    var start = page * PAGE_SIZE, end = Math.min(list.length, start + PAGE_SIZE);
    var pager = pageCount <= 1 ? '' : '<div class="ledger-pager">'
      + '<button type="button" class="btn btn-sm" data-act="ledger-prev"' + (page === 0 ? ' disabled' : '') + '>上一页</button>'
      + '<span class="small muted">第 ' + (page + 1) + ' / ' + pageCount + ' 页 · ' + (start + 1) + '–' + end + ' 件</span>'
      + '<button type="button" class="btn btn-sm" data-act="ledger-next"' + (page === pageCount - 1 ? ' disabled' : '') + '>下一页</button></div>';
    var body;
    if (!list.length) {
      body = '<div class="empty">' + (invalidDates() ? '起日不能晚于止日，请调整日期范围' : '没有符合条件的事项') + '</div>';
    } else {
      var dateField = filters.dateField, extraDate = dateField === 'createdAt' || dateField === 'doneAt';
      body = '<div class="table-wrap"><table class="table"><thead><tr>'
        + '<th>编号</th><th>标题</th><th>所属周</th><th>方向</th><th>角色</th><th>类别</th><th>状态</th><th>负责人</th><th>下一步</th><th>截止</th>'
        + (extraDate ? '<th>' + (dateField === 'createdAt' ? '创建' : '完成') + '</th>' : '')
        + '<th>更新</th></tr></thead><tbody>' + list.slice(start, end).map(function (it) {
          var dir = model.dir(state, it.directionId);
          return '<tr data-id="' + util.esc(it.id) + '">'
            + '<td class="nowrap muted">' + util.esc(it.id) + '</td>'
            + '<td class="t-title"><button type="button" class="text-button ledger-item-link">' + util.esc(it.title) + '</button></td>'
            + originCell(lookup.origin(it))
            + '<td class="nowrap"><span class="dir-cell"><i class="dot" style="background:' + dir.color + '"></i>' + util.esc(dir.name) + '</span></td>'
            + '<td class="nowrap muted">' + util.esc(it.role) + '</td>'
            + '<td class="nowrap muted">' + util.esc(it.category) + '</td>'
            + '<td class="nowrap"><span class="badge st-' + ui.statusKey(it.status) + '">' + util.esc(it.status) + '</span>' + ui.dueHTML(it) + '</td>'
            + '<td class="nowrap muted">' + util.esc(it.owner || '') + '</td>'
            + '<td class="muted">' + util.esc(it.nextStep) + '</td>'
            + '<td class="nowrap muted">' + util.esc(it.dueDate || '') + '</td>'
            + (extraDate ? '<td class="nowrap muted">' + util.esc(it[dateField]) + '</td>' : '')
            + '<td class="nowrap muted">' + util.esc(it.updatedAt) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    box.innerHTML = '<div class="card-head ledger-results"><h3 class="ledger-count" tabindex="-1" aria-live="polite">共 '
      + list.length + ' 件' + (list.length !== state.items.length ? '（全部 ' + state.items.length + ' 件）' : '') + '</h3>'
      + pager + '</div>' + body;
  }

  v.exportCSV = function () { exportCSV(); };

  function exportCSV(filtered, lookup) {
    var state = store.state;
    var list = filtered || state.items;
    lookup = lookup || createLookup(state)();
    var head = ['编号', '标题', '方向', '角色', '类别', '状态', '下一步', '截止日期', '负责人', '创建日期', '完成日期', '科技价值', '业务增量', '进展记录数', '来源文件',
      '所属周', '归属日期', '归属月份', '归属来源'];
    var body = list.map(function (it) {
      var origin = lookup.origin(it);
      return [it.id, it.title, model.dir(state, it.directionId).name, it.role, it.category, it.status, it.nextStep, it.dueDate, it.owner,
        it.createdAt, it.doneAt, it.valueTech, it.valueBiz, (lookup.logs[it.id] || []).length,
        (it.sourceIds || []).map(function (sid) {
          var source = lookup.sources[sid];
          return source ? source.name || '' : '';
        }).join('、'), origin.week, origin.date, origin.month, originSource(origin)];
    });
    util.download('事项台账_' + (filtered ? '筛选_' : '') + util.nowKey() + '.csv', util.toCSV([head].concat(body)), 'text/csv');
  }
})(typeof window !== 'undefined' ? window : globalThis);
