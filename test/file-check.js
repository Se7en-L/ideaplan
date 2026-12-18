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
    '    q("[data-act=project]").click();',
    '    var project = q("#draft-text").value;',
    '    st.projectSections = /项目管理版/.test(project) && /分方向进展/.test(project) && /当前卡点与逾期/.test(project) && /后续行动/.test(project);',
    '    var editedProject = project + nl + "管理版改稿";',
    '    q("#draft-text").value = editedProject;',
    '    q("#draft-text").dispatchEvent(new Event("input", { bubbles: true }));',
    '    q("[data-act=summary]").click();',
    '    var hasSummary = /工作摘要/.test(q("#draft-text").value);',
    '    q("[data-act=project]").click();',
    '    st.projectKeepsEdits = hasSummary && q("#draft-text").value === editedProject;',
    '    q("[data-act=draft]").click();',
    '    st.projectKeepsEdits = st.projectKeepsEdits && q("#draft-text").value === editedDraft;',
    '    q("[data-type=year]").click();',
    '    st.yearPeriod = q(".period-label").textContent;',
    '    st.yearDraftTitle = q("#draft-text").value.split(nl)[0];',
    '    st.weeknav = all("#weeknav button");',
    '    var key = VD.util.monthKey();',
    '    st.xlsxSize = VD.xlsx.build(VD.stats.sheets(VD.store.state, VD.stats.period(VD.store.state, "month", key), VD.stats.trend(VD.store.state, "month", key))).length;',
    '    return st;',
    '  }',
    '  function dashboardChecks(c, done) {',
    '    var q = function (selector) { return document.querySelector(selector); };',
    '    var current = VD.app.week;',
    '    var item = VD.store.state.items.find(function (it) { return it.title === "管理建议验收"; });',
    '    q("#advice-next > summary").click();',
    '    q("[data-advice-item=" + item.id + "]").click();',
    '    c.adviceOpensItem = q("#d-title").value === item.title;',
    '    VD.app.closeDrawer();',
    '    var bar = q(".trend-week");',
    '    bar.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));',
    '    var chosen = VD.app.week;',
    '    c.chartSelectsWeek = chosen !== current && q(".trend-week[aria-pressed=true]").getAttribute("data-select-week") === chosen;',
    '    c.historicalAdvice = !q("#advice-next") && !q("#advice-progress");',
    '    q("[data-queue=due]").click();',
    '    c.queueChanges = q("[data-queue=due]").getAttribute("aria-pressed") === "true";',
    '    q("[data-query=completed]").click();',
    '    setTimeout(function () {',
    '      var week = VD.util.weekRange(chosen);',
    '      c.completedDrilldown = q("[data-f=focus]").value === "completed" && q("[data-f=from]").value === VD.util.toDateKey(week.start) && q("[data-f=to]").value === VD.util.toDateKey(week.end);',
    '      VD.app.setWeek(current);',
    '      done();',
    '    }, 80);',
    '  }',
    '  function originChecks(c, done) {',
    '    var q = function (selector) { return document.querySelector(selector); };',
    '    VD.app.navigate("importer");',
    '    setTimeout(function () {',
    '      var again = q("[data-act=again]"); if (again) again.click();',
    '      var file = new File([JSON.stringify({ generatedAt: "2027-01-01 18:00",',
    '        items: [{ title: "Z94周归属验收", date: "2026-12-10", summary: "Z94" }] })], "跨年来源.json",',
    '        { lastModified: new Date(2027, 1, 4).getTime() });',
    '      var files = new DataTransfer(); files.items.add(file);',
    '      var input = q("#file-in"); input.files = files.files;',
    '      input.dispatchEvent(new Event("change", { bubbles: true }));',
    '      setTimeout(function () {',
    '        q("[data-act=confirm]").click();',
    '        var item = VD.store.state.items.find(function (it) { return it.title === "Z94周归属验收"; });',
    '        var origin = VD.model.itemOrigin(VD.store.state, item);',
    '        c.originSeparate = origin.week === "2026-W53" && origin.month === "2027-01" && item.createdAt === "2026-12-10";',
    '        VD.app.navigate("ledger");',
    '        setTimeout(function () {',
    '          q("[data-act=clear-filters]").click();',
    '          q("#ld-origin summary").click();',
    '          setTimeout(function () { checkOriginTable(c, done); }, 40);',
    '        }, 80);',
    '      }, 120);',
    '    }, 80);',
    '  }',
    '  function checkOriginTable(c, done) {',
    '    var q = function (selector) { return document.querySelector(selector); };',
    '    q(\'[data-origin="2026-W53"]\').click();',
    '    var list = document.querySelectorAll("#ld-body tbody tr");',
    '    c.originFiltered = list.length === 1 && list[0].querySelector(".ledger-origin-cell").textContent.indexOf("2026-W53") >= 0;',
    '    var download = VD.util.download;',
    '    VD.util.download = function (_, csv) {',
    '      c.originCSV = csv.indexOf("所属周") >= 0 && csv.indexOf("2026-W53,2027-01-01,2027-01") >= 0;',
    '    };',
    '    try { q("[data-act=csv]").click(); } finally { VD.util.download = download; }',
    '    list[0].click();',
    '    c.originDrawer = q("#item-origin").textContent.indexOf("跨年来源.json") >= 0;',
    '    VD.app.closeDrawer();',
    '    q("[data-act=clear-origin]").click();',
    '    q("[data-act=origin-month]").click();',
    '    q(\'[data-origin="2027-01"]\').click();',
    '    c.originMonthFiltered = document.querySelectorAll("#ld-body tbody tr").length === 1;',
    '    structuredChecks(c, done);',
    '  }',
    '  var structuredId = "I-0900", suppliedCreatedAt = "2026-09-03T08:20:44+08:00";',
    '  function chooseJSONFile(name, data, selector, next) {',
    '    var again = document.querySelector("[data-act=again]");',
    '    if (again) again.click();',
    '    var files = new DataTransfer();',
    '    files.items.add(new File([JSON.stringify(data)], name, { type: "application/json" }));',
    '    var input = document.getElementById("file-in");',
    '    input.files = files.files;',
    '    input.dispatchEvent(new Event("change", { bubbles: true }));',
    '    var deadline = Date.now() + 1500;',
    '    function awaitPreview() {',
    '      var preview = document.querySelector(selector);',
    '      if (preview) { next(preview); return; }',
    '      if (Date.now() >= deadline) throw new Error("未显示 JSON 导入预览 " + name);',
    '      setTimeout(awaitPreview, 40);',
    '    }',
    '    awaitPreview();',
    '  }',
    '  function structuredItem() { return VD.model.itemById(VD.store.state, structuredId); }',
    '  function structuredLogs(texts) {',
    '    var logs = VD.model.logsOf(VD.store.state, structuredId);',
    '    return logs.length === texts.length && texts.every(function (pair) {',
    '      return logs.some(function (log) { return log.date === pair[0] && log.text === pair[1]; });',
    '    });',
    '  }',
    '  function structuredChecks(c, done) {',
    '    var q = function (selector) { return document.querySelector(selector); };',
    '    var nested = { id: "L-z951-first", date: "2026-09-04", text: "收集联调数据", at: 1788487620000 };',
    '    var separate = { id: "L-z951-second", itemId: structuredId, date: "2026-09-06", text: "完成验收" };',
    '    var expected = [[nested.date, nested.text], [separate.date, separate.text]];',
    '    VD.app.navigate("importer");',
    '    setTimeout(function () {',
    '      chooseJSONFile("结构化事项.json", { items: [{ id: structuredId, title: "Z951结构化验收",',
    '        createdAt: suppliedCreatedAt, updatedAt: "2026-09-07", dueDate: "2026-09-10",',
    '        doneAt: "2026-09-06", nextStep: "预约上线复核", status: "已完成", directionId: "ai",',
    '        category: "团队管理", role: "直接产出", owner: "陈工", valueTech: "保留结构", valueBiz: "可追溯",',
    '        logs: [nested] }], logs: [separate] }, "#imp-review .cand", function (row) {',
    '        c.structuredPreview = row.textContent.indexOf("预约上线复核") >= 0 && !!row.querySelector(".imp-structured")',
    '          && !!row.querySelector(".imp-structured-logs") && !structuredItem();',
    '        q("[data-act=confirm]").click();',
    '        var item = structuredItem();',
    '        c.structuredFields = !!item && item.createdAt === "2026-09-03" && item.createdAtTime === suppliedCreatedAt',
    '          && item.updatedAt === "2026-09-07" && item.doneAt === "2026-09-06" && item.dueDate === "2026-09-10"',
    '          && item.nextStep === "预约上线复核" && item.owner === "陈工" && item.valueTech === "保留结构"',
    '          && item.valueBiz === "可追溯" && item.status === "已完成" && item.directionId === "ai"',
    '          && item.category === "团队管理" && item.role === "直接产出";',
    '        c.structuredLogs = structuredLogs(expected) && VD.model.logsOf(VD.store.state, structuredId).some(function (log) {',
    '          return log.id === nested.id && log.at === nested.at;',
    '        });',
    '        if (item) {',
    '          VD.app.openItem(item.id);',
    '          c.structuredDrawer = q("#d-next").value === item.nextStep && document.querySelectorAll("#drawer-root .logs li").length === 2',
    '            && q("#item-created-at").textContent.indexOf("2026-09-03") >= 0;',
    '          VD.app.closeDrawer();',
    '        }',
    '        var later = { itemId: structuredId, date: "2026-09-08", text: "确认复核完成" };',
    '        chooseJSONFile("结构化更新.json", { items: [{ id: structuredId, title: "Z951结构化验收",',
    '          updatedAt: later.date, nextStep: "" }], logs: [later] }, "#imp-review .cand", function (update) {',
    '          var action = update.querySelector(".c-act");',
    '          c.structuredSameId = action && action.value === "update";',
    '          var allow = update.querySelector(".c-override");',
    '          if (allow) allow.click();',
    '          q("[data-act=confirm]").click();',
    '          item = structuredItem();',
    '          c.structuredUpdate = !!item && item.nextStep === "" && item.owner === "陈工" && item.updatedAt === later.date',
    '            && item.createdAtTime === suppliedCreatedAt && item.doneAt === "2026-09-06" && item.status === "已完成"',
    '            && structuredLogs(expected.concat([[later.date, later.text]]));',
    '          backupPreviewChecks(c, function () { archiveChecks(c, function () { promptChecks(c, done); }); });',
    '        });',
    '      });',
    '    }, 80);',
    '  }',
    '  function backupPreviewChecks(c, done) {',
    '    var before = VD.store.exportJSON(), backup = JSON.parse(before);',
    '    backup.items = [{ id: "I-0100", title: "待恢复预览验收", createdAt: "2026-09-03", updatedAt: "2026-09-03" }];',
    '    backup.logs = []; backup.investments = []; backup.sources = []; backup.seq = 100; backup.demo = false;',
    '    chooseJSONFile("完整备份验收.json", backup, "[data-act=restore-backup]", function (restore) {',
    '      c.backupPreviewSafe = VD.store.exportJSON() === before;',
    '      var confirm = window.confirm, prompted = false;',
    '      window.confirm = function () { prompted = true; return false; };',
    '      try { restore.click(); } finally { window.confirm = confirm; }',
    '      c.backupCancelSafe = prompted && VD.store.exportJSON() === before;',
    '      document.querySelector("[data-act=cancel-backup]").click();',
    '      c.backupCancelSafe = c.backupCancelSafe && !document.querySelector("[data-act=restore-backup]")',
    '        && VD.store.exportJSON() === before;',
    '      done();',
    '    });',
    '  }',
    '  function archiveChecks(c, done) {',
    '    var q = function (selector) { return document.querySelector(selector); };',
    '    var item = structuredItem(), before = item.updatedAt;',
    '    VD.app.openItem(item.id);',
    '    q("[data-act=open-value]").click();',
    '    setTimeout(function () {',
    '      c.archiveOpens = q("#value-form").dataset.itemId === item.id && !q("#d-title");',
    '      q("#value-problem").value = "验收口径不一致";',
    '      q("#value-contribution").value = "推动三方统一规则";',
    '      q("#value-outcome").value = "节约 5 小时";',
    '      q("[data-value-log]").click();',
    '      q("[data-value-source]").click();',
    '      q(\'[data-value-use="述职"]\').click();',
    '      q("[data-value-act=save]").click();',
    '      var evidence = VD.value.evidence(VD.store.state, item);',
    '      c.archiveSaved = item.achievement.contribution === "推动三方统一规则" && item.updatedAt === before',
    '        && evidence.logs.length === 1 && evidence.sources.length === 1;',
    '      var use = q("#value-use"); use.value = "月报"; use.dispatchEvent(new Event("change", { bubbles: true }));',
    '      c.archiveFilters = q("[data-value-act=download]").disabled;',
    '      use.value = "述职"; use.dispatchEvent(new Event("change", { bubbles: true }));',
    '      var download = VD.util.download;',
    '      VD.util.download = function (name, text) { c.archiveExport = /节约 5 小时/.test(text) && /进展记录/.test(text) && /来源文件/.test(text); };',
    '      try { q("[data-value-act=download]").click(); } finally { VD.util.download = download; }',
    '      done();',
    '    }, 80);',
    '  }',
    '  function promptChecks(c, done) {',
    '    var q = function (selector) { return document.querySelector(selector); };',
    '    function change(node, value, event) { node.value = value; node.dispatchEvent(new Event(event, { bubbles: true })); }',
    '    VD.app.navigate("settings");',
    '    setTimeout(function () {',
    '      var preview = q("#s-prompt"), copy = q("[data-act=copy-prompt]");',
    '      c.promptTimeDefaults = q("#s-prompt-from-time").value === "00:00" && q("#s-prompt-to-time").value === "23:59";',
    '      change(q("#s-prompt-from"), "2026-12-15", "input");',
    '      change(q("#s-prompt-to"), "2026-12-18", "change");',
    '      change(q("#s-prompt-from-time"), "12:00", "input");',
    '      change(q("#s-prompt-to-time"), "18:00", "change");',
    '      c.promptTimeInPreview = preview.value.indexOf("2026-12-15 12:00 至 2026-12-18 18:00") >= 0;',
    '      change(q("[data-dk=name][data-id=other]"), "常规支撑", "input");',
    '      change(q(\'[data-ck=name][data-name="公共事项"]\'), "团队保障", "change");',
    '      change(q(\'[data-ck=keywords][data-name="团队保障"]\'), "流水校验、值班", "input");',
    '      change(q(\'[data-ck=types][data-name="团队保障"]\'), "待办", "input");',
    '      change(q("[data-k=defaultCategoryStrategic]"), "团队保障", "change");',
    '      c.promptLiveSettings = preview.value.indexOf("团队保障 · 对应类型 待办 · 关键词 流水校验、值班") >= 0',
    '        && preview.value.indexOf("战略方向用「团队保障」") >= 0 && preview.value.indexOf("常规支撑（兜底方向）") >= 0',
    '        && preview.value.indexOf("公共事项") < 0 && q("[data-act=copy-prompt]") === copy;',
    '      var item = VD.model.createItem(VD.store.state, { title: "提示词新事项验收", directionId: "other", status: "进行中" });',
    '      VD.store.save();',
    '      q("[data-act=regenerate-prompt]").click();',
    '      c.promptRegenerated = preview.value.indexOf(item.id + " " + item.title) >= 0;',
    '      VD.model.setStatus(VD.store.state, item, "已完成");',
    '      var next = VD.model.createItem(VD.store.state, { title: "复制时新开的验收事项", directionId: "other", status: "卡点" });',
    '      VD.store.save();',
    '      var copyText = VD.util.copyText, download = VD.util.download, copied = "";',
    '      VD.util.copyText = function (text, cb) { copied = text; cb(true); };',
    '      VD.util.download = function (name, text) { c.promptSaved = name === "爱工作提示词_2026-12-15_2026-12-18.md" && text === copied; };',
    '      try {',
    '        copy.click(); q("[data-act=save-prompt]").click();',
    '        c.promptCopied = copied === preview.value && copied.indexOf(next.id + " " + next.title) >= 0',
    '          && copied.indexOf(item.title) < 0 && copied.indexOf("总结_2026-12-15_2026-12-18.json") >= 0;',
    '        c.promptTimeCopied = copied.indexOf("2026-12-15 12:00 至 2026-12-18 18:00") >= 0;',
    '        change(q("#s-prompt-to"), "2026-12-15", "change");',
    '        change(q("#s-prompt-to-time"), "11:59", "change");',
    '        copied = ""; copy.click();',
    '        c.promptReversedBlocked = copied === "" && preview.value === "";',
    '        change(q("#s-prompt-to-time"), "12:30", "change");',
    '        copy.click();',
    '        c.promptSameDay = copied.indexOf("2026-12-15 12:00 至 2026-12-15 12:30") >= 0;',
    '      }',
    '      finally { VD.util.copyText = copyText; VD.util.download = download; }',
    '      c.promptBackgroundSafe = VD.app.canRefreshForAutomation();',
    '      q("[data-act=toggle-data]").click();',
    '      c.promptBackgroundSafe = c.promptBackgroundSafe && !VD.app.canRefreshForAutomation();',
    '      q("[data-act=discard-data]").click();',
    '      done();',
    '    }, 80);',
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
    '    VD.model.createItem(VD.store.state, { title: "管理建议验收", directionId: "ai", status: "进行中" });',
    '    VD.store.save();',
    '    VD.app.navigate("dashboard");',
    '    setTimeout(function () { dashboardChecks(c, function () {',
    '      q("[data-act=clear-filters]").click();',
    '      var owner = q("[data-f=owner]"); owner.value = "验收负责人";',
    '      owner.dispatchEvent(new Event("change", { bubbles: true }));',
    '      c.filteredItems = document.querySelectorAll("#ld-body tbody tr").length;',
    '      var exported = [], download = VD.util.download;',
    '      VD.util.download = function (name, text) { exported.push(text); };',
    '      try { q("[data-act=csv]").click(); q("[data-act=csv-all]").click(); }',
    '      finally { VD.util.download = download; }',
    '      c.filteredCSV = exported[0].indexOf("FILE-CHECK-MARKER") >= 0 && exported[0].split(String.fromCharCode(10)).length === 2;',
    '      c.allCSV = exported[1].length > exported[0].length;',
    '      q("#ld-view-name").value = "验收视图";',
    '      q("#ld-view-name").dispatchEvent(new Event("input", { bubbles: true }));',
    '      q("[data-act=save-view]").click();',
    '      q("[data-act=clear-filters]").click();',
    '      var savedViews = q("#ld-saved"); savedViews.selectedIndex = 1;',
    '      savedViews.dispatchEvent(new Event("change", { bubbles: true }));',
    '      c.savedViewRestoresFilter = q("[data-f=owner]").value === "验收负责人" && document.querySelectorAll("#ld-body tbody tr").length === 1;',
    '      VD.app.navigate("review");',
    '      setTimeout(function () {',
    '        var select = q("#rv-item"); select.selectedIndex = 1;',
    '        q("#rv-action").value = "简化";',
    '        q("#rv-note").value = "改用模板";',
    '        q(".review-grid [data-act=save]").click();',
    '        c.weekNoteSaved = /^简化 /.test(VD.model.getInvestment(VD.store.state, VD.app.week).note) && q("#rv-note").value === "改用模板";',
    '        q(\'[data-week="1"]\').click();',
    '        c.weekNoteFollowed = q(".review-action").textContent.indexOf("改用模板") >= 0;',
    '        originChecks(c, done);',
    '      }, 100);',
    '    }); }, 100);',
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
    '            var oldTarget = document.querySelector(".imp-target-summary").textContent;',
    '            var eagerTargets = document.querySelectorAll(".c-target").length;',
    '            document.querySelector("[data-act=change-target]").click();',
    '            var activeTargets = document.querySelectorAll(".c-target").length;',
    '            document.querySelector("[data-act=close-target]").click();',
    '            c.targetPicker = eagerTargets === 0 && activeTargets === 1 && !document.querySelector(".c-target")',
    '              && document.querySelector(".imp-target-summary").textContent === oldTarget;',
    '            var beforePartial = VD.store.state.logs.length;',
    '            document.querySelector("[data-act=select-clear]").click();',
    '            var checked = document.querySelectorAll(".c-select:checked").length;',
    '            document.querySelector("[data-act=confirm-selected]").click();',
    '            c.partialImport = checked > 0 && checked < c.pendingRows && VD.store.state.logs.length === beforePartial + checked',
    '              && document.querySelectorAll(".cand").length === c.pendingRows - checked;',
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
    '        c.importPersisted = VD.store.state.sources.length === 7;',
    '        var imported = VD.store.state.items.find(function (it) { return it.title === "Z94周归属验收"; });',
    '        c.originPersisted = !!imported && VD.model.itemOrigin(VD.store.state, imported).week === "2026-W53";',
    '        var item = structuredItem();',
    '        c.structuredPersisted = !!item && item.createdAtTime === suppliedCreatedAt && item.createdAt === "2026-09-03"',
    '          && item.nextStep === "" && item.doneAt === "2026-09-06" && item.owner === "陈工"',
    '          && structuredLogs([["2026-09-04", "收集联调数据"], ["2026-09-06", "完成验收"], ["2026-09-08", "确认复核完成"]]);',
    '        c.archivePersisted = !!item && !!item.achievement && item.achievement.outcome === "节约 5 小时"',
    '          && item.achievement.uses.indexOf("述职") >= 0 && VD.value.evidence(VD.store.state, item).logs.length === 1;',
    '        VD.app.navigate("ledger");',
    '        setTimeout(function () {',
    '          var savedViews = document.getElementById("ld-saved");',
    '          savedViews.selectedIndex = 1;',
    '          savedViews.dispatchEvent(new Event("change", { bubbles: true }));',
    '          c.savedViewPersisted = document.querySelector("[data-f=owner]").value === "验收负责人";',
    '          finish(r);',
    '        }, 80);',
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
    expect('按需展开单行的事项选择，取消后保留原匹配', r1.checks.targetPicker === true);
    expect('确认导入后新建 1 条（另有 1 条检查用的标记事项）', r1.checks.itemsAtEnd === r1.checks.itemsAtStart + 2, r1.checks.resultText);
    expect('勾选明确项，只导入所选并保留其余记录', r1.checks.partialImport === true);
    expect('两次确认都记下来源文件', r1.checks.sourcesAtEnd === 4);
    var st = r1.checks.stats || {};
    expect('月度统计页：4 个指标卡、趋势图、维度表都画出来了', st.kpiCards === 4 && st.bars >= 10 && st.dirRows >= 4 && /\d{4}年\d{1,2}月/.test(st.period || ''), JSON.stringify(st));
    expect('月度统计页：五个维度能切换，点一行展开事项', st.dims === 5 && st.ownerRows >= 1 && st.expanded >= 1 && st.statusRows >= 1);
    expect('月度统计页：趋势图能换画法', st.barsDone >= 1, st.barsDone + ' 根柱子');
    expect('月度统计页：按月、按年都能生成文字稿', /工作小结（素材稿）$/.test(st.draftTitle || '') && st.draftLength > 200 && /年度/.test(st.yearPeriod || '') && /工作总结（素材稿）$/.test(st.yearDraftTitle || ''), [st.draftTitle, st.yearPeriod, st.yearDraftTitle].join(' | '));
    expect('月度统计页：顶栏不再显示周切换', st.weeknav === 0);
    expect('月度统计页：Excel 能生成', st.xlsxSize > 3000, st.xlsxSize + ' 字节');
    expect('手改文字稿后，立即复制和保存都会使用编辑内容', st.savedEditedDraft && st.copiedEditedDraft);
    expect('项目管理版生成方向进展、风险和行动，切换稿件保留各自的改动', st.projectSections && st.projectKeepsEdits);
    expect('添加进展保留表单，保存并完成一起写入价值描述', r1.checks.itemDraftPreserved && r1.checks.itemDraftSaved);
    expect('台账按负责人筛选，两个导出按钮使用各自的范围', r1.checks.filteredItems === 1 && r1.checks.filteredCSV && r1.checks.allCSV);
    expect('保存台账视图后可以重新套用筛选', r1.checks.savedViewRestoresFilter);
    expect('点选趋势周后，待处理列表与完成明细使用所选周', r1.checks.chartSelectsWeek && r1.checks.queueChanges && r1.checks.completedDrilldown);
    expect('管理建议可直接打开对应事项，回看历史周时只显示历史复盘建议', r1.checks.adviceOpensItem && r1.checks.historicalAdvice);
    expect('周复盘保存下周动作，切到下一周能看到上次选择', r1.checks.weekNoteSaved && r1.checks.weekNoteFollowed);
    expect('按来源文件日期归属，跨年周、自然月和业务创建日各自正确', r1.checks.originSeparate);
    expect('台账可筛所属周和所属月，筛选导出与事项详情显示归属', r1.checks.originFiltered && r1.checks.originMonthFiltered && r1.checks.originCSV && r1.checks.originDrawer);
    expect('结构化 JSON 先预览，确认后保留原编号、创建时间和其余字段', r1.checks.structuredPreview && r1.checks.structuredFields);
    expect('顶层和内嵌进展分别保存并能从事项详情查看', r1.checks.structuredLogs && r1.checks.structuredDrawer);
    expect('同编号更新保留旧进展，显式留空可以清空下一步', r1.checks.structuredSameId && r1.checks.structuredUpdate);
    expect('完整备份仅预览，取消恢复后现有台账不变', r1.checks.backupPreviewSafe && r1.checks.backupCancelSafe);
    expect('可在事项详情进入档案，保存并按用途筛选、导出证据', r1.checks.archiveOpens && r1.checks.archiveSaved && r1.checks.archiveFilters && r1.checks.archiveExport);
    expect('方向和类别修改即时刷新提示词，类别改名后可直接点击复制', r1.checks.promptLiveSettings);
    expect('提示词重新生成、复制和保存使用最新日期及在办事项', r1.checks.promptRegenerated && r1.checks.promptCopied && r1.checks.promptSaved);
    expect('提示词默认覆盖整日并按所选时分预览和复制', r1.checks.promptTimeDefaults && r1.checks.promptTimeInPreview && r1.checks.promptTimeCopied);
    expect('同一天可选时段，并拦截结束早于开始的时间', r1.checks.promptSameDay && r1.checks.promptReversedBlocked);
    expect('设置页接受后台刷新并保护数据编辑草稿', r1.checks.promptBackgroundSafe);
    expect('没有脚本错误', r1.errors.length === 0, r1.errors.join(' | '));
    if (r1.exception) expect('自检脚本没有抛异常', false, r1.exception);

    var r2 = runOnce(browser, '2');
    console.log('第 2 遍：' + JSON.stringify(r2));
    expect('重新打开后，上一次写入的事项还在', r2.checks.markerPersisted === true);
    expect('重新打开后，上一次的导入结果还在', r2.checks.importPersisted === true);
    expect('重新打开后，导入事项的所属周仍在', r2.checks.originPersisted === true);
    expect('重新打开后仍保留结构化字段与每条原始进展', r2.checks.structuredPersisted === true);
    expect('重新打开后保留价值档案、证据和用途', r2.checks.archivePersisted === true);
    expect('重新打开后仍可使用上一次保存的视图', r2.checks.savedViewPersisted === true);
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
