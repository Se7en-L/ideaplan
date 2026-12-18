/* 应用外壳：顶栏、页签切换、周切换、事项抽屉 */
(function (global) {
  'use strict';
  var VD = global.VD;
  var util = VD.util, model = VD.model, store = VD.store, ui = VD.ui;

  var TABS = [
    { id: 'dashboard', label: '方向看板' },
    { id: 'stats', label: '月度统计' },
    { id: 'value', label: '价值档案' },
    { id: 'importer', label: '导入' },
    { id: 'workflow', label: '任务与自动导入' },
    { id: 'ledger', label: '事项台账' },
    { id: 'review', label: '周复盘' },
    { id: 'settings', label: '设置' }
  ];
  var app = (VD.app = { week: util.weekKey(), current: 'dashboard', params: null });
  var drawerId = null, drawerBaseline = null;

  app.start = function () {
    /* 数据在文件里时要先向本地数据服务加载，所以先放一句提示，加载完再画页面 */
    if (/^https?:$/.test(location.protocol)) document.getElementById('view').innerHTML = '<div class="loading">正在读取数据…</div>';
    store.init(boot);
  };

  function boot() {
    var id = (location.hash || '').replace('#', '');
    if (VD.views[id]) app.current = id;
    renderTopbar();
    show();
    if (!store.available && (!VD.sync || VD.sync.mode !== 'server')) util.toast('浏览器不允许保存数据，刷新后会丢失，请及时在设置里导出备份');
    document.getElementById('topbar').addEventListener('click', onTopbarClick);
    document.getElementById('drawer-root').addEventListener('click', onDrawerClick);
    document.getElementById('drawer-root').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target.id === 'd-log') { e.preventDefault(); addLog(); }
    });
    global.addEventListener('hashchange', function () {
      var h = (location.hash || '').replace('#', '');
      if (VD.views[h] && h !== app.current) { app.current = h; renderTopbar(); show(); }
    });
    global.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') app.closeDrawer();
    });
  };

  /* ---------- 顶栏与页签 ---------- */
  function onTopbarClick(e) {
    var t = e.target;
    while (t && t.id !== 'topbar') {
      if (t.getAttribute) {
        var act = t.getAttribute('data-sync');
        if (act && VD.sync) { VD.sync.onAct(act); return; }
        var tab = t.getAttribute('data-tab');
        if (tab) { app.navigate(tab); return; }
        var w = t.getAttribute('data-week');
        if (w) {
          app.setWeek(+w === 0 ? util.weekKey() : util.weekKey(util.addDays(util.weekStart(app.week), 7 * (+w))));
          return;
        }
      }
      t = t.parentNode;
    }
  }

  function renderTopbar() {
    var h = '<div class="brand"><span class="brand-mark"></span><span class="brand-name">数字化工作台</span></div>'
      + '<nav class="tabs" aria-label="工作台页面">' + TABS.map(function (t) {
        var selected = t.id === app.current;
        return '<button class="tab' + (selected ? ' active' : '') + '" data-tab="' + t.id + '"'
          + (selected ? ' aria-current="page"' : '') + '>' + t.label + '</button>';
      }).join('') + '</nav>'
      + '<div class="top-right"><div class="weeknav" id="weeknav"></div>'
      + (store.state.demo ? '<span class="pill-demo" title="当前是演示数据，在设置里可以清空">演示数据</span>' : '')
      + '<span id="sync-pill"></span>'
      + '</div>';
    document.getElementById('topbar').innerHTML = h;
    if (VD.sync) VD.sync.render();
    var box = document.getElementById('weeknav');
    if (app.current !== 'dashboard' && app.current !== 'review') return;
    var cur = util.weekKey();
    box.innerHTML = '<button class="wn-btn" data-week="-1" title="上一周">‹</button>'
      + '<span class="wn-label">' + util.weekLabel(app.week) + (app.week === cur ? ' · 本周' : '') + '</span>'
      + '<button class="wn-btn" data-week="1" title="下一周">›</button>'
      + (app.week !== cur ? '<button class="wn-today" data-week="0">回到本周</button>' : '');
  }

  function show() {
    VD.views[app.current].render(document.getElementById('view'), app.params);
    app.params = null;
    global.scrollTo(0, 0);
  }

  app.refresh = function () { renderTopbar(); show(); };

  app.canRefreshForAutomation = function () {
    var drawer = document.getElementById('drawer-root'), active = document.activeElement;
    var view = VD.views[app.current];
    return drawer && !drawer.firstChild
      && !(active && (active.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName)))
      && (!view.canRefreshForAutomation || view.canRefreshForAutomation());
  };

  app.refreshAutomation = function () {
    renderTopbar();
    if (app.current !== 'workflow') VD.views[app.current].render(document.getElementById('view'));
  };

  app.setWeek = function (week) {
    if (week === app.week) return;
    var start = util.weekStart(week);
    if (!start || util.weekKey(start) !== week) return;
    app.week = week;
    app.refresh();
  };

  app.navigate = function (id, params) {
    app.params = params || null;
    if (app.current === id) { app.refresh(); return; }
    location.hash = id;
  };

  /* ---------- 事项抽屉 ---------- */
  app.openItem = function (id) {
    var item = id ? model.itemById(store.state, id) : null;
    if (id && !item) return;
    renderDrawer(item);
  };

  app.closeDrawer = function () {
    drawerId = null;
    drawerBaseline = null;
    var drawer = document.getElementById('drawer-root');
    if (drawer) drawer.innerHTML = '';
  };

  app.resetDrafts = function () {
    app.closeDrawer();
    app.params = null;
    Object.keys(VD.views).forEach(function (name) {
      if (VD.views[name].reset) VD.views[name].reset();
    });
  };

  function byId(a, b) { return a.id < b.id ? -1 : 1; }

  function renderDrawer(item, draft) {
    var state = store.state, s = state.settings;
    var isNew = !item;
    var it = item || model.newItem(state);
    if (draft && item) {
      it = {};
      Object.keys(item).forEach(function (key) { it[key] = item[key]; });
      Object.keys(draft).forEach(function (key) { it[key] = draft[key]; });
    }
    drawerId = item ? item.id : null;
    var itemLogs = Object.create(null);
    itemLogs[it.id] = model.logsOf(state, it.id);
    var logs = itemLogs[it.id].slice().sort(function (a, b) {
      return a.date < b.date ? 1 : a.date > b.date ? -1 : b.at - a.at;
    });
    var others = state.items.filter(function (x) { return x.id !== it.id; }).sort(byId);
    var sources = model.indexSources(state);
    var srcNames = (it.sourceIds || []).map(function (sid) {
      var x = sources[sid];
      return x ? x.name : '';
    }).filter(Boolean);
    var h = '<div class="backdrop" data-act="close"></div><div class="drawer" role="dialog">'
      + '<div class="drawer-head"><h2>' + (isNew ? '新建事项' : it.id + ' · 详情') + '</h2>'
      + '<button class="close" data-act="close" title="关闭（Esc）">×</button></div>'
      + '<div class="field"><label>标题</label><input class="input" id="d-title" value="' + util.esc(it.title) + '"></div>'
      + '<div class="form-row">'
      + '<div class="field"><label>方向</label><select class="input" id="d-dir">' + ui.dirOptions(state, it.directionId) + '</select></div>'
      + '<div class="field"><label>角色</label><select class="input" id="d-role">' + ui.options(s.roles, it.role) + '</select></div>'
      + '</div>'
      + '<div class="form-row">'
      + '<div class="field"><label>类别</label><select class="input" id="d-cat">' + ui.categoryOptions(state, it.category) + '</select></div>'
      + '<div class="field"><label>状态</label><select class="input" id="d-status">' + ui.options(s.statuses, it.status) + '</select></div>'
      + '</div>'
      + '<div class="field"><label for="d-next">下一步</label><textarea class="input" id="d-next" rows="2">\n' + util.esc(it.nextStep) + '</textarea></div>'
      + '<div class="form-row">'
      + '<div class="field"><label>截止日期</label><input class="input" id="d-due" type="date" value="' + util.esc(it.dueDate) + '"></div>'
      + '<div class="field"><label>负责人</label><input class="input" id="d-owner" value="' + util.esc(it.owner) + '"></div>'
      + '</div>'
      + '<div class="form-row">'
      + '<div class="field"><label>科技价值</label><textarea class="input" id="d-vt" rows="2" placeholder="用了什么技术，解决了什么问题">' + util.esc(it.valueTech) + '</textarea></div>'
      + '<div class="field"><label>业务增量</label><textarea class="input" id="d-vb" rows="2" placeholder="带来的业务收益，尽量带数字">' + util.esc(it.valueBiz) + '</textarea></div>'
      + '</div>'
      + '<div class="drawer-actions"><button class="btn btn-primary" data-act="save">保存</button>';
    if (!isNew) {
      h += '<button class="btn" data-act="toggle-done">' + (model.isOpen(item) ? '保存并完成' : '保存并恢复进行中') + '</button>'
        + '<span class="right"><button class="btn btn-danger" data-act="delete">删除</button></span>';
    }
    h += '</div>';
    if (!isNew) {
      h += '<div class="section-title">价值档案</div><button class="btn" data-act="open-value">查看或编辑档案</button>';
      h += originHTML(model.itemOrigin(state, it, sources, itemLogs), it);
      h += '<div class="section-title">进展记录（' + logs.length + '）</div>';
      h += logs.length
        ? '<ul class="logs">' + logs.map(function (l) {
          var src = l.sourceId ? sources[l.sourceId] : null;
          return '<li><div class="meta">' + util.esc(l.date) + (src ? ' · 来自 ' + util.esc(src.name) : '')
            + '<span class="del" data-log="' + util.esc(l.id) + '" title="删除这条记录">删除</span></div>'
            + '<div>' + util.esc(l.text).replace(/\n/g, '<br>') + '</div></li>';
        }).join('') + '</ul>'
        : '<p class="muted small">还没有进展记录</p>';
      h += '<div class="log-add"><input class="input" id="d-log" placeholder="记一条进展，回车添加"><button class="btn" data-act="add-log">添加</button></div>';
      if (srcNames.length) h += '<div class="section-title">来源文件</div><p class="muted small">' + util.esc(srcNames.join('、')) + '</p>';
      if (others.length) {
        h += '<div class="section-title">合并</div>'
          + '<p class="muted small">如果这件事和另一件事重复了，可以合并过去。进展、沟通记录、来源和价值档案会转到目标事项，本事项随后删除。</p>'
          + '<div class="log-add"><select class="input" id="d-merge">'
          + others.map(function (x) { return '<option value="' + x.id + '">' + util.esc(x.id + ' · ' + x.title) + '</option>'; }).join('')
          + '</select><button class="btn" data-act="merge">合并过去</button></div>';
      }
    }
    h += '</div>';
    document.getElementById('drawer-root').innerHTML = h;
    if (!draft) drawerBaseline = readForm();
  }

  function originHTML(origin, item) {
    var range = origin.week && util.weekLabel(origin.week);
    return '<div class="section-title">所属周</div><div id="item-origin" class="small">'
      + (origin.week ? '<b>' + util.esc(origin.week) + '</b> <span class="muted">（' + util.esc(range) + '）</span>'
        + '<div class="muted">归属日期 ' + util.esc(origin.date) + ' · ' + util.esc(origin.basis)
        + (origin.sourceName ? ' · ' + util.esc(origin.sourceName) : '') + '</div>'
        : '<span class="muted">缺少可用的归属日期</span>')
      + (item.createdAt ? '<div id="item-created-at" class="muted">创建时间 ' + util.esc(util.createdTimeLabel(item)) + '</div>' : '')
      + '</div>';
  }

  function readForm() {
    function g(id) { var x = document.getElementById(id); return x ? x.value : ''; }
    return {
      title: g('d-title'),
      directionId: g('d-dir'),
      role: g('d-role'),
      category: g('d-cat'),
      status: g('d-status'),
      nextStep: g('d-next'),
      dueDate: g('d-due'),
      owner: g('d-owner'),
      valueTech: g('d-vt'),
      valueBiz: g('d-vb')
    };
  }

  function currentItem() { return drawerId ? model.itemById(store.state, drawerId) : null; }

  function saveItem(status, message) {
    var state = store.state, f = readForm();
    ['title', 'nextStep', 'owner', 'valueTech', 'valueBiz'].forEach(function (key) {
      f[key] = f[key].trim();
    });
    if (!f.title) { util.toast('请填写标题'); return; }
    var item = currentItem();
    if (item) {
      Object.keys(f).forEach(function (k) { item[k] = f[k]; });
    } else {
      item = model.createItem(state, f);
    }
    model.setStatus(state, item, status || f.status);
    store.save();
    app.closeDrawer();
    app.refresh();
    util.toast(message || '已保存');
  }

  function addLog() {
    var item = currentItem();
    var input = document.getElementById('d-log');
    if (!item || !input) return;
    var text = input.value.trim();
    if (!text) { util.toast('先写点内容'); return; }
    var draft = readForm();
    model.appendLog(store.state, item, text);
    store.save();
    renderDrawer(item, draft);
  }

  function onDrawerClick(e) {
    var t = e.target, act = null, logId = null;
    while (t && t.id !== 'drawer-root') {
      if (t.getAttribute) {
        act = t.getAttribute('data-act');
        logId = t.getAttribute('data-log');
        if (act || logId) break;
      }
      t = t.parentNode;
    }
    var state = store.state, item = currentItem();
    if (logId) {
      var draft = item && readForm(), logInput = document.getElementById('d-log');
      var logText = logInput ? logInput.value : '';
      state.logs = state.logs.filter(function (l) { return l.id !== logId; });
      store.save();
      if (item) {
        renderDrawer(item, draft);
        document.getElementById('d-log').value = logText;
      }
      return;
    }
    if (!act) return;
    if (act === 'close') { app.closeDrawer(); return; }
    if (act === 'save') { saveItem(); return; }
    if (!item) return;
    if (act === 'toggle-done') {
      var closing = model.isOpen(item);
      saveItem(closing ? '已完成' : '进行中', closing ? '已保存并标记完成' : '已保存并恢复进行中');
    } else if (act === 'open-value') {
      var form = readForm();
      var hasDraft = drawerBaseline && Object.keys(form).some(function (key) { return form[key] !== drawerBaseline[key]; })
        || document.getElementById('d-log').value.trim();
      if (hasDraft && !global.confirm('详情中有未保存的内容。离开并打开价值档案？')) return;
      app.closeDrawer();
      app.navigate('value', { itemId: item.id });
    } else if (act === 'delete') {
      if (!global.confirm('删除「' + item.title + '」？它的进展记录和价值档案会一起删除。')) return;
      model.deleteItem(state, item.id);
      store.save();
      app.closeDrawer();
      app.refresh();
      util.toast('已删除');
    } else if (act === 'add-log') {
      addLog();
    } else if (act === 'merge') {
      var sel = document.getElementById('d-merge');
      var to = sel ? model.itemById(state, sel.value) : null;
      if (!to) return;
      if (!global.confirm('把「' + item.title + '」合并到「' + to.title + '」？本事项随后删除。')) return;
      model.mergeInto(state, item.id, to.id);
      store.save();
      app.closeDrawer();
      app.refresh();
      util.toast('已合并');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', app.start);
  } else {
    app.start();
  }
})(typeof window !== 'undefined' ? window : globalThis);
