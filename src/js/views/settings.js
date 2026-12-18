/* 视图：设置。口径、类别、方向、给爱工作的提示词、数据（存储位置、备份、查看与修改） */
(function (global) {
  'use strict';
  var VD = global.VD;
  var util = VD.util, model = VD.model, store = VD.store, ui = VD.ui;
  var v = (VD.views = VD.views || {}).settings = {};

  var adding = null;       /* 'cat' 或 'dir'：正在展开哪个新增表单 */
  var removing = null;     /* { kind, key }：哪一行正在选"移到哪里"，key 是类别名或方向编号 */
  var editingData = false; /* 是否展开数据的查看与编辑 */
  var promptRange = null;

  v.render = function (el) {
    el.innerHTML = '<div class="view">' + html() + '</div>';
    bind(el.firstChild);
  };
  v.canRefreshForAutomation = function () { return !adding && !removing && !editingData; };

  /* 只重画设置页，不回到页面顶部。展开表单、增删行之后用它 */
  function repaint() {
    v.render(document.getElementById('view'));
  }
  function val(id) {
    var x = document.getElementById(id);
    return x ? x.value : '';
  }
  function focus(id) {
    var x = document.getElementById(id);
    if (x) x.focus();
  }
  function countItems(test) {
    var n = 0;
    store.state.items.forEach(function (it) { if (test(it)) n++; });
    return n;
  }

  function html() {
    var s = store.state.settings;
    return rulesHTML(s) + catCardHTML(s) + dirCardHTML(s) + promptHTML() + dataHTML();
  }

  /* ---------- 口径 ---------- */
  function rulesHTML(s) {
    var names = model.categoryNames(s);
    return '<div class="card" id="s-rules"><div class="card-head"><h3>口径</h3></div>'
      + '<div class="form-row" style="align-items:flex-end">'
      + '<div class="field" style="flex:none;max-width:220px"><label>高价值占比目标（%）</label>'
      + '<input class="input" id="s-target" type="number" min="0" max="100" value="' + s.targetShare + '"></div>'
      + '<div class="field"><label>新建事项的默认类别 · 战略方向</label>'
      + '<select class="input" data-k="defaultCategoryStrategic">' + ui.options(names, s.defaultCategoryStrategic) + '</select></div>'
      + '<div class="field"><label>新建事项的默认类别 · 非战略</label>'
      + '<select class="input" data-k="defaultCategoryOther">' + ui.options(names, s.defaultCategoryOther) + '</select></div>'
      + '</div>'
      + '<p class="muted small">高价值 = 投入在勾选了"算高价值"的方向上的部分。这些方向的投入加起来达到目标比例，算本周达标。</p>'
      + '<p class="muted small">导入时先按记录类型、再按类别关键词预填类别，都没命中时用上面的默认类别。</p>'
      + '</div>';
  }

  /* ---------- 类别 ---------- */
  function catCardHTML(s) {
    var used = {};
    store.state.items.forEach(function (it) { used[it.category] = (used[it.category] || 0) + 1; });
    var rows = s.categories.map(function (c) {
      var n = used[c.name] || 0;
      var nm = util.esc(c.name);
      var isDefault = s.defaultCategoryStrategic === c.name || s.defaultCategoryOther === c.name;
      var asking = !!(removing && removing.kind === 'cat' && removing.key === c.name);
      var attrs = ' data-name="' + nm + '"';
      return '<tr>'
        + '<td style="width:190px"><input class="input" data-ck="name"' + attrs + ' value="' + nm + '">'
        + '<div class="muted small row-note">' + n + ' 件事' + (isDefault ? ' · 是默认类别' : '') + '</div></td>'
        + '<td><input class="input" data-ck="keywords"' + attrs + ' value="' + util.esc((c.keywords || []).join('，')) + '" placeholder="导入时用来预填类别"></td>'
        + '<td style="width:190px"><input class="input" data-ck="types"' + attrs + ' value="' + util.esc((c.types || []).join('，')) + '" placeholder="如：会议"></td>'
        + '<td style="width:110px;text-align:center"><input type="checkbox" data-ck="support"' + attrs + (c.support ? ' checked' : '') + '></td>'
        + '<td style="width:80px">' + (asking ? '' : '<button class="btn btn-sm btn-danger" data-act="del-cat"' + attrs + '>删除</button>') + '</td>'
        + '</tr>'
        + (asking
          ? '<tr class="move-row"><td colspan="5">这个类别下有 ' + n + ' 件事。删除时把它们移到：'
            + '<select class="input" id="move-target">'
            + ui.options(s.categories.filter(function (x) { return x.name !== c.name; }).map(function (x) { return x.name; }))
            + '</select><button class="btn btn-sm btn-danger" data-act="confirm-del-cat"' + attrs + '>移动并删除</button> '
            + '<button class="btn btn-sm" data-act="cancel-del">取消</button></td></tr>'
          : '');
    }).join('');
    var addRow = adding === 'cat'
      ? '<tr class="add-row"><td><input class="input" id="new-cat-name" placeholder="新类别的名称"></td>'
        + '<td><input class="input" id="new-cat-keywords" placeholder="关键词，可留空"></td>'
        + '<td><input class="input" id="new-cat-types" placeholder="如：会议、临时协调，可留空"></td>'
        + '<td style="text-align:center"><input type="checkbox" id="new-cat-support" title="战略方向里属于这个类别的事项，默认算支撑保障"></td>'
        + '<td style="white-space:nowrap"><button class="btn btn-sm btn-primary" data-act="add-cat">添加</button></td></tr>'
      : '';
    return '<div class="card" id="s-categories"><div class="card-head"><h3>类别</h3>'
      + '<button class="btn btn-sm' + (adding === 'cat' ? '' : ' btn-primary') + '" data-act="new-cat">' + (adding === 'cat' ? '取消添加' : '添加类别') + '</button></div>'
      + '<table class="dir-table edit-table"><thead><tr><th>名称</th><th>关键词（逗号分隔）</th><th>直接对应的记录类型</th>'
      + '<th title="战略方向里属于这个类别的事项，导入时默认标为支撑保障">默认算支撑保障</th><th>操作</th></tr></thead><tbody>'
      + rows + addRow + '</tbody></table>'
      + '<p class="muted small" style="margin-top:10px">排在前面的类别优先匹配。改名时，属于它的事项会一起改；删除时，会先让你把这些事项移到别的类别。</p>'
      + '<p class="muted small">"直接对应的记录类型"从进展、待办、风险、会议、临时协调里选，这类记录导入时直接归到该类别，不再看关键词。</p>'
      + '</div>';
  }

  /* ---------- 方向 ---------- */
  function dirCardHTML(s) {
    var usedItems = {}, usedShare = {};
    store.state.items.forEach(function (it) { usedItems[it.directionId] = (usedItems[it.directionId] || 0) + 1; });
    store.state.investments.forEach(function (iv) {
      Object.keys(iv.shares || {}).forEach(function (id) { usedShare[id] = (usedShare[id] || 0) + (iv.shares[id] || 0); });
    });
    var rows = s.directions.map(function (d) {
      var n = usedItems[d.id] || 0;
      var id = util.esc(d.id), attrs = ' data-id="' + id + '"';
      var asking = !!(removing && removing.kind === 'dir' && removing.key === d.id);
      var others = s.directions.filter(function (x) { return x.id !== d.id; });
      return '<tr>'
        + '<td style="width:230px"><input class="input" data-dk="name"' + attrs + ' value="' + util.esc(d.name) + '">'
        + '<div class="muted small row-note">' + n + ' 件事' + (d.fallback ? ' · 兜底方向' : '') + '</div></td>'
        + '<td style="width:64px"><input class="input" type="color" data-dk="color"' + attrs + ' value="' + util.esc(d.color) + '"></td>'
        + '<td style="width:90px;text-align:center"><input type="checkbox" data-dk="strategic"' + attrs + (d.strategic ? ' checked' : '')
        + (d.fallback ? ' disabled title="兜底方向始终不算高价值"' : '') + '></td>'
        + '<td><input class="input" data-dk="keywords"' + attrs + ' value="' + util.esc((d.keywords || []).join('，')) + '"'
        + (d.fallback ? ' readonly title="没命中任何关键词的事项都归到兜底方向，不需要关键词"' : ' placeholder="导入时用来预填方向"') + '></td>'
        + '<td style="width:80px">' + (d.fallback || asking ? '' : '<button class="btn btn-sm btn-danger" data-act="del-dir"' + attrs + '>删除</button>') + '</td>'
        + '</tr>'
        + (asking
          ? '<tr class="move-row"><td colspan="5">这个方向下有 ' + n + ' 件事。删除时把它们和已有的每周投入一并移到：'
            + '<select class="input" id="move-target">'
            + others.map(function (x) { return '<option value="' + util.esc(x.id) + '">' + util.esc(x.name) + '</option>'; }).join('')
            + '</select><button class="btn btn-sm btn-danger" data-act="confirm-del-dir"' + attrs + '>移动并删除</button> '
            + '<button class="btn btn-sm" data-act="cancel-del">取消</button></td></tr>'
          : '');
    }).join('');
    var addRow = adding === 'dir'
      ? '<tr class="add-row"><td><input class="input" id="new-dir-name" placeholder="新方向的名称"></td>'
        + '<td><input class="input" type="color" id="new-dir-color" value="' + model.pickDirectionColor(s) + '"></td>'
        + '<td style="text-align:center"><input type="checkbox" id="new-dir-strategic" checked title="勾选后，投入在这个方向的比例计入高价值占比"></td>'
        + '<td><input class="input" id="new-dir-keywords" placeholder="关键词，可留空"></td>'
        + '<td style="white-space:nowrap"><button class="btn btn-sm btn-primary" data-act="add-dir">添加</button></td></tr>'
      : '';
    return '<div class="card"><div class="card-head"><h3>方向</h3>'
      + '<button class="btn btn-sm' + (adding === 'dir' ? '' : ' btn-primary') + '" data-act="new-dir">' + (adding === 'dir' ? '取消添加' : '添加方向') + '</button></div>'
      + '<table class="dir-table edit-table"><thead><tr><th>名称</th><th>颜色</th><th title="勾选后，投入在这个方向的比例计入高价值占比">算高价值</th>'
      + '<th>关键词（逗号分隔）</th><th>操作</th></tr></thead><tbody>'
      + rows + addRow + '</tbody></table>'
      + '<p class="muted small" style="margin-top:10px">导入时按关键词预填方向。英文关键词按整词匹配，例如 AI 不会命中 email。</p>'
      + '<p class="muted small">兜底方向接收所有没命中关键词的事项，不能删除。删除其他方向时，它名下的事项和每周投入会移到你指定的方向。</p>'
      + '</div>';
  }

  /* ---------- 提示词 ---------- */
  function promptHTML() {
    if (!promptRange) {
      promptRange = { from: util.toDateKey(util.weekStart(util.weekKey())), fromTime: '00:00',
        to: util.nowKey(), toTime: '23:59' };
    }
    return '<div class="card"><div class="card-head"><h3>给爱工作的提示词</h3></div>'
      + '<p class="muted small">选择日期和时间，复制时会带上当前方向、类别和在办事项。</p>'
      + '<div class="prompt-period">'
      + '<div class="field"><label for="s-prompt-from">开始日期</label><input class="input" id="s-prompt-from" type="date" value="' + util.esc(promptRange.from) + '"></div>'
      + '<div class="field"><label for="s-prompt-from-time">开始时间</label><input class="input" id="s-prompt-from-time" type="time" value="' + util.esc(promptRange.fromTime) + '"></div>'
      + '<div class="field"><label for="s-prompt-to">结束日期</label><input class="input" id="s-prompt-to" type="date" value="' + util.esc(promptRange.to) + '"></div>'
      + '<div class="field"><label for="s-prompt-to-time">结束时间</label><input class="input" id="s-prompt-to-time" type="time" value="' + util.esc(promptRange.toTime) + '"></div>'
      + '</div><div class="btn-row"><button class="btn btn-primary" data-act="copy-prompt">复制提示词</button>'
      + '<button class="btn" data-act="regenerate-prompt">重新生成提示词</button>'
      + '<button class="btn" data-act="save-prompt">保存成 .md 文件</button></div>'
      + '<textarea class="input code" id="s-prompt" aria-label="爱工作提示词预览" readonly>' + util.esc(promptText()) + '</textarea></div>';
  }

  function promptText() {
    var from = util.parseDate(promptRange.from), to = util.parseDate(promptRange.to);
    var clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if (!from || !to || from > to || !clock.test(promptRange.fromTime) || !clock.test(promptRange.toTime)
        || (from.getTime() === to.getTime() && promptRange.fromTime > promptRange.toTime)) return '';
    return VD.prompt.summaryTemplate(store.state, promptRange);
  }

  function updatePrompt() {
    var box = document.getElementById('s-prompt');
    promptRange = { from: val('s-prompt-from'), fromTime: val('s-prompt-from-time'),
      to: val('s-prompt-to'), toTime: val('s-prompt-to-time') };
    var text = promptText();
    if (box.value !== text) box.value = text;
    return text;
  }

  /* ---------- 数据 ---------- */

  /* 数据存在哪里、怎么维护。数据在文件里（由本地数据服务打开）和在浏览器里（双击打开），说法不一样 */
  function dataPlaceHTML() {
    var sync = VD.sync, esc = util.esc;
    if (sync && sync.mode === 'server') {
      var info = sync.info || {};
      return '<p class="small"><b>存储位置。</b>台账数据（事项、进展记录、每周投入、导入记录、设置）保存在数据文件里：<code>' + esc(info.dataFile || '')
        + '</code>。每次改动自动写入；每天第一次启动时自动留一份快照到 <code>' + esc(info.backupDir || '') + '</code>，保留最近 30 份。'
        + '换电脑时把整个 ideaplan 目录拷走就是完整备份；想放到别的位置（比如个人网盘），改 <code>server/config.ini</code> 里的 <code>dir</code>。</p>'
        + '<p class="small" style="margin:8px 0 12px"><b>怎么查看和维护。</b>用记事本就能直接打开数据文件看。要改内容，推荐在这里点"查看 / 编辑数据"；'
        + '如果直接改文件，先把工作台停掉，改完再启动，否则页面里的改动可能把它覆盖回去（覆盖之前页面会先提示）。</p>';
    }
    var h = '<p class="small"><b>存储位置。</b>台账数据（事项、进展记录、每周投入、导入记录、设置）全部保存在<b>当前这个浏览器的本地存储</b>里，键名是 <code>'
      + esc(store.KEY) + '</code>。它不是磁盘上的普通文件，而是浏览器内部的数据库：换浏览器、换电脑、清除浏览器数据之后就没有了。</p>'
      + '<p class="small" style="margin:8px 0 12px"><b>怎么查看和维护。</b>平时点"查看 / 编辑数据"直接看和改；要留底或换电脑，用"导出备份"另存成 JSON 文件，改完可以再"导入备份"。</p>';
    if (sync && sync.service) {
      h += '<p class="small" style="margin:0 0 12px"><b>可以换成存成文件。</b>本地数据服务正在运行，<a href="' + esc(sync.service) + '">切换到持久化模式 »</a>，那边的数据会存成文件。'
        + '这边的数据不会自动带过去：先在这里"导出备份"，到那边再"导入备份"。</p>';
    } else {
      h += '<p class="small muted" style="margin:0 0 12px">想让数据存成文件、不怕清理浏览器数据：用 <code>启动工作台.bat</code>（需要 Python）或者 <code>数字化工作台.exe</code> 来启动工作台。</p>';
    }
    return h;
  }

  /* 整体替换数据的操作（清空、导入备份）之前，先让数据服务留一份快照。数据在浏览器里时没有这一步 */
  function withSnapshot(next) {
    if (VD.sync) return VD.sync.snapshot(next);
    next();
  }

  function afterReplace(message) {
    adding = null;
    removing = null;
    editingData = false;
    if (VD.app.resetDrafts) VD.app.resetDrafts();
    VD.app.refresh();
    util.toast(message);
  }

  function replaceFromJSON(text, isBackup) {
    var result = store.prepareImportJSON(text);
    if (!result.ok) { util.toast(result.error); return; }
    if (isBackup && !global.confirm('导入备份会替换当前台账和配置。确定继续吗？')) return;
    withSnapshot(function () {
      store.adopt(result.state);
      afterReplace(isBackup ? '备份已导入' : '数据已更新');
    });
  }

  v.restoreBackup = function (text) { replaceFromJSON(text, true); };

  function dataHTML() {
    var onServer = VD.sync && VD.sync.mode === 'server';
    return '<div class="card"><div class="card-head"><h3>数据</h3></div>' + dataPlaceHTML()
      + '<div class="btn-row">'
      + (onServer ? '<button class="btn" data-act="open-folder">打开数据目录</button><button class="btn" data-act="snapshot">立即备份快照</button>' : '')
      + (editingData ? '' : '<button class="btn" data-act="toggle-data">查看 / 编辑数据</button>')
      + '<button class="btn btn-primary" data-act="export">导出备份（JSON）</button>'
      + '<button class="btn" data-act="import-backup">导入备份</button>'
      + '<button class="btn" data-act="export-csv">导出台账（CSV）</button>'
      + '<button class="btn" data-act="export-sample">导出输入文件示例</button>'
      + '<button class="btn" data-act="reload-demo">重新载入演示数据</button>'
      + '<button class="btn btn-danger" data-act="clear">' + (store.state.demo ? '结束演示并保留配置' : '清空记录并保留配置') + '</button>'
      + '<button class="btn" data-act="reset-settings">恢复默认设置</button></div>'
      + '<input type="file" id="s-file" accept=".json" style="display:none">'
      + (editingData
        ? '<textarea class="input code" id="s-data" style="height:380px" spellcheck="false">' + util.esc(store.exportJSON()) + '</textarea>'
          + '<div class="btn-row" style="margin-top:8px"><button class="btn btn-primary" data-act="apply-data">保存修改</button>'
          + '<button class="btn" data-act="discard-data">放弃修改</button></div>'
          + '<p class="muted small">这是当前全部数据的原文。改完点"保存修改"才会生效；JSON 格式或结构不对会提示原因，不会覆盖现有数据。</p>'
        : '')
      + '</div>';
  }

  /* ---------- 事件 ---------- */
  function copy(text, okMsg) {
    util.copyText(text, function (ok) {
      util.toast(ok ? okMsg : '复制失败，请手动选中文字复制');
    });
  }

  function bind(root) {
    root.addEventListener('click', function (e) {
      var t = e.target;
      while (t && t !== root) {
        if (t.getAttribute && t.getAttribute('data-act')) { onAct(t.getAttribute('data-act'), t); return; }
        t = t.parentNode;
      }
    });
    root.addEventListener('input', function (e) { onInput(e.target); });
    root.addEventListener('change', function (e) { onChange(e.target); });
  }

  function isPromptRangeInput(node) { return /^s-prompt-(from|to)(-time)?$/.test(node.id); }

  /* 这些字段边输入边保存。类别改名涉及事项迁移，在 change 时处理。 */
  function onInput(node) {
    var state = store.state, ck = node.getAttribute('data-ck'), dk = node.getAttribute('data-dk'), patch;
    if (isPromptRangeInput(node)) {
      updatePrompt();
    } else if (ck === 'keywords' || ck === 'types') {
      patch = {};
      patch[ck] = node.value;
      model.updateCategory(state, node.getAttribute('data-name'), patch);
      store.save();
      updatePrompt();
    } else if (dk === 'keywords') {
      model.updateDirection(state, node.getAttribute('data-id'), { keywords: node.value });
      store.save();
      updatePrompt();
    } else if (dk === 'name' && node.value.trim()) {
      /* 重名时不采纳，离开输入框后会还原成已保存的名称 */
      if (model.updateDirection(state, node.getAttribute('data-id'), { name: node.value }).ok) {
        store.save();
        updatePrompt();
      }
    }
  }

  function onChange(node) {
    var state = store.state, s = state.settings, r;
    var ck = node.getAttribute('data-ck'), dk = node.getAttribute('data-dk'), k = node.getAttribute('data-k');
    if (isPromptRangeInput(node)) { updatePrompt(); return; }
    if (node.id === 's-target') {
      var n = parseInt(node.value, 10);
      if (isNaN(n)) return;
      s.targetShare = Math.max(0, Math.min(100, n));
      node.value = s.targetShare;
      store.save();
      return;
    }
    if (k === 'defaultCategoryStrategic' || k === 'defaultCategoryOther') {
      s[k] = node.value;
      store.save();
      updatePrompt();
      return;
    }
    if (ck === 'name') {
      /* 类别名就是事项上的类别值，改名要走 renameCategory 把事项一起改，所以等离开输入框再做 */
      var oldName = node.getAttribute('data-name');
      if (node.value.trim() === oldName) return;
      r = model.renameCategory(state, oldName, node.value);
      if (!r.ok) { util.toast(r.error); node.value = oldName; return; }
      store.save();
      util.toast(r.moved ? '已改名，' + r.moved + ' 件事同步更新' : '已改名');
      if (removing && removing.kind === 'cat' && removing.key === oldName) removing.key = node.value.trim();
      /* 类别名失焦时可能正在点复制，保留提示词区域和它的按钮。 */
      document.getElementById('s-rules').outerHTML = rulesHTML(s);
      document.getElementById('s-categories').outerHTML = catCardHTML(s);
      updatePrompt();
      return;
    }
    if (ck === 'support') {
      model.updateCategory(state, node.getAttribute('data-name'), { support: node.checked });
      store.save();
      updatePrompt();
      return;
    }
    if (dk === 'name') {
      /* 还原成已保存的名称 */
      var d = model.dirById(s, node.getAttribute('data-id'));
      if (d) node.value = d.name;
    } else if (dk === 'color') {
      model.updateDirection(state, node.getAttribute('data-id'), { color: node.value });
      store.save();
    } else if (dk === 'strategic') {
      model.updateDirection(state, node.getAttribute('data-id'), { strategic: node.checked });
      store.save();
      updatePrompt();
    }
  }

  function onAct(act, node) {
    var state = store.state, r, name, id, n, target;
    if (act === 'new-cat') { adding = adding === 'cat' ? null : 'cat'; removing = null; repaint(); focus('new-cat-name'); return; }
    if (act === 'new-dir') { adding = adding === 'dir' ? null : 'dir'; removing = null; repaint(); focus('new-dir-name'); return; }
    if (act === 'cancel-del') { removing = null; repaint(); return; }

    if (act === 'add-cat') {
      r = model.addCategory(state, val('new-cat-name'));
      if (!r.ok) { util.toast(r.error); return; }
      model.updateCategory(state, r.name, {
        keywords: val('new-cat-keywords'),
        types: val('new-cat-types'),
        support: document.getElementById('new-cat-support').checked
      });
      adding = null;
      store.save();
      util.toast('已添加类别"' + r.name + '"');
      repaint();
      return;
    }
    if (act === 'add-dir') {
      r = model.addDirection(state, {
        name: val('new-dir-name'),
        strategic: document.getElementById('new-dir-strategic').checked,
        keywords: val('new-dir-keywords'),
        color: val('new-dir-color')
      });
      if (!r.ok) { util.toast(r.error); return; }
      adding = null;
      store.save();
      util.toast('已添加方向"' + val('new-dir-name').trim() + '"');
      repaint();
      return;
    }

    if (act === 'del-cat') {
      name = node.getAttribute('data-name');
      if (!countItems(function (it) { return it.category === name; })) {
        if (!global.confirm('删除类别"' + name + '"？目前没有事项属于它。')) return;
        r = model.removeCategory(state, name);
        if (!r.ok) { util.toast(r.error); return; }
        store.save();
        util.toast('已删除');
        repaint();
        return;
      }
      removing = { kind: 'cat', key: name };
      adding = null;
      repaint();
      return;
    }
    if (act === 'confirm-del-cat') {
      name = node.getAttribute('data-name');
      target = val('move-target');
      r = model.removeCategory(state, name, target);
      if (!r.ok) { util.toast(r.error); return; }
      removing = null;
      store.save();
      util.toast('已删除，' + r.moved + ' 件事移到了"' + target + '"');
      repaint();
      return;
    }
    if (act === 'del-dir') {
      id = node.getAttribute('data-id');
      n = countItems(function (it) { return it.directionId === id; });
      var shares = 0;
      state.investments.forEach(function (iv) { shares += iv.shares[id] || 0; });
      if (!n && !shares) {
        var dn = model.dirById(state.settings, id).name;
        if (!global.confirm('删除方向"' + dn + '"？目前没有事项和投入数据属于它。')) return;
        r = model.removeDirection(state, id);
        if (!r.ok) { util.toast(r.error); return; }
        store.save();
        util.toast('已删除');
        repaint();
        return;
      }
      removing = { kind: 'dir', key: id };
      adding = null;
      repaint();
      return;
    }
    if (act === 'confirm-del-dir') {
      id = node.getAttribute('data-id');
      target = val('move-target');
      r = model.removeDirection(state, id, target);
      if (!r.ok) { util.toast(r.error); return; }
      removing = null;
      store.save();
      util.toast('已删除，' + r.moved + ' 件事移到了"' + model.dirById(state.settings, target).name + '"');
      repaint();
      return;
    }

    if (act === 'toggle-data') { editingData = true; repaint(); return; }
    if (act === 'discard-data') { editingData = false; repaint(); return; }
    if (act === 'apply-data') {
      replaceFromJSON(val('s-data'), false);
      return;
    }
    if (act === 'copy-prompt' || act === 'save-prompt' || act === 'regenerate-prompt') {
      var prompt = updatePrompt();
      if (!prompt) { util.toast('请填写开始和结束日期及时间，结束不能早于开始'); return; }
      if (act === 'copy-prompt') copy(prompt, '已复制提示词和在办事项');
      else if (act === 'save-prompt') util.download('爱工作提示词_' + promptRange.from + '_' + promptRange.to + '.md', prompt, 'text/markdown');
      else {
        if (VD.sync) VD.sync.pullAutomation();
        util.toast('已重新生成提示词');
      }
      return;
    }
    if (act === 'export') { util.download('工作台备份_' + util.nowKey() + '.json', store.exportJSON(), 'application/json'); return; }
    if (act === 'export-csv') { VD.views.ledger.exportCSV(); return; }
    if (act === 'export-sample') {
      util.download('总结_输入文件示例.json', JSON.stringify(VD.demo.sampleSummary(), null, 2), 'application/json');
      return;
    }
    if (act === 'import-backup') { var f = document.getElementById('s-file'); if (f) f.click(); return; }
    if (act === 'reload-demo' || act === 'clear' || act === 'reset-settings') {
      var actions = {
        clear: ['确定清空事项、进展、周复盘和导入记录？方向、类别和目标会保留。', '已清空记录并保留配置'],
        'reload-demo': ['确定用演示数据覆盖当前台账和配置？建议先导出备份。', '已载入演示数据'],
        'reset-settings': ['确定恢复默认方向、类别和目标？未对应的记录会移到默认方向或类别。', '已恢复默认设置']
      };
      if (!global.confirm(actions[act][0])) return;
      withSnapshot(function () {
        if (act === 'reset-settings') store.restoreDefaultSettings();
        else store.reset(act === 'reload-demo', act === 'clear');
        afterReplace(actions[act][1]);
      });
    }
    if (act === 'open-folder' || act === 'snapshot') { if (VD.sync) VD.sync.onAct(act); return; }
  }

  /* 导入备份走文件选择框，单独绑定 */
  document.addEventListener('change', function (e) {
    if (e.target.id !== 's-file' || !e.target.files.length) return;
    var file = e.target.files[0];
    e.target.value = '';
    util.readText(file).then(function (text) {
      v.restoreBackup(text);
    }).catch(function (err) { util.toast(err.message || '读取文件失败'); });
  });
})(typeof window !== 'undefined' ? window : globalThis);
