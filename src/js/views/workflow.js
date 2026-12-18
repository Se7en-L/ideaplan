/* 任务与自动导入。目录由本地服务管理，页面只提交任务和显示处理结果。 */
(function (global) {
  'use strict';
  var VD = global.VD, util = VD.util, sync = VD.sync;
  var view = (VD.views = VD.views || {}).workflow = {};
  var endpoint = '/api/workflow';
  var root, dates, data, loading, action, timer, generation = 0;
  var feedback, problem;
  var taskStatuses = { pending: '待执行', completed: '已完成' };
  var fileStatuses = { pending: '等待扫描', imported: '已导入', review: '待确认', failed: '导入失败' };
  var statusColors = { imported: 'imp-clear', completed: 'imp-clear', review: 'imp-review', failed: 'imp-conflict' };
  var folderLabels = { tasks: '待处理任务', inbox: '导入收件箱', review: '待确认文件', completedTasks: '已完成任务',
    imported: '已导入文件', failed: '失败文件' };

  view.reset = function () {
    clearTimeout(timer);
    var lastWeek = util.weekRange(util.weekKey(util.addDays(util.today(), -7)));
    dates = { from: util.toDateKey(lastWeek.start), to: util.toDateKey(lastWeek.end) };
    generation++;
    root = data = loading = action = timer = null;
    feedback = problem = '';
  };
  view.reset();

  function active() { return root && root.isConnected && VD.app.current === 'workflow'; }

  function request(method, route, body) {
    var controller = new AbortController();
    var timeout = setTimeout(function () { controller.abort(); }, 8000);
    var options = { method: method, signal: controller.signal, cache: 'no-store' };
    if (body !== undefined) {
      options.headers = { 'Content-Type': 'application/json; charset=utf-8' };
      options.body = JSON.stringify(body);
    }
    return global.fetch(endpoint + route, options).then(function (response) {
      return response.json().catch(function () { return null; }).then(function (payload) {
        if (response.ok && payload) return payload;
        var error = new Error(payload && payload.error || '本地服务没有返回可用的结果');
        error.status = response.status;
        throw error;
      });
    }).catch(function (error) {
      if (error.status) throw error;
      throw new Error('无法连接本地服务，请确认工作台仍在运行。');
    }).finally(function () { clearTimeout(timeout); });
  }

  view.render = function (el) {
    clearTimeout(timer);
    if (sync.mode !== 'server') {
      root = null;
      el.innerHTML = '<section class="card workflow-view"><h1>任务与自动导入</h1>'
        + '<p>请用「启动工作台.bat」或「数字化工作台.exe」打开此页。单文件版可在「导入」中手工选择文件。</p>'
        + '<button type="button" class="btn" data-workflow-manual>去手工导入</button></section>';
      el.querySelector('[data-workflow-manual]').onclick = function () { VD.app.navigate('importer'); };
      return;
    }
    el.innerHTML = '<div class="view workflow-view"><header class="card workflow-head">'
      + '<div><h1>任务与自动导入</h1><p class="muted">生成整理任务，将返回的 JSON 放入导入收件箱，由本地服务处理。</p></div>'
      + '<button type="button" class="btn" id="workflow-scan" data-workflow-action="scan">立即扫描</button></header>'
      + '<p id="workflow-status" role="status" aria-live="polite" class="workflow-status muted"></p>'
      + '<div class="grid workflow-setup"><section class="card" aria-labelledby="workflow-task-title">'
      + '<h2 id="workflow-task-title">生成任务文件</h2><p class="muted">任务包含所选日期、在办事项清单、方向关键词和输出路径。</p>'
      + '<form id="workflow-form" class="workflow-form">'
      + dateField('from', '开始日期') + dateField('to', '结束日期')
      + '<button class="btn btn-primary" id="workflow-create" type="submit">生成任务</button></form></section>'
      + '<section class="card" aria-labelledby="workflow-folder-title"><h2 id="workflow-folder-title">工作目录</h2>'
      + '<div id="workflow-folders" class="workflow-folders"></div></section></div>'
      + '<div class="grid workflow-results"><section class="card" aria-labelledby="workflow-tasks-title">'
      + '<h2 id="workflow-tasks-title">最近任务</h2><div id="workflow-tasks"></div></section>'
      + '<section class="card" aria-labelledby="workflow-files-title">'
      + '<h2 id="workflow-files-title">目录处理结果</h2><div id="workflow-files"></div></section></div></div>';
    root = el.firstChild;
    root.addEventListener('click', onClick);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onInput);
    root.addEventListener('submit', onSubmit);
    draw();
    if (!action) refresh();
  };

  function dateField(key, title) {
    return '<div class="field"><label for="workflow-' + key + '">' + title + '</label>'
      + '<input class="input" type="date" required id="workflow-' + key + '" value="' + util.esc(dates[key]) + '"></div>';
  }

  function sameHTML(el, html) {
    if (el.workflowHTML !== html) {
      el.innerHTML = html;
      el.workflowHTML = html;
    }
  }

  function draw() {
    if (!active()) return;
    var status = root.querySelector('#workflow-status');
    var text = problem || feedback || (data ? '' : '正在读取本地工作目录…');
    status.textContent = text;
    status.classList.toggle('bad', !!problem);
    root.querySelector('#workflow-create').disabled = !data || !!action;
    var scan = root.querySelector('#workflow-scan');
    scan.disabled = !!action || (!data && !problem);
    scan.textContent = data ? '立即扫描' : '重新连接';

    var paths = data && data.paths || {};
    sameHTML(root.querySelector('#workflow-folders'), Object.keys(folderLabels).filter(function (key) { return paths[key]; }).map(function (key) {
        return '<div class="workflow-folder"><div><strong>' + folderLabels[key] + '</strong><p class="small muted">'
          + util.esc(paths[key]) + '</p></div><button class="btn btn-sm" type="button" data-workflow-open="'
          + key + '">打开目录</button></div>';
      }).join('') || '<p class="muted small">连接本地服务后显示。</p>');
    sameHTML(root.querySelector('#workflow-tasks'), rowsHTML(data && data.tasks, taskRow, '还没有任务。'));
    var files = data && data.files;
    sameHTML(root.querySelector('#workflow-files'), rowsHTML(files, fileRow, '收件箱暂无处理记录。')
      + (Array.isArray(files) && files.some(function (file) { return file.status === 'review'; })
        ? '<p class="small muted workflow-empty">手工处理后，可从待确认目录移走原文件。</p>' : ''));
    Array.from(root.querySelectorAll('[data-workflow-open], [data-workflow-review]')).forEach(function (button) {
      button.disabled = !!action;
    });
  }

  function rowsHTML(rows, rowHTML, empty) {
    if (!data) return '';
    return Array.isArray(rows) && rows.length ? '<ul class="workflow-list">' + rows.map(rowHTML).join('') + '</ul>'
      : '<p class="muted small workflow-empty">' + empty + '</p>';
  }

  function badge(status, labels) {
    return '<span class="tag ' + (statusColors[status] || '') + '">' + (labels[status] || '状态未知') + '</span>';
  }

  function timeLabel(value) { return String(value || '').replace('T', ' ').slice(0, 19); }

  function taskRow(task) {
    var name = task.fileName || task.id;
    return '<li><div class="workflow-row-head"><strong>' + util.esc(name) + '</strong>' + badge(task.status, taskStatuses) + '</div>'
      + '<p class="muted small">' + util.esc(task.from) + ' 至 ' + util.esc(task.to) + '</p>'
      + (task.createdAt ? '<p class="muted small">生成于 ' + util.esc(timeLabel(task.createdAt)) + '</p>' : '')
      + (task.output ? '<p class="muted small">结果保存到 ' + util.esc(task.output) + '</p>' : '') + '</li>';
  }

  function fileRow(file) {
    var review = file.status === 'review';
    var details = [timeLabel(file.handledAt || file.modifiedAt), file.taskId].filter(Boolean).join(' · ');
    return '<li><div class="workflow-row-head"><strong>' + util.esc(file.name) + '</strong>' + badge(file.status, fileStatuses) + '</div>'
      + (details ? '<p class="muted small">' + util.esc(details) + '</p>' : '')
      + (file.message ? '<p class="muted small">' + util.esc(file.message) + '</p>' : '')
      + (review ? '<button type="button" class="btn btn-sm" data-workflow-review="'
        + util.esc(file.storedName || file.name) + '">核对并导入</button>' : '') + '</li>';
  }

  function schedule() {
    clearTimeout(timer);
    if (active() && !action && data) timer = setTimeout(refresh, 5000);
  }

  function refresh() {
    clearTimeout(timer);
    if (!active()) return Promise.resolve();
    if (loading) return loading;
    var current = generation;
    loading = request('GET', '').then(function (result) {
      if (current !== generation) return;
      data = result;
      if (!action) problem = '';
    }).catch(function (error) {
      if (current !== generation) return;
      problem = error.status === 404 ? '请重新启动 2.0 版工作台，以启用目录导入。' : error.message;
    }).finally(function () {
      if (current !== generation) return;
      loading = null;
      draw();
      schedule();
    });
    return loading;
  }

  function run(message, work) {
    if (action) return;
    clearTimeout(timer);
    var current = generation;
    action = message;
    feedback = message;
    problem = '';
    draw();
    (loading || Promise.resolve()).then(function () {
      if (current === generation) return work(current);
    }).catch(function (error) {
      if (current === generation) problem = error.message;
    }).finally(function () {
      if (current !== generation) return;
      if (feedback === message) feedback = '';
      action = null;
      draw();
      schedule();
    });
  }

  function onInput(e) {
    if (e.target.id === 'workflow-from') dates.from = e.target.value;
    if (e.target.id === 'workflow-to') dates.to = e.target.value;
  }

  function onSubmit(e) {
    e.preventDefault();
    if (action || !data) return;
    var from = root.querySelector('#workflow-from').value, to = root.querySelector('#workflow-to').value;
    if (!util.parseDate(from) || !util.parseDate(to) || from > to) {
      problem = '请选择有效的日期范围，结束日期不能早于开始日期。';
      draw();
      return;
    }
    run('正在生成任务…', function (current) {
      return new Promise(function (resolve) { sync.whenSaved(resolve); }).then(function (ready) {
        if (current !== generation) return null;
        if (!ready) throw new Error('请先等台账保存成功，或处理数据冲突后再生成任务。');
        return request('POST', '/tasks', { from: from, to: to, rev: sync.rev });
      }).then(function (task) {
        if (current !== generation || !task) return;
        feedback = '已生成任务 ' + (task.fileName || task.id || '') + '。';
        return refresh();
      });
    });
  }

  function onClick(e) {
    var button = e.target.closest('button');
    if (!button || action) return;
    var folder = button.getAttribute('data-workflow-open');
    var file = button.getAttribute('data-workflow-review');
    if (folder) run('正在打开目录…', function () { return request('POST', '/open', { folder: folder }); });
    if (file) run('正在读取待确认文件…', function (current) {
      return request('GET', '/file?name=' + encodeURIComponent(file)).then(function (result) {
        return new Promise(function (resolve) { sync.pullAutomation(resolve); }).then(function () {
          if (current === generation && active()) VD.app.navigate('importer', { workflowFile: result });
        });
      });
    });
    if (button.id !== 'workflow-scan') return;
    if (!data) { problem = ''; draw(); refresh(); return; }
    run('正在扫描目录…', function (current) {
      return request('POST', '/scan', {}).then(function (result) {
        if (current !== generation) return;
        data = result;
        feedback = '目录扫描完成。';
        if (sync.pullAutomation) sync.pullAutomation();
      });
    });
  }
})(typeof window !== 'undefined' ? window : globalThis);
