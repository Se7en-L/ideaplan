/* 视图：事项台账。全部事项的列表，可筛选、搜索，点开可编辑 */
(function (global) {
  'use strict';
  var VD = global.VD;
  var util = VD.util, model = VD.model, store = VD.store, ui = VD.ui;
  var v = (VD.views = VD.views || {}).ledger = {};
  var filters;

  /* 从别的页面带条件跳转过来时调用，会重置其他筛选 */
  v.applyFilter = function (f) {
    filters = { q: '', directionId: '', status: '', role: '', category: '', owner: '', from: '', to: '', focus: '' };
    if (f) {
      Object.keys(f).forEach(function (k) { filters[k] = f[k]; });
    }
  };
  v.reset = function () { v.applyFilter(); };
  v.reset();

  function rows(state) {
    var q = util.norm(filters.q);
    var logs = q ? model.indexLogs(state) : null;
    var staleSince = util.toDateKey(util.addDays(util.today(), -14));
    var week = util.weekRange(util.weekKey());
    var weekStart = util.toDateKey(week.start), weekEnd = util.toDateKey(week.end);
    return state.items.filter(function (it) {
      if (filters.directionId && it.directionId !== filters.directionId) return false;
      if (filters.status && it.status !== filters.status) return false;
      if (filters.role && it.role !== filters.role) return false;
      if (filters.category && it.category !== filters.category) return false;
      if (filters.owner && it.owner !== filters.owner) return false;
      if (filters.from && (!it.updatedAt || it.updatedAt < filters.from)) return false;
      if (filters.to && (!it.updatedAt || it.updatedAt > filters.to)) return false;
      if (filters.focus === 'attention' && !model.needsAttention(it)) return false;
      if (filters.focus === 'overdue' && !model.isOverdue(it)) return false;
      if (filters.focus === 'stale' && !(model.isOpen(it) && it.updatedAt && it.updatedAt < staleSince)) return false;
      if (filters.focus === 'this-week' && !(model.isOpen(it) && it.dueDate && it.dueDate >= weekStart && it.dueDate <= weekEnd)) return false;
      if (filters.focus === 'missing-value' && !(it.status === '已完成' && (!it.valueTech || !it.valueBiz))) return false;
      if (q) {
        var hay = util.norm(it.id + ' ' + it.title + ' ' + it.nextStep + ' ' + it.valueTech + ' ' + it.valueBiz + ' '
          + (logs[it.id] || []).map(function (l) { return l.text; }).join(' '));
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    }).sort(function (a, b) {
      return a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0;
    });
  }

  v.render = function (el, params) {
    if (params) v.applyFilter(params);
    var state = store.state, s = state.settings;
    var owners = Object.create(null);
    state.items.forEach(function (it) { if (it.owner) owners[it.owner] = true; });
    var opt = function (label, key, list) {
      return '<select class="input w-s" data-f="' + key + '"><option value="">' + label + '</option>'
        + ui.options(list, filters[key]) + '</select>';
    };
    var dirOpt = '<select class="input w-s" data-f="directionId"><option value="">全部方向</option>'
      + state.settings.directions.map(function (d) {
        return '<option value="' + d.id + '"' + (d.id === filters.directionId ? ' selected' : '') + '>' + util.esc(d.name) + '</option>';
      }).join('') + '</select>';
    var views = [
      { id: '', name: '全部事项' }, { id: 'attention', name: '需要协调' }, { id: 'this-week', name: '本周到期' },
      { id: 'overdue', name: '已逾期' }, { id: 'stale', name: '超过两周未更新' },
      { id: 'missing-value', name: '已完成且缺价值描述' }
    ];
    function dateFilter(name, label) {
      return '<label class="filter-date">' + label + ' <input class="input" type="date" data-f="' + name + '" value="'
        + util.esc(filters[name]) + '"></label>';
    }
    el.innerHTML = '<div class="view">'
      + '<div class="filters">'
      + '<input class="input w-q" data-f="q" placeholder="搜索标题、下一步、进展记录" value="' + util.esc(filters.q) + '">'
      + dirOpt + opt('全部状态', 'status', s.statuses) + opt('全部角色', 'role', s.roles) + opt('全部类别', 'category', model.categoryNames(s))
      + opt('全部负责人', 'owner', Object.keys(owners).sort())
      + '<span class="spacer"></span>'
      + '<button class="btn" data-act="new">新建事项</button>'
      + '</div><div class="filters ledger-focus">'
      + '<select class="input w-s" data-f="focus" aria-label="常用筛选">' + views.map(function (view) {
        return '<option value="' + view.id + '"' + (view.id === filters.focus ? ' selected' : '') + '>' + view.name + '</option>';
      }).join('') + '</select>'
      + dateFilter('from', '更新起日') + dateFilter('to', '更新止日')
      + '<button class="btn" data-act="clear-filters">重置筛选</button>'
      + '<span class="spacer"></span>'
      + '<button class="btn" data-act="csv">导出筛选结果</button>'
      + '<button class="btn" data-act="csv-all">导出全部</button>'
      + '</div>'
      + '<div class="card" id="ld-body"></div></div>';
    var root = el.firstChild;
    paint();
    root.addEventListener('input', function (e) {
      var f = e.target.getAttribute && e.target.getAttribute('data-f');
      if (f === 'q') { filters.q = e.target.value; paint(); }
    });
    root.addEventListener('change', function (e) {
      var f = e.target.getAttribute && e.target.getAttribute('data-f');
      if (f) { filters[f] = e.target.value; paint(); }
    });
    root.addEventListener('click', function (e) {
      var t = e.target;
      while (t && t !== root) {
        if (t.getAttribute) {
          var act = t.getAttribute('data-act');
          if (act) {
            if (act === 'new') VD.app.openItem('');
            if (act === 'csv') exportCSV(true);
            if (act === 'csv-all') exportCSV();
            if (act === 'clear-filters') { v.reset(); v.render(el); }
            return;
          }
          var id = t.getAttribute('data-id');
          if (id) { VD.app.openItem(id); return; }
        }
        t = t.parentNode;
      }
    });
  };

  function paint() {
    var state = store.state, box = document.getElementById('ld-body');
    if (!box) return;
    var list = rows(state);
    var body;
    if (!list.length) {
      body = '<div class="empty">没有符合条件的事项</div>';
    } else {
      body = '<div class="table-wrap"><table class="table"><thead><tr>'
        + '<th>编号</th><th>标题</th><th>方向</th><th>角色</th><th>类别</th><th>状态</th><th>负责人</th><th>下一步</th><th>截止</th><th>更新</th>'
        + '</tr></thead><tbody>' + list.map(function (it) {
          var dir = model.dir(state, it.directionId);
          return '<tr data-id="' + it.id + '">'
            + '<td class="nowrap muted">' + it.id + '</td>'
            + '<td class="t-title">' + util.esc(it.title) + '</td>'
            + '<td class="nowrap"><span class="dir-cell"><i class="dot" style="background:' + dir.color + '"></i>' + util.esc(dir.name) + '</span></td>'
            + '<td class="nowrap muted">' + util.esc(it.role) + '</td>'
            + '<td class="nowrap muted">' + util.esc(it.category) + '</td>'
            + '<td class="nowrap"><span class="badge st-' + ui.statusKey(it.status) + '">' + util.esc(it.status) + '</span>' + ui.dueHTML(it) + '</td>'
            + '<td class="nowrap muted">' + util.esc(it.owner || '') + '</td>'
            + '<td class="muted">' + util.esc(it.nextStep) + '</td>'
            + '<td class="nowrap muted">' + util.esc(it.dueDate || '') + '</td>'
            + '<td class="nowrap muted">' + util.esc(it.updatedAt) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    box.innerHTML = '<div class="card-head"><h3>共 ' + list.length + ' 件' + (list.length !== state.items.length ? '（全部 ' + state.items.length + ' 件）' : '') + '</h3></div>' + body;
  }

  v.exportCSV = exportCSV;

  function exportCSV(filtered) {
    var state = store.state;
    var list = filtered ? rows(state) : state.items;
    var logs = model.indexLogs(state);
    var sources = Object.create(null);
    state.sources.forEach(function (source) { sources[source.id] = source.name; });
    var head = ['编号', '标题', '方向', '角色', '类别', '状态', '下一步', '截止日期', '负责人', '创建日期', '完成日期', '科技价值', '业务增量', '进展记录数', '来源文件'];
    var body = list.map(function (it) {
      return [it.id, it.title, model.dir(state, it.directionId).name, it.role, it.category, it.status, it.nextStep, it.dueDate, it.owner,
        it.createdAt, it.doneAt, it.valueTech, it.valueBiz, (logs[it.id] || []).length,
        (it.sourceIds || []).map(function (sid) {
          return sources[sid] || '';
        }).join('、')];
    });
    util.download('事项台账_' + (filtered ? '筛选_' : '') + util.nowKey() + '.csv', util.toCSV([head].concat(body)), 'text/csv');
  }
})(typeof window !== 'undefined' ? window : globalThis);
