/* 单文件版实机检查：用本机的 Chrome 或 Edge 以"双击打开"的方式（file://）加载 dist/workbench.html，
   跑两遍：第一遍走一遍导入流程、把月度统计页走一遍，并写入一条标记数据；第二遍验证数据还在。
   用法：node test/file-check.js    找不到浏览器时会提示，可用环境变量 CHROME_PATH 指定浏览器路径。 */
var fs = require('fs');
var os = require('os');
var path = require('path');
var childProcess = require('child_process');

var root = path.join(__dirname, '..');
var source = path.join(root, 'dist', 'workbench.html');
var work = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-file-check-'));
var profile = path.join(work, 'profile');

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

/* 注入到页面末尾的自检脚本：run 为 '1' 或 '2'，结果写进 <pre id="vd-test-result"> */
function injected(run) {
  return [
    '<script>',
    '(function () {',
    '  var run = ' + JSON.stringify(run) + ';',
    '  var errs = [];',
    '  window.addEventListener("error", function (e) {',
    '    errs.push(String(e.message));',
    '    if (!document.getElementById("vd-test-result")) finish({ run: run, checks: {}, exception: String(e.error && e.error.stack || e.message) });',
    '  });',
    '  function finish(r) {',
    '    r.errors = errs;',
    '    var pre = document.createElement("pre");',
    '    pre.id = "vd-test-result";',
    '    pre.textContent = JSON.stringify(r);',
    '    document.body.appendChild(pre);',
    '  }',
    '  /* 月度统计页走一遍：切维度、展开一行、换趋势图画法、生成文字稿、切到按年、生成 Excel。都是同步重画，直接看结果 */',
    '  function statsChecks() {',
    '    var st = {}, nl = String.fromCharCode(10);',
    '    var q = function (x) { return document.querySelector(x); }, all = function (x) { return document.querySelectorAll(x).length; };',
    '    st.kpiCards = all(".grid-kpis .card");',
    '    st.period = q(".period-label").textContent;',
    '    st.bars = all(".chart rect[fill]");',
    '    st.dims = all(".dim-tabs button");',
    '    st.dirRows = all(".stats-table tr.row-main");',
    '    q("[data-dim=owner]").click();',
    '    st.ownerRows = all(".stats-table tr.row-main");',
    '    q(".stats-table tr.row-main").click();',
    '    st.expanded = all(".stats-table .row-items .item");',
    '    q("[data-dim=status]").click();',
    '    st.statusRows = all(".stats-table tr.row-main");',
    '    q("[data-tm=done]").click();',
    '    st.barsDone = all(".chart rect[fill]");',
    '    q("[data-act=draft]").click();',
    '    st.draftTitle = q("#draft-text").value.split(nl)[0];',
    '    st.draftLength = q("#draft-text").value.length;',
    '    var download = VD.util.download, copy = VD.util.copyText;',
    '    var editedDraft = q("#draft-text").value + nl + "手改最后一句";',
    '    q("#draft-text").value = editedDraft;',
    '    q("#draft-text").dispatchEvent(new Event("input", { bubbles: true }));',
    '    VD.util.download = function (name, text) { st.savedEditedDraft = text === editedDraft; };',
    '    VD.util.copyText = function (text, done) { st.copiedEditedDraft = text === editedDraft; done(true); };',
    '    try { q("[data-act=save-draft]").click(); q("[data-act=copy-draft]").click(); }',
    '    finally { VD.util.download = download; VD.util.copyText = copy; }',
    '    q("[data-type=year]").click();',
    '    st.yearPeriod = q(".period-label").textContent;',
    '    st.yearDraftTitle = q("#draft-text").value.split(nl)[0];',
    '    st.weeknav = all("#weeknav button");',
    '    var key = VD.util.monthKey();',
    '    st.xlsxSize = VD.xlsx.build(VD.stats.sheets(VD.store.state, VD.stats.period(VD.store.state, "month", key), VD.stats.trend(VD.store.state, "month", key))).length;',
    '    return st;',
    '  }',
    '  function everydayChecks(c, done) {',
    '    var q = function (selector) { return document.querySelector(selector); };',
    '    var item = VD.store.state.items.filter(function (it) { return it.title === "FILE-CHECK-MARKER"; })[0];',
    '    VD.app.openItem(item.id);',
    '    q("#d-vt").value = "复用规则";',
    '    q("#d-vb").value = "核对用时缩短一半";',
    '    q("#d-owner").value = "验收负责人";',
    '    q("#d-log").value = "验证了新规则";',
    '    q("[data-act=add-log]").click();',
    '    c.itemDraftPreserved = q("#d-vb").value === "核对用时缩短一半";',
    '    q("[data-act=toggle-done]").click();',
    '    c.itemDraftSaved = item.status === "已完成" && item.valueTech === "复用规则" && item.valueBiz === "核对用时缩短一半";',
    '    VD.app.navigate("ledger");',
    '    setTimeout(function () {',
    '      var owner = q("[data-f=owner]"); owner.value = "验收负责人";',
    '      owner.dispatchEvent(new Event("change", { bubbles: true }));',
    '      c.filteredItems = document.querySelectorAll("#ld-body tbody tr").length;',
    '      var exported = [], download = VD.util.download;',
    '      VD.util.download = function (name, text) { exported.push(text); };',
    '      try { q("[data-act=csv]").click(); q("[data-act=csv-all]").click(); }',
    '      finally { VD.util.download = download; }',
    '      c.filteredCSV = exported[0].indexOf("FILE-CHECK-MARKER") >= 0 && exported[0].split(String.fromCharCode(10)).length === 2;',
    '      c.allCSV = exported[1].length > exported[0].length;',
    '      VD.app.navigate("review");',
    '      setTimeout(function () {',
    '        var select = q("#rv-item"); select.selectedIndex = 1;',
    '        q("#rv-action").value = "简化";',
    '        q("#rv-note").value = "改用模板";',
    '        q(".review-grid [data-act=save]").click();',
    '        c.weekNoteSaved = /^简化 /.test(VD.model.getInvestment(VD.store.state, VD.app.week).note) && q("#rv-note").value === "改用模板";',
    '        q(\'[data-week="1"]\').click();',
    '        c.weekNoteFollowed = q(".review-action").textContent.indexOf("改用模板") >= 0;',
    '        done();',
    '      }, 100);',
    '    }, 100);',
    '  }',
    '  setTimeout(function () {',
    '    var r = { run: run, checks: {} }, c = r.checks;',
    '    try {',
    '      c.protocol = location.protocol;',
    '      c.kpiCards = document.querySelectorAll(".grid-kpis .card").length;',
    '      c.itemCards = document.querySelectorAll(".item").length;',
    '      c.storageOk = VD.store.available;',
    '      c.itemsAtStart = VD.store.state.items.length;',
    '      if (run === "1") {',
    '        VD.model.createItem(VD.store.state, { title: "FILE-CHECK-MARKER", directionId: "ai" });',
    '        VD.store.save();',
    '        location.hash = "importer";',
    '        setTimeout(function () {',
    '          document.querySelector(\'[data-act="load-sample"]\').click();',
    '          setTimeout(function () {',
    '            c.pendingRows = document.querySelectorAll(".cand").length;',
    '            document.querySelector(\'[data-act="confirm"]\').click();',
    '            setTimeout(function () {',
    '              c.resultText = document.querySelector(".result").innerText.replace(/\\s+/g, " ");',
    '              c.itemsAtEnd = VD.store.state.items.length;',
    '              c.sourcesAtEnd = VD.store.state.sources.length;',
    '              c.lastSourceStats = VD.store.state.sources[VD.store.state.sources.length - 1].stats;',
    '              location.hash = "stats";',
    '              setTimeout(function () {',
    '                c.stats = statsChecks();',
    '                everydayChecks(c, function () { finish(r); });',
    '              }, 150);',
    '            }, 50);',
    '          }, 50);',
    '        }, 200);',
    '      } else {',
    '        c.markerPersisted = VD.store.state.items.some(function (x) { return x.title === "FILE-CHECK-MARKER"; });',
    '        c.importPersisted = VD.store.state.sources.length === 3;',
    '        finish(r);',
    '      }',
    '    } catch (e) {',
    '      r.exception = String(e && e.stack || e);',
    '      finish(r);',
    '    }',
    '  }, 100);',
    '}());',
    '</script>'
  ].join('\n');
}

function runOnce(browser, run) {
  var html = fs.readFileSync(source, 'utf8');
  if (html.indexOf('</body>') < 0) throw new Error('dist/workbench.html 里没有 </body>');
  var file = path.join(work, 'run' + run + '.html');
  fs.writeFileSync(file, html.replace('</body>', injected(run) + '\n</body>'), 'utf8');
  var out = childProcess.spawnSync(browser, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--user-data-dir=' + profile,
    '--virtual-time-budget=6000',
    '--dump-dom', 'file:///' + file.replace(/\\/g, '/')
  ], { encoding: 'utf8', timeout: 60000 });
  if (out.status !== 0) throw new Error('浏览器退出码 ' + out.status + '：' + (out.stderr || '').slice(0, 400));
  var m = /<pre id="vd-test-result">([\s\S]*?)<\/pre>/.exec(out.stdout);
  if (!m) throw new Error('没有拿到自检结果（第 ' + run + ' 遍）');
  var text = m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return JSON.parse(text);
}

function clean(p) {
  if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
}

function main() {
  if (!fs.existsSync(source)) {
    console.log('找不到 dist/workbench.html，请先执行：node build.js');
    process.exit(1);
  }
  var browser = findBrowser();
  if (!browser) {
    console.log('没有找到 Chrome 或 Edge。可以用环境变量 CHROME_PATH 指定浏览器路径。');
    process.exit(2);
  }
  console.log('浏览器：' + browser);
  var failed = 0;
  function expect(name, ok, detail) {
    console.log('  ' + (ok ? 'ok   ' : 'FAIL ') + name + (detail ? '  ' + detail : ''));
    if (!ok) failed++;
  }
  try {
    var r1 = runOnce(browser, '1');
    console.log('第 1 遍：' + JSON.stringify(r1));
    expect('以 file:// 方式打开', r1.checks.protocol === 'file:');
    expect('看板渲染出 4 个指标卡', r1.checks.kpiCards === 4, '实际 ' + r1.checks.kpiCards);
    expect('浏览器本地存储可用', r1.checks.storageOk === true);
    expect('导入示例识别出 8 条', r1.checks.pendingRows === 8, '实际 ' + r1.checks.pendingRows);
    expect('确认导入后新建 1 条（另有 1 条检查用的标记事项）', r1.checks.itemsAtEnd === r1.checks.itemsAtStart + 2, r1.checks.resultText);
    expect('记下来源文件', r1.checks.sourcesAtEnd === 3);
    var st = r1.checks.stats || {};
    expect('月度统计页：4 个指标卡、趋势图、维度表都画出来了', st.kpiCards === 4 && st.bars >= 10 && st.dirRows >= 4 && /\d{4}年\d{1,2}月/.test(st.period || ''), JSON.stringify(st));
    expect('月度统计页：五个维度能切换，点一行展开事项', st.dims === 5 && st.ownerRows >= 1 && st.expanded >= 1 && st.statusRows >= 1);
    expect('月度统计页：趋势图能换画法', st.barsDone >= 1, st.barsDone + ' 根柱子');
    expect('月度统计页：按月、按年都能生成文字稿', /工作小结（素材稿）$/.test(st.draftTitle || '') && st.draftLength > 200 && /年度/.test(st.yearPeriod || '') && /工作总结（素材稿）$/.test(st.yearDraftTitle || ''), [st.draftTitle, st.yearPeriod, st.yearDraftTitle].join(' | '));
    expect('月度统计页：顶栏不再显示周切换', st.weeknav === 0);
    expect('月度统计页：Excel 能生成', st.xlsxSize > 3000, st.xlsxSize + ' 字节');
    expect('手改文字稿后，立即复制和保存都会使用编辑内容', st.savedEditedDraft && st.copiedEditedDraft);
    expect('添加进展保留表单，保存并完成一起写入价值描述', r1.checks.itemDraftPreserved && r1.checks.itemDraftSaved);
    expect('台账按负责人筛选，两个导出按钮使用各自的范围', r1.checks.filteredItems === 1 && r1.checks.filteredCSV && r1.checks.allCSV);
    expect('周复盘保存下周动作，切到下一周能看到上次选择', r1.checks.weekNoteSaved && r1.checks.weekNoteFollowed);
    expect('没有脚本错误', r1.errors.length === 0, r1.errors.join(' | '));
    if (r1.exception) expect('自检脚本没有抛异常', false, r1.exception);

    var r2 = runOnce(browser, '2');
    console.log('第 2 遍：' + JSON.stringify(r2));
    expect('重新打开后，上一次写入的事项还在', r2.checks.markerPersisted === true);
    expect('重新打开后，上一次的导入结果还在', r2.checks.importPersisted === true);
    expect('没有脚本错误', r2.errors.length === 0, r2.errors.join(' | '));
  } catch (e) {
    console.log('检查失败：' + (e && e.message || e));
    failed++;
  } finally {
    clean(work);
  }
  console.log(failed ? '\n有 ' + failed + ' 项未通过' : '\n单文件版实机检查全部通过');
  process.exitCode = failed ? 1 : 0;
}

main();
