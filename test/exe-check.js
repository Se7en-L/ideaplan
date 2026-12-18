/* exe 方式的实机检查：启动打包好的 数字化工作台.exe（指定一个空闲端口、临时数据目录、不打开浏览器），
   确认它能提供页面、能把数据写进文件；重复启动时会复用已在运行的实例；关掉再开数据还在。最后结束它。
   用法：node test/exe-check.js     （要先执行 py -3.12 server/build_exe.py） */
var fs = require('fs');
var os = require('os');
var path = require('path');
var http = require('http');
var net = require('net');
var childProcess = require('child_process');

var root = path.join(__dirname, '..');
var exe = path.join(root, '数字化工作台', '数字化工作台.exe');
var work = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-exe-check-'));
var dataDir = path.join(work, 'data');
var failed = 0, child = null;

function expect(name, ok, detail) {
  console.log('  ' + (ok ? 'ok   ' : 'FAIL ') + name + (detail ? '  ' + detail : ''));
  if (!ok) failed++;
}

function freePort() {
  return new Promise(function (resolve, reject) {
    var s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', function () {
      var p = s.address().port;
      s.close(function () { resolve(p); });
    });
  });
}

function api(port, method, p, body, extra) {
  return new Promise(function (resolve, reject) {
    var data = body === undefined ? null : JSON.stringify(body);
    var headers = {};
    if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
    Object.keys(extra || {}).forEach(function (k) { headers[k] = extra[k]; });
    /* 每个请求单独用一条连接：被拒绝的请求服务端会直接断开，复用连接会读到 ECONNRESET */
    var req = http.request({ host: '127.0.0.1', port: port, path: p, method: method, headers: headers, agent: false }, function (res) {
      var chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        var text = Buffer.concat(chunks).toString('utf8');
        var json = null;
        try { json = JSON.parse(text); } catch (e) { json = null; }
        resolve({ status: res.statusCode, json: json, text: text });
      });
    });
    req.setTimeout(5000, function () { req.destroy(new Error('请求超时')); });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

/* 启动 exe，等它的健康检查能通 */
async function launch(port) {
  var proc = childProcess.spawn(exe, ['--port', String(port), '--data-dir', dataDir, '--no-browser'], { stdio: 'ignore' });
  var deadline = Date.now() + 40000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error('exe 启动后就退出了（代码 ' + proc.exitCode + '）');
    try {
      var h = await api(port, 'GET', '/api/health');
      if (h.status === 200 && h.json && h.json.app === 'vd-workbench') return proc;
    } catch (e) { /* 还没起来，接着等 */ }
    await new Promise(function (r) { setTimeout(r, 400); });
  }
  throw new Error('exe 在 40 秒内没有启动服务');
}

function stop(proc) {
  return new Promise(function (resolve) {
    if (!proc || proc.exitCode !== null) return resolve();
    proc.once('exit', function () { resolve(); });
    childProcess.spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    setTimeout(resolve, 5000);
  });
}

/* 等一个进程自己退出，最多 waitMs 毫秒 */
function waitExit(proc, waitMs) {
  return new Promise(function (resolve) {
    if (proc.exitCode !== null) return resolve(proc.exitCode);
    var timer = setTimeout(function () { resolve(null); }, waitMs);
    proc.once('exit', function (code) { clearTimeout(timer); resolve(code); });
  });
}

async function main() {
  if (!fs.existsSync(exe)) {
    console.log('找不到 ' + exe + '，请先执行：py -3.12 server/build_exe.py');
    process.exit(1);
  }
  var state = { version: 1, seq: 1, demo: false, settings: { targetShare: 70, directions: [], categories: [], roles: [], statuses: [] }, items: [{ id: 'I-0001', title: 'exe 写入的事项' }], logs: [], investments: [], sources: [] };
  try {
    var port = await freePort();
    child = await launch(port);
    console.log('exe 已启动：http://127.0.0.1:' + port + '/   进程 ' + child.pid);
    var health = await api(port, 'GET', '/api/health');
    expect('健康检查正常，版本和数据目录都对', health.status === 200 && health.json.version === '2.0.0' && health.json.workflow === true
      && health.json.dataFile === path.join(dataDir, 'workbench.json'), JSON.stringify(health.json));
    var page = await api(port, 'GET', '/');
    expect('能提供页面', page.status === 200 && page.text.indexOf('数字化工作台') >= 0 && page.text.indexOf('VD.sync') >= 0, page.status + '，' + page.text.length + ' 字节');

    /* 这里是 Node 直接请求（不带 Origin，相当于本机上的脚本），再试一次来源不对的写请求 */
    var denied = await api(port, 'PUT', '/api/state', { rev: null, state: state }, { Origin: 'http://evil.example' });
    expect('来源不对的写请求被拒绝，文件没有被创建', denied.status === 403 && !fs.existsSync(path.join(dataDir, 'workbench.json')), '状态 ' + denied.status);
    var saved = await api(port, 'PUT', '/api/state', { rev: null, state: state });
    expect('数据能写进文件', saved.status === 200 && fs.existsSync(path.join(dataDir, 'workbench.json')), JSON.stringify(saved.json));
    var back = await api(port, 'GET', '/api/state');
    expect('写进去的能读回来，指纹一致', back.status === 200 && back.json.rev === saved.json.rev && back.json.state.items[0].title === 'exe 写入的事项');
    expect('运行日志也写了', fs.existsSync(path.join(dataDir, 'server.log')));
    var stale = await api(port, 'POST', '/api/snapshot', { rev: null });
    expect('旧指纹无法触发快照', stale.status === 409 && !fs.readdirSync(path.join(dataDir, 'backup')).length);

    var again = childProcess.spawn(exe, ['--port', String(port), '--data-dir', dataDir, '--no-browser'], { stdio: 'ignore' });
    var code = await waitExit(again, 15000);
    expect('重复启动时，第二个实例发现服务已在运行，自己退出', code === 0, '退出码 ' + code);
    expect('原来那个实例还在正常工作', (await api(port, 'GET', '/api/health')).status === 200);

    await stop(child);
    child = null;
    child = await launch(port);
    var after = await api(port, 'GET', '/api/state');
    expect('关掉再打开，数据还在', after.json.rev === saved.json.rev && after.json.state.items[0].title === 'exe 写入的事项');
    var snaps = fs.readdirSync(path.join(dataDir, 'backup'));
    expect('重新启动时留了当天的快照', snaps.length === 1, snaps.join(', '));
    var snap = await api(port, 'POST', '/api/snapshot', { rev: after.json.rev });
    expect('按新版接口留快照，返回同一数据版本', snap.status === 200 && snap.json.rev === after.json.rev && fs.existsSync(snap.json.file));

    var from = '2026-12-08', to = '2026-12-12';
    var task = await api(port, 'POST', '/api/workflow/tasks', { from: from, to: to, rev: after.json.rev });
    expect('exe 能生成待处理任务', task.status === 201 && task.json.status === 'pending');
    if (task.status !== 201) throw new Error(JSON.stringify(task.json));
    var fixture = { format: 'iwork-summary', version: 1, taskId: task.json.id, period: { from: from, to: to },
      items: [{ itemId: 'I-0001', title: 'exe 写入的事项', date: to, type: '进展', summary: '桌面端自动入账' }] };
    var uploading = task.json.output + '.part';
    fs.writeFileSync(uploading, JSON.stringify(fixture), 'utf8');
    fs.renameSync(uploading, task.json.output);
    var deadline = Date.now() + 14000, workflow;
    do {
      workflow = (await api(port, 'GET', '/api/workflow')).json;
      if (workflow.tasks.some(function (row) { return row.id === task.json.id && row.status === 'completed'; })) break;
      await new Promise(function (resolve) { setTimeout(resolve, 250); });
    } while (Date.now() < deadline);
    var disk = JSON.parse(fs.readFileSync(path.join(dataDir, 'workbench.json'), 'utf8'));
    expect('未打开浏览器时 exe 会自动入账并归档任务和结果', disk.logs.some(function (row) { return row.text === '桌面端自动入账'; })
      && workflow.tasks.some(function (row) { return row.id === task.json.id && row.status === 'completed'; })
      && workflow.files.some(function (row) { return row.taskId === task.json.id && row.status === 'imported'; }));
  } catch (e) {
    console.log('检查失败：' + ((e && e.message) || e));
    failed++;
  } finally {
    await stop(child);
    fs.rmSync(work, { recursive: true, force: true });
  }
  console.log(failed ? '\n有 ' + failed + ' 项未通过' : '\nexe 方式实机检查全部通过');
  process.exit(failed ? 1 : 0);
}

main();
