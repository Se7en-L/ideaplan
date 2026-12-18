/* 同步层：页面由本地数据服务提供时（http://127.0.0.1:端口/），把每次改动自动写进数据文件 workbench.json；
   双击打开的单文件版（file://）下数据仍然只存在浏览器里，这里只负责提示"可以切换到持久化模式"。
   加载顺序在 store.js 之后。所有写入都走 store.save()，由它调用 sync.markDirty()。 */
(function (global) {
  'use strict';
  var VD = (global.VD = global.VD || {});
  var util = VD.util, store = VD.store;

  var INFO_KEY = 'vd.workbench.sync';   // 记着上一次写入时的文件指纹，断线后重新打开时据此判断能不能直接补写
  var APP = 'vd-workbench';
  var DEFAULT_PORT = 18765;             // 老方式页面只探测这个默认端口
  var DEBOUNCE = 400, RETRY = 5000;
  var AUTOMATION_POLL = 4000;
  var timer = null, retryTimer = null, inFlight = false, popOpen = false, bound = false;
  var snapshotJob = null, automationTimer = null, automationPulling = false, automationConflict = false;

  var sync = (VD.sync = {
    mode: 'local',      // local：数据在浏览器里；server：数据在本地数据服务的文件里
    status: 'idle',     // idle 已保存 | saving 保存中 | offline 连不上服务 | conflict 文件被别处更新过 | damaged 数据文件读不出来
    rev: null,          // 上一次加载或成功保存时的文件指纹
    dirty: false,       // 有改动还没写进文件
    seq: 0,             // 改动计数，用来判断"发出请求之后又改过"
    savedAt: null, info: null, service: null, notice: null,
    silent: false, resumed: false,
    transport: null     // 测试时替换。签名：transport(method, url, body, done)
  });

  /* ---------- 请求 ---------- */

  function request(method, url, body, done, blocking) {
    if (sync.transport) return sync.transport(method, url, body, done);
    if (!global.XMLHttpRequest) return done(0, null);
    var x = new XMLHttpRequest();
    try { x.open(method, url, !blocking); } catch (e) { return done(0, null); }
    if (!blocking) x.timeout = 8000;
    /* 带上 Content-Type 会让跨域的 GET 变成需要预检的请求，所以只在有请求体时才设 */
    if (body !== undefined) x.setRequestHeader('Content-Type', 'application/json; charset=utf-8');
    x.onreadystatechange = function () {
      if (x.readyState !== 4) return;
      var data = null;
      try { data = x.responseText ? JSON.parse(x.responseText) : null; } catch (e) { data = null; }
      done(x.status, data);
    };
    try { x.send(body === undefined ? null : JSON.stringify(body)); } catch (e) { done(0, null); }
  }

  function lsGet(key) {
    try { return global.localStorage ? global.localStorage.getItem(key) : null; } catch (e) { return null; }
  }
  function readInfo() {
    var raw = lsGet(INFO_KEY);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }
  function readLocalState() {
    var raw = lsGet(store.KEY);
    if (!raw) return null;
    try { var s = JSON.parse(raw); return s && s.settings ? s : null; } catch (e) { return null; }
  }
  /* 记下"已经写进文件的指纹"和"是否还有没写进去的改动"。重新打开页面时靠它恢复 */
  function writeInfo() {
    if (sync.mode !== 'server') return;
    try {
      var info = { rev: sync.rev, dirty: sync.dirty, conflict: sync.status === 'conflict' };
      if (info.conflict && automationConflict) info.automationConflict = true;
      if (global.localStorage) global.localStorage.setItem(INFO_KEY, JSON.stringify(info));
    } catch (e) { /* 浏览器不允许存时只是少了断线缓冲 */ }
  }

  /* ---------- 启动 ---------- */

  sync.init = function (done) {
    var proto = (global.location && global.location.protocol) || 'file:';
    bindEvents();
    if (proto !== 'http:' && proto !== 'https:') {
      store.initLocal();
      probe();
      return done();
    }
    request('GET', '/api/health', undefined, function (status, data) {
      if (status === 200 && data && data.app === APP) {
        sync.mode = 'server';
        sync.info = data;
        sync.notice = data.notice || null;
        sync.savedAt = data.modifiedAt || null;
        return load(done);
      }
      if (status === 0) return startOffline(done);
      store.initLocal();   // 是别的静态服务（比如开发预览）提供的页面：按老方式处理，数据在浏览器里
      done();
    });
  };

  function load(done) {
    request('GET', '/api/state', undefined, function (status, data) {
      if (status !== 200 || !data) return startOffline(done);
      var info = readInfo();
      var local = info && (info.dirty || info.conflict) ? readLocalState() : null;
      sync.rev = data.rev;
      if (data.modifiedAt) sync.savedAt = data.modifiedAt;
      if (data.damaged) {
        /* 文件读不出来时保留待写副本，等使用者决定 */
        if (local) {
          sync.rev = info.rev;
          sync.dirty = true;
        }
        sync.status = 'damaged';
        adoptQuiet(local, true);
        writeInfo();
      } else if (local && !info.conflict && info.rev === data.rev) {
        /* 上次断线时留下的改动，文件在那之后没被动过：浏览器里的这份更新，接着用并补写回文件 */
        store.adopt(local);
        sync.resumed = true;
      } else if (local) {
        /* 断线期间文件在别处改了：两边都有新内容，交给人来决定 */
        sync.rev = info.rev;
        sync.dirty = true;
        sync.status = 'conflict';
        automationConflict = !!info.automationConflict;
        adoptQuiet(local);
        writeInfo();
      } else if (data.state) {
        adoptQuiet(data.state);   // 文件里有的，装进来就行，不用再原样写一遍
        writeInfo();
      } else {
        store.adopt(null, !!(sync.info && sync.info.recoveredEmpty));
      }
      render();
      done();
      if (sync.info && sync.info.workflow && typeof document !== 'undefined' && !automationTimer) {
        automationTimer = setInterval(function () { if (!document.hidden) sync.pullAutomation(); }, AUTOMATION_POLL);
      }
    });
  }

  /* 页面是服务给的，但服务没响应（多半是刚被关掉）：用浏览器里的副本先顶着，状态显示为断线 */
  function startOffline(done) {
    sync.mode = 'server';
    var info = readInfo(), local = readLocalState();
    sync.rev = info ? info.rev : null;
    if (info && info.conflict && local) {
      sync.dirty = true;
      sync.status = 'conflict';
      automationConflict = !!info.automationConflict;
      adoptQuiet(local);
    } else {
      sync.status = 'offline';
      store.adopt(local);
    }
    render();
    done();
  }

  function adoptQuiet(state, noDemo) {
    sync.silent = true;
    store.adopt(state, noDemo);
    sync.silent = false;
  }

  /* 老方式页面：看看默认端口上有没有数据服务在跑。有就在顶栏给一个切换过去的入口 */
  function probe() {
    if (sync.transport || !global.XMLHttpRequest) return;
    request('GET', 'http://127.0.0.1:' + DEFAULT_PORT + '/api/health', undefined, function (status, data) {
      if (status === 200 && data && data.app === APP) {
        sync.service = 'http://127.0.0.1:' + DEFAULT_PORT + '/';
        render();
      }
    });
  }

  /* ---------- 保存 ---------- */

  /* 每次 store.save() 之后都会走到这里。攒 400 毫秒再写，连着改多次只发一个请求 */
  sync.markDirty = function () {
    if (sync.mode !== 'server' || sync.silent) return;
    sync.dirty = true;
    sync.seq++;
    writeInfo();
    if (sync.status === 'conflict' || sync.status === 'damaged') return;
    render();   // 标记从"已保存"变成"保存中"
    schedule(DEBOUNCE);
  };

  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(flush, ms);
  }
  function scheduleRetry() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(function () { if (sync.status === 'offline') flush(); }, RETRY);
  }

  function flush(blocking) {
    clearTimeout(timer);
    timer = null;
    if (sync.mode !== 'server' || !sync.dirty) return;
    if (sync.status === 'conflict' || sync.status === 'damaged') return;
    if (inFlight) {
      if (!blocking) schedule(150);   // 等上一笔回来后会接着写
      return;
    }
    var sent = sync.seq, wasOffline = sync.status === 'offline';
    inFlight = true;
    if (!wasOffline) setStatus('saving');   // 断线状态下每隔几秒会自动重试一次，不来回闪"保存中"
    request('PUT', '/api/state', { rev: sync.rev, state: store.state }, function (status, data) {
      inFlight = false;
      if (status === 200 && data && data.rev) {
        sync.rev = data.rev;
        automationConflict = false;
        sync.savedAt = data.savedAt || sync.savedAt;
        if (sync.seq === sent) sync.dirty = false;   // 发出请求之后又改过的话，dirty 保持为 true，马上再写一次
        setStatus('idle');
        if (wasOffline) util.toast('已重新连上数据服务，改动已写入文件');
        else if (sync.resumed) util.toast('断线期间的改动已写入文件');
        sync.resumed = false;
        if (sync.dirty) schedule(0);
        advanceSnapshot();
      } else if (status === 409) {
        automationConflict = !!(data && data.automation);
        setStatus('conflict');
        stopSnapshot('先处理数据冲突，再留快照');
      } else {
        setStatus('offline');
        stopSnapshot((data && data.error) || '当前改动还没有写入文件，暂时无法留快照');
        scheduleRetry();
      }
    }, blocking);
  }
  sync.flushNow = flush;

  sync.whenSaved = function (done) {
    var deadline = Date.now() + 9000;
    function check() {
      if (sync.mode !== 'server' || sync.status === 'conflict' || sync.status === 'damaged' || sync.status === 'offline') return done(false);
      if (!sync.dirty && !inFlight) return done(sync.status === 'idle');
      if (Date.now() >= deadline) return done(false);
      if (!inFlight) flush();
      setTimeout(check, 100);
    }
    check();
  };

  function canPullAutomation() {
    return sync.mode === 'server' && sync.info && sync.info.workflow && sync.rev && sync.status === 'idle'
      && !sync.dirty && !inFlight && !snapshotJob
      && (!VD.app || !VD.app.canRefreshForAutomation || VD.app.canRefreshForAutomation());
  }

  sync.pullAutomation = function (done) {
    done = done || function () {};
    if (automationPulling || !canPullAutomation()) return done(false);
    var before = sync.rev;
    automationPulling = true;
    request('GET', '/api/workflow/updates?rev=' + encodeURIComponent(before), undefined, function (status, data) {
      automationPulling = false;
      if (status !== 200 || !data || !data.state || !data.rev || data.rev === before
          || sync.rev !== before || !canPullAutomation()) return done(false);
      sync.rev = data.rev;
      sync.savedAt = data.modifiedAt || sync.savedAt;
      adoptQuiet(data.state);
      writeInfo();
      if (VD.app && VD.app.refreshAutomation) VD.app.refreshAutomation();
      else render();
      done(true);
    });
  };

  function stopSnapshot(message) {
    if (!snapshotJob) return;
    snapshotJob = null;
    util.toast(message + '。可在设置中先导出 JSON 备份');
  }

  function advanceSnapshot() {
    var job = snapshotJob;
    if (!job || job.taking || inFlight) return;
    if (sync.status === 'conflict' || sync.status === 'damaged') {
      stopSnapshot('数据文件需要先处理，暂时无法留快照');
      return;
    }
    if (sync.dirty) { flush(); return; }
    job.taking = true;
    var rev = sync.rev, seq = sync.seq;
    request('POST', '/api/snapshot', { rev: rev }, function (status, data) {
      if (snapshotJob !== job) return;
      job.taking = false;
      if (status === 409) {
        if (!sync.dirty && sync.rev !== rev) { advanceSnapshot(); return; }
        setStatus('conflict');
        stopSnapshot('文件已被别处更新，请先处理冲突');
      } else if (sync.status === 'conflict' || sync.status === 'damaged') {
        stopSnapshot('数据文件需要先处理，暂时无法留快照');
      } else if (status !== 200 || !data || (rev !== null && !data.file) ||
          (data.rev !== undefined && data.rev !== rev)) {
        stopSnapshot((data && data.error) || '留快照失败');
      } else if (sync.seq !== seq || sync.rev !== rev || sync.dirty) {
        advanceSnapshot();
      } else {
        snapshotJob = null;
        job.next(data.file || null);
      }
    });
  }

  /* 等待保存完成并确认快照后，再清空或导入备份 */
  sync.snapshot = function (next) {
    next = next || function () {};
    if (sync.mode !== 'server') return next();
    if (snapshotJob) { util.toast('正在留快照，请稍候'); return; }
    snapshotJob = { next: next, taking: false };
    advanceSnapshot();
  };

  function openFolder() {
    request('POST', '/api/open-folder', {}, function (status, data) {
      if (status !== 200) util.toast((data && data.error) || '打不开数据目录，可以手动打开：' + (sync.info && sync.info.dataDir || ''));
    });
  }

  /* ---------- 冲突与异常的处理 ---------- */

  sync.onAct = function (act) {
    var wasDamaged = false;
    if (act === 'pop') { popOpen = !popOpen; render(); return; }
    popOpen = false;
    if (act === 'retry') {
      flush();
    } else if (act === 'reload') {
      if (!global.confirm('重新加载之后，这个页面上还没写进文件的改动会丢失。确定吗？')) return;
      request('GET', '/api/state', undefined, function (status, data) {
        if (status !== 200 || !data) { util.toast('还是连不上数据服务，请先重新启动工作台'); return; }
        sync.rev = data.rev;
        sync.dirty = false;
        sync.resumed = false;
        automationConflict = false;
        if (data.modifiedAt) sync.savedAt = data.modifiedAt;
        sync.status = data.damaged ? 'damaged' : 'idle';
        adoptQuiet(data.state, data.damaged);
        writeInfo();
        render();
        if (VD.app) {
          if (VD.app.resetDrafts) VD.app.resetDrafts();
          VD.app.refresh();
        }
        util.toast(data.damaged ? '数据文件还是读不出来' : '已重新加载文件里的数据');
      });
    } else if (act === 'overwrite') {
      /* 覆盖：先取文件当前的指纹，带着它保存，服务就不会再拦 */
      wasDamaged = sync.status === 'damaged';
      request('GET', '/api/health', undefined, function (status, data) {
        if (status !== 200 || !data) { util.toast('还是连不上数据服务，请先重新启动工作台'); return; }
        sync.rev = data.rev;
        sync.status = 'idle';
        sync.resumed = false;
        if (!sync.dirty) sync.markDirtyForced();
        render();
        flush();
        if (sync.status === 'idle' || sync.status === 'saving') {
          util.toast(wasDamaged ? '已放弃原来的文件，从空数据开始' : '已用本页面的数据覆盖文件');
        }
      });
    } else if (act === 'save-local') {
      util.download('工作台备份_未写入_' + util.nowKey() + '.json', store.exportJSON(), 'application/json');
      render();
    } else if (act === 'open-folder') {
      openFolder();
    } else if (act === 'snapshot') {
      sync.snapshot(function (file) { util.toast(file ? '已留一份快照' : '还没有数据文件，无需留快照'); render(); });
    } else if (act === 'dismiss') {
      sync.notice = null;
      render();
    }
  };

  /* damaged 状态下页面里是空白数据、dirty 为 false；决定放弃文件后要主动写一次 */
  sync.markDirtyForced = function () {
    sync.dirty = true;
    sync.seq++;
    writeInfo();
  };

  /* ---------- 界面：顶栏的状态标记、顶部横幅、点开的小面板 ---------- */

  function setStatus(s) {
    sync.status = s;
    writeInfo();
    render();
  }

  function clock(iso) {
    return String(iso).length >= 19 ? String(iso).slice(11) : String(iso);
  }

  function render() {
    if (typeof document === 'undefined' || !document.getElementById) return;
    var pill = document.getElementById('sync-pill');
    if (pill) pill.outerHTML = sync.pillHTML();
    var root = document.getElementById('sync-root');
    if (root) root.innerHTML = sync.bannerHTML() + (popOpen ? popHTML() : '');
  }
  sync.render = render;

  sync.pillHTML = function () {
    var esc = util.esc;
    if (sync.mode !== 'server') {
      if (sync.service) {
        return '<a id="sync-pill" class="sync-pill is-hint" href="' + esc(sync.service) + '" title="本地数据服务正在运行。点这里切换过去，数据会存成文件。这里的数据不会自动带过去：请先在本页导出备份，再到那边导入">数据服务在运行 · 切换 →</a>';
      }
      return '<span id="sync-pill" class="sync-pill is-local" title="当前是双击打开的单文件版：数据只保存在这个浏览器里，清理浏览器数据、换浏览器或换电脑就没有了。用「启动工作台.bat」或 exe 启动，数据会存成文件。">数据在浏览器</span>';
    }
    var cls = 'is-ok', text = '已保存';
    if (sync.status === 'offline') { cls = 'is-off'; text = '未连接数据服务'; }
    else if (sync.status === 'conflict') { cls = 'is-bad'; text = '数据有冲突'; }
    else if (sync.status === 'damaged') { cls = 'is-bad'; text = '数据文件读不出来'; }
    else if (sync.status === 'saving' || sync.dirty) { cls = 'is-saving'; text = '保存中…'; }   // 攒着的 400 毫秒里也算保存中
    else if (sync.savedAt) text = '已保存 ' + clock(sync.savedAt);
    var file = sync.info && sync.info.dataFile ? sync.info.dataFile : '';
    return '<button type="button" id="sync-pill" class="sync-pill ' + cls + '" data-sync="pop" title="' + esc('数据文件：' + file) + '">'
      + '<span class="dot"></span>' + text + '</button>';
  };

  function banner(cls, title, text, buttons) {
    return '<div class="sync-banner ' + cls + '"><div class="sync-banner-text"><b>' + util.esc(title) + '</b>'
      + '<div class="small">' + util.esc(text) + '</div></div><div class="btn-row">' + buttons + '</div></div>';
  }

  sync.bannerHTML = function () {
    if (sync.mode !== 'server') return '';
    if (sync.status === 'offline') {
      return banner('warn', '和数据服务的连接断开了',
        '这个页面的改动暂时只保存在浏览器里，还没有写进文件。请重新启动工作台（启动工作台.bat 或 数字化工作台.exe），连上之后会自动写入。',
        '<button class="btn" data-sync="retry">重试</button>');
    }
    if (sync.status === 'conflict') {
      return banner('bad', '数据文件在别处被更新过',
        automationConflict ? '后台已写入自动导入结果，当前页面也有待保存的改动。先把本页面另存为备份，再选择如何处理。'
          : '可能是另一个窗口保存过，或者 workbench.json 被手工改了。为了不覆盖，这个页面之后的改动还没有写入文件。',
        '<button class="btn btn-primary" data-sync="reload">重新加载文件里的数据</button>'
        + '<button class="btn btn-danger" data-sync="overwrite">用本页面的数据覆盖文件</button>'
        + '<button class="btn" data-sync="save-local">先把本页面的数据另存为备份</button>');
    }
    if (sync.status === 'damaged') {
      return banner('bad', '数据文件读不出来',
        'workbench.json 不是有效的内容，可能是手工修改时弄坏了。修好之后点"重新加载"；如果决定放弃它，它会被改名留在数据目录里，然后从空数据开始。',
        '<button class="btn" data-sync="reload">重新加载</button>'
        + '<button class="btn btn-danger" data-sync="overwrite">放弃这个文件，从空数据开始</button>');
    }
    if (sync.notice) {
      return banner('info', '注意', sync.notice, '<button class="btn" data-sync="dismiss">知道了</button>');
    }
    return '';
  };

  function popHTML() {
    var info = sync.info || {};
    return '<div class="sync-pop"><div class="sync-pop-title">数据文件</div>'
      + '<div class="sync-pop-path"><code>' + util.esc(info.dataFile || '') + '</code></div>'
      + '<div class="muted small">上次保存：' + util.esc(String(sync.savedAt || '还没有写入').replace('T', ' ')) + '<br>每天自动留一份快照，保留最近 30 份：'
      + '<br><code>' + util.esc(info.backupDir || '') + '</code></div>'
      + '<div class="btn-row"><button class="btn" data-sync="open-folder">打开数据目录</button>'
      + '<button class="btn" data-sync="snapshot">立即备份快照</button></div></div>';
  }

  /* ---------- 事件 ---------- */

  function bindEvents() {
    if (bound || typeof document === 'undefined' || !document.addEventListener) return;
    bound = true;
    var root = document.getElementById('sync-root');
    if (root) {
      root.addEventListener('click', function (e) {
        var t = e.target;
        while (t && t.id !== 'sync-root') {
          if (t.getAttribute && t.getAttribute('data-sync')) { sync.onAct(t.getAttribute('data-sync')); return; }
          t = t.parentNode;
        }
      });
    }
    document.addEventListener('click', function (e) {
      var t = e.target, inside = false;
      while (t) {
        if (t.id === 'sync-pill' || t.id === 'sync-root') { inside = true; break; }
        t = t.parentNode;
      }
      if (!inside && popOpen) { popOpen = false; render(); }
    });
    /* 页面切到后台或被关掉之前，把还没写完的改动马上写掉 */
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) flush();
      else sync.pullAutomation();
    });
    if (global.addEventListener) {
      global.addEventListener('pagehide', function () { try { flush(true); } catch (e) { /* 关页面时的最后一下，失败就算了 */ } });
      global.addEventListener('online', function () { if (sync.status === 'offline') flush(); });
    }
  }

  /* 测试用：恢复到刚加载的状态 */
  sync._reset = function () {
    clearTimeout(timer);
    clearTimeout(retryTimer);
    clearInterval(automationTimer);
    timer = retryTimer = null;
    automationTimer = null;
    automationPulling = automationConflict = false;
    inFlight = false;
    snapshotJob = null;
    popOpen = false;
    sync.mode = 'local';
    sync.status = 'idle';
    sync.rev = null;
    sync.dirty = false;
    sync.seq = 0;
    sync.savedAt = null;
    sync.info = null;
    sync.service = null;
    sync.notice = null;
    sync.silent = false;
    sync.resumed = false;
    sync.transport = null;
  };
})(typeof window !== 'undefined' ? window : globalThis);
