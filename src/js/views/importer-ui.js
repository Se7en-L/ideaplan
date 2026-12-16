/* 视图：导入。选文件 → 解析成候选 → 逐条确认（新建 / 更新已有 / 忽略）→ 写入台账 */
(function (global) {
  'use strict';
  var VD = global.VD;
  var util = VD.util, model = VD.model, store = VD.store, ui = VD.ui, importer = VD.importer;
  var v = (VD.views = VD.views || {}).importer = {};

  var pending = null;    /* { rows: [建议结果 + cand + meta] }，确认前只放在内存里 */
  var lastResult = null;
  var batch = 0;    /* 清空或换台账后，忽略仍在读取的旧文件 */

  function sel(b) { return b ? ' selected' : ''; }
  /* 按完整的类名判断。不能用 indexOf：cand-ctrl、cand-main 里也含 cand，会把行里的控制区误认成整行 */
  function hasClass(el, cls) { return !!(el && el.classList && el.classList.contains(cls)); }

  v.reset = function () { batch++; pending = null; lastResult = null; };

  v.render = function (el) {
    var html = pending ? reviewHTML() : (lastResult ? resultHTML(lastResult) : emptyHTML());
    el.innerHTML = '<div class="view">' + html + '</div>';
    bind(el.firstChild);
  };

  function emptyHTML() {
    return '<div class="card">'
      + '<div class="dropzone" id="dz">'
      + '<h3>把爱工作生成的总结文件拖到这里</h3>'
      + '<p>支持 .json（推荐）、.md、.txt，可以一次选多个文件</p>'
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

  function resultHTML(r) {
    return '<div class="card"><div class="result"><h3>' + (r.created || r.updated ? '导入完成' : '全部已忽略，台账未改动') + '</h3>'
      + '<p>新建 ' + r.created + ' 条，更新 ' + r.updated + ' 条' + (r.history ? '（其中 ' + r.history + ' 条仅追加进展）' : '') + (r.ignored ? '，忽略 ' + r.ignored + ' 条' : '') + '</p>'
      + '<button class="btn btn-primary" data-act="go-dashboard">去查看看板</button> '
      + '<button class="btn" data-act="again">继续导入</button></div></div>';
  }

  var levels = { all: '全部', conflict: '冲突', review: '需核对', clear: '明确' };

  function reviewHTML() {
    return '<div class="card"><div id="imp-review">' + reviewContent() + '</div>'
      + '<input type="file" id="file-in" multiple accept=".json,.md,.txt" style="display:none"></div>';
  }

  function reviewContent() {
    var rows = pending.rows, n = { all: rows.length, conflict: 0, review: 0, clear: 0, new: 0, update: 0, ignore: 0 };
    model.reviewImports(store.state, rows);
    rows.forEach(function (r) {
      n[model.importAction(r)]++;
      n[r.review.level]++;
    });
    if (!n[pending.filter]) pending.filter = 'all';
    return '<div class="import-bar"><div class="lead"><h3>确认导入 <span class="muted small" id="imp-counts">'
      + '共 ' + n.all + ' 条 · 新建 ' + n.new + ' · 更新 ' + n.update + ' · 忽略 ' + n.ignore + '</span></h3>'
      + '<div class="muted small">可筛选冲突和需核对的记录。确认时将处理全部文件，忽略的记录不会写入。</div></div>'
      + '<button class="btn" data-act="pick">继续添加文件</button>'
      + '<button class="btn" data-act="clear">清空</button>'
      + '<button class="btn btn-primary" data-act="confirm">确认导入</button></div>'
      + '<div class="seg-toggle imp-filter">' + Object.keys(levels).map(function (k) {
        return '<button class="' + (pending.filter === k ? 'on' : '') + '" aria-pressed="' + (pending.filter === k)
          + '" data-act="filter-' + k + '"' + (!n[k] ? ' disabled' : '') + '>' + levels[k] + ' ' + n[k] + '</button>';
      }).join('') + '</div>'
      + '<ol class="cands">' + rows.map(function (r, i) {
        if (pending.filter !== 'all' && r.review.level !== pending.filter) return '';
        return '<li class="cand' + (model.importAction(r) === 'ignore' ? ' ignore' : '') + '" data-row="' + i + '">' + rowInner(r) + '</li>';
      }).join('') + '</ol>';
  }

  function rowInner(r) {
    var c = r.cand, s = store.state.settings, check = r.review;
    var it = r.action === 'update' && model.itemById(store.state, r.itemId);
    var skip = check.duplicate && !r.includeDuplicate;
    var meta = [r.meta.name, c.email ? '邮件 ' + c.email : '', c.im ? '消息 ' + c.im : '', c.people.join('、')].filter(Boolean);
    var html = '<div class="cand-main">'
      + '<div class="cand-title"><span class="tag imp-' + check.level + '">' + levels[check.level] + '</span>'
      + util.esc(c.title) + (c.type ? ' <span class="tag">' + util.esc(c.type) + '</span>' : '') + '</div>'
      + (c.summary ? '<div class="cand-sum">' + util.esc(c.summary) + '</div>' : '')
      + (c.todo ? '<div class="cand-sum muted">待办：' + util.esc(c.todo) + '</div>' : '')
      + '<div class="cand-meta"><input type="date" class="input c-date" aria-label="业务日期" value="' + util.esc(c.date)
      + '"> ' + util.esc(meta.join(' · ')) + '</div>'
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
      /* 文件可指定已关闭的事项。目标不存在时留空，避免显示成列表第一项。 */
      html += '<select class="input c-target" title="更新到哪件事"><option value=""' + sel(!it) + '>选择事项</option>'
        + store.state.items.map(function (item) {
          return '<option value="' + util.esc(item.id) + '"' + sel(item.id === r.itemId) + '>'
            + util.esc(item.id + ' · ' + item.title + (model.isOpen(item) ? '' : '（' + item.status + '）')) + '</option>';
        }).join('') + '</select>';
      if (it) {
        html += '<div class="hint">' + (c.itemId === it.id ? '文件指定 · ' : '') + '当前' + util.esc(it.status)
          + (it.nextStep ? ' · 下一步 ' + util.esc(it.nextStep) : '') + '</div>';
        if (check.protect) {
          html += '<label class="span2"><input type="checkbox" class="c-override"' + (r.allowUpdate ? ' checked' : '')
            + '> 确认修改当前状态、标签和下一步' + (!model.isOpen(it) ? '（允许重新打开）' : '') + '</label>';
          if (!r.allowUpdate) return html + '</div>';
        }
      }
    } else {
      html += '<span class="muted small">保存时分配新编号</span>';
    }
    return html
      + '<select class="input c-dir" title="方向">' + ui.dirOptions(store.state, r.directionId) + '</select>'
      + '<select class="input c-role" title="角色">' + ui.options(s.roles, r.role) + '</select>'
      + '<select class="input c-cat" title="类别">' + ui.categoryOptions(store.state, r.category) + '</select>'
      + '<select class="input c-status" title="状态">' + ui.options(s.statuses, r.status) + '</select>'
      + '<input class="input span2 c-next" placeholder="' + (it ? '下一步（留空保留原值）' : '下一步（可留空）')
      + '" value="' + util.esc(r.nextStep) + '"></div>';
  }

  /* ---------- 文件 → 候选 ---------- */
  function addParsed(parsed) {
    if (!parsed.ok) { util.toast(parsed.error); return 0; }
    if (!parsed.candidates.length) { util.toast('文件里没有可识别的事项'); return 0; }
    var state = store.state;
    var rows = parsed.candidates.map(function (c) {
      var r = model.suggest(state, c);
      r.cand = c;
      r.meta = parsed.meta;
      return r;
    });
    if (!pending) pending = { rows: [] };
    pending.filter = 'all';
    pending.rows = pending.rows.concat(rows);
    return rows.length;
  }

  function handleFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    lastResult = null;
    var token = batch;
    Promise.all(files.map(function (f) {
      return util.readText(f).then(function (text) { return importer.parse(text, f.name); });
    })).then(function (results) {
      if (token !== batch) return;
      var n = 0;
      results.forEach(function (r) { n += addParsed(r); });
      if (pending) VD.app.refresh();
      if (n) util.toast('已识别 ' + n + ' 条，请确认后导入');
    }).catch(function (e) {
      util.toast(e && e.message ? e.message : '读取文件失败');
    });
  }

  function commit() {
    var total = model.commitBatch(store.state, pending.rows);
    if (total.error) {
      pending.filter = 'conflict';
      VD.app.refresh();
      util.toast(total.error);
      return;
    }
    if (total.updated || total.created) store.save();
    v.reset();
    lastResult = total;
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
          if (act) { onAct(act); return; }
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
        if (li) rowOf(li).nextStep = e.target.value;
      }
    });
  }

  function onAct(act) {
    if (act === 'pick') {
      var fi = document.getElementById('file-in');
      if (fi) fi.click();
      return;
    }
    if (act === 'load-sample') {
      lastResult = null;
      addParsed(importer.parse(JSON.stringify(VD.demo.sampleSummary(), null, 2), '示例_总结.json'));
      VD.app.refresh();
      return;
    }
    if (act.indexOf('filter-') === 0) {
      pending.filter = act.slice(7);
      repaint();
      return;
    }
    if (act === 'clear') { v.reset(); VD.app.refresh(); return; }
    if (act === 'confirm') { commit(); return; }
    if (act === 'go-dashboard') { VD.app.navigate('dashboard'); return; }
    if (act === 'again') { lastResult = null; VD.app.refresh(); }
  }

  /* 改了"更新到哪件事"之后，方向和标签跟着那件事走 */
  function inherit(r) {
    var it = model.itemById(store.state, r.itemId);
    if (!it) return;
    var tags = model.inheritTarget(r.cand, it);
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
    if (hasClass(node, 'c-act')) {
      r.action = node.value;
      if (r.action === 'update') inherit(r);
      else if (r.action === 'new') Object.assign(r, model.suggestFresh(store.state, r.cand));
    } else if (hasClass(node, 'c-target')) {
      r.itemId = node.value;
      inherit(r);
    } else if (hasClass(node, 'c-date')) {
      r.cand.date = node.value;
      r.cand.missingDate = false;
      r.cand.invalidDate = '';
    } else if (hasClass(node, 'c-override')) {
      r.allowUpdate = node.checked;
      repaint();
      return;
    } else if (hasClass(node, 'c-duplicate')) {
      r.includeDuplicate = node.checked;
    } else {
      if (hasClass(node, 'c-dir')) r.directionId = node.value;
      else if (hasClass(node, 'c-role')) r.role = node.value;
      else if (hasClass(node, 'c-cat')) r.category = node.value;
      else if (hasClass(node, 'c-status')) r.status = node.value;
      return;
    }
    r.allowUpdate = false;
    repaint();
  }

  /* 同一批次的其他条目也可能随之变为补录或重复。保留文件选择框及事件。 */
  function repaint() {
    document.getElementById('imp-review').innerHTML = reviewContent();
  }
})(typeof window !== 'undefined' ? window : globalThis);
