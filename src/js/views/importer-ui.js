/* 视图：导入。选文件 → 解析成候选 → 逐条确认（新建 / 更新已有 / 忽略）→ 写入台账 */
(function (global) {
  'use strict';
  var VD = global.VD;
  var util = VD.util, model = VD.model, store = VD.store, ui = VD.ui, importer = VD.importer;
  var v = (VD.views = VD.views || {}).importer = {};

  var pending = null;    /* { rows: [建议结果 + cand + meta] }，确认前只放在内存里 */
  var lastResult = null;
  var backup = null, fileErrors = [], filesLoading = 0;
  var batch = 0;    /* 清空或换台账后，忽略仍在读取的旧文件 */

  function sel(b) { return b ? ' selected' : ''; }
  /* 按完整的类名判断。不能用 indexOf：cand-ctrl、cand-main 里也含 cand，会把行里的控制区误认成整行 */
  function hasClass(el, cls) { return !!(el && el.classList && el.classList.contains(cls)); }

  v.reset = function () {
    batch++;
    pending = null;
    lastResult = null;
    backup = null;
    fileErrors = [];
    filesLoading = 0;
  };

  v.canRefreshForAutomation = function () { return !pending && !backup && !filesLoading; };

  v.render = function (el, params) {
    if (params && params.workflowFile) addWorkflowFile(params.workflowFile);
    var html = fileErrors.length ? '<ul class="hint-line imp-file-errors" role="status">' + fileErrors.map(function (error) {
      return '<li>' + util.esc(error) + '</li>';
    }).join('') + '</ul>' : '';
    html += backup ? backupHTML() : pending ? reviewHTML() : lastResult ? resultHTML(lastResult) : emptyHTML();
    el.innerHTML = '<div class="view">' + html + '</div>';
    bind(el.firstChild);
  };

  function emptyHTML() {
    return '<div class="card">'
      + '<div class="dropzone" id="dz">'
      + '<h3>导入工作事项</h3>'
      + '<p>支持结构化事项 JSON、爱工作总结及 Markdown 或文本。也可单独选择一份工作台备份。</p>'
      + '<button class="btn btn-primary" data-act="pick">选择文件</button>'
      + '<button class="btn" data-act="load-sample">先看一个示例</button>'
      + '<input type="file" id="file-in" multiple accept=".json,.md,.txt" style="display:none">'
      + '</div>'
      + '<ol class="steps">'
      + '<li><b>1. 爱工作整理</b><span>在设置页复制提示词和在办事项清单，发给办公电脑上的爱工作。它读完邮件和消息后生成总结文件</span></li>'
      + '<li><b>2. 工作台导入</b><span>选文件后，每条记录都会给出建议：新建还是更新哪件事、挂在哪个方向</span></li>'
      + '<li><b>3. 你只改错漏</b><span>确认后进入台账，看板随即更新。匹配不准的地方手动改一下就行</span></li>'
      + '</ol></div>';
  }

  function backupHTML() {
    var state = backup.state;
    return '<div class="card"><div class="result"><h3>识别到工作台备份</h3>'
      + '<p>' + util.esc(backup.name) + ' · ' + state.items.length + ' 件事项 · '
      + state.logs.length + ' 条进展 · ' + state.investments.length + ' 周复盘</p>'
      + '<p>恢复会替换当前台账和配置。需要保留当前数据时，请先在设置中导出备份。</p>'
      + '<button type="button" class="btn btn-danger" data-act="restore-backup">恢复完整备份</button> '
      + '<button type="button" class="btn" data-act="cancel-backup">取消</button></div></div>';
  }

  function resultHTML(r) {
    return '<div class="card"><div class="result"><h3>' + (r.created || r.updated ? '导入完成' : '全部已忽略，台账未改动') + '</h3>'
      + '<p>' + resultText(r) + '</p>'
      + '<button class="btn btn-primary" data-act="go-dashboard">去查看看板</button> '
      + '<button class="btn" data-act="again">继续导入</button></div></div>';
  }

  function resultText(r) {
    return '新建 ' + r.created + ' 条，更新 ' + r.updated + ' 条'
      + (r.history ? '（其中 ' + r.history + ' 条仅追加进展）' : '') + (r.ignored ? '，忽略 ' + r.ignored + ' 条' : '');
  }

  var levels = { all: '全部', conflict: '冲突', review: '需核对', clear: '明确' };

  function visible(r) {
    return pending.filter === 'all' || r.review.level === pending.filter;
  }

  function selectable(r) {
    return !r.review.error && model.importAction(r) !== 'ignore';
  }

  function canQuickSelect(r) {
    return visible(r) && selectable(r) && r.review.level === 'clear' && !r.review.duplicate && !r.review.protect;
  }

  function selection() {
    var selected = pending.rows.filter(function (r) { return r.checked && selectable(r); });
    var visibleCount = selected.filter(visible).length;
    return { rows: selected, visible: visibleCount, hidden: selected.length - visibleCount };
  }

  function selectionText(info) {
    return '已勾选 ' + info.rows.length + ' / ' + pending.rows.length + ' 条'
      + (info.hidden ? '（其中 ' + info.hidden + ' 条在其他筛选结果）' : '');
  }

  function reviewHTML() {
    model.reviewImports(store.state, pending.rows);
    return '<div class="card"><div id="imp-review">' + reviewContent() + '</div>'
      + '<input type="file" id="file-in" multiple accept=".json,.md,.txt" style="display:none"></div>';
  }

  function reviewContent() {
    var rows = pending.rows, n = { all: rows.length, conflict: 0, review: 0, clear: 0, new: 0, update: 0, ignore: 0 };
    rows.forEach(function (r) {
      n[model.importAction(r)]++;
      n[r.review.level]++;
      if (r.checked && !selectable(r)) r.checked = false;
    });
    var info = selection();
    return '<div class="import-bar"><div class="lead"><h3>确认导入 <span class="muted small" id="imp-counts">'
      + '共 ' + n.all + ' 条 · 新建 ' + n.new + ' · 更新 ' + n.update + ' · 忽略 ' + n.ignore + '</span></h3>'
      + '<div class="muted small">勾选后可分批导入，未选记录继续留在确认页。</div></div>'
      + '<button class="btn" data-act="pick">继续添加文件</button>'
      + '<button class="btn" data-act="clear">清空</button>'
      + '<button class="btn' + (info.rows.length ? '' : ' btn-primary') + '" data-act="confirm"'
      + (info.rows.length ? ' disabled title="取消勾选后可确认整批"' : '') + '>确认整批</button></div>'
      + (pending.processed ? '<p class="imp-partial small" role="status">本批已处理 · ' + resultText(pending.processed)
        + '。待确认 ' + n.all + ' 条。</p>' : '')
      + '<div class="seg-toggle imp-filter">' + Object.keys(levels).map(function (k) {
        return '<button class="' + (pending.filter === k ? 'on' : '') + '" aria-pressed="' + (pending.filter === k)
          + '" data-act="filter-' + k + '"' + (!n[k] && pending.filter !== k ? ' disabled' : '') + '>' + levels[k] + ' ' + n[k] + '</button>';
      }).join('') + '</div>'
      + '<div class="imp-bulk">'
      + '<button class="btn btn-sm" data-act="select-clear"' + (rows.some(function (r) { return canQuickSelect(r) && !r.checked; }) ? '' : ' disabled')
      + '>勾选当前筛选的明确项</button>'
      + '<button class="btn btn-sm" data-act="unselect-visible"' + (info.visible ? '' : ' disabled') + '>取消当前筛选的勾选</button>'
      + '<span class="small muted" role="status" id="imp-selection">' + selectionText(info) + '</span>'
      + '<button class="btn btn-sm btn-primary" data-act="confirm-selected"' + (info.rows.length ? '' : ' disabled') + '>导入已勾选</button></div>'
      + (!n[pending.filter] ? '<div class="empty">当前筛选没有待确认记录，可切换到全部继续核对。</div>' : '')
      + '<ol class="cands">' + rows.map(function (r, i) {
        if (!visible(r)) return '';
        return '<li class="cand' + (model.importAction(r) === 'ignore' ? ' ignore' : '') + '" data-row="' + i + '">' + rowInner(r) + '</li>';
      }).join('') + '</ol>';
  }

  function rowInner(r) {
    var c = r.cand, s = store.state.settings, check = r.review;
    var it = r.action === 'update' && model.itemById(store.state, r.itemId);
    var skip = check.duplicate && !r.includeDuplicate;
    var meta = [r.meta.name, c.email ? '邮件 ' + c.email : '', c.im ? '消息 ' + c.im : '', c.people.join('、')].filter(Boolean);
    var html = '<div class="cand-main">'
      + '<div class="cand-title"><input type="checkbox" class="c-select" aria-label="勾选 ' + util.esc(c.title) + '"'
      + (r.checked ? ' checked' : '') + (selectable(r) ? '' : ' disabled') + '><span class="tag imp-' + check.level + '">' + levels[check.level] + '</span>'
      + util.esc(c.title) + (c.type ? ' <span class="tag">' + util.esc(c.type) + '</span>' : '') + '</div>'
      + (c.summary ? '<div class="cand-sum">' + util.esc(c.summary) + '</div>' : '')
      + (c.todo && !c.structured ? '<div class="cand-sum muted">待办：' + util.esc(c.todo) + '</div>' : '')
      + '<div class="cand-meta"><input type="date" class="input c-date" aria-label="业务日期" value="' + util.esc(c.date)
      + '"> ' + util.esc(meta.join(' · ')) + '</div>'
      + (c.structured ? structuredHTML(c.structured) : '')
      + (check.notes.length ? '<div class="cand-meta imp-note">' + util.esc(check.notes.join('。')) + '</div>' : '')
      + '</div><div class="cand-ctrl">';
    if (check.duplicate) {
      html += '<label class="span2"><input type="checkbox" class="c-duplicate"' + (r.includeDuplicate ? ' checked' : '')
        + '> 仍导入这条记录，可能重复计入进展和沟通量</label>';
      if (skip) return html + '<div class="hint">已忽略' + (it ? ' · ' + util.esc(it.id + ' ' + it.title) : '') + '</div></div>';
    }
    html += '<select class="input c-act" title="这条记录怎么处理">'
      + '<option value="new"' + sel(r.action === 'new') + '>新建事项</option>'
      + '<option value="update"' + sel(r.action === 'update') + '>更新已有事项</option>'
      + '<option value="ignore"' + sel(r.action === 'ignore') + '>忽略</option></select>';
    if (r.action === 'ignore') return html + '<span>这条不会写入</span></div>';
    if (r.action === 'update') {
      html += targetControl(r, it);
      if (it) {
        html += '<div class="hint imp-target-summary">' + util.esc(it.id + ' · ' + it.title)
          + (c.itemId === it.id ? ' · 文件指定' : '') + ' · 当前' + util.esc(it.status)
          + (it.nextStep ? ' · 下一步 ' + util.esc(it.nextStep) : '') + '</div>';
        if (check.protect) {
          html += '<label class="span2"><input type="checkbox" class="c-override"' + (r.allowUpdate ? ' checked' : '')
            + '> 确认用导入内容更新当前事项' + (!model.isOpen(it) ? '（允许重新打开）' : '') + '</label>';
          if (!r.allowUpdate) return html + '</div>';
        }
      }
    } else {
      html += '<span class="muted small">' + (c.structured && c.structured.id
        ? '可用时保留编号 ' + util.esc(c.structured.id) : '保存时分配新编号') + '</span>';
    }
    return html
      + '<select class="input c-dir" title="方向">' + ui.dirOptions(store.state, r.directionId) + '</select>'
      + '<select class="input c-role" title="角色">' + ui.options(s.roles, r.role) + '</select>'
      + '<select class="input c-cat" title="类别">' + ui.categoryOptions(store.state, r.category) + '</select>'
      + '<select class="input c-status" title="状态">' + ui.options(s.statuses, r.status) + '</select>'
      + (c.structured
        ? '<textarea class="input span2 c-next" rows="2" aria-label="下一步" placeholder="下一步（可留空）">\n'
          + util.esc(r.nextStep) + '</textarea>'
        : '<input class="input span2 c-next" placeholder="' + (it ? '下一步（留空保留原值）' : '下一步（可留空）')
          + '" value="' + util.esc(r.nextStep) + '">')
      + '</div>';
  }

  function structuredHTML(item) {
    var fields = [
      ['创建时间', util.createdTimeLabel(item)], ['最近更新', item.updatedAt], ['完成日期', item.doneAt],
      ['截止日期', item.dueDate], ['负责人', item.owner], ['科技价值', item.valueTech], ['业务增量', item.valueBiz]
    ];
    var html = '<div class="imp-structured">';
    fields.forEach(function (field) {
      if (field[1]) html += '<div><span class="muted">' + field[0] + '</span> ' + util.esc(field[1]) + '</div>';
    });
    if (Array.isArray(item.logs)) {
      html += '<details class="imp-structured-logs"><summary>进展记录 ' + item.logs.length + ' 条</summary>'
        + (item.logs.length ? '<ul>' + item.logs.map(function (log) {
          return '<li><span class="muted">' + util.esc(log.date) + '</span> ' + util.esc(log.text) + '</li>';
        }).join('') + '</ul>' : '') + '</details>';
    }
    return html + '</div>';
  }

  function targetControl(r, item) {
    if (pending.targetRow !== r) {
      var label = item ? '更换事项' : '选择事项';
      return '<button class="btn btn-sm" type="button" data-act="change-target" aria-label="' + label + ' · '
        + util.esc(r.cand.title) + '">' + label + '</button>';
    }
    /* 只为正在编辑的记录生成选项，仍可显式选择已关闭的事项。 */
    return '<div class="imp-target-picker"><select class="input c-target" aria-label="更新到哪件事">'
      + '<option value=""' + sel(!item) + '>选择事项</option>'
      + store.state.items.map(function (candidate) {
        return '<option value="' + util.esc(candidate.id) + '"' + sel(candidate.id === r.itemId) + '>'
          + util.esc(candidate.id + ' · ' + candidate.title + (model.isOpen(candidate) ? '' : '（' + candidate.status + '）')) + '</option>';
      }).join('') + '</select><button class="btn btn-sm" type="button" data-act="close-target">取消</button></div>';
  }

  /* ---------- 文件 → 候选 ---------- */
  function addParsed(parsed, matching) {
    if (!parsed.ok) { util.toast(parsed.error); return 0; }
    if (!parsed.candidates.length) { util.toast('文件里没有可识别的事项'); return 0; }
    var state = store.state;
    var rows = parsed.candidates.map(function (c) {
      var r = model.suggest(state, c, matching);
      r.cand = c;
      r.meta = parsed.meta;
      return r;
    });
    if (!pending) pending = { rows: [] };
    pending.filter = 'all';
    pending.rows = pending.rows.concat(rows);
    return rows.length;
  }

  function addWorkflowFile(file) {
    if (backup || filesLoading) {
      util.toast('请先处理当前文件，再打开待确认文件。');
      return;
    }
    var parsed = importer.parse(file.text, file.name, file.lastModified);
    if (parsed.ok && pending && pending.rows.some(function (row) { return row.meta.fingerprint === parsed.meta.fingerprint; })) {
      util.toast('这份文件已在当前待确认列表里。');
      return;
    }
    lastResult = null;
    if (!parsed.ok || !parsed.candidates.length) {
      fileErrors = [file.name + ' · ' + (parsed.error || '文件里没有可识别的事项')];
      return;
    }
    fileErrors = parsed.skipped ? [file.name + ' · 已略过 ' + parsed.skipped + ' 条无法识别的记录'] : [];
    var count = addParsed(parsed, model.prepareMatching(store.state));
    if (count) util.toast('已读取目录文件，请核对 ' + count + ' 条事项。');
  }

  function handleFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    backup = null;
    fileErrors = [];
    lastResult = null;
    var token = batch;
    filesLoading++;
    Promise.all(files.map(function (f) {
      return util.readText(f).then(function (text) {
        var parsed = importer.parse(text, f.name, f.lastModified);
        return { name: f.name, parsed: parsed, backupText: parsed.backup ? text : '' };
      }).catch(function (err) {
        return { name: f.name, parsed: { ok: false, error: err.message || '读取文件失败' } };
      });
    })).then(function (results) {
      if (token !== batch) return;
      var n = 0;
      var matching = model.prepareMatching(store.state);
      results.forEach(function (entry) {
        var result = entry.parsed;
        if (result.backup && results.length === 1 && !pending) {
          var prepared = store.prepareImportJSON(entry.backupText);
          if (prepared.ok) backup = { name: entry.name, text: entry.backupText, state: prepared.state };
          else fileErrors.push(entry.name + ' · ' + prepared.error);
        } else if (!result.ok) {
          fileErrors.push(entry.name + ' · ' + result.error);
        } else if (result.candidates.length) {
          n += addParsed(result, matching);
          if (result.skipped) fileErrors.push(entry.name + ' · 已略过 ' + result.skipped + ' 条无法识别的记录');
        } else {
          fileErrors.push(entry.name + ' · 文件里没有可识别的事项');
        }
      });
      VD.app.refresh();
      if (n) util.toast('已识别 ' + n + ' 条，请确认后导入');
    }).catch(function (e) {
      util.toast(e && e.message ? e.message : '读取文件失败');
    }).finally(function () {
      if (token === batch) filesLoading--;
    });
  }

  function commit(selectedOnly) {
    if (!pending) return;
    if (selectedOnly) model.reviewImports(store.state, pending.rows);
    var selected = selection().rows;
    if (!selectedOnly && selected.length) return;
    var rows = selectedOnly ? selected : pending.rows;
    if (!rows.length) { repaint(); return; }
    /* 分批提交仍遵守用户在整批预览中看到的历史记录保护。 */
    var decisions = selectedOnly ? rows.map(function (r) {
      return Object.assign({}, r, { keepCurrentState: r.review.protect && !r.allowUpdate });
    }) : rows;
    var total = model.commitBatch(store.state, decisions);
    if (total.error) {
      pending.filter = 'conflict';
      VD.app.refresh();
      util.toast(total.error);
      return;
    }
    if (total.updated || total.created) store.save();
    var processed = pending.processed || { created: 0, updated: 0, history: 0, ignored: 0 };
    Object.keys(processed).forEach(function (key) { processed[key] += total[key]; });
    if (selectedOnly && rows.length < pending.rows.length) {
      var included = new Set(rows);
      pending.rows = pending.rows.filter(function (r) { return !included.has(r); });
      pending.processed = processed;
      pending.targetRow = null;
      reviewAndRepaint();
      util.toast('已处理 ' + rows.length + ' 条，剩余 ' + pending.rows.length + ' 条待确认');
      return;
    }
    v.reset();
    lastResult = processed;
    VD.app.refresh();
  }

  /* ---------- 事件 ---------- */
  function parentCand(node) {
    while (node && node.getAttribute) {
      if (hasClass(node, 'cand')) return node;
      node = node.parentNode;
    }
    return null;
  }
  function rowOf(li) { return pending.rows[+li.getAttribute('data-row')]; }

  function bind(root) {
    root.addEventListener('click', function (e) {
      var t = e.target;
      while (t && t !== root) {
        if (t.getAttribute) {
          var act = t.getAttribute('data-act');
          if (act) { onAct(act, t); return; }
        }
        t = t.parentNode;
      }
    });
    var dz = root.querySelector('.dropzone');
    if (dz) {
      dz.addEventListener('dragover', function (e) { e.preventDefault(); dz.classList.add('over'); });
      dz.addEventListener('dragleave', function () { dz.classList.remove('over'); });
      dz.addEventListener('drop', function (e) {
        e.preventDefault();
        dz.classList.remove('over');
        if (e.dataTransfer && e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
      });
    }
    var fi = root.querySelector('#file-in');
    if (fi) {
      fi.addEventListener('change', function () {
        handleFiles(fi.files);
        fi.value = '';
      });
    }
    root.addEventListener('change', function (e) { onField(e.target); });
    root.addEventListener('input', function (e) {
      if (hasClass(e.target, 'c-next')) {
        var li = parentCand(e.target);
        if (li) {
          var row = rowOf(li);
          row.nextStep = e.target.value;
          row.nextStepEdited = true;
        }
      }
    });
  }

  function onAct(act, node) {
    if (act === 'restore-backup' && backup) { VD.views.settings.restoreBackup(backup.text); return; }
    if (act === 'cancel-backup') { v.reset(); VD.app.refresh(); return; }
    if (act === 'pick') {
      var fi = document.getElementById('file-in');
      if (fi) fi.click();
      return;
    }
    if (act === 'load-sample') {
      lastResult = null;
      fileErrors = [];
      var matching = model.prepareMatching(store.state);
      addParsed(importer.parse(JSON.stringify(VD.demo.sampleSummary(), null, 2), '示例_总结.json'), matching);
      VD.app.refresh();
      return;
    }
    if (act.indexOf('filter-') === 0) {
      pending.filter = act.slice(7);
      pending.targetRow = null;
      repaint();
      return;
    }
    if (act === 'change-target' || act === 'close-target') {
      var li = parentCand(node);
      if (!li) return;
      var opening = act === 'change-target';
      pending.targetRow = opening ? rowOf(li) : null;
      var index = li.getAttribute('data-row');
      repaint();
      focusTarget(index, opening ? '.c-target' : '[data-act="change-target"]');
      return;
    }
    if (act === 'clear') { v.reset(); VD.app.refresh(); return; }
    if (act === 'select-clear' || act === 'unselect-visible') {
      pending.rows.forEach(function (r) {
        if (act === 'select-clear' && canQuickSelect(r)) r.checked = true;
        if (act === 'unselect-visible' && visible(r)) r.checked = false;
      });
      repaint();
      return;
    }
    if (act === 'confirm' || act === 'confirm-selected') { commit(act === 'confirm-selected'); return; }
    if (act === 'go-dashboard') { VD.app.navigate('dashboard'); return; }
    if (act === 'again') { lastResult = null; VD.app.refresh(); }
  }

  /* 改了"更新到哪件事"之后，方向和标签跟着那件事走 */
  function inherit(r) {
    var it = model.itemById(store.state, r.itemId);
    if (!it) return;
    var tags = model.inheritTarget(r.cand, it, store.state);
    r.directionId = tags.directionId;
    r.role = tags.role;
    r.category = tags.category;
    r.status = tags.status;
  }

  function onField(node) {
    var li = parentCand(node);
    if (!li) return;
    var r = rowOf(li);
    if (!r) return;
    if (hasClass(node, 'c-select')) {
      r.checked = node.checked && selectable(r);
      updateSelectionControls();
      return;
    }
    if (hasClass(node, 'c-act')) {
      if (pending.targetRow === r) pending.targetRow = null;
      r.action = node.value;
      r.editedLabels = null;
      if (r.action === 'update') inherit(r);
      else if (r.action === 'new') Object.assign(r, model.suggestFresh(store.state, r.cand));
    } else if (hasClass(node, 'c-target')) {
      pending.targetRow = null;
      if (r.itemId !== node.value) {
        r.itemId = node.value;
        r.allowUpdate = false;
        r.editedLabels = null;
        inherit(r);
      }
      var index = li.getAttribute('data-row');
      reviewAndRepaint();
      focusTarget(index, '[data-act="change-target"]');
      return;
    } else if (hasClass(node, 'c-date')) {
      r.cand.date = node.value;
      r.cand.missingDate = false;
      r.cand.invalidDate = '';
    } else if (hasClass(node, 'c-override')) {
      r.allowUpdate = node.checked;
      reviewAndRepaint();
      return;
    } else if (hasClass(node, 'c-duplicate')) {
      r.includeDuplicate = node.checked;
    } else {
      var field;
      if (hasClass(node, 'c-dir')) field = 'directionId';
      else if (hasClass(node, 'c-role')) field = 'role';
      else if (hasClass(node, 'c-cat')) field = 'category';
      else if (hasClass(node, 'c-status')) field = 'status';
      if (field) {
        r[field] = node.value;
        if (!r.editedLabels) r.editedLabels = {};
        r.editedLabels[field] = true;
      }
      return;
    }
    r.allowUpdate = false;
    reviewAndRepaint();
  }

  function focusTarget(index, selector) {
    var control = document.querySelector('#imp-review [data-row="' + index + '"] ' + selector);
    if (control) control.focus();
  }

  function updateSelectionControls() {
    var panel = document.getElementById('imp-review'), info = selection();
    panel.querySelector('#imp-selection').textContent = selectionText(info);
    var confirm = panel.querySelector('[data-act="confirm"]');
    confirm.disabled = info.rows.length > 0;
    confirm.title = confirm.disabled ? '取消勾选后可确认整批' : '';
    confirm.classList.toggle('btn-primary', !confirm.disabled);
    panel.querySelector('[data-act="confirm-selected"]').disabled = !info.rows.length;
    panel.querySelector('[data-act="select-clear"]').disabled = !pending.rows.some(function (r) { return canQuickSelect(r) && !r.checked; });
    panel.querySelector('[data-act="unselect-visible"]').disabled = !info.visible;
  }

  /* 同一批次的其他条目也可能随之变为补录或重复。保留文件选择框及事件。 */
  function reviewAndRepaint() {
    model.reviewImports(store.state, pending.rows);
    repaint();
  }

  function repaint() {
    document.getElementById('imp-review').innerHTML = reviewContent();
  }
})(typeof window !== 'undefined' ? window : globalThis);
