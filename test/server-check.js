/* 持久化方式的实机检查：起一个真实的本地数据服务（临时目录、随机端口），用本机的 Chrome 或 Edge
   通过 http://127.0.0.1:端口/ 打开页面，走一遍改动，再检查磁盘上的数据文件；
   然后重启服务、换一个全新的浏览器配置重新打开，确认数据是从文件里读回来的，而不是浏览器里的旧数据。
   另外检查：月度统计页能画出来、不改数据；双击打开的单文件版能探测到正在运行的数据服务；两个窗口互相覆盖时会被拦下。

   用法：node test/server-check.js
   需要本机有 Python（py 启动器或 python 在 PATH 里），可用环境变量 VD_PYTHON 指定解释器路径。 */
var fs = require('fs');
var os = require('os');
var path = require('path');
var crypto = require('crypto');
var http = require('http');
var childProcess = require('child_process');

var root = path.join(__dirname, '..');
var work = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-server-check-'));
var appRoot = path.join(work, 'ideaplan');       // 给服务用的程序目录：dist 里放带自检脚本的页面
var dataDir = path.join(work, 'data');
var dataFile = path.join(dataDir, 'workbench.json');
var servers = [];
var failed = 0;

function expect(name, ok, detail) {
  console.log('  ' + (ok ? 'ok   ' : 'FAIL ') + name + (detail ? '  ' + detail : ''));
  if (!ok) failed++;
}

function findBrowser() {
  var candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean);
  for (var i = 0; i < candidates.length; i++) {
    if (fs.existsSync(candidates[i])) return candidates[i];
  }
  return null;
}

function findPython() {
  var candidates = [];
  if (process.env.VD_PYTHON) candidates.push({ cmd: process.env.VD_PYTHON, args: [] });
  candidates.push({ cmd: 'py', args: ['-3'] });
  candidates.push({ cmd: 'python', args: [] });
  for (var i = 0; i < candidates.length; i++) {
    var c = candidates[i];
    var out = childProcess.spawnSync(c.cmd, c.args.concat(['--version']), { encoding: 'utf8', timeout: 15000 });
    if (out.status === 0 && /Python 3\./.test((out.stdout || '') + (out.stderr || ''))) {
      var version = ((out.stdout || '') + (out.stderr || '')).trim();
      /* py 启动器自己会再拉起真正的 python.exe。拿到真正的解释器路径，停止服务时才能直接结束服务进程 */
      var real = childProcess.spawnSync(c.cmd, c.args.concat(['-c', 'import sys; sys.stdout.buffer.write(sys.executable.encode("utf-8"))']), { encoding: 'utf8', timeout: 15000 });
      if (real.status === 0 && (real.stdout || '').trim()) return { cmd: real.stdout.trim(), args: [], version: version };
      return { cmd: c.cmd, args: c.args, version: version };
    }
  }
  return null;
}

/* 启动服务，等到它报告端口号 */
function startServer(python, port, dir) {
  return new Promise(function (resolve, reject) {
    var child = childProcess.spawn(python.cmd, python.args.concat([
      path.join(root, 'server', 'server.py'), '--port', String(port), '--data-dir', dir, '--root', appRoot, '--no-browser'
    ]), { stdio: ['ignore', 'pipe', 'pipe'] });
    var out = '', err = '';
    var timer = setTimeout(function () {
      child.kill();
      reject(new Error('服务没有在 20 秒内启动。输出：' + out + err));
    }, 20000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', function (s) {
      out += s;
      var m = /PORT=(\d+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        var srv = { child: child, port: +m[1], log: function () { return out + err; } };
        servers.push(srv);
        resolve(srv);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', function (s) { err += s; });
    child.on('exit', function (code) {
      clearTimeout(timer);
      reject(new Error('服务提前退出了（代码 ' + code + '）：' + out + err));
    });
  });
}

function stopServer(srv) {
  return new Promise(function (resolve) {
    if (!srv || srv.child.exitCode !== null) return resolve();
    srv.child.once('exit', function () { resolve(); });
    /* Windows 上按进程树结束：即使解释器又拉起了子进程，也不会留下还在占着端口的后台进程 */
    if (process.platform === 'win32') {
      childProcess.spawnSync('taskkill', ['/PID', String(srv.child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      srv.child.kill();
    }
    setTimeout(resolve, 5000);
  });
}

function api(port, method, p, body) {
  return new Promise(function (resolve, reject) {
    var data = body === undefined ? null : JSON.stringify(body);
    var req = http.request({ host: '127.0.0.1', port: port, path: p, method: method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, function (res) {
      var chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        var text = Buffer.concat(chunks).toString('utf8');
        var json = null;
        try { json = JSON.parse(text); } catch (e) { json = null; }
        resolve({ status: res.statusCode, json: json, text: text });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function fileRev() {
  return crypto.createHash('sha256').update(fs.readFileSync(dataFile)).digest('hex').slice(0, 16);
}

async function waitForWorkflow(port, condition) {
  var deadline = Date.now() + 16000, data;
  do {
    data = (await api(port, 'GET', '/api/workflow')).json;
    if (data && condition(data)) return data;
    await new Promise(function (resolve) { setTimeout(resolve, 300); });
  } while (Date.now() < deadline);
  throw new Error('等待目录流程超时：' + JSON.stringify(data));
}

/* ---------- 注入到页面里的自检脚本：结果写进 <pre id="vd-test-result"> ---------- */
function injected(run, structuredFixture) {
  var errs = [];
  window.addEventListener('error', function (e) { errs.push(String(e.message)); });
  /* 这个脚本在应用初始化之前执行，所以能先看一眼浏览器里有没有旧数据 */
  var before = 'ERR';
  try { before = localStorage.getItem('vd.workbench.v1'); } catch (e) { before = 'ERR'; }
  function finish(r) {
    r.errors = errs;
    var pre = document.createElement('pre');
    pre.id = 'vd-test-result';
    pre.textContent = JSON.stringify(r);
    document.body.appendChild(pre);
  }
  /* 等同步层把改动写完（或者停下来等人处理） */
  function settled(cb, tries) {
    var stopped = VD.sync.status === 'idle' || VD.sync.status === 'conflict';
    if (stopped && (!VD.sync.dirty || VD.sync.status === 'conflict')) return cb();
    if (!tries) return cb();
    setTimeout(function () { settled(cb, tries - 1); }, 50);
  }
  /* 等到确实恢复正常：状态是"已保存"而且没有未写入的改动 */
  function waitIdle(cb, tries) {
    if (VD.sync.status === 'idle' && !VD.sync.dirty) return cb();
    if (!tries) return cb();
    setTimeout(function () { waitIdle(cb, tries - 1); }, 50);
  }
  function snapshot() {
    return { status: VD.sync.status, dirty: VD.sync.dirty, rev: VD.sync.rev, savedAt: VD.sync.savedAt };
  }
  function pill() { return (document.getElementById('sync-pill') || {}).innerText || ''; }
  /* 月度统计页走一遍：切维度、展开一行、换趋势图画法、生成文字稿、切到按年、生成 Excel。都是同步重画，直接看结果 */
  function statsChecks() {
    var st = {}, nl = String.fromCharCode(10);
    function q(x) { return document.querySelector(x); }
    function all(x) { return document.querySelectorAll(x).length; }
    st.kpiCards = all('.grid-kpis .card');
    st.period = q('.period-label').textContent;
    st.bars = all('.chart rect[fill]');
    st.dims = all('.dim-tabs button');
    st.dirRows = all('.stats-table tr.row-main');
    q('[data-dim=owner]').click();
    st.ownerRows = all('.stats-table tr.row-main');
    q('.stats-table tr.row-main').click();
    st.expanded = all('.stats-table .row-items .item');
    q('[data-tm=done]').click();
    st.barsDone = all('.chart rect[fill]');
    q('[data-act=draft]').click();
    st.draftTitle = q('#draft-text').value.split(nl)[0];
    q('[data-type=year]').click();
    st.yearPeriod = q('.period-label').textContent;
    st.yearDraftTitle = q('#draft-text').value.split(nl)[0];
    var key = VD.util.monthKey();
    st.xlsxSize = VD.xlsx.build(VD.stats.sheets(VD.store.state, VD.stats.period(VD.store.state, 'month', key), VD.stats.trend(VD.store.state, 'month', key))).length;
    st.clean = VD.sync.dirty === false && VD.sync.status === 'idle';   // 看统计不改数据
    return st;
  }
  setTimeout(function () {
    var r = { run: run, checks: {} }, c = r.checks;
    try {
      c.protocol = location.protocol;
      c.mode = VD.sync.mode;
      c.status = VD.sync.status;
      c.pill = pill();
      c.banner = (document.getElementById('sync-root') || {}).innerText || '';
      c.storageBeforeBoot = before === null ? 'empty' : 'had data';
      c.kpiCards = document.querySelectorAll('.grid-kpis .card').length;
      c.itemsAtStart = VD.store.state.items.length;
      c.markerAtStart = VD.store.state.items.some(function (x) { return x.title === 'SERVER-CHECK-MARKER'; });
      c.file = VD.sync.info && VD.sync.info.dataFile;
      c.sync = snapshot();
      if (run === '1') {
        VD.model.createItem(VD.store.state, { title: 'SERVER-CHECK-MARKER', directionId: 'ai' });
        VD.store.save();
        c.dirtyRightAfterSave = VD.sync.dirty;
        location.hash = 'importer';
        setTimeout(function () {
          document.querySelector('[data-act="load-sample"]').click();
          setTimeout(function () {
            c.pendingRows = document.querySelectorAll('.cand').length;
            document.querySelector('[data-act="confirm"]').click();
            settled(function () {
              c.itemsAtEnd = VD.store.state.items.length;
              c.sourcesAtEnd = VD.store.state.sources.length;
              c.sync = snapshot();
              c.pillAfter = pill();
              finish(r);
            }, 80);
          }, 100);
        }, 300);
      } else if (run === '3') {
        c.service = VD.sync.service;
        c.pill = pill();
        location.hash = 'settings';
        setTimeout(function () {
          c.hintOnSettings = document.getElementById('view').innerHTML.indexOf('切换到持久化模式') >= 0;
          finish(r);
        }, 300);
      } else if (run === '4') {
        /* 模拟另一个窗口先保存了：直接调接口写一份不一样的数据，然后本窗口再改 */
        var other = JSON.parse(JSON.stringify(VD.store.state));
        other.items[0].title = '别的窗口改的标题';
        var x = new XMLHttpRequest();
        x.open('PUT', '/api/state', true);
        x.setRequestHeader('Content-Type', 'application/json');
        x.onreadystatechange = function () {
          if (x.readyState !== 4) return;
          c.foreignWrite = x.status;
          VD.model.createItem(VD.store.state, { title: '本窗口的事' });
          VD.store.save();
          VD.sync.flushNow();
          settled(function () {
            c.statusAfterStaleSave = VD.sync.status;
            c.bannerAfter = (document.getElementById('sync-root') || {}).innerText || '';
            c.pillAfter = pill();
            VD.sync.onAct('overwrite');
            waitIdle(function () {
              c.statusAfterOverwrite = VD.sync.status;
              c.titles = VD.store.state.items.map(function (t) { return t.title; });
              finish(r);
            }, 80);
          }, 80);
        };
        x.send(JSON.stringify({ rev: VD.sync.rev, state: other }));
      } else if (run === '5') {
        VD.app.navigate('importer');
        setTimeout(function () {
          var input = document.getElementById('file-in'), selection = new DataTransfer();
          selection.items.add(new File([JSON.stringify(structuredFixture)], '结构化事项导入示例.json', { type: 'application/json' }));
          input.files = selection.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          function confirmWhenReady(tries) {
            var confirm = document.querySelector('[data-act=confirm]');
            if (!confirm && tries) { setTimeout(function () { confirmWhenReady(tries - 1); }, 50); return; }
            c.structuredPreview = !!document.querySelector('.imp-structured-logs');
            if (!confirm) { finish(r); return; }
            confirm.click();
            VD.app.navigate('value', { itemId: structuredFixture.items[0].id });
            setTimeout(function () {
              function q(selector) { return document.querySelector(selector); }
              try {
                q('#value-problem').value = '需要统一验收规范';
                q('#value-contribution').value = '协调验收';
                q('#value-outcome').value = '完成联调验收';
                q('[data-value-log]').click();
                q('[data-value-source]').click();
                q('[data-value-use="月报"]').click();
                q('[data-value-act=save]').click();
                waitIdle(function () { c.sync = snapshot(); finish(r); }, 70);
              } catch (e) { r.exception = String(e && e.stack || e); finish(r); }
            }, 100);
          }
          confirmWhenReady(25);
        }, 150);
      } else if (run === '6' || run === '7') {
        var creating = run === '6';
        VD.app.navigate('workflow');
        function waitWorkflow(step, tries) {
          try {
            if (step()) { finish(r); return; }
            if (tries) { setTimeout(function () { waitWorkflow(step, tries - 1); }, 80); return; }
            finish(r);
          } catch (e) { r.exception = String(e && e.stack || e); finish(r); }
        }
        var clicked = false;
        waitWorkflow(function () {
          if (creating) {
            var create = document.getElementById('workflow-create');
            if (!create || create.disabled) return false;
            if (!clicked) {
              document.getElementById('workflow-from').value = '2026-12-08';
              document.getElementById('workflow-to').value = '2026-12-12';
              create.click(); clicked = true; return false;
            }
            c.createdTask = /任务_T-/.test(document.getElementById('workflow-tasks').textContent);
            return c.createdTask;
          }
          if (!clicked) {
            var review = document.querySelector('[data-workflow-review]');
            if (!review || review.disabled) return false;
            review.click(); clicked = true; return false;
          }
          c.openedReview = VD.app.current === 'importer' && document.querySelectorAll('.cand').length === 1;
          return c.openedReview;
        }, 55);
      } else {
        c.sources = VD.store.state.sources.length;
        if (run === '2') {
          location.hash = 'stats';
          setTimeout(function () {   // 切换页签是异步的，等页面画完再看
            try { c.stats = statsChecks(); } catch (e) { r.exception = String(e && e.stack || e); }
            finish(r);
          }, 150);
        } else {
          finish(r);
        }
      }
    } catch (e) {
      r.exception = String(e && e.stack || e);
      finish(r);
    }
  }, 250);
}

function runOnce(browser, profile, url) {
  var out = childProcess.spawnSync(browser, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--user-data-dir=' + profile, '--virtual-time-budget=8000', '--dump-dom', url
  ], { encoding: 'utf8', timeout: 60000, maxBuffer: 64 * 1024 * 1024 });
  if (out.status !== 0) throw new Error('浏览器退出码 ' + out.status + '：' + (out.stderr || '').slice(0, 400));
  var m = /<pre id="vd-test-result">([\s\S]*?)<\/pre>/.exec(out.stdout);
  if (!m) throw new Error('没有拿到自检结果（' + url + '）');
  var text = m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return JSON.parse(text);
}

/* 把带自检脚本的页面放进服务用的程序目录。服务每次请求都从磁盘读页面，所以每遍可以换一份 */
function writeServedPage(run, fixture) {
  fs.mkdirSync(path.join(appRoot, 'dist'), { recursive: true });
  var html = fs.readFileSync(path.join(root, 'dist', 'workbench.html'), 'utf8');
  if (html.indexOf('</body>') < 0) throw new Error('dist/workbench.html 里没有 </body>');
  var args = JSON.stringify([run, fixture]).replace(/</g, '\\u003c');
  var script = run ? '<script>(' + injected.toString() + ').apply(null,' + args + ');</script>\n' : '';
  fs.writeFileSync(path.join(appRoot, 'dist', 'workbench.html'), html.replace('</body>', script + '</body>'), 'utf8');
}

async function main() {
  var source = path.join(root, 'dist', 'workbench.html');
  if (!fs.existsSync(source)) {
    console.log('找不到 dist/workbench.html，请先执行：node build.js');
    process.exit(1);
  }
  var browser = findBrowser();
  if (!browser) {
    console.log('没有找到 Chrome 或 Edge。可以用环境变量 CHROME_PATH 指定浏览器路径。');
    process.exit(2);
  }
  var python = findPython();
  if (!python) {
    console.log('没有找到 Python 3。可以用环境变量 VD_PYTHON 指定解释器路径。');
    process.exit(2);
  }
  console.log('浏览器：' + browser);
  console.log('Python：' + python.cmd + ' ' + python.args.join(' ') + '（' + python.version + '）');
  var srv = null, srv2 = null;
  try {
    /* ---------- 第 1 遍：第一次使用，改动并导入 ---------- */
    writeServedPage('1');
    srv = await startServer(python, 0, dataDir);
    console.log('服务已启动：http://127.0.0.1:' + srv.port + '/   数据目录：' + dataDir);
    var health = await api(srv.port, 'GET', '/api/health');
    expect('服务的健康检查正常，数据文件指向指定的目录', health.status === 200 && health.json.app === 'vd-workbench' && health.json.dataFile === dataFile, JSON.stringify(health.json));

    var r1 = runOnce(browser, path.join(work, 'profile-a'), 'http://127.0.0.1:' + srv.port + '/');
    console.log('第 1 遍：' + JSON.stringify(r1));
    expect('通过服务打开，数据走文件（同步模式 server）', r1.checks.protocol === 'http:' && r1.checks.mode === 'server');
    expect('启动时浏览器里没有任何旧数据', r1.checks.storageBeforeBoot === 'empty');
    expect('看板渲染出 4 个指标卡', r1.checks.kpiCards === 4, '实际 ' + r1.checks.kpiCards);
    expect('初始数据还没写进文件时，顶栏显示"保存中"', /保存中/.test(r1.checks.pill), r1.checks.pill);
    expect('改动之后标记为"还没写进文件"', r1.checks.dirtyRightAfterSave === true);
    expect('导入示例识别出 8 条', r1.checks.pendingRows === 8, '实际 ' + r1.checks.pendingRows);
    expect('最后全部写入：状态已保存、没有未写入的改动', r1.checks.sync.status === 'idle' && r1.checks.sync.dirty === false, JSON.stringify(r1.checks.sync));
    expect('写完之后顶栏显示"已保存"和时间', /^已保存 \d\d:\d\d:\d\d/.test(r1.checks.pillAfter), r1.checks.pillAfter);
    expect('没有脚本错误', r1.errors.length === 0, r1.errors.join(' | '));
    if (r1.exception) expect('自检脚本没有抛异常', false, r1.exception);

    /* ---------- 磁盘上的文件 ---------- */
    var text = fs.existsSync(dataFile) ? fs.readFileSync(dataFile, 'utf8') : '';
    var saved = text ? JSON.parse(text) : { items: [], sources: [] };
    expect('数据文件写到了指定的目录', fs.existsSync(dataFile));
    expect('文件指纹和页面记的一致', fileRev() === r1.checks.sync.rev, fileRev() + ' / ' + r1.checks.sync.rev);
    expect('标记事项在文件里', saved.items.some(function (x) { return x.title === 'SERVER-CHECK-MARKER'; }));
    expect('导入的结果在文件里', saved.sources.length === 3 && saved.items.length === r1.checks.itemsAtEnd, saved.items.length + ' 条事项');
    expect('文件是带缩进的 UTF-8，中文不转义', text.indexOf('\n  "version"') >= 0 && text.indexOf('\\u') < 0 && text.indexOf('直客') >= 0);
    expect('数据目录里是数据文件、快照目录和运行日志', JSON.stringify(fs.readdirSync(dataDir).sort()) === JSON.stringify(['backup', 'server.log', 'workbench.json']), fs.readdirSync(dataDir).join(', '));
    var rev1 = fileRev();

    /* ---------- 重启服务 ---------- */
    await stopServer(srv);
    servers = [];
    srv = await startServer(python, 0, dataDir);
    var backupFiles = fs.existsSync(path.join(dataDir, 'backup')) ? fs.readdirSync(path.join(dataDir, 'backup')) : [];
    expect('重新启动后留了当天的快照', backupFiles.length === 1, backupFiles.join(', '));

    /* ---------- 第 2 遍：全新的浏览器配置，数据应该从文件里读回来 ---------- */
    writeServedPage('2');
    var r2 = runOnce(browser, path.join(work, 'profile-b'), 'http://127.0.0.1:' + srv.port + '/');
    console.log('第 2 遍：' + JSON.stringify(r2));
    expect('这个浏览器配置里之前没有任何数据', r2.checks.storageBeforeBoot === 'empty');
    expect('事项从文件里读了回来', r2.checks.markerAtStart === true && r2.checks.itemsAtStart === r1.checks.itemsAtEnd, r2.checks.itemsAtStart + ' 条');
    expect('导入记录从文件里读了回来', r2.checks.sources === 3);
    expect('读回来之后没有多余写入（文件指纹没变）', r2.checks.sync.rev === rev1 && r2.checks.sync.status === 'idle' && r2.checks.sync.dirty === false, JSON.stringify(r2.checks.sync));
    expect('顶栏显示"已保存"和文件的上次修改时间', /^已保存 \d\d:\d\d:\d\d$/.test(r2.checks.pill), r2.checks.pill);
    var st = r2.checks.stats || {};
    expect('月度统计页：4 个指标卡、趋势图、维度表都画出来了', st.kpiCards === 4 && st.bars >= 10 && st.dirRows >= 4 && /\d{4}年\d{1,2}月/.test(st.period || ''), JSON.stringify(st));
    expect('月度统计页：切换维度、展开一行、换趋势图画法', st.dims === 5 && st.ownerRows >= 1 && st.expanded >= 1 && st.barsDone >= 1);
    expect('月度统计页：按月、按年都能生成文字稿', /工作小结（素材稿）$/.test(st.draftTitle || '') && /年度/.test(st.yearPeriod || '') && /工作总结（素材稿）$/.test(st.yearDraftTitle || ''), [st.draftTitle, st.yearPeriod, st.yearDraftTitle].join(' | '));
    expect('月度统计页：Excel 能生成', st.xlsxSize > 3000, st.xlsxSize + ' 字节');
    expect('看统计不改数据，文件指纹没变', st.clean === true && fileRev() === rev1);
    if (r2.exception) expect('自检脚本没有抛异常', false, r2.exception);
    expect('没有脚本错误', r2.errors.length === 0, r2.errors.join(' | '));

    /* ---------- 第 3 遍：双击打开的单文件版能探测到数据服务 ---------- */
    srv2 = await startServer(python, 18765, path.join(work, 'data-probe'));
    if (srv2.port === 18765) {
      var file = path.join(work, 'plain.html');
      fs.writeFileSync(file, fs.readFileSync(source, 'utf8').replace('</body>', '<script>(' + injected.toString() + ')("3");</script>\n</body>'), 'utf8');
      var r3 = runOnce(browser, path.join(work, 'profile-c'), 'file:///' + file.replace(/\\/g, '/'));
      console.log('第 3 遍：' + JSON.stringify(r3));
      expect('单文件版仍然是老方式（数据在浏览器）', r3.checks.protocol === 'file:' && r3.checks.mode === 'local');
      expect('探测到了正在运行的数据服务，顶栏给出切换入口', r3.checks.service === 'http://127.0.0.1:18765/' && r3.checks.pill.indexOf('切换') >= 0, r3.checks.pill);
      expect('设置页也给出切换说明', r3.checks.hintOnSettings === true);
      expect('没有脚本错误', r3.errors.length === 0, r3.errors.join(' | '));
    } else {
      console.log('  跳过 单文件版探测数据服务：默认端口 18765 被别的程序占用了');
    }

    /* ---------- 第 4 遍：两个窗口互相覆盖时被拦下 ---------- */
    writeServedPage('4');
    var r4 = runOnce(browser, path.join(work, 'profile-d'), 'http://127.0.0.1:' + srv.port + '/');
    console.log('第 4 遍：' + JSON.stringify(r4));
    expect('模拟的"另一个窗口"先保存成功', r4.checks.foreignWrite === 200);
    expect('本窗口带着过期指纹保存被拦下，进入冲突状态', r4.checks.statusAfterStaleSave === 'conflict' && r4.checks.bannerAfter.indexOf('数据文件在别处被更新过') >= 0);
    expect('顶栏标记变成"数据有冲突"', r4.checks.pillAfter.indexOf('数据有冲突') >= 0, r4.checks.pillAfter);
    expect('选择覆盖后恢复正常', r4.checks.statusAfterOverwrite === 'idle' && r4.checks.titles.indexOf('本窗口的事') >= 0);
    expect('文件里是覆盖后的内容', fs.readFileSync(dataFile, 'utf8').indexOf('本窗口的事') >= 0);
    expect('没有脚本错误', r4.errors.length === 0, r4.errors.join(' | '));

    /* ---------- 第 5 遍：用发布样例检查结构化字段和进展实际写入磁盘 ---------- */
    var fixture = JSON.parse(fs.readFileSync(path.join(root, 'samples', '结构化事项导入示例.json'), 'utf8'));
    writeServedPage('5', fixture);
    var r5 = runOnce(browser, path.join(work, 'profile-e'), 'http://127.0.0.1:' + srv.port + '/');
    var written = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    var expectedItem = fixture.items[0];
    var savedItem = written.items.find(function (it) { return it.id === expectedItem.id; });
    var savedLogs = written.logs.filter(function (log) { return log.itemId === expectedItem.id; });
    expect('结构化导入确认后已保存到磁盘', r5.checks.structuredPreview === true && r5.checks.sync && r5.checks.sync.dirty === false);
    expect('磁盘保存了原创建时间、业务日期、下一步和每条进展', !!savedItem
      && savedItem.createdAtTime === expectedItem.createdAt && savedItem.createdAt === expectedItem.createdAt.slice(0, 10)
      && savedItem.updatedAt === expectedItem.updatedAt && savedItem.nextStep === expectedItem.nextStep
      && savedLogs.length === fixture.logs.length && fixture.logs.every(function (entry) {
        return savedLogs.some(function (log) { return log.id === entry.id && log.date === entry.date && log.text === entry.text; });
      }));
    var archive = savedItem && savedItem.achievement;
    expect('价值档案及证据引用一起写进数据文件', !!archive && archive.outcome === '完成联调验收'
      && archive.uses.indexOf('月报') >= 0 && archive.logIds.length === 1 && archive.sourceIds.length === 1
      && savedLogs.some(function (log) { return log.id === archive.logIds[0]; })
      && written.sources.some(function (source) { return source.id === archive.sourceIds[0]; }));
    expect('结构化导入没有脚本错误', !r5.exception && r5.errors.length === 0, (r5.exception || '') + r5.errors.join(' | '));

    /* 新任务由浏览器创建，结果在浏览器关闭后由后台轮询入库。 */
    writeServedPage('6');
    var r6 = runOnce(browser, path.join(work, 'profile-f'), 'http://127.0.0.1:' + srv.port + '/');
    expect('浏览器可选日期并生成任务文件', r6.checks.createdTask && !r6.exception && !r6.errors.length);
    var status6 = (await api(srv.port, 'GET', '/api/workflow')).json;
    var task = status6.tasks.find(function (row) { return row.status === 'pending'; });
    if (!task) throw new Error('任务页没有生成待处理的任务');
    var payload = JSON.parse(fs.readFileSync(path.join(status6.paths.tasks, task.fileName), 'utf8'));
    expect('任务文件包含当前在办事项、时间和输出路径', payload.period.from === '2026-12-08' && payload.period.to === '2026-12-12'
      && payload.output.path === task.output && payload.openItems.some(function (it) { return it.title === 'SERVER-CHECK-MARKER'; }));
    var output = { format: 'iwork-summary', version: 1, taskId: task.id, period: payload.period,
      items: [{ title: '无浏览器目录入账验收', date: '2026-12-12', type: '进展', summary: '后台归档验收通过', todo: '继续核验' }] };
    var body = JSON.stringify(output);
    fs.writeFileSync(task.output + '.part', body, 'utf8');
    fs.renameSync(task.output + '.part', task.output);
    var standalone = JSON.parse(JSON.stringify(fixture));
    standalone.items[0].id = 'I-0991';
    standalone.items[0].title = '目录导入的结构化事项';
    standalone.logs.forEach(function (row) { row.itemId = 'I-0991'; });
    var name = '结构化结果.json';
    fs.writeFileSync(path.join(status6.paths.inbox, name), JSON.stringify(standalone), 'utf8');
    var finished = await waitForWorkflow(srv.port, function (data) {
      return data.tasks.some(function (row) { return row.id === task.id && row.status === 'completed'; })
        && data.files.some(function (row) { return row.name === name && row.status === 'imported'; });
    });
    var automatic = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    var autoItem = automatic.items.find(function (it) { return it.title === '无浏览器目录入账验收'; });
    var native = automatic.items.find(function (it) { return it.id === 'I-0991'; });
    expect('后台自动入库摘要并保持结构化事项的原始时间、下一步与进展', !!autoItem && autoItem.nextStep === '继续核验'
      && !!native && native.createdAtTime === standalone.items[0].createdAt && native.nextStep === standalone.items[0].nextStep
      && automatic.logs.filter(function (row) { return row.itemId === native.id; }).length === standalone.logs.length);
    expect('任务、结果与台账回执对得上', fs.existsSync(path.join(finished.paths.completedTasks, task.fileName))
      && finished.files.some(function (row) { return row.taskId === task.id && row.status === 'imported'; })
      && automatic.sources.some(function (row) { return row.taskId === task.id && !!row.automationHash; }));
    var completedRev = fileRev();
    fs.writeFileSync(path.join(status6.paths.inbox, '重复投递.json'), body, 'utf8');
    output.period = { from: '2026-12-10', to: '2026-12-12' };
    fs.writeFileSync(path.join(status6.paths.inbox, '期间不符.json'), JSON.stringify(output), 'utf8');
    await waitForWorkflow(srv.port, function (data) {
      return data.files.some(function (row) { return row.name === '重复投递.json' && row.status === 'imported'; })
        && data.files.some(function (row) { return row.name === '期间不符.json' && row.status === 'review'; });
    });
    expect('重复投递和待确认文件不改台账', fileRev() === completedRev);
    writeServedPage('7');
    var r7 = runOnce(browser, path.join(work, 'profile-g'), 'http://127.0.0.1:' + srv.port + '/');
    expect('待确认文件可以从任务页进入原导入预览', r7.checks.openedReview && !r7.exception && !r7.errors.length);
    expect('预览仍不写台账', fileRev() === completedRev);
  } catch (e) {
    console.log('检查失败：' + ((e && e.message) || e));
    failed++;
  } finally {
    for (var i = 0; i < servers.length; i++) await stopServer(servers[i]);
    if (srv2) await stopServer(srv2);
    fs.rmSync(work, { recursive: true, force: true });
  }
  console.log(failed ? '\n有 ' + failed + ' 项未通过' : '\n持久化方式实机检查全部通过');
  process.exit(failed ? 1 : 0);
}

main();
