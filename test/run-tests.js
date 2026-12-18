/* 逻辑测试（不需要浏览器）：node test/run-tests.js */
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var assert = require('assert');

var root = path.join(__dirname, '..');
['util', 'model', 'store', 'sync', 'importer', 'prompt', 'demo', 'value', 'stats', 'xlsx'].forEach(function (name) {
  vm.runInThisContext(fs.readFileSync(path.join(root, 'src', 'js', name + '.js'), 'utf8'), { filename: name + '.js' });
});
var VD = globalThis.VD;
var util = VD.util, model = VD.model, importer = VD.importer, demo = VD.demo, store = VD.store;

var passed = 0, failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (e) {
    failed++;
    console.log('  FAIL ' + name + '\n       ' + ((e && e.message) || e));
  }
}
function newState() {
  return { version: 1, seq: 0, demo: false, settings: model.defaultSettings(), items: [], logs: [], investments: [], sources: [] };
}
function seed() {
  var s = newState();
  demo.seed(s);
  return s;
}
/* 演示数据有多少条以 seed() 为准，用例里不写死数字 */
var DEMO_N = seed().items.length;
function sumShares(shares) {
  var t = 0;
  Object.keys(shares).forEach(function (k) { t += shares[k]; });
  return t;
}

console.log('日期与周');
test('2026-12-11 是 2026 年第 50 周', function () {
  assert.strictEqual(util.weekKey(new Date(2026, 11, 11)), '2026-W50');
});
test('2026-01-01 是 2026-W01', function () {
  assert.strictEqual(util.weekKey(new Date(2026, 0, 1)), '2026-W01');
});
test('跨年：2027-01-01 属于 2026-W53', function () {
  assert.strictEqual(util.weekKey(new Date(2027, 0, 1)), '2026-W53');
});
test('2026-W50 从 12-07（周一）开始', function () {
  assert.strictEqual(util.toDateKey(util.weekStart('2026-W50')), '2026-12-07');
  assert.strictEqual(util.weekStart('2026-W50').getDay(), 1);
});
test('weeksBack 返回升序的 n 周', function () {
  assert.deepStrictEqual(util.weeksBack(3, '2026-W50'), ['2026-W48', '2026-W49', '2026-W50']);
});
test('inWeek 左闭右开', function () {
  assert.strictEqual(util.inWeek('2026-12-13', '2026-W50'), true);
  assert.strictEqual(util.inWeek('2026-12-14', '2026-W50'), false);
  assert.strictEqual(util.inWeek('', '2026-W50'), false);
});
test('dayDiff', function () {
  assert.strictEqual(util.dayDiff('2026-12-10', '2026-12-13'), 3);
  assert.strictEqual(util.dayDiff('2026-12-13', '2026-12-10'), -3);
});

console.log('投入折算');
test('折算后加起来等于 100', function () {
  [[1, 1, 1, 0], [3, 5, 7, 11], [0, 0, 1, 0], [33, 33, 33, 1], [7, 0, 0, 0]].forEach(function (arr) {
    var shares = model.normalize100({ a: arr[0], b: arr[1], c: arr[2], d: arr[3] });
    assert.strictEqual(sumShares(shares), 100, arr.join(','));
  });
});
test('全为 0 时返回 null', function () {
  assert.strictEqual(model.normalize100({ a: 0, b: 0 }), null);
});
test('三等分时是 34/33/33', function () {
  var s = model.normalize100({ a: 1, b: 1, c: 1 });
  assert.deepStrictEqual([s.a, s.b, s.c], [34, 33, 33]);
});

console.log('方向预填');
test('命中战略方向关键词', function () {
  var st = model.defaultSettings();
  assert.strictEqual(model.suggestDirection(st, '直客预审上线'), 'direct');
  assert.strictEqual(model.suggestDirection(st, '催收策略评审'), 'collect');
  assert.strictEqual(model.suggestDirection(st, '大模型培训'), 'ai');
  assert.strictEqual(model.suggestDirection(st, '安全考核材料'), 'other');
});
test('英文关键词按整词匹配', function () {
  var st = model.defaultSettings();
  assert.strictEqual(model.suggestDirection(st, 'email 里有 detail 说明'), 'other');
  assert.strictEqual(model.suggestDirection(st, 'AI 代码助手'), 'ai');
  assert.strictEqual(model.suggestDirection(st, '引入 agent 平台'), 'ai');
});

console.log('事项匹配');
function matchState() {
  var s = newState();
  ['直客申请流程重构', '直客项目周例会', '线上预审上线', '渠道数据接口对接', '催收策略配置平台', '挽损看板指标口径'].forEach(function (t, i) {
    model.createItem(s, { title: t, directionId: 'direct', status: '进行中', createdAt: '2026-11-01', updatedAt: '2026-11-02' });
    s.items[i].directionId = i === 4 || i === 5 ? 'collect' : 'direct';
  });
  return s;
}
test('标题里有区别性的词就能对上', function () {
  var s = matchState();
  var m = model.findMatch(s, '渠道接口联调排期仍未确定');
  assert.strictEqual(m.item.title, '渠道数据接口对接');
  assert.ok(m.score >= 0.5, 'score=' + m.score);
  m = model.findMatch(s, '召开直客项目周例会');
  assert.strictEqual(m.item.title, '直客项目周例会');
  m = model.findMatch(s, '挽损看板指标口径与资产部达成一致');
  assert.strictEqual(m.item.title, '挽损看板指标口径');
  assert.strictEqual(m.score, 1);
});
test('只有通用词相同不算同一件事', function () {
  var s = matchState();
  var m = model.findMatch(s, '安全考核材料汇总');
  assert.ok(m.score < 0.5, 'score=' + m.score);
  m = model.findMatch(s, '外包催收机构数据对接进度同步');
  assert.ok(m.score < 0.5, 'score=' + m.score);
});
test('通用词被忽略', function () {
  var s = matchState();
  var it = s.items[3];
  assert.strictEqual(model.matchScore(s, '数据对接上线', it), 0);
});
test('短标题只对上一个两字词不算匹配', function () {
  var s = newState();
  var it = model.createItem(s, { title: '团队晨会', status: '进行中' });
  var m = model.findMatch(s, 'AI 代码助手在 3 个团队开通 完成账号开通和使用说明宣讲');
  assert.ok(m.score < model.MATCH_THRESHOLD, 'score=' + m.score);
  assert.strictEqual(model.matchScore(s, '团队晨会改到十点', it), 1);
});
test('已关闭的事项不参与匹配', function () {
  var s = matchState();
  s.items[3].status = '已完成';
  var m = model.findMatch(s, '渠道接口联调排期仍未确定');
  assert.ok(!m || m.item.title !== '渠道数据接口对接');
});
test('批量标题索引保留单条评分、零分结果与摘要折扣', function () {
  var s = matchState(), batch = model.prepareMatching(s);
  var input = [
    { title: '渠道接口联调排期仍未确定' },
    { title: '发来一条新消息', summary: '挽损看板指标口径与资产部达成一致' },
    { title: 'AI 代码助手上线', summary: '催收策略配置平台正在验收' },
    { title: '零', summary: '差异内容完全不相关' },
    { title: '' }
  ];
  input.forEach(function (cand) {
    var best = null;
    s.items.forEach(function (item) {
      var score = Math.max(model.matchScore(s, cand.title, item),
        0.8 * model.matchScore(s, cand.title + ' ' + (cand.summary || ''), item));
      if (!best || score > best.score) best = { item: item, score: score };
    });
    var actual = model.findMatch(s, cand, batch);
    assert.strictEqual(actual.item, best.item);
    assert.strictEqual(actual.score, best.score);
  });
});
test('标题匹配分数接近时列出其他事项，有明确编号时直接采用', function () {
  var s = newState();
  var first = model.createItem(s, { title: '候鸟客户授信试算一期', status: '进行中' });
  var second = model.createItem(s, { title: '候鸟客户授信试算二期', status: '进行中' });
  var cand = { title: '候鸟客户授信试算完成联调', date: util.nowKey(), type: '进展' };
  var batch = model.prepareMatching(s);
  var row = model.suggest(s, cand, batch);
  row.cand = cand;
  assert.strictEqual(row.itemId, first.id);
  assert.strictEqual(row.matchInfo.alternatives[0].itemId, second.id);
  model.reviewImports(s, [row]);
  assert.strictEqual(row.review.level, 'conflict');
  assert.ok(row.review.notes.some(function (note) { return note.indexOf(second.id) >= 0; }));

  var specified = Object.assign({ itemId: second.id }, cand);
  row = model.suggest(s, specified, batch);
  row.cand = specified;
  assert.strictEqual(row.itemId, second.id);
  assert.strictEqual(row.matchInfo.explicit, true);
  model.reviewImports(s, [row]);
  assert.strictEqual(row.review.level, 'clear');
});

console.log('导入建议');
test('文件指定了 itemId 就按指定走', function () {
  var s = seed();
  var r = model.suggest(s, { title: '一件完全无关的新事', summary: '', type: '进展', todo: '', itemId: 'i-3' });
  assert.strictEqual(r.action, 'update');
  assert.strictEqual(r.itemId, 'I-0003');
  assert.strictEqual(r.matchInfo.explicit, true);
  assert.strictEqual(r.status, '卡点', '指定到卡点事项时保留其状态');
});
test('itemId 不存在时退回按相似度', function () {
  var s = seed();
  var r = model.suggest(s, { title: '一件完全无关的新事', summary: '', type: '进展', todo: '', itemId: 'I-9999' });
  assert.strictEqual(r.action, 'new');
});
test('状态建议', function () {
  var st = model.defaultSettings();
  assert.strictEqual(model.suggestStatus({ type: '风险', title: '排期未定' }, null), '卡点');
  assert.strictEqual(model.suggestStatus({ type: '进展', title: '预审功能待投产' }, null), '待投产');
  assert.strictEqual(model.suggestStatus({ type: '进展', title: '需求评审已完成' }, null), '已完成');
  assert.strictEqual(model.suggestStatus({ type: '进展', title: '推进中' }, '待投产'), '待投产');
});
var ST = model.defaultSettings();
test('类别建议', function () {
  assert.strictEqual(model.suggestCategory({ type: '进展', title: '安全考核材料汇总', summary: '' }, false, ST), '公共事项');
  assert.strictEqual(model.suggestCategory({ type: '会议', title: '项目周例会', summary: '' }, true, ST), '汇报会议');
  assert.strictEqual(model.suggestCategory({ type: '进展', title: '催收策略配置平台需求评审', summary: '' }, true, ST), '团队管理');
  assert.strictEqual(model.suggestCategory({ type: '临时协调', title: '测试环境', summary: '' }, false, ST), '临时事项');
  assert.strictEqual(model.suggestCategory({ type: '进展', title: '风控规则配置', summary: '' }, true, ST), '团队管理');
  assert.strictEqual(model.suggestCategory({ type: '进展', title: '风控规则配置', summary: '' }, false, ST), '公共事项');
  /* 类型按包含关系认：写成"会议纪要"也能对上"会议" */
  assert.strictEqual(model.suggestCategory({ type: '会议纪要', title: '同步情况', summary: '' }, true, ST), '汇报会议');
  /* 周报相关的词优先于"团队"，因为汇报会议排在前面 */
  assert.strictEqual(model.suggestCategory({ type: '进展', title: '团队周报汇总', summary: '' }, false, ST), '汇报会议');
});
test('角色建议', function () {
  assert.strictEqual(model.suggestRole({ title: 'AI 代码助手在 3 个团队开通' }, '团队管理', true, ST), '支撑保障');
  assert.strictEqual(model.suggestRole({ title: '直客申请流程重构' }, '团队管理', true, ST), '直接产出');
  assert.strictEqual(model.suggestRole({ title: '直客申请流程重构' }, '团队管理', false, ST), '支撑保障');
  assert.strictEqual(model.suggestRole({ title: '项目周例会' }, '汇报会议', true, ST), '支撑保障');
  assert.strictEqual(model.suggestRole({ title: '直客申请流程重构' }, '公共事项', true, ST), '支撑保障');
});

test('更新已有事项时沿用它的方向和标签', function () {
  var s = seed();
  var r = importer.parse(JSON.stringify(demo.sampleSummary()), 'x.json');
  var sug = model.suggest(s, r.candidates[3]);   /* 客服会话摘要试点完成 30 通通话对比 */
  assert.strictEqual(sug.action, 'update');
  assert.strictEqual(sug.itemId, 'I-0012');
  assert.strictEqual(sug.directionId, 'ai');
  assert.strictEqual(sug.role, '直接产出');
  assert.strictEqual(sug.category, '团队管理');
  assert.ok(sug.matchInfo.score <= 1, 'score=' + sug.matchInfo.score);
});
test('卡住的事谈拢了，状态建议转回进行中', function () {
  var s = seed();
  var r = importer.parse(JSON.stringify(demo.sampleSummary()), 'x.json');
  var sug = model.suggest(s, r.candidates[2]);   /* 挽损看板指标口径与资产部达成一致 */
  assert.strictEqual(sug.itemId, 'I-0008');
  assert.strictEqual(sug.category, '团队管理');
  assert.strictEqual(sug.role, '直接产出');
  assert.strictEqual(sug.status, '进行中');
  assert.strictEqual(model.suggestStatus({ type: '进展', title: '又对了一次口径', summary: '' }, '卡点'), '卡点');
  assert.strictEqual(model.suggestStatus({ type: '风险', title: '达成一致但仍有遗留', summary: '' }, '进行中'), '卡点');
});
test('战略事项里出现"统计"不会被归成公共事项', function () {
  assert.strictEqual(model.suggestCategory({ type: '进展', title: '挽损看板指标口径与资产部达成一致', summary: '挽回金额按含本金口径统计' }, true, ST), '团队管理');
  assert.strictEqual(model.suggestCategory({ type: '进展', title: '月度数据统计', summary: '' }, false, ST), '公共事项');
});
test('默认类别可以在设置里改', function () {
  var s = newState();
  model.addCategory(s, '项目管理');
  s.settings.defaultCategoryStrategic = '项目管理';
  assert.strictEqual(model.suggestCategory({ type: '进展', title: '直客申请流程重构', summary: '' }, true, s.settings), '项目管理');
  assert.strictEqual(model.suggestRole({ title: '直客申请流程重构' }, '项目管理', true, s.settings), '直接产出');
});
test('相似度不超过 1，摘要里的匹配只按八折计', function () {
  var s = seed();
  var m = model.findMatch(s, { title: '客服会话摘要试点完成 30 通通话对比', summary: '摘要准确率约 82%' });
  assert.strictEqual(m.item.id, 'I-0012');
  assert.strictEqual(m.score, 1);
});

console.log('类别的增删改');
test('添加类别：名称必填且不能重名，新类别排在最后', function () {
  var s = newState();
  assert.strictEqual(model.addCategory(s, '  ').ok, false);
  assert.strictEqual(model.addCategory(s, '团队管理').ok, false);
  var r = model.addCategory(s, ' 培训 ');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.name, '培训');
  assert.strictEqual(model.categoryNames(s.settings).slice(-1)[0], '培训');
  /* 没配关键词的新类别不会被命中 */
  assert.strictEqual(model.suggestCategory({ type: '进展', title: '组织新员工培训', summary: '' }, true, s.settings), '团队管理');
  model.updateCategory(s, '培训', { keywords: '培训，宣讲', types: ' 待办 ', support: true });
  var cat = model.categoryByName(s.settings, '培训');
  assert.deepStrictEqual(cat.keywords, ['培训', '宣讲']);
  assert.deepStrictEqual(cat.types, ['待办']);
  assert.strictEqual(cat.support, true);
  assert.strictEqual(model.suggestCategory({ type: '进展', title: '组织新员工培训', summary: '' }, true, s.settings), '培训');
  assert.strictEqual(model.suggestCategory({ type: '待办', title: '一件事', summary: '' }, true, s.settings), '培训');
  assert.strictEqual(model.updateCategory(s, '不存在的类别', { keywords: 'x' }).ok, false);
});
test('类别改名：事项和默认类别跟着改，不能改成已有的名字或空', function () {
  var s = newState();
  var a = model.createItem(s, { title: 'a', category: '公共事项' });
  model.createItem(s, { title: 'b', category: '团队管理', directionId: 'direct' });
  var r = model.renameCategory(s, '公共事项', '科室事务');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.moved, 1);
  assert.strictEqual(a.category, '科室事务');
  assert.strictEqual(s.settings.defaultCategoryOther, '科室事务');
  assert.strictEqual(model.renameCategory(s, '科室事务', '团队管理').ok, false);
  assert.strictEqual(model.renameCategory(s, '科室事务', '').ok, false);
  assert.strictEqual(model.renameCategory(s, '不存在的类别', 'x').ok, false);
  assert.strictEqual(a.category, '科室事务');
  assert.strictEqual(model.renameCategory(s, '科室事务', '科室事务').moved, 0);
});
test('删除类别：有事项时必须指定移到哪里，并且至少保留一个', function () {
  var s = newState();
  var a = model.createItem(s, { title: 'a', category: '临时事项' });
  var b = model.createItem(s, { title: 'b', category: '临时事项' });
  assert.strictEqual(model.removeCategory(s, '临时事项').ok, false);
  assert.strictEqual(model.removeCategory(s, '临时事项', '临时事项').ok, false);
  assert.strictEqual(model.removeCategory(s, '临时事项', '不存在的类别').ok, false);
  var r = model.removeCategory(s, '临时事项', '团队管理');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.moved, 2);
  assert.strictEqual(a.category, '团队管理');
  assert.strictEqual(b.category, '团队管理');
  assert.strictEqual(model.categoryByName(s.settings, '临时事项'), null);
  /* 删掉的是默认类别时，默认类别换成接收事项的那个 */
  model.removeCategory(s, '汇报会议', '团队管理');
  model.removeCategory(s, '公共事项', '团队管理');
  assert.deepStrictEqual(model.categoryNames(s.settings), ['团队管理']);
  assert.strictEqual(s.settings.defaultCategoryOther, '团队管理');
  assert.strictEqual(s.settings.defaultCategoryStrategic, '团队管理');
  assert.strictEqual(model.removeCategory(s, '团队管理', '团队管理').ok, false);
  assert.strictEqual(model.removeCategory(s, '不存在的类别', '团队管理').ok, false);
});

console.log('方向的增删改');
test('添加方向：自动配色，排在兜底方向前面', function () {
  var s = newState();
  assert.strictEqual(model.addDirection(s, { name: '' }).ok, false);
  assert.strictEqual(model.addDirection(s, { name: '直客融资' }).ok, false);
  var r = model.addDirection(s, { name: '供应链金融', strategic: true, keywords: '供应链，保理' });
  assert.strictEqual(r.ok, true);
  var d = model.dirById(s.settings, r.id);
  assert.strictEqual(d.strategic, true);
  assert.strictEqual(d.fallback, false);
  assert.deepStrictEqual(d.keywords, ['供应链', '保理']);
  assert.ok(/^#[0-9a-f]{6}$/i.test(d.color), d.color);
  var ds = s.settings.directions;
  assert.strictEqual(ds[ds.length - 1].id, 'other');
  assert.strictEqual(ds[ds.length - 2].id, r.id);
  assert.strictEqual(model.suggestDirection(s.settings, '保理业务方案'), r.id);
  assert.strictEqual(model.suggestDirection(s.settings, '完全不相关的事'), 'other');
  var r2 = model.addDirection(s, { name: '另一个', color: '#123456' });
  assert.strictEqual(model.dirById(s.settings, r2.id).color, '#123456');
  assert.strictEqual(model.addDirection(s, { name: '第三个' }).ok, true);
});
test('修改方向：改名不能重名，兜底方向始终不算高价值', function () {
  var s = newState();
  assert.strictEqual(model.updateDirection(s, 'ai', { name: '直客融资' }).ok, false);
  assert.strictEqual(model.updateDirection(s, 'ai', { name: '' }).ok, false);
  assert.strictEqual(model.updateDirection(s, 'ai', { name: ' 智能化 ', strategic: false, color: '#abcdef', keywords: 'AI 大模型' }).ok, true);
  var ai = model.dirById(s.settings, 'ai');
  assert.deepStrictEqual([ai.name, ai.strategic, ai.color, ai.keywords.join(',')], ['智能化', false, '#abcdef', 'AI,大模型']);
  assert.strictEqual(model.updateDirection(s, 'other', { strategic: true }).ok, true);
  assert.strictEqual(model.dirById(s.settings, 'other').strategic, false);
  assert.strictEqual(model.updateDirection(s, 'nope', { name: 'x' }).ok, false);
});
test('删除方向：兜底方向不能删，其他方向删除时事项和每周投入一并移走', function () {
  var s = seed();
  var wk = util.weekKey();
  assert.strictEqual(model.removeDirection(s, 'other', 'direct').ok, false);
  assert.strictEqual(model.removeDirection(s, 'ai', 'ai').ok, false);
  assert.strictEqual(model.removeDirection(s, 'ai').ok, false);
  var before = s.items.filter(function (x) { return x.directionId === 'ai'; }).length;
  assert.ok(before > 0);
  var r = model.removeDirection(s, 'ai', 'direct');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.moved, before);
  assert.strictEqual(s.items.filter(function (x) { return x.directionId === 'ai'; }).length, 0);
  assert.strictEqual(model.dirById(s.settings, 'ai'), null);
  var shares = model.getInvestment(s, wk).shares;
  assert.strictEqual(shares.ai, undefined);
  assert.strictEqual(shares.direct, 38 + 12);
  assert.strictEqual(model.strategicShare(s, shares), 74);
  assert.strictEqual(model.dashboard(s, wk).columns.length, 3);
  assert.strictEqual(model.newItem(s).directionId, 'other');
  /* 没有任何数据和投入的方向可以直接删 */
  model.addDirection(s, { name: '空方向' });
  var empty = s.settings.directions.filter(function (d) { return d.name === '空方向'; })[0];
  assert.strictEqual(model.removeDirection(s, empty.id).ok, true);
});

console.log('旧数据升级');
test('旧版数据自动升级：类别变成带设置的列表，方向补上兜底标记', function () {
  var old = {
    version: 1, seq: 2, demo: false,
    settings: {
      targetShare: 60,
      roles: ['直接产出', '支撑保障'],
      categories: ['公共事项', '团队管理', '汇报会议', '临时事项', '自定义类别'],
      statuses: ['未开始'],
      directions: [
        { id: 'direct', name: '直客融资', strategic: true, color: '#2f6fed', keywords: ['直客'] },
        { id: 'other', name: '非战略', strategic: false, color: '#98a2b3', keywords: [] }
      ]
    },
    items: [
      { id: 'I-0001', title: 'a', directionId: 'direct', category: '汇报会议', status: '进行中', createdAt: '2026-12-01', updatedAt: '2026-12-01' },
      { id: 'I-0002', title: 'b', directionId: 'ghost', category: '不存在的类别', status: '进行中', createdAt: '2026-12-01', updatedAt: '2026-12-01' }
    ],
    logs: [], investments: [], sources: []
  };
  assert.strictEqual(store.importJSON(JSON.stringify(old)).ok, true);
  var s = store.state.settings;
  assert.deepStrictEqual(model.categoryNames(s), ['汇报会议', '公共事项', '临时事项', '团队管理', '自定义类别']);
  assert.ok(model.categoryByName(s, '汇报会议').keywords.length > 0);
  assert.deepStrictEqual(model.categoryByName(s, '自定义类别'), { name: '自定义类别', keywords: [], types: [], support: false });
  assert.strictEqual(s.targetShare, 60);
  assert.strictEqual(s.defaultCategoryStrategic, '团队管理');
  assert.strictEqual(s.defaultCategoryOther, '公共事项');
  assert.strictEqual(model.dirById(s, 'other').fallback, true);
  assert.strictEqual(store.state.items[1].directionId, 'other');
  assert.strictEqual(store.state.items[1].category, '公共事项');
  assert.strictEqual(store.state.items[0].category, '汇报会议');
});
test('导入的数据结构不对时拒绝，现有数据保持不变', function () {
  store.state = seed();
  var before = store.exportJSON();
  assert.strictEqual(store.importJSON('[]').ok, false);
  assert.strictEqual(store.importJSON('{"settings":{}').ok, false);
  assert.strictEqual(store.importJSON('{"settings":{},"items":"x"}').ok, false);
  assert.strictEqual(store.exportJSON(), before);
});
test('备份校验检查事项编号、关联、日期和周复盘，并校正流水号', function () {
  var saved = newState();
  model.createItem(saved, { title: '保留这件事' });
  delete saved.seq;
  assert.ok(store.importJSON(JSON.stringify(saved)).ok);
  assert.strictEqual(model.createItem(store.state, { title: '下一件事' }).id, 'I-0002');
  var current = store.exportJSON();
  function rejected(edit, message) {
    var candidate = JSON.parse(current);
    edit(candidate);
    var result = store.importJSON(JSON.stringify(candidate));
    assert.strictEqual(result.ok, false);
    assert.ok(result.error.indexOf(message) >= 0, result.error);
    assert.strictEqual(store.exportJSON(), current);
  }
  rejected(function (s) { s.items.push(s.items[0]); }, '事项编号重复');
  rejected(function (s) { s.logs.push({ itemId: 'I-4200', date: '2026-12-01' }); }, '关联的事项不存在');
  rejected(function (s) { s.items[0].doneAt = '2026-02-30'; }, '日期无效');
  rejected(function (s) { s.investments.push({ week: '2026-W50', shares: { direct: 10 } }); }, '合计须为 100%');
  rejected(function (s) { s.version = 99; }, '不支持数据版本');
});
test('结束演示清空业务数据并保留配置，恢复默认时迁移已用的自定义方向', function () {
  store.state = seed();
  var settings = store.state.settings;
  settings.targetShare = 60;
  model.updateDirection(store.state, 'direct', { name: '改过的方向' });
  var added = model.addDirection(store.state, { name: '额外方向' });
  store.reset(false, true);
  assert.deepStrictEqual([store.state.items, store.state.logs, store.state.investments, store.state.sources], [[], [], [], []]);
  assert.deepStrictEqual([store.state.demo, store.state.settings.targetShare, store.state.settings.directions[0].name], [false, 60, '改过的方向']);
  var item = model.createItem(store.state, { title: '正式事项', directionId: added.id });
  var shares = { direct: 25, other: 30 };
  shares[added.id] = 45;
  model.saveInvestment(store.state, '2026-W50', shares);
  store.restoreDefaultSettings();
  assert.deepStrictEqual([store.state.settings.targetShare, item.directionId, store.state.investments[0].shares], [70, 'other', { direct: 25, other: 75 }]);
});

console.log('输入文件解析');
test('解析标准 JSON 示例', function () {
  var r = importer.parse(JSON.stringify(demo.sampleSummary()), 'x.json');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.kind, 'json');
  assert.strictEqual(r.candidates.length, 8);
  assert.strictEqual(r.meta.email, 9);
  assert.strictEqual(r.meta.im, 47);
  assert.ok(r.meta.periodFrom && r.meta.periodTo);
  assert.strictEqual(r.candidates[0].itemId, 'I-0003');
  assert.strictEqual(r.candidates[0].email, 2);
  assert.strictEqual(r.candidates[0].im, 9);
  assert.strictEqual(r.candidates[0].count, 11);
  assert.strictEqual(r.candidates[0].todo, '升级到科室周会协调资源');
});
test('兼容中文字段名', function () {
  var r = importer.parse('{"items":[{"标题":"考核材料合并","摘要":"收到 5 份","日期":"2026-12-10","类型":"进展"}]}', 'y.json');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.candidates[0].title, '考核材料合并');
  assert.strictEqual(r.candidates[0].date, '2026-12-10');
});
test('示例里没有 itemId 的那条靠相似度对上已有事项', function () {
  var s = seed();
  var r = importer.parse(JSON.stringify(demo.sampleSummary()), 'x.json');
  var sug = model.suggest(s, r.candidates[2]);
  assert.strictEqual(sug.action, 'update');
  assert.strictEqual(sug.itemId, 'I-0008');
  assert.strictEqual(sug.matchInfo.explicit, false);
  sug = model.suggest(s, r.candidates[4]);
  assert.strictEqual(sug.itemId, 'I-0004');
});
test('解析 Markdown / 纯文本', function () {
  var text = [
    '# 工作事项总结 2026-12-08 至 2026-12-12',
    '来源：邮件 9 封，消息 47 条',
    '',
    '- 渠道接口联调排期仍未确定 | 2026-12-12 | 风险 | 数据室资源紧张 | 升级到科室周会',
    '- 直客申请流程评审意见已闭环 | 2026-12-12 | 进展 | 剩余 3 条 | I-0001',
    '1. **科室安全考核材料汇总**：还差 2 个团队',
    '这是一行普通说明，不是事项'
  ].join('\n');
  var r = importer.parse(text, '总结.md');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.kind, 'text');
  assert.strictEqual(r.candidates.length, 3);
  assert.strictEqual(r.meta.email, 9);
  assert.strictEqual(r.meta.im, 47);
  assert.strictEqual(r.meta.periodFrom, '2026-12-08');
  var c = r.candidates[0];
  assert.deepStrictEqual([c.title, c.date, c.type, c.summary, c.todo], ['渠道接口联调排期仍未确定', '2026-12-12', '风险', '数据室资源紧张', '升级到科室周会']);
  assert.strictEqual(r.candidates[1].itemId, 'I-0001');
  assert.deepStrictEqual([r.candidates[2].title, r.candidates[2].summary], ['科室安全考核材料汇总', '还差 2 个团队']);
});
test('空文件和坏文件给出错误', function () {
  assert.strictEqual(importer.parse('', 'a.json').ok, false);
  assert.strictEqual(importer.parse('{"items": [', 'a.json').ok, false);
  assert.strictEqual(importer.parse('{"foo": 1}', 'a.json').ok, false);
});

test('结构化 JSON 保留创建时间、清空的下一步、日期、归属和两处进展数组', function () {
  var created = '2026-12-01T09:35:22+08:00';
  var r = importer.parse(JSON.stringify({
    items: [{
      id: 'I-0031', title: '存档事项', createdAt: '2026-12-01', createdAtTime: created,
      updatedAt: '2026-12-13', doneAt: null, dueDate: '2026-12-30', status: '进行中',
      directionId: 'direct', role: '直接产出', category: '团队管理', owner: '小周',
      nextStep: '', todo: '不应覆盖显式的空下一步', valueTech: '完成配置', valueBiz: '改善流程',
      origin: { date: '2026-12-07', basis: '文件生成日期', sourceName: '来源.json' },
      comm: [{ date: '2026-12-05', count: 4 }],
      logs: [{ id: 'L-01', date: '2026-12-03', text: '核对\n原始数据', kind: 'manual', at: 1796263200000 }]
    }],
    logs: [{ itemId: 'i31', date: '2026-12-10', text: '补充产出' }]
  }), '事项.json');
  assert.strictEqual(r.ok, true, r.error);
  var c = r.candidates[0], it = c.structured;
  assert.deepStrictEqual([c.itemId, c.date, c.todo], ['I-0031', '2026-12-13', '']);
  assert.deepStrictEqual([it.id, it.title, it.createdAt, it.createdAtTime, it.updatedAt, it.dueDate, it.doneAt, it.nextStep],
    ['I-0031', '存档事项', '2026-12-01', created, '2026-12-13', '2026-12-30', null, '']);
  assert.deepStrictEqual(it.logs, [
    { id: 'L-01', date: '2026-12-03', text: '核对\n原始数据', kind: 'manual', at: 1796263200000 },
    { date: '2026-12-10', text: '补充产出' }
  ]);
  assert.deepStrictEqual(it.comm, [{ date: '2026-12-05', count: 4 }]);
  assert.deepStrictEqual(it.origin, { date: '2026-12-07', basis: '文件生成日期', sourceName: '来源.json' });
});

test('结构化数组支持中文字段、外部编号及毫秒时间戳', function () {
  var stamp = new Date(2026, 11, 3, 9, 30).getTime();
  var r = importer.parse(JSON.stringify({
    matters: [{ id: 'EXT-9', 标题: '历史事项', 创建时间: stamp, 下一步: '交接资料',
      进展记录: [{ 日期: '2026-12-08', 内容: '比对结果' }, { 日期: '2026-12-06', 内容: '创建流程' }] }],
    logs: [{ itemId: 'EXT-9', date: '2026-12-09', text: '准备交接' }]
  }), '接收历史.json');
  assert.strictEqual(r.ok, true, r.error);
  var c = r.candidates[0];
  assert.deepStrictEqual([c.itemId, c.date, c.todo, c.structured.id, c.structured.createdAt, c.structured.createdAtTime],
    ['', '2026-12-09', '交接资料', 'EXT-9', '2026-12-03', stamp]);
  assert.strictEqual(c.structured.logs.length, 3);
  var direct = importer.parse(JSON.stringify([{ title: '精确创建时间', createdAt: '2026-12-03 10:50' }]), '历史.json');
  assert.strictEqual(direct.candidates[0].structured.createdAtTime, '2026-12-03 10:50');
});

test('结构化事项也可用“事项编号”连接文件顶层进展并保留编号', function () {
  var r = importer.parse(JSON.stringify({
    items: [{ '事项编号': 'I-0900', '标题': '联调', '创建时间': '2026-12-09', '下一步': '验收' }],
    '进展记录': [{ '事项编号': 'I-0900', '日期': '2026-12-10', '内容': '接入成功' }]
  }), '结构化事项.json');
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.candidates[0].structured.id, 'I-0900');
  assert.deepStrictEqual(r.candidates[0].structured.logs, [{ date: '2026-12-10', text: '接入成功' }]);
});
test('结构化 JSON 报告错误的日期和无法关联的进展，备份保留独立恢复入口', function () {
  function parse(item, logs) {
    var file = { items: [item] };
    if (logs) file.logs = logs;
    return importer.parse(JSON.stringify(file), '验收.json');
  }
  var badDate = parse({ title: '过往事项', createdAt: '2026-02-30 09:00' });
  assert.strictEqual(badDate.ok, false);
  assert.ok(badDate.error.indexOf('第 1 条事项') >= 0 && badDate.error.indexOf('createdAt') >= 0);
  var badLog = parse({ title: '过往事项', progressLogs: [{ text: '缺少日子' }] });
  assert.strictEqual(badLog.ok, false);
  assert.ok(badLog.error.indexOf('第 1 条进展') >= 0);
  var badClock = parse({ title: '过往事项', createdAt: '2026-12-03 25:90' });
  assert.strictEqual(badClock.ok, false);
  var orphan = parse({ id: 'I-0031', title: '过往事项' }, [{ itemId: 'I-0032', date: '2026-12-03', text: '缺少关联' }]);
  assert.strictEqual(orphan.ok, false);
  assert.ok(orphan.error.indexOf('找不到关联事项') >= 0 && orphan.error.indexOf('I-0032') >= 0);
  var backup = importer.parse(JSON.stringify(newState()), '工作台备份.json');
  assert.strictEqual(backup.ok, false);
  assert.strictEqual(backup.backup, true);
});

console.log('导入落库');
test('新建、更新、忽略都写入正确，并留下来源和进展记录', function () {
  var s = seed();
  var before = s.items.length;
  var r = importer.parse(JSON.stringify(demo.sampleSummary()), '总结.json');
  var rows = r.candidates.map(function (c) { var x = model.suggest(s, c); x.cand = c; x.meta = r.meta; return x; });
  rows[5].action = 'ignore';   /* 投产考核统计表：忽略 */
  var res = model.commit(s, r.meta, rows);
  assert.strictEqual(res.ignored, 1);
  assert.strictEqual(res.created + res.updated, 7);
  assert.strictEqual(s.items.length, before + res.created);
  assert.strictEqual(s.sources.length, 3);
  assert.strictEqual(s.sources[2].stats.created, res.created);
  /* I-0003 被更新：状态变卡点，下一步被替换，多了一条带来源的进展记录和一条沟通量 */
  var it = model.itemById(s, 'I-0003');
  assert.strictEqual(it.status, '卡点');
  assert.strictEqual(it.nextStep, '升级到科室周会协调资源');
  var logs = model.logsOf(s, 'I-0003');
  assert.strictEqual(logs.filter(function (l) { return l.kind === 'import'; }).length, 1);
  assert.strictEqual(logs[logs.length - 1].sourceId, s.sources[2].id);
  assert.strictEqual(it.comm[it.comm.length - 1].count, 11);
  /* 新建的以记录日期作为创建日期 */
  var created = s.items.slice(before);
  assert.ok(created.length >= 1);
  created.forEach(function (x) { assert.ok(x.createdAt <= util.nowKey()); });
});
test('新建的已完成事项会写上完成日期', function () {
  var s = newState();
  var res = model.commit(s, { name: 'a.json' }, [{ action: 'new', cand: { title: '预审功能已上线', date: '2026-12-01', summary: '', todo: '', count: 0 }, directionId: 'direct', role: '直接产出', category: '团队管理', status: '已完成', nextStep: '' }]);
  assert.strictEqual(res.created, 1);
  assert.strictEqual(s.items[0].doneAt, '2026-12-01');
});

function importRows(state, input, name) {
  var parsed = importer.parse(typeof input === 'string' ? input : JSON.stringify(input), name || '总结.json');
  assert.strictEqual(parsed.ok, true);
  return parsed.candidates.map(function (c) {
    return Object.assign(model.suggest(state, c), { cand: c, meta: parsed.meta });
  });
}
test('结构化 JSON 保存创建时间、事项字段及多条原始进展和沟通量', function () {
  var s = newState(), created = '2026-11-03T15:30:00+08:00';
  var data = {
    generatedAt: '2026-12-04 10:00',
    items: [{
      id: 'I-0050',
      title: '完成测试的项目',
      createdAt: created,
      updatedAt: '2026-11-25',
      dueDate: '2026-11-30',
      doneAt: '2026-11-22',
      nextStep: '归档\n通知项目组',
      directionId: 'ai',
      category: '团队管理',
      role: '直接产出',
      status: '已完成',
      owner: '陈琳',
      valueTech: '验证可复用性',
      valueBiz: '节省交接成本',
      summary: '只作预览，不合成记录',
      logs: [{ id: 'L-structured-1', date: '2026-11-03', text: '启动\n签字记录', kind: 'manual', at: 100 }],
      comm: [{ date: '2026-11-03', count: 2 }, { date: '2026-11-22', count: 4 }]
    }],
    logs: [{ itemId: 'I-0050', id: 'L-structured-2', date: '2026-11-22', text: '验收', at: 200 }]
  };
  var rows = importRows(s, data, '结构化事项.json');
  assert.strictEqual(model.commitBatch(s, rows).created, 1);
  var it = s.items[0];
  assert.deepStrictEqual([it.id, it.createdAt, it.createdAtTime, it.updatedAt, it.doneAt, it.dueDate, it.nextStep],
    ['I-0050', '2026-11-03', created, '2026-11-25', '2026-11-22', '2026-11-30', '归档\n通知项目组']);
  assert.deepStrictEqual([it.directionId, it.category, it.role, it.status, it.owner, it.valueTech, it.valueBiz],
    ['ai', '团队管理', '直接产出', '已完成', '陈琳', '验证可复用性', '节省交接成本']);
  assert.deepStrictEqual(s.logs.map(function (l) { return [l.id, l.itemId, l.date, l.text, l.at]; }), [
    ['L-structured-1', it.id, '2026-11-03', '启动\n签字记录', 100],
    ['L-structured-2', it.id, '2026-11-22', '验收', 200]
  ]);
  assert.ok(s.logs.every(function (l) { return l.sourceId === s.sources[0].id; }));
  assert.strictEqual(s.logs[0].kind, 'manual');
  assert.deepStrictEqual(it.comm.map(function (e) { return [e.date, e.count]; }), [['2026-11-03', 2], ['2026-11-22', 4]]);
  assert.strictEqual(model.itemOrigin(s, it).date, '2026-12-04');
  assert.strictEqual(model.createItem(s, { title: '随后手工新增' }).id, 'I-0051');
  var restored = store.prepareImportJSON(JSON.stringify(s));
  assert.strictEqual(restored.ok, true);
  assert.deepStrictEqual(restored.state.items[0], it);
  assert.deepStrictEqual(restored.state.logs, s.logs);
});
test('结构化 JSON 按编号匹配，保留可用编号并重挂新建事项的进展', function () {
  var s = newState();
  var existing = model.createItem(s, { title: '接口联调与上线验收事项', createdAt: '2026-11-22' });
  var rows = importRows(s, [
    { title: '使用流水号的新事项', createdAt: '2026-12-01' },
    { id: 'I-0002', title: existing.title, createdAt: '2026-12-03', logs: [] },
    { id: '外部编号', title: existing.title, createdAt: '2026-12-02', logs: [{ date: '2026-12-02', text: '来自外部编号的进展' }] }
  ]);
  assert.deepStrictEqual(rows.map(function (row) { return row.action; }), ['new', 'new', 'new']);
  model.reviewImports(s, rows);
  assert.ok(rows[2].review.notes.some(function (note) { return note.indexOf('分配台账编号') >= 0; }));
  assert.strictEqual(model.commitBatch(s, rows).created, 3);
  assert.deepStrictEqual(s.items.map(function (it) { return it.id; }), ['I-0001', 'I-0003', 'I-0002', 'I-0004']);
  assert.strictEqual(s.logs.length, 1);
  assert.strictEqual(s.logs[0].itemId, 'I-0004');
});
test('结构化更新保留省略字段，可显式清空下一步并跳过已入账的进展', function () {
  var s = newState(), text = '这条进展内容相同';
  var data = { id: 'I-0008', title: '对接验收', createdAt: '2026-11-20', updatedAt: '2026-12-06', doneAt: '2026-12-06',
    status: '已完成', nextStep: '整理材料', owner: '归档人', valueBiz: '减少整理工作',
    logs: [{ id: 'L-structured-3', date: '2026-12-06', text: text }, { id: 'L-structured-4', date: '2026-12-06', text: text }] };
  assert.strictEqual(model.commitBatch(s, importRows(s, [data])).created, 1);
  assert.strictEqual(s.logs.length, 2);
  var old = importRows(s, [{ id: data.id, title: '补记较早验收', updatedAt: '2026-12-02', nextStep: '旧计划',
    status: '进行中', owner: '旧负责人', logs: [{ date: '2026-12-02', text: '补充历史进展' }] }]);
  assert.strictEqual(model.commitBatch(s, old).history, 1);
  var item = s.items[0];
  assert.deepStrictEqual([item.title, item.nextStep, item.owner, item.status, item.updatedAt],
    [data.title, data.nextStep, data.owner, data.status, data.updatedAt]);
  var fresh = { id: data.id, title: data.title, updatedAt: '2026-12-10', nextStep: '',
    logs: data.logs.concat({ id: 'L-structured-5', date: '2026-12-10', text: '复查验收' }) };
  var followUp = importRows(s, [fresh], '更新.json');
  followUp[0].allowUpdate = true;
  assert.strictEqual(model.commitBatch(s, followUp).updated, 1);
  assert.deepStrictEqual([item.createdAt, item.doneAt, item.nextStep, item.owner, item.valueBiz, item.updatedAt],
    [data.createdAt, data.doneAt, '', data.owner, data.valueBiz, fresh.updatedAt]);
  assert.strictEqual(s.logs.length, 4);
  assert.strictEqual(model.commitBatch(s, importRows(s, [fresh], '另存更新.json')).ignored, 1);
  assert.strictEqual(s.logs.length, 4);
});
test('同批结构化更新只覆盖提供和手动选择的标签，异常映射在预览提示', function () {
  var s = newState();
  var it = model.createItem(s, { title: '核对清单', createdAt: '2026-12-01', updatedAt: '2026-12-01' });
  var rows = importRows(s, [
    { id: it.id, title: it.title, updatedAt: '2026-12-02', directionId: 'direct', category: '团队管理', status: '卡点', owner: '负责人' }
  ], '结构更新1.json').concat(importRows(s, [
    { id: it.id, title: it.title, updatedAt: '2026-12-02', role: '外部角色', dueDate: '2026-12-08', logs: [] }
  ], '结构更新2.json'));
  model.reviewImports(s, rows);
  assert.ok(rows[1].review.notes.some(function (note) { return note.indexOf('外部角色') >= 0; }));
  rows[1].role = '直接产出';
  rows[1].editedLabels = { role: true };
  assert.strictEqual(model.commitBatch(s, rows).updated, 2);
  assert.deepStrictEqual([it.directionId, it.category, it.role, it.status, it.owner, it.dueDate],
    ['direct', '团队管理', '直接产出', '卡点', '负责人', '2026-12-08']);
  var mismatch = importRows(s, [{ id: it.id, title: it.title, status: '已完成', doneAt: null }]);
  model.reviewImports(s, mismatch);
  assert.ok(mismatch[0].review.notes.some(function (note) { return note.indexOf('状态和完成日期不一致') >= 0; }));
  assert.strictEqual(model.commitBatch(s, mismatch).updated, 1);
  assert.strictEqual(it.doneAt, null);
});
test('来源归属周按 ISO 跨年，归属月份按文件日，业务创建日期保留', function () {
  var s = newState();
  var rows = importRows(s, {
    generatedAt: '2027-01-01T19:20:00+08:00', createdAt: '2026-12-31',
    period: { to: '2026-12-20' },
    items: [{ title: '年末审核', date: '2026-12-10' }]
  }, '总结_2026-12-14_2026-12-20.json');
  assert.strictEqual(model.commitBatch(s, rows).created, 1);
  assert.strictEqual(s.items[0].createdAt, '2026-12-10');
  assert.deepStrictEqual(model.itemOrigin(s, s.items[0]), {
    date: '2027-01-01', week: '2026-W53', month: '2027-01', basis: '文件生成日期', sourceName: rows[0].meta.name
  });
  var followUp = importRows(s, {
    generatedAt: '2027-01-15 09:00', items: [{ itemId: s.items[0].id, title: '跟进已完成', date: '2027-01-10' }]
  }, '第二份总结.json');
  assert.strictEqual(model.commitBatch(s, followUp).updated, 1);
  assert.strictEqual(model.itemOrigin(s, s.items[0]).date, '2027-01-01');
});
test('来源归属依次使用文件内创建、周期截止、文件名、文件修改日期和事项创建日期', function () {
  var modified = new Date(2027, 0, 4, 9).getTime();
  [
    [{ generatedAt: '2026-02-30', createdAt: '2026-12-30' }, '总结_2026-12-28.json', modified, '2026-12-30', '文件内创建日期'],
    [{ period: { to: '2026-12-27' } }, '总结_2026-12-28.json', modified, '2026-12-27', '来源周期截止日期'],
    [{}, '总结_2026-12-27_2026-12-28.json', modified, '2026-12-28', '文件名日期'],
    [{}, '总结_2026-02-30.json', modified, '2027-01-04', '文件最后修改日期'],
    [{}, '无日期.json', undefined, '2026-12-10', '事项创建日期']
  ].forEach(function (values) {
    var s = newState();
    var parsed = importer.parse('\ufeff' + JSON.stringify(Object.assign(values[0], {
      items: [{ title: '核对清单', date: '2026-12-10' }]
    })), values[1], values[2]);
    var c = parsed.candidates[0];
    model.commit(s, parsed.meta, [Object.assign(model.suggest(s, c), { cand: c })]);
    var origin = model.itemOrigin(s, s.items[0]);
    assert.deepStrictEqual([origin.date, origin.basis, origin.sourceName], values.slice(3).concat(values[1]));
    assert.strictEqual(s.sources[0].fileModifiedAt, values[2] ? '2027-01-04' : undefined);
  });
  var text = importer.parse('# 周度总结 2026-12-27 至 2026-12-31\n- 核对清单 | 2026-12-27', '总结.md', modified);
  var s = newState(), c = text.candidates[0];
  model.commit(s, text.meta, [Object.assign(model.suggest(s, c), { cand: c })]);
  assert.strictEqual(model.itemOrigin(s, s.items[0]).date, '2026-12-31');
});
test('手工事项附加来源和合并时，保留目标事项的创建周', function () {
  var s = newState();
  var manual = model.createItem(s, { title: '手工记的事项', createdAt: '2026-12-10' });
  var dated = importRows(s, {
    generatedAt: '2027-01-04 08:00',
    items: [{ title: '一项新交付', date: '2026-12-17' }, { itemId: manual.id, title: '后来补上的反馈', date: '2026-12-10' }]
  });
  assert.strictEqual(model.commitBatch(s, dated).updated, 1);
  var imported = s.items[1];
  assert.strictEqual(model.itemOrigin(s, manual).date, '2026-12-10');
  assert.strictEqual(model.mergeInto(s, imported.id, manual.id), true);
  assert.strictEqual(model.itemOrigin(s, manual).date, '2026-12-10');
});
test('读旧备份时按创建日关联记录推断归属，证据不足则保留事项创建日期', function () {
  var s = newState();
  var a = model.createItem(s, { title: '旧版导入', createdAt: '2026-12-10' });
  var b = model.createItem(s, { title: '旧版手工', createdAt: '2026-12-10' });
  var c = model.createItem(s, { title: '缺少关联进展', createdAt: '2026-12-10' });
  var source = { id: 'S-test', name: '跨年总结.json', generatedAt: '2027-01-01', stats: { created: 1, updated: 1, ignored: 0 } };
  s.sources.push(source);
  [a, b, c].forEach(function (item) {
    item.sourceIds = [source.id];
    delete item.origin;
  });
  model.appendLog(s, a, '导入时的进展', a.createdAt, source.id, 'import');
  model.appendLog(s, b, '创建当日手工进展', b.createdAt, null, 'manual');
  model.appendLog(s, b, '后来添加的来源', b.createdAt, source.id, 'import');
  var raw = JSON.stringify(s), result = store.prepareImportJSON(raw);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(JSON.stringify(s), raw);
  assert.deepStrictEqual(result.state.items.map(function (item) { return item.origin.date; }), ['2027-01-01', '2026-12-10', '2026-12-10']);
  result.state.sources[0].generatedAt = '2027-01-02';
  assert.deepStrictEqual(result.state.items.map(function (item) { return model.itemOrigin(result.state, item).date; }), ['2027-01-01', '2026-12-10', '2026-12-10']);
});
test('原文件改名或同批重复选择，只导入一次，进展和沟通量不重复', function () {
  var s = seed(), file = fs.readFileSync(path.join(root, 'samples', '输入文件示例.json'), 'utf8');
  var first = importRows(s, file), again = importRows(s, file, '改名.json');
  var before = [s.logs.length, model.heat(s, '2026-W50').total, s.sources.length];
  assert.strictEqual(model.commitBatch(s, first.concat(again)).ignored, 8);
  assert.deepStrictEqual([s.logs.length, model.heat(s, '2026-W50').total, s.sources.length],
    [before[0] + 8, before[1] + 56, before[2] + 1]);
  var once = JSON.stringify(s), repeated = importRows(s, '\ufeff' + file.replace(/\r?\n/g, '\r\n'), '另存.json');
  assert.strictEqual(model.commit(s, repeated[0].meta, repeated).ignored, 8);
  assert.strictEqual(JSON.stringify(s), once);
});
test('同一文件上次忽略的行可以单独补录，补录后全部跳过', function () {
  var s = seed(), input = demo.sampleSummary(), first = importRows(s, input);
  first[3].action = 'ignore';
  assert.strictEqual(model.commitBatch(s, first).ignored, 1);
  var retry = importRows(s, input);
  model.reviewImports(s, retry);
  assert.strictEqual(retry[3].review.retry, true);
  assert.strictEqual(model.importAction(retry[3]), 'update');
  assert.strictEqual(model.commitBatch(s, retry).ignored, 7);
  var before = JSON.stringify(s);
  assert.strictEqual(model.commitBatch(s, importRows(s, input)).ignored, 8);
  assert.strictEqual(JSON.stringify(s), before);
});
test('分批确认保留整批预览的历史保护，并可补齐同一文件的剩余行', function () {
  var s = matchState(), item = s.items[0];
  item.nextStep = '保留当前任务';
  var input = [
    { itemId: item.id, date: '2026-11-20', type: '风险', title: '排期未定', todo: '旧任务' },
    { itemId: item.id, date: '2026-12-10', title: '接口已完成', todo: '归档' }
  ];
  var rows = importRows(s, input);
  model.reviewImports(s, rows);
  assert.strictEqual(rows[0].review.protect, true);
  var chosen = Object.assign({}, rows[0], { keepCurrentState: rows[0].review.protect });
  assert.strictEqual(model.commitBatch(s, [chosen]).history, 1);
  assert.deepStrictEqual([item.status, item.nextStep, s.logs.length], ['进行中', '保留当前任务', 1]);
  assert.deepStrictEqual(s.sources[0].acceptedRows, [1]);
  rows[1].nextStep = '核对后归档';
  assert.strictEqual(model.commitBatch(s, [rows[1]]).updated, 1);
  assert.deepStrictEqual([item.status, item.doneAt, item.nextStep, s.logs.length], ['已完成', '2026-12-10', '核对后归档', 2]);
  assert.strictEqual(model.commitBatch(s, importRows(s, input)).ignored, 2);
});
test('日报和周报中同一事项同日正文重复可手工保留，不影响同日的另一条进展', function () {
  var s = matchState(), a = { itemId: 'I-0001', date: '2026-12-03', title: '日报', summary: '已确定排期', count: 5 };
  model.commitBatch(s, importRows(s, [a]));
  var rows = importRows(s, [{ ...a, title: '周报' }, { ...a, summary: '已召开评审会' }]);
  model.reviewImports(s, rows);
  assert.strictEqual(rows[0].review.level, 'conflict');
  assert.strictEqual(model.importAction(rows[0]), 'ignore');
  assert.strictEqual(rows[1].review.level, 'clear');
  assert.strictEqual(model.importAction(rows[1]), 'update');
  rows[0].includeDuplicate = true;
  assert.strictEqual(model.commitBatch(s, rows).updated, 2);
  assert.strictEqual(s.logs.length, 3);
});
test('同一事项两份文件正序、倒序或分批导入，均保留最新状态和完成日', function () {
  var older = { itemId: 'I-0001', date: '2026-11-20', type: '风险', title: '接口联调排期未定', todo: '催排期' };
  var newer = { itemId: 'I-0001', date: '2026-12-10', title: '接口联调已完成', todo: '归档' };
  [[older, newer], [newer, older]].forEach(function (order) {
    [true, false].forEach(function (together) {
      var s = matchState();
      if (together) {
        model.commitBatch(s, importRows(s, [order[0]]).concat(importRows(s, [order[1]])));
      } else {
        order.forEach(function (row) { model.commitBatch(s, importRows(s, [row])); });
      }
      var it = s.items[0];
      assert.deepStrictEqual([it.status, it.doneAt, it.updatedAt, it.nextStep, s.logs.length],
        ['已完成', '2026-12-10', '2026-12-10', '归档', 2]);
    });
  });
});
test('较早的进展默认不改标签和现状，已关闭事项需单独确认才能重开', function () {
  var s = matchState(), it = s.items[0];
  it.updatedAt = '2026-12-10';
  it.nextStep = '继续跟进';
  var rows = importRows(s, [{ itemId: it.id, date: '2026-11-20', type: '风险', title: '旧风险', todo: '旧任务' }]);
  rows[0].directionId = 'ai';
  assert.strictEqual(model.commitBatch(s, rows).history, 1);
  assert.deepStrictEqual([it.nextStep, it.directionId, it.status, it.updatedAt], ['继续跟进', 'direct', '进行中', '2026-12-10']);
  it.status = '已完成';
  it.doneAt = it.updatedAt;
  var closed = importRows(s, [{ itemId: it.id, date: '2026-12-11', type: '风险', title: '验收后发现问题' }]);
  assert.strictEqual(model.commitBatch(s, closed).history, 1);
  assert.deepStrictEqual([it.status, it.doneAt], ['已完成', '2026-12-10']);
  var reopen = importRows(s, [{ itemId: it.id, date: '2026-12-12', type: '风险', title: '需要重开' }]);
  reopen[0].allowUpdate = true;
  model.commitBatch(s, reopen);
  assert.deepStrictEqual([it.status, it.doneAt], ['卡点', null]);
});
test('目标已被删除时拒绝提交整批，不能悄悄变为新建', function () {
  var s = matchState(), rows = importRows(s, [{ title: '另一件事' }, { itemId: 'I-0001', title: '原有事项' }]);
  model.deleteItem(s, 'I-0001');
  var before = JSON.stringify(s);
  assert.ok(model.commitBatch(s, rows).error);
  assert.strictEqual(JSON.stringify(s), before);
});
test('补录历史事项时，创建、更新、完成和进展都使用业务日', function () {
  var s = newState(), date = '2026-09-08';
  model.commitBatch(s, importRows(s, [{ title: '接口已完成', date: date }]));
  var it = s.items[0], log = s.logs[0];
  assert.deepStrictEqual([it.createdAt, it.updatedAt, it.doneAt, log.date], [date, date, date, date]);
  assert.ok(log.at > 0);
  assert.strictEqual(log.text, '接口已完成');
  assert.strictEqual(s.sources[0].importedAt, util.nowKey());
});
test('否定语句和解除语句优先，表述含糊时提示核对并保留状态', function () {
  var s = matchState();
  s.items[0].status = '卡点';
  var rows = importRows(s, [{ itemId: 'I-0001', title: '口径尚未达成一致', date: '2026-12-01' }]);
  model.reviewImports(s, rows);
  assert.strictEqual(rows[0].status, '卡点');
  assert.strictEqual(rows[0].review.level, 'review');
  assert.strictEqual(model.suggestStatus({ title: '风险已解除', type: '风险' }, '卡点'), '进行中');
  assert.strictEqual(model.suggestStatus({ title: '尚未正式上线' }, '待投产'), '待投产');
});
test('错误日期不能跨月入账，缺失日期单独提示采用导入日', function () {
  var s = newState();
  assert.strictEqual(util.parseDate('2026-02-29'), null);
  assert.strictEqual(util.toDateKey(util.parseDate('2024-02-29T09:00:00')), '2024-02-29');
  var rows = importRows(s, [{ title: '无日期' }, { title: '错日期', date: '2026-02-30' }])
    .concat(importRows(s, '- 纯文本 | 2026-13-04 | 进展', '工作.txt'));
  assert.ok(model.commitBatch(s, rows).error);
  assert.strictEqual(s.items.length, 0);
  assert.strictEqual(rows[0].cand.date, util.nowKey());
  assert.ok(rows[0].review.notes.join('').includes('导入日'));
  assert.strictEqual(rows[1].review.level, 'conflict');
  assert.strictEqual(rows[2].review.level, 'conflict');
  rows[1].cand.date = '2026-02-28';
  rows[2].action = 'ignore';
  assert.strictEqual(model.commitBatch(s, rows).created, 2);
});

console.log('看板指标');
test('演示数据的高价值占比和投入一致', function () {
  var s = seed();
  var d = model.dashboard(s, util.weekKey());
  assert.strictEqual(d.reviewed, true);
  assert.strictEqual(d.strategic, 74);
  assert.strictEqual(d.other, 26);
  assert.strictEqual(sumShares(d.shares), 100);
  assert.strictEqual(d.trend.length, 8);
  assert.strictEqual(d.trend[7].strategic, 74);
  assert.strictEqual(d.trend[0].strategic, 50);
});
test('没复盘的周：未复盘标记、预填值加起来等于 100、趋势留空', function () {
  var s = seed();
  var wk = util.weekKey(util.addDays(util.weekStart(util.weekKey()), 21));
  var d = model.dashboard(s, wk);
  assert.strictEqual(d.reviewed, false);
  assert.strictEqual(sumShares(d.draft), 100);
  assert.strictEqual(d.delta, null);
  assert.strictEqual(d.trend[7].shares, null);
});
test('按活跃事项数预填：各方向只按本周有动静的事项计数', function () {
  var s = newState();
  model.createItem(s, { title: 'a', directionId: 'direct', createdAt: '2026-11-01', updatedAt: '2026-11-01' });
  model.createItem(s, { title: 'b', directionId: 'collect', createdAt: '2026-11-01', updatedAt: '2026-11-01' });
  var wk = '2026-W50';
  model.appendLog(s, s.items[0], '有动静', '2026-12-08');
  model.appendLog(s, s.items[1], '没动静', '2026-12-01');
  s.items[0].updatedAt = '2026-12-08';
  s.items[1].updatedAt = '2026-12-01';
  var r = model.suggestShares(s, wk);
  assert.strictEqual(r.counts.direct, 1);
  assert.strictEqual(r.counts.collect, 0);
  assert.strictEqual(r.shares.direct, 100);
});
test('保存复盘会覆盖同一周', function () {
  var s = newState();
  model.saveInvestment(s, '2026-W50', { direct: 50, collect: 20, ai: 10, other: 20 }, '');
  model.saveInvestment(s, '2026-W50', { direct: 40, collect: 20, ai: 10, other: 30 }, '');
  assert.strictEqual(s.investments.length, 1);
  assert.strictEqual(model.sharesOf(s, '2026-W50').direct, 40);
});
test('按周一次汇总活跃事项：周日计入，重复进展只算一件，下一周排除', function () {
  var s = newState();
  var a = model.createItem(s, { title: 'a', directionId: 'direct', createdAt: '2026-12-01', updatedAt: '2026-12-01' });
  var b = model.createItem(s, { title: 'b', directionId: 'ai', createdAt: '2026-12-01', updatedAt: '2026-12-01' });
  model.appendLog(s, a, '第一条', '2026-12-13', null, 'import');
  model.appendLog(s, a, '第二条', '2026-12-13', null, 'import');
  model.appendLog(s, b, '下一周', '2026-12-14', null, 'import');
  var ids = model.activeIdsInWeek(s, '2026-W50');
  assert.deepStrictEqual(Object.keys(ids), [a.id]);
  var d = model.dashboard(s, '2026-W50');
  assert.strictEqual(d.counts.direct.active, 1);
  assert.strictEqual(d.counts.ai.active, 0);
  assert.strictEqual(d.draft.direct, 100);
});
test('沟通热度按事项当前方向和所在周统计', function () {
  var s = newState();
  var it = model.createItem(s, { title: 'a', directionId: 'direct' });
  it.comm = [{ date: '2026-12-08', count: 3 }, { date: '2026-12-01', count: 100 }];
  var h = model.heat(s, '2026-W50');
  assert.strictEqual(h.counts.direct, 3);
  assert.strictEqual(h.shares.direct, 100);
});
test('需要关注：卡点、逾期、缺下一步，战略方向优先', function () {
  var s = newState();
  var today = util.nowKey();
  var overdue = util.toDateKey(util.addDays(util.today(), -3));
  var a = model.createItem(s, { title: '战略·卡点', directionId: 'ai', status: '卡点', nextStep: 'x' });
  var b = model.createItem(s, { title: '非战略·逾期', directionId: 'other', status: '进行中', nextStep: 'x', dueDate: overdue });
  var c = model.createItem(s, { title: '战略·缺下一步', directionId: 'direct', status: '进行中' });
  model.createItem(s, { title: '正常', directionId: 'direct', status: '未开始', dueDate: today });
  var list = model.attention(s);
  assert.deepStrictEqual(list.map(function (x) { return x.item.id; }), [a.id, c.id, b.id]);
  assert.ok(list[1].reasons.indexOf('缺下一步') >= 0);
});

test('看板的到期清单跟随所选周，只显示仍在办且在边界内的事项', function () {
  var s = newState();
  var first = model.createItem(s, { title: '周一截止', dueDate: '2026-12-07' });
  var last = model.createItem(s, { title: '周日截止', dueDate: '2026-12-13' });
  model.createItem(s, { title: '上一周截止', dueDate: '2026-12-06' });
  var next = model.createItem(s, { title: '下一周截止', dueDate: '2026-12-14' });
  model.createItem(s, { title: '当周已完成', status: '已完成', doneAt: '2026-12-12', dueDate: '2026-12-10' });
  var week = model.dashboard(s, '2026-W50');
  assert.deepStrictEqual(week.due.map(function (item) { return item.id; }), [first.id, last.id]);
  assert.strictEqual(week.totals.done, 1);
  assert.deepStrictEqual(model.dashboard(s, '2026-W51').due.map(function (item) { return item.id; }), [next.id]);
});
test('超过两周未更新使用当前日期，刚满十四天和已关闭事项均排除', function () {
  var s = newState();
  function earlier(days) { return util.toDateKey(util.addDays(util.today(), -days)); }
  var old = model.createItem(s, { title: '十五天未更新', updatedAt: earlier(15) });
  model.createItem(s, { title: '正好十四天', updatedAt: earlier(14) });
  model.createItem(s, { title: '已搁置一个月', status: '已搁置', updatedAt: earlier(30) });
  assert.deepStrictEqual(model.dashboard(s, util.weekKey()).stale.map(function (item) { return item.id; }), [old.id]);
});

console.log('事项操作与存储');
test('标记完成写完成日期，恢复后清掉', function () {
  var s = newState();
  var it = model.createItem(s, { title: 'a' });
  model.setStatus(s, it, '已完成');
  assert.strictEqual(it.doneAt, util.nowKey());
  model.setStatus(s, it, '进行中');
  assert.strictEqual(it.doneAt, null);
});
test('合并事项：进展记录和沟通量带过去，原事项删除', function () {
  var s = newState();
  var a = model.createItem(s, { title: 'a' });
  var b = model.createItem(s, { title: 'b' });
  model.appendLog(s, a, '进展 1', '2026-12-01');
  a.comm.push({ date: '2026-12-01', count: 5 });
  assert.strictEqual(model.mergeInto(s, a.id, b.id), true);
  assert.strictEqual(model.itemById(s, a.id), null);
  assert.strictEqual(model.logsOf(s, b.id).length, 2);
  assert.strictEqual(b.comm.length, 1);
});
test('合并和完整备份保留两件事项的价值档案及证据', function () {
  var state = newState();
  var from = model.createItem(state, { title: '原事项' });
  var to = model.createItem(state, { title: '目标事项' });
  var evidence = model.appendLog(state, from, '交付验收', '2026-12-04');
  from.achievement = { problem: '人工核对耗时', contribution: '协调上线', outcome: '缩短处理时间', logIds: [evidence.id],
    sourceIds: [], uses: ['月报'], updatedAt: '2026-12-04' };
  to.achievement = { problem: '统计口径不统一', contribution: '', outcome: '', logIds: [], sourceIds: [],
    uses: ['述职'], updatedAt: '2026-12-03' };
  assert.strictEqual(model.mergeInto(state, from.id, to.id), true);
  assert.strictEqual(state.items.length, 1);
  assert.ok(to.achievement.problem.indexOf('人工核对耗时') >= 0 && to.achievement.problem.indexOf('统计口径不统一') >= 0);
  assert.deepStrictEqual(to.achievement.uses.slice().sort(), ['月报', '述职'].sort());
  assert.deepStrictEqual(to.achievement.logIds, [evidence.id]);
  assert.strictEqual(evidence.itemId, to.id);
  assert.strictEqual(store.importJSON(JSON.stringify(state)).ok, true);
  assert.deepStrictEqual(model.itemById(store.state, to.id).achievement, to.achievement);
});
test('导出再导入，数据不变', function () {
  store.state = seed();
  var n = store.state.items.length;
  var text = store.exportJSON();
  var r = store.importJSON(text);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(store.state.items.map(function (x) { return x.title; }), VD.demo ? store.state.items.map(function (x) { return x.title; }) : []);
  assert.strictEqual(store.state.items.length, n);
  assert.strictEqual(store.importJSON('{"x":1}').ok, false);
  assert.strictEqual(store.importJSON('not json').ok, false);
});
test('提示词包含三个战略方向，清单只列在办事项', function () {
  var s = seed();
  var t = VD.prompt.summaryTemplate(s);
  ['直客融资', '催收挽损', 'AI赋能', 'iwork-summary', 'itemId'].forEach(function (k) { assert.ok(t.indexOf(k) >= 0, k); });
  var list = VD.prompt.openItemsList(s);
  assert.ok(list.indexOf('I-0003 渠道数据接口对接') >= 0);
  assert.ok(list.indexOf('I-0005 直客风控规则配置') < 0, '已完成的不应出现');
  var ready = VD.prompt.summaryTemplate(s, { from: '2026-12-10', to: '2026-12-16' });
  assert.ok(ready.indexOf('2026-12-10 至 2026-12-16') >= 0);
  assert.ok(ready.slice(-list.length) === list, '合并提示词时直接附上在办事项');
  assert.ok(ready.indexOf('【粘贴工作台') < 0);
});
test('爱工作提示词从当前方向、类别和台账生成，保留摘要导入格式', function () {
  var state = newState(), period = { from: '2026-12-15', fromTime: '12:00', to: '2026-12-18', toTime: '18:00' };
  var dir = model.addDirection(state, { name: '部门治理', strategic: false, keywords: '权限、审计' });
  model.updateDirection(state, 'other', { name: '常规工作' });
  model.renameCategory(state, '公共事项', '运营例务');
  model.updateCategory(state, '运营例务', { keywords: '业务巡检', types: '待办、风险' });
  var open = model.createItem(state, { title: '复核权限\n与异常', directionId: dir.id, createdAt: '2026-10-01' });
  model.createItem(state, { title: '搁置验收', directionId: dir.id, status: '已搁置' });
  var prompt = VD.prompt.summaryTemplate(state, period);
  ['部门治理（非战略方向） · 关键词 权限、审计', '常规工作（兜底方向）',
    '运营例务 · 对应类型 待办、风险 · 关键词 业务巡检', '非战略方向用「运营例务」',
    '2026-12-15 12:00 至 2026-12-18 18:00', '总结_2026-12-15_2026-12-18.json',
    '【部门治理】\n' + open.id + ' 复核权限 与异常'].forEach(function (text) {
    assert.ok(prompt.indexOf(text) >= 0, text);
  });
  assert.ok(!/公共事项|搁置验收|【粘贴工作台/.test(prompt));
  var example = JSON.parse(prompt.slice(prompt.indexOf('\n{'), prompt.indexOf('\n\n三、')));
  assert.deepStrictEqual(example.period, { from: period.from, to: period.to });
  example.generatedAt = '2026-12-18 18:00';
  example.items[0].date = period.to;
  example.items[0].itemId = open.id;
  var parsed = importer.parse(JSON.stringify(example), '总结.json');
  assert.strictEqual(parsed.candidates[0].itemId, open.id);
  assert.strictEqual(parsed.candidates[0].structured, undefined);
  model.setStatus(state, open, '已完成');
  assert.ok(VD.prompt.summaryTemplate(state, period).endsWith('（当前没有在办事项）'));
});

/* ---------- 月度统计 ---------- */
console.log('月度统计');
var stats = VD.stats, xlsx = VD.xlsx;
var realToday = util.today;
/* 统计里的"今天"写死成 2026-12-16（周三），结果才稳定 */
function mtest(name, fn) {
  test(name, function () {
    util.today = function () { return new Date(2026, 11, 16); };
    try { fn(); } finally { util.today = realToday; }
  });
}
function mk(s, o) {
  var it = model.createItem(s, {
    title: o.title, directionId: o.directionId || 'direct', role: o.role || '直接产出', category: o.category || '团队管理',
    status: o.status || '进行中', nextStep: o.nextStep || '', dueDate: o.dueDate || '', owner: o.owner || '',
    valueTech: o.vt || '', valueBiz: o.vb || ''
  });
  (o.logs || []).forEach(function (l) { model.appendLog(s, it, l[1], l[0]); });
  it.createdAt = o.created;
  it.updatedAt = o.updated || o.created;
  it.doneAt = o.done || null;
  return it;
}
/* 六件事：A 十一月建、十二月还在动；B 十二月新建；C 十月建、十二月完成；D 十一月建并完成；
   E 九月建、十一月和十二月各有进展、十二月又动过；F 九月建并完成，之后再没动过 */
function statsState() {
  var s = newState();
  s.items = [
    mk(s, { title: 'A', created: '2026-11-20', updated: '2026-12-05', owner: '张明' }),
    mk(s, { title: 'B', created: '2026-12-03', directionId: 'ai' }),
    mk(s, { title: 'C', created: '2026-10-10', updated: '2026-12-10', done: '2026-12-10', status: '已完成', directionId: 'collect', owner: '李华', vt: '规则引擎', vb: '少走 30% 人工审核' }),
    mk(s, { title: 'D', created: '2026-11-05', updated: '2026-11-06', done: '2026-11-06', status: '已完成', category: '公共事项', role: '支撑保障', directionId: 'other' }),
    mk(s, { title: 'E', created: '2026-09-01', updated: '2026-12-02', logs: [['2026-11-15', '十一月的进展'], ['2026-12-02', '十二月的进展']], nextStep: '找数据室确认' }),
    mk(s, { title: 'F', created: '2026-09-01', updated: '2026-09-02', done: '2026-09-02', status: '已完成' })
  ];
  return s;
}

mtest('月份工具：编号、范围、平移、回溯', function () {
  assert.strictEqual(util.monthKey(new Date(2026, 11, 16)), '2026-12');
  var r = util.monthRange('2026-12');
  assert.strictEqual(util.toDateKey(r.start), '2026-12-01');
  assert.strictEqual(util.toDateKey(r.end), '2027-01-01');
  assert.strictEqual(util.shiftMonth('2026-12', 1), '2027-01');
  assert.strictEqual(util.shiftMonth('2026-01', -1), '2025-12');
  assert.strictEqual(util.monthLabel('2026-12'), '2026年12月');
  var back = util.monthsBack(12, '2026-12');
  assert.strictEqual(back.length, 12);
  assert.strictEqual(back[0], '2026-01');
  assert.strictEqual(back[11], '2026-12');
});
mtest('时期：按月、按年、写法不对时返回空、范围判断左闭右开', function () {
  var m = util.period('month', '2026-12'), y = util.period('year', '2026');
  assert.strictEqual(m.label, '2026年12月');
  assert.deepStrictEqual([m.startKey, m.endKey], ['2026-12-01', '2027-01-01']);
  assert.strictEqual(y.label, '2026年度');
  assert.deepStrictEqual([y.startKey, y.endKey], ['2026-01-01', '2027-01-01']);
  assert.strictEqual(util.period('month', '2026-13'), null);
  assert.strictEqual(util.period('month', 'abc'), null);
  assert.strictEqual(util.period('year', '26'), null);
  assert.strictEqual(util.inRange('2026-12-31', m), true);
  assert.strictEqual(util.inRange('2027-01-01', m), false);
  assert.strictEqual(util.inRange('', m), false);
  assert.strictEqual(util.inRange(null, m), false);
  assert.strictEqual(util.shiftPeriod('year', '2026', -1), '2025');
  assert.strictEqual(util.periodKeyNow('month'), '2026-12');
  assert.strictEqual(util.periodKeyNow('year'), '2026');
});
mtest('一件事算不算这个时期的：看创建、完成、进展记录和更新日期', function () {
  var s = statsState(), nov = stats.period(s, 'month', '2026-11'), dec = stats.period(s, 'month', '2026-12');
  assert.deepStrictEqual(nov.active.map(function (x) { return x.title; }).sort(), ['A', 'D', 'E']);
  assert.deepStrictEqual(nov.created.map(function (x) { return x.title; }), ['A', 'D']);
  assert.deepStrictEqual(nov.done.map(function (x) { return x.title; }), ['D']);
  assert.deepStrictEqual(dec.active.map(function (x) { return x.title; }).sort(), ['A', 'B', 'C', 'E']);
  assert.deepStrictEqual(dec.created.map(function (x) { return x.title; }), ['B']);
  assert.deepStrictEqual(dec.done.map(function (x) { return x.title; }), ['C']);
  assert.strictEqual(dec.isCurrent, true);
  assert.strictEqual(nov.isCurrent, false);
  assert.strictEqual(nov.asOf, '2026-11-30');
  assert.strictEqual(dec.asOf, '2026-12-16');
  assert.strictEqual(stats.period(s, 'month', 'bad'), null);
});
mtest('年底补录九月成果时，不重复计入本月的活跃、完成、进展与文字稿', function () {
  var s = newState();
  model.commit(s, { name: '九月总结.json' }, [{
    action: 'new', cand: { title: '规则升级', summary: '验收通过', date: '2026-09-08', count: 5 },
    directionId: 'direct', category: '团队管理', role: '直接产出', status: '已完成'
  }]);
  var dec = stats.period(s, 'month', '2026-12'), sep = stats.period(s, 'month', '2026-09');
  assert.deepStrictEqual([s.sources[0].importedAt, s.items[0].updatedAt], ['2026-12-16', '2026-09-08']);
  assert.deepStrictEqual([dec.totals.active, dec.totals.done, dec.logCount, dec.heat.total], [0, 0, 0, 0]);
  assert.ok(!stats.draft(s, dec).includes('规则升级'));
  assert.deepStrictEqual([sep.totals.active, sep.totals.done, sep.logCount, sep.heat.total], [1, 1, 1, 5]);
  var draft = stats.draft(s, sep);
  ['I-0001', '2026-09-08 验收通过', '进展来源 九月总结.json'].forEach(function (text) { assert.ok(draft.includes(text)); });
  assert.deepStrictEqual(stats.sheets(s, sep)[8].rows[0].slice(-2), ['2026-09-08 验收通过', '进展来源 九月总结.json']);
  model.appendLog(s, s.items[0], '补记业务增量', '2026-12-02');
  draft = stats.draft(s, stats.period(s, 'month', '2026-12'));
  assert.ok(draft.includes('补记业务增量') && !draft.includes('已完成：规则升级'));
});
mtest('月报、年报、逐月趋势、分组和沟通量均截到今天，保留未来的计划截止日', function () {
  var s = newState();
  var it = mk(s, { title: '当期项目', created: '2026-12-16', updated: '2026-12-28', status: '已完成', done: '2026-12-28',
    logs: [['2026-12-16', '当日进展'], ['2026-12-17', '未来进展']] });
  it.comm = [{ date: '2026-12-16', count: 4 }, { date: '2026-12-17', count: 11 }];
  mk(s, { title: '未来事项', created: '2026-12-18', done: '2026-12-20', status: '已完成' });
  mk(s, { title: '下期计划', created: '2026-12-16', nextStep: '确认验收排期', dueDate: '2027-01-04' });
  [stats.period(s, 'month', '2026-12'), stats.period(s, 'year', '2026')].forEach(function (b) {
    assert.deepStrictEqual([b.totals.active, b.totals.created, b.totals.done, b.logCount, b.heat.total], [2, 2, 0, 1, 4]);
    assert.deepStrictEqual([b.byDir[0].created, b.byDir[0].done], [2, 0]);
    var draft = stats.draft(s, b);
    assert.ok(draft.includes('当日进展') && draft.includes('2027-01-04'));
    assert.ok(!/未来事项|未来进展|已完成：当期项目|2026-12-28/.test(draft));
    assert.ok(!JSON.stringify(stats.sheets(s, b)).includes('2026-12-28'));
  });
  var dec = stats.trend(s, 'year', '2026')[11];
  assert.deepStrictEqual([dec.active, dec.created, dec.done], [2, 2, 0]);
});
mtest('按年统计：全年的数字不重复计算，上期是上一年', function () {
  var s = statsState(), y = stats.period(s, 'year', '2026');
  assert.strictEqual(y.totals.active, 6);
  assert.strictEqual(y.totals.created, 6);
  assert.strictEqual(y.totals.done, 3);
  assert.strictEqual(y.totals.doneStrategic, 2);
  assert.deepStrictEqual([y.prev.label, y.prev.active, y.prev.done], ['2025年度', 0, 0]);
  assert.deepStrictEqual([y.delta.active, y.delta.done, y.delta.strategic], [6, 3, null]);
});
mtest('较上期：用上一个同期的数字算', function () {
  var s = statsState(), dec = stats.period(s, 'month', '2026-12');
  assert.deepStrictEqual([dec.prev.label, dec.prev.active, dec.prev.created, dec.prev.done], ['2026年11月', 3, 2, 1]);
  assert.deepStrictEqual([dec.delta.active, dec.delta.created, dec.delta.done], [1, -1, 0]);
});
mtest('投入占比：周复盘按落在本月的天数加权，没复盘的周不算，当月只算到今天', function () {
  var s = statsState();
  /* 2026-12-16 是第 51 周的周三：12 月涉及第 49 周（6 天）、第 50 周（7 天）、第 51 周（算到今天是 3 天） */
  model.saveInvestment(s, '2026-W49', { direct: 50, collect: 20, ai: 10, other: 20 }, '');
  model.saveInvestment(s, '2026-W50', { direct: 30, collect: 20, ai: 10, other: 40 }, '');
  var dec = stats.period(s, 'month', '2026-12');
  assert.deepStrictEqual([dec.inv.weeks, dec.inv.reviewed, dec.inv.coverage], [3, 2, 67]);
  assert.deepStrictEqual(dec.inv.shares, { direct: 39, collect: 20, ai: 10, other: 31 });
  assert.deepStrictEqual([dec.inv.strategic, dec.inv.other], [69, 31]);
  model.saveInvestment(s, '2026-W51', { direct: 40, collect: 30, ai: 20, other: 10 }, '');
  dec = stats.period(s, 'month', '2026-12');
  assert.deepStrictEqual([dec.inv.weeks, dec.inv.reviewed], [3, 3]);
  assert.deepStrictEqual(dec.inv.shares, { direct: 39, collect: 22, ai: 12, other: 27 });
  assert.strictEqual(dec.inv.strategic, 73);
});
mtest('投入占比：跨月的周只算落在本月的天数；没有复盘的月份是空值', function () {
  var s = statsState();
  model.saveInvestment(s, '2026-W49', { direct: 50, collect: 20, ai: 10, other: 20 }, '');
  var nov = stats.period(s, 'month', '2026-11');
  assert.deepStrictEqual([nov.inv.weeks, nov.inv.reviewed, nov.inv.strategic], [6, 1, 80]);
  var jun = stats.period(s, 'month', '2026-06');
  assert.strictEqual(jun.inv.shares, null);
  assert.strictEqual(jun.inv.strategic, null);
  assert.strictEqual(jun.inv.reviewed, 0);
});
mtest('未复盘不导出变化值，真实 0% 参与环比；分方向含有投入但没活跃事项的行', function () {
  var s = newState();
  mk(s, { title: '只有一个方向有事项', created: '2026-12-10' });
  function sheets() { return stats.sheets(s, stats.period(s, 'month', '2026-12')); }
  model.saveInvestment(s, '2026-W46', { direct: 70, other: 30 });
  assert.deepStrictEqual(sheets()[0].rows[0].slice(1), ['', 70, '']);
  model.saveInvestment(s, '2026-W50', { other: 100 });
  assert.deepStrictEqual(sheets()[0].rows[0].slice(1), [0, 70, -70]);
  model.saveInvestment(s, '2026-W50', { direct: 40, collect: 30, ai: 30 });
  assert.deepStrictEqual(sheets()[1].rows.map(function (r) { return r.slice(0, 3); }),
    [['直客融资', 40, 1], ['催收挽损', 30, 0], ['AI赋能', 30, 0]]);
  s.investments = s.investments.slice(1);
  assert.deepStrictEqual(sheets()[0].rows[0].slice(1), [100, '', '']);
});
mtest('五个维度：按设置里的顺序列出，没填负责人的归到"未指定"', function () {
  var s = statsState(), dec = stats.period(s, 'month', '2026-12');
  assert.deepStrictEqual(dec.byDir.map(function (r) { return r.key + ':' + r.active + ':' + r.done; }), ['direct:2:0', 'collect:1:1', 'ai:1:0']);
  assert.deepStrictEqual(dec.byCat.map(function (r) { return r.key + ':' + r.active; }), ['团队管理:4']);
  assert.deepStrictEqual(dec.byStatus.map(function (r) { return r.key + ':' + r.active; }), ['进行中:3', '已完成:1']);
  assert.deepStrictEqual(dec.byRole.map(function (r) { return r.key + ':' + r.active; }), ['直接产出:4']);
  assert.deepStrictEqual(dec.byOwner.map(function (r) { return r.key + ':' + r.active; }), ['（未指定）:2', '张明:1', '李华:1']);
  assert.strictEqual(dec.byDir[0].items.length, 2);
  assert.strictEqual(dec.byDir[0].share, null);
});
mtest('清单：风险只列本期有动静且现在卡住或逾期的，重点推进是战略方向里本期有进展的', function () {
  var s = statsState();
  mk(s, { title: '卡住的事', created: '2026-12-02', status: '卡点', nextStep: '等排期', directionId: 'ai' });
  mk(s, { title: '逾期的事', created: '2026-11-02', updated: '2026-11-02', nextStep: '催一下', dueDate: '2026-12-10', directionId: 'other' });
  mk(s, { title: '很久以前卡住的', created: '2026-08-02', updated: '2026-08-02', status: '卡点', nextStep: 'x' });
  var dec = stats.period(s, 'month', '2026-12');
  assert.deepStrictEqual(dec.lists.risk.map(function (r) { return r.item.title; }), ['卡住的事']);
  assert.deepStrictEqual(dec.lists.risk[0].reasons, ['卡点']);
  assert.deepStrictEqual(dec.totals.blocked, 1);
  assert.deepStrictEqual(dec.lists.focus.map(function (f) { return f.item.title; }), ['E']);
  assert.strictEqual(dec.lists.focus[0].last.text, '十二月的进展');
  assert.ok(dec.lists.nextUp.length >= 4);
  assert.ok(dec.lists.nextUp[0].directionId !== 'other', '战略方向排在前面');
  var nov = stats.period(s, 'month', '2026-11');
  assert.deepStrictEqual(nov.lists.risk.map(function (r) { return r.item.title + ':' + r.reasons.join(','); }), ['逾期的事:逾期 6 天']);
});
mtest('成果清单：提醒哪些已完成的事项还没填价值描述', function () {
  var s = statsState(), y = stats.period(s, 'year', '2026');
  assert.deepStrictEqual(y.done.map(function (x) { return x.title; }).sort(), ['C', 'D', 'F']);
  assert.deepStrictEqual(y.valueMissing.map(function (x) { return x.title; }).sort(), ['D', 'F']);
});
mtest('逐月趋势：12 个月，按年时是这一年的 12 个月，以后的月份标出来', function () {
  var s = statsState();
  model.saveInvestment(s, '2026-W50', { direct: 70, collect: 10, ai: 10, other: 10 }, '');
  var tr = stats.trend(s, 'month', '2026-12');
  assert.strictEqual(tr.length, 12);
  assert.deepStrictEqual([tr[0].key, tr[11].key], ['2026-01', '2026-12']);
  assert.deepStrictEqual([tr[11].active, tr[11].done, tr[11].strategic], [4, 1, 90]);
  function total(m) { var n = 0; Object.keys(m).forEach(function (k) { n += m[k]; }); return n; }
  assert.strictEqual(total(tr[11].activeBy), 4, '按方向分色的活跃数加起来等于活跃数');
  assert.strictEqual(total(tr[11].doneBy), 1, '按方向分色的完成数加起来等于完成数');
  assert.deepStrictEqual([tr[0].activeBy, tr[10].doneBy, tr[11].doneBy], [{}, { other: 1 }, { collect: 1 }]);
  assert.strictEqual(tr[10].done, 1);
  assert.strictEqual(tr[0].strategic, null);
  assert.strictEqual(tr[11].future, false);
  var ty = stats.trend(s, 'year', '2026');
  assert.deepStrictEqual([ty[0].key, ty[11].key], ['2026-01', '2026-12']);
  assert.strictEqual(ty[9].active, 1, '十月只有 C 的创建');
  var next = stats.trend(s, 'month', '2026-11');
  assert.strictEqual(next[11].future, false);
});
mtest('短摘要：三项成果、协调去重、复盘覆盖、下期到期优先并支持手选承诺', function () {
  var s = statsState();
  ['已交付一', '已交付二', '已交付三'].forEach(function (title) {
    mk(s, { title: title, created: '2026-12-01', done: '2026-12-16', status: '已完成' });
  });
  mk(s, { title: '依赖排期', created: '2026-12-02', status: '卡点', dueDate: '2026-12-10', nextStep: '协调联调资源' });
  var choice = mk(s, { title: '月底发版', created: '2026-12-01', dueDate: '2026-12-31', nextStep: '上线' });
  mk(s, { title: '一月验收', created: '2026-12-01', dueDate: '2027-01-07', nextStep: '验收' });
  model.saveInvestment(s, '2026-W50', { direct: 70, other: 30 });
  var b = stats.period(s, 'month', '2026-12'), summary = stats.summary(s, b);
  assert.strictEqual(summary.split('## 需要协调')[0].split('\n- ').length - 1, 3);
  assert.ok(summary.includes('少走 30% 人工审核') && summary.includes('I-0003'));
  assert.ok(summary.includes('已复盘 1 / 3 周') && stats.draft(s, b).includes('已复盘 1 / 3 周'));
  assert.strictEqual(summary.split('依赖排期').length - 1, 1);
  assert.ok(summary.includes('一月验收') && !summary.includes('月底发版'));
  var changed = stats.summary(s, b, [choice.id]);
  assert.ok(changed.includes('月底发版') && !changed.includes('一月验收'));
  assert.ok(!stats.summary(s, b, []).includes('一月验收'));
});
mtest('项目管理版：区分期内进展和当前状态，按月、按年生成', function () {
  var s = newState();
  var risk = mk(s, {
    title: '对接验收', created: '2026-11-08', status: '卡点', dueDate: '2026-12-10', owner: '李华',
    nextStep: '约联调窗口', logs: [['2026-11-11', '十一月进展'], ['2026-12-17', '未发生的进展']]
  });
  mk(s, { title: '本期完成', created: '2026-11-01', done: '2026-11-17', status: '已完成', vb: '验收时间缩短' });
  mk(s, { title: '旧待办', created: '2026-10-08', status: '卡点', dueDate: '2026-11-01' });
  mk(s, { title: '后来创建', created: '2026-12-02', dueDate: '2027-01-06', nextStep: '验收' });
  var historical = stats.project(s, stats.period(s, 'month', '2026-11'));
  [
    '# 2026年11月 项目管理版', '期内活动截至 2026-11-30', '2026-11-11 十一月进展', '2026-11-17 完成 · 验收时间缩短',
    '状态截至 2026-12-16', '逾期 6 天', '约联调窗口', risk.id, '李华'
  ].forEach(function (snippet) { assert.ok(historical.includes(snippet), snippet); });
  assert.ok(!/旧待办|后来创建|未发生的进展/.test(historical));
  var current = stats.project(s, stats.period(s, 'month', '2026-12'));
  assert.ok(current.includes('旧待办') && current.includes('2027-01-06'));
  assert.ok(!/本期完成|未发生的进展/.test(current));
  assert.ok(stats.project(s, stats.period(s, 'year', '2026')).startsWith('# 2026年度 项目管理版'));
  var future = stats.project(s, stats.period(s, 'month', '2027-01'));
  assert.ok(future.includes('所选时期尚未开始') && !future.includes('后来创建'));
});
mtest('项目管理版：展示已完成事项的档案成果和本期证据', function () {
  var s = newState();
  var item = mk(s, { title: '完成验收', created: '2026-11-01', done: '2026-11-16', status: '已完成' });
  s.sources.push({ id: 'S-1', name: '十一月纪要.json' }, { id: 'S-2', name: '十二月纪要.json' });
  var evidence = model.appendLog(s, item, '归档验收凭证', '2026-11-10', 'S-1', 'import');
  model.appendLog(s, item, '验收通过', '2026-11-16', null, 'import');
  var later = model.appendLog(s, item, '下期补记', '2026-12-01', 'S-2', 'import');
  assert.ok(VD.value.save(s, item, { outcome: '交付耗时缩短 30%', logIds: [evidence.id, later.id] }));
  var report = stats.project(s, stats.period(s, 'month', '2026-11'));
  ['档案成果 交付耗时缩短 30%', '档案证据 2026-11-10 归档验收凭证', '2026-11-16 验收通过', '十一月纪要.json'].forEach(function (snippet) {
    assert.ok(report.includes(snippet), snippet);
  });
  assert.ok(!/十二月纪要|下期补记/.test(report));
});
mtest('文字稿：月度稿包含概览数字、分方向进展、成果清单、风险和下月重点', function () {
  var s = statsState();
  model.saveInvestment(s, '2026-W49', { direct: 50, collect: 20, ai: 10, other: 20 }, '');
  model.saveInvestment(s, '2026-W50', { direct: 30, collect: 20, ai: 10, other: 40 }, '');
  var dec = stats.period(s, 'month', '2026-12');
  var t = stats.draft(s, dec, stats.trend(s, 'month', '2026-12'));
  ['# 2026年12月 工作小结（素材稿）', '## 一、本月概览', '高价值投入占比 69%', '共推进事项 4 件', '完成 1 件', '新建 1 件',
    '## 二、分方向进展', '### AI赋能，投入 10%', '推进中：B', '### 催收挽损，投入 20%', '已完成：C（科技价值：规则引擎；业务增量：少走 30% 人工审核）（2026-12-10 完成，李华）',
    '## 三、成果清单', '| C | 催收挽损 | 李华 | 2026-12-10 | 规则引擎 | 少走 30% 人工审核 |',
    '## 四、卡点与风险', '## 五、下月重点', 'E（直客融资）：找数据室确认'].forEach(function (k) {
    assert.ok(t.indexOf(k) >= 0, k);
  });
  assert.ok(t.indexOf('## 六、') < 0, '月度稿只有五节');
  assert.ok(t.indexOf('各月完成情况') < 0, '月度稿没有逐月表');
});
mtest('文字稿：年度稿多一节"各月完成情况"，没有复盘数据时说明算不出来', function () {
  var s = statsState();
  var y = stats.period(s, 'year', '2026');
  var t = stats.draft(s, y, stats.trend(s, 'year', '2026'));
  ['# 2026年度 工作总结（素材稿）', '全年还没有周复盘数据', '## 二、各月完成情况', '| 2026年9月 | 未复盘 | 2 | 1 | 2 |', '## 三、分方向进展', '## 六、下一步重点'].forEach(function (k) {
    assert.ok(t.indexOf(k) >= 0, k);
  });
});
mtest('Excel 的各张表：十张，数字和清单与统计结果一致', function () {
  var s = statsState();
  model.saveInvestment(s, '2026-W49', { direct: 50, collect: 20, ai: 10, other: 20 }, '');
  model.saveInvestment(s, '2026-W50', { direct: 30, collect: 20, ai: 10, other: 40 }, '');
  var dec = stats.period(s, 'month', '2026-12');
  var sheets = stats.sheets(s, dec, stats.trend(s, 'month', '2026-12'));
  assert.deepStrictEqual(sheets.map(function (x) { return x.name; }),
    ['概览', '分方向', '分类别', '分状态', '分角色', '分负责人', '月度趋势', '事项明细', '成果清单', '风险与计划']);
  assert.deepStrictEqual(sheets[0].rows[0], ['高价值投入占比（%）', 69, 80, -11], '十一月只有落进去 1 天的第 49 周有复盘，所以上期是 80');
  assert.deepStrictEqual(sheets[0].rows[2], ['活跃事项', 4, 3, 1]);
  assert.deepStrictEqual(sheets[1].columns, ['方向', '投入占比', '活跃', '完成', '新建', '卡点', '在办']);
  assert.deepStrictEqual(sheets[1].rows[1], ['催收挽损', 20, 1, 1, 0, 0, 0]);
  assert.deepStrictEqual(sheets[7].rows.map(function (r) { return r[0]; }), ['I-0001', 'I-0002', 'I-0005', 'I-0003'], '事项明细按战略方向优先、最近更新的在前');
  assert.deepStrictEqual(sheets[7].rows.map(function (r) { return r[9]; }), [0, 0, 1, 0], '本期进展记录数');
  assert.strictEqual(sheets[8].rows.length, 1);
  assert.ok(sheets[9].rows.some(function (r) { return r[0] === '下期重点'; }));
  assert.strictEqual(sheets[6].rows.length, 12);
});
mtest('Excel 明细可按首次来源日期比较周和月，业务创建日保持原值', function () {
  var s = newState();
  var parsed = importer.parse(JSON.stringify({
    generatedAt: '2027-01-01 18:00',
    items: [{ title: '年末联调', date: '2026-12-10', summary: '核验接入结果' }]
  }), '跨年总结.json');
  model.commit(s, parsed.meta, parsed.candidates.map(function (cand) {
    var decision = model.suggest(s, cand);
    decision.cand = cand;
    return decision;
  }));
  var b = stats.period(s, 'month', '2026-12');
  var sheet = stats.sheets(s, b)[7];
  assert.strictEqual(b.totals.created, 1);
  assert.deepStrictEqual(sheet.columns.slice(-4), ['所属周', '归属日期', '归属月份', '归属来源']);
  assert.strictEqual(sheet.rows[0][7], '2026-12-10');
  assert.deepStrictEqual(sheet.rows[0].slice(-4, -1), ['2026-W53', '2027-01-01', '2027-01']);
  assert.ok(sheet.rows[0].slice(-1)[0].indexOf('跨年总结.json') >= 0);
});
test('Excel 文件：zip 结构完整，每个文件的校验值正确，表头加粗，特殊字符被转义', function () {
  var bin = xlsx.build([
    { name: '概览', columns: ['指标', '数值'], rows: [['高价值占比', 69], ['含特殊字符 <b>&"\'', null], ['', 3.5]] },
    { name: 'a/b:c', columns: ['A'], rows: [] }
  ]);
  var buf = Buffer.from(bin, 'binary'), off = 0, names = [], files = {}, zlib = require('zlib');
  assert.strictEqual(buf.length, bin.length);
  for (;;) {
    if (buf.readUInt32LE(off) !== 0x04034b50) break;
    var method = buf.readUInt16LE(off + 8), crc = buf.readUInt32LE(off + 14), size = buf.readUInt32LE(off + 18);
    var n = buf.readUInt16LE(off + 26), extra = buf.readUInt16LE(off + 28);
    var name = buf.slice(off + 30, off + 30 + n).toString('utf8');
    var data = buf.slice(off + 30 + n + extra, off + 30 + n + extra + size);
    assert.strictEqual(method, 0, '只存储不压缩');
    assert.strictEqual(zlib.crc32(data), crc, name + ' 的校验值');
    names.push(name);
    files[name] = data;
    off += 30 + n + extra + size;
  }
  assert.deepStrictEqual(names, ['xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', '_rels/.rels', '[Content_Types].xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']);
  assert.strictEqual(buf.readUInt32LE(off), 0x02014b50, '后面是中央目录');
  assert.strictEqual(buf.readUInt16LE(buf.length - 12), 7, '文件数');
  var workbook = files['xl/workbook.xml'].toString('utf8');
  assert.ok(workbook.indexOf('name="概览"') >= 0 && workbook.indexOf('name="a b c"') >= 0, '工作表名里的非法字符被换掉');
  var xml = files['xl/worksheets/sheet1.xml'].toString('utf8');
  assert.ok(xml.indexOf('<c r="A1" t="inlineStr" s="1">') >= 0, '表头加粗');
  assert.ok(xml.indexOf('<c r="B2"><v>69</v></c>') >= 0, '数字是数字单元格');
  assert.ok(xml.indexOf('&lt;b&gt;&amp;"\'') >= 0, '特殊字符转义');
  assert.ok(xml.indexOf('<c r="B4"><v>3.5</v></c>') >= 0, '小数原样写出');
  assert.ok(xml.indexOf('<c r="B3">') < 0 && xml.indexOf('<c r="A4">') < 0, '空值不写单元格');
  assert.ok(xml.indexOf('state="frozen"') >= 0 && xml.indexOf('<autoFilter ref="A1:B4"/>') >= 0);
});
test('Excel 文件：UTF-8 编码正确（和 Node 自己的编码逐字节一致），长内容分段拼接不出错', function () {
  var long = new Array(40001).join('长'), bin = xlsx.build([{ name: 'S', columns: ['列'], rows: [['中文😀'], [long]] }]);
  var buf = Buffer.from(bin, 'binary');
  assert.ok(buf.includes(Buffer.from('中文😀', 'utf8')), '生僻字和表情符号的编码');
  assert.ok(buf.includes(Buffer.from('>' + long + '</t>', 'utf8')), '四万个汉字完整保留、逐字节一致');
});
test('演示数据：原来的 23 件不变，都有负责人；前三个月有已完成的的事项；周复盘 20 周，每周合计 100', function () {
  var s = seed();
  assert.strictEqual(DEMO_N, 37);
  assert.deepStrictEqual([s.items[0].id, s.items[0].title, s.items[22].title, s.items[23].id], ['I-0001', '直客申请流程重构', '团队晨会', 'I-0024']);
  assert.strictEqual(s.items.every(function (x) { return !!x.owner; }), true, '每件事都有负责人');
  var done = s.items.filter(function (x) { return x.status === '已完成'; });
  assert.ok(done.length >= 15 && done.filter(function (x) { return x.valueTech && x.valueBiz; }).length >= 10, '已完成的事项里大部分填了价值描述');
  assert.ok(done.some(function (x) { return !x.valueTech && !x.valueBiz; }), '留了几件没填价值的，页面才会出现提醒');
  assert.ok(s.items.slice(23).every(function (x) { return x.status === '已完成' && x.doneAt <= util.nowKey() && x.createdAt <= x.doneAt; }), '前三个月的事项都已完成，日期先后正确');
  assert.strictEqual(s.investments.length, 20);
  assert.strictEqual(s.investments[s.investments.length - 1].week, util.weekKey());
  s.investments.forEach(function (iv) { assert.strictEqual(sumShares(iv.shares), 100, iv.week); });
  var b = stats.period(s, 'month', util.monthKey());
  assert.ok(b.totals.done >= 4 && b.valueMissing.length >= 1 && b.inv.strategic !== null, '本月有完成、有没填价值的、有投入占比');
  assert.ok(b.prev.done >= 1 && b.prev.active >= 1, '上个月也有数据，较上期才比得出来');
  var months = stats.trend(s, 'month', util.monthKey()).filter(function (m) { return m.shares; });
  assert.ok(months.length >= 4, '趋势图至少有 4 个月有数据：' + months.length);
  assert.ok(stats.period(s, 'year', util.yearKey()).totals.done >= 10, '全年完成的不少于 10 件');
});

/* ---------- 数据同步（同步层 + 模拟的本地数据服务） ---------- */
console.log('数据同步');
var sync = VD.sync;
var memory = {};
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true, writable: true,
  value: {
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(memory, k) ? memory[k] : null; },
    setItem: function (k, v) { memory[k] = String(v); },
    removeItem: function (k) { delete memory[k]; }
  }
});
Object.defineProperty(globalThis, 'document', {
  configurable: true, writable: true,
  value: { getElementById: function () { return null; }, addEventListener: function () {}, hidden: false }
});
globalThis.confirm = function () { return true; };

/* 模拟本地数据服务：内存里的一份"文件"带指纹；calls 记录收到的请求；down 模拟服务被关掉；answer 可以把应答推迟 */
function fakeServer() {
  var n = 0;
  var srv = { file: { rev: null, state: null }, calls: [], down: false, foreign: false, damaged: false, quarantined: false, notice: null, recoveredEmpty: false, answer: null, snapshotError: false };
  srv.transport = function (method, url, body, done) {
    if (body !== undefined) body = JSON.parse(JSON.stringify(body));
    srv.calls.push({ method: method, url: url, body: body });
    var file = srv.file;
    function reply() {
      if (srv.down) return done(0, null);
      if (srv.foreign) return done(404, { error: 'not found' });
      if (method === 'GET' && url === '/api/health') {
        return done(200, { app: 'vd-workbench', rev: file.rev, exists: file.rev !== null, damaged: srv.damaged, dataFile: 'D:\\ideaplan\\data\\workbench.json', backupDir: 'D:\\ideaplan\\data\\backup', notice: srv.notice, recoveredEmpty: srv.recoveredEmpty, modifiedAt: null });
      }
      if (method === 'GET' && url === '/api/state') {
        return done(200, { rev: file.rev, state: file.state, exists: file.rev !== null, damaged: srv.damaged });
      }
      if (method === 'PUT' && url === '/api/state') {
        if (body.rev !== file.rev) return done(409, { error: 'conflict', rev: file.rev });
        if (srv.damaged) { srv.quarantined = true; srv.damaged = false; }
        file.state = body.state;
        file.rev = 'r' + (++n);
        return done(200, { rev: file.rev, savedAt: '2026-12-15T10:00:00' });
      }
      if (url === '/api/snapshot') {
        if (srv.snapshotError) return done(500, { error: '无法写入快照' });
        if (body.rev !== file.rev) return done(409, { rev: file.rev });
        return done(200, { file: file.rev ? 'D:\\ideaplan\\data\\backup\\workbench-x.json' : null, rev: file.rev });
      }
      done(200, { ok: true });
    }
    if (srv.answer) srv.answer(reply); else reply();
  };
  return srv;
}
function stateOf(titles) {
  return {
    version: 1, seq: titles.length, demo: false, settings: model.defaultSettings(), logs: [], investments: [], sources: [],
    items: titles.map(function (t, i) {
      return { id: 'I-' + util.pad(i + 1, 4), title: t, directionId: 'direct', category: '团队管理', status: '进行中' };
    })
  };
}
function syncSetup(srv, proto) {
  sync._reset();
  memory = {};
  srv.answer = null;
  Object.defineProperty(globalThis, 'location', { configurable: true, writable: true, value: { protocol: proto || 'http:' } });
  sync.transport = srv.transport;
}
function puts(srv) {
  return srv.calls.filter(function (c) { return c.method === 'PUT'; }).length;
}
function hasTitle(state, title) {
  return state.items.some(function (x) { return x.title === title; });
}

test('双击打开的老方式：数据只在浏览器里，不向数据服务发任何请求', function () {
  var srv = fakeServer();
  srv.file = { rev: 'abc', state: stateOf(['文件里的']) };
  syncSetup(srv, 'file:');
  var seeded = seed();
  memory[store.KEY] = JSON.stringify(seeded);
  store.init();
  assert.strictEqual(sync.mode, 'local');
  assert.strictEqual(store.state.items.length, seeded.items.length);
  model.createItem(store.state, { title: '改一下' });
  store.save();
  assert.strictEqual(srv.calls.length, 0);
});
test('页面由别的静态服务提供（例如开发预览）：同样按老方式处理', function () {
  var srv = fakeServer();
  srv.foreign = true;
  syncSetup(srv);
  memory[store.KEY] = JSON.stringify(stateOf(['浏览器里的']));
  store.init();
  assert.strictEqual(sync.mode, 'local');
  assert.deepStrictEqual(srv.calls.map(function (c) { return c.method + ' ' + c.url; }), ['GET /api/health']);
  assert.deepStrictEqual(store.state.items.map(function (x) { return x.title; }), ['浏览器里的']);
});
test('由数据服务打开：从文件加载，之后的每次改动自动写回文件', function () {
  var srv = fakeServer();
  srv.file = { rev: 'abc', state: seed() };
  syncSetup(srv);
  store.init();
  assert.strictEqual(sync.mode, 'server');
  assert.strictEqual(store.state.items.length, DEMO_N);
  assert.deepStrictEqual(srv.calls.map(function (c) { return c.method + ' ' + c.url; }), ['GET /api/health', 'GET /api/state']);
  model.createItem(store.state, { title: '新事项' });
  store.save();
  assert.deepStrictEqual([sync.dirty, sync.rev], [true, 'abc']);
  sync.flushNow();
  assert.strictEqual(srv.calls[2].method, 'PUT');
  assert.strictEqual(srv.calls[2].body.rev, 'abc');
  assert.strictEqual(hasTitle(srv.file.state, '新事项'), true);
  assert.deepStrictEqual([sync.dirty, sync.status, sync.rev], [false, 'idle', 'r1']);
  assert.strictEqual(JSON.parse(memory['vd.workbench.sync']).dirty, false);
});
test('后台自动导入只更新空闲页面，等待应答期间的本地改动仍保留', function () {
  var srv = fakeServer(), callbacks = [], received = [];
  srv.file = { rev: 'initial', state: stateOf(['既有事项']) };
  syncSetup(srv);
  store.init();
  sync.info.workflow = true;
  sync.transport = function (method, url, body, done) {
    if (url.indexOf('/api/workflow/updates') === 0) return callbacks.push(done);
    return srv.transport(method, url, body, done);
  };
  sync.pullAutomation(function (changed) { received.push(changed); });
  callbacks.shift()(200, { rev: 'auto-1', state: stateOf(['既有事项', '后台导入一']) });
  assert.strictEqual(sync.rev, 'auto-1');
  assert.strictEqual(hasTitle(store.state, '后台导入一'), true);
  assert.strictEqual(sync.dirty, false);
  assert.strictEqual(puts(srv), 0);
  sync.pullAutomation(function (changed) { received.push(changed); });
  model.createItem(store.state, { title: '当前编辑' });
  store.save();
  callbacks.shift()(200, { rev: 'auto-2', state: stateOf(['后台导入二']) });
  assert.strictEqual(sync.rev, 'auto-1');
  assert.strictEqual(hasTitle(store.state, '当前编辑'), true);
  assert.strictEqual(hasTitle(store.state, '后台导入二'), false);
  assert.deepStrictEqual(received, [true, false]);
});
test('还没有数据文件的第一次使用：给出带演示的初始数据，并马上存成文件', function () {
  var srv = fakeServer();
  syncSetup(srv);
  store.init();
  assert.deepStrictEqual([store.state.demo, store.state.items.length], [true, DEMO_N]);
  sync.flushNow();
  assert.ok(srv.file.rev);
  assert.strictEqual(srv.file.state.items.length, DEMO_N);
});
test('写入请求还没回来时又改了：回来之后再写一次，新的改动不会丢', function () {
  var srv = fakeServer();
  syncSetup(srv);
  store.init();
  sync.flushNow();
  var pending = [];
  srv.answer = function (reply) { pending.push(reply); };
  model.createItem(store.state, { title: '第一笔' });
  store.save();
  sync.flushNow();
  assert.strictEqual(sync.status, 'saving');
  model.createItem(store.state, { title: '第二笔' });
  store.save();
  sync.flushNow();
  assert.strictEqual(pending.length, 1);  // 上一笔还没回来，不重复发
  srv.answer = null;
  pending[0]();
  assert.deepStrictEqual([sync.dirty, sync.rev], [true, 'r2']);
  sync.flushNow();
  assert.strictEqual(srv.file.state.items.length, DEMO_N + 2);
  assert.deepStrictEqual([sync.dirty, sync.status], [false, 'idle']);
});
test('文件被别处改过：保存被拦下并进入冲突状态，由人选择重新加载还是覆盖', function () {
  var srv = fakeServer();
  syncSetup(srv);
  store.init();
  sync.flushNow();
  srv.file = { rev: 'zzz', state: stateOf(['别的窗口的事']) };
  model.createItem(store.state, { title: '本窗口的事' });
  store.save();
  sync.flushNow();
  assert.strictEqual(sync.status, 'conflict');
  assert.ok(sync.bannerHTML().indexOf('数据文件在别处被更新过') >= 0);
  var before = puts(srv);
  model.createItem(store.state, { title: '冲突期间又改的' });
  store.save();
  sync.flushNow();
  assert.strictEqual(puts(srv), before);  // 冲突没解决之前不再往文件里写
  sync.onAct('overwrite');
  assert.deepStrictEqual([sync.status, sync.dirty], ['idle', false]);
  assert.strictEqual(hasTitle(srv.file.state, '本窗口的事'), true);
  assert.strictEqual(hasTitle(srv.file.state, '冲突期间又改的'), true);
  assert.strictEqual(hasTitle(srv.file.state, '别的窗口的事'), false);
  model.createItem(store.state, { title: '又要冲突' });
  store.save();
  srv.file = { rev: 'q2', state: stateOf(['文件里的最新内容']) };
  sync.flushNow();
  assert.strictEqual(sync.status, 'conflict');
  before = puts(srv);
  sync.onAct('reload');
  assert.deepStrictEqual([sync.status, sync.dirty], ['idle', false]);
  assert.strictEqual(store.state.items.map(function (x) { return x.title; }).join(','), '文件里的最新内容');
  assert.strictEqual(puts(srv), before);
});
test('连不上数据服务：改动留在浏览器里并显示断线；恢复后自动补写', function () {
  var srv = fakeServer();
  syncSetup(srv);
  store.init();
  sync.flushNow();
  srv.down = true;
  model.createItem(store.state, { title: '断线时改的' });
  store.save();
  sync.flushNow();
  assert.deepStrictEqual([sync.status, sync.dirty], ['offline', true]);
  assert.ok(sync.bannerHTML().indexOf('连接断开') >= 0);
  assert.strictEqual(JSON.parse(memory['vd.workbench.sync']).dirty, true);
  srv.down = false;
  sync.onAct('retry');
  assert.deepStrictEqual([sync.status, sync.dirty], ['idle', false]);
  assert.strictEqual(hasTitle(srv.file.state, '断线时改的'), true);
});
test('断线期间关了页面，重新打开时文件没被动过：接着用浏览器里的改动，并补写回文件', function () {
  var srv = fakeServer();
  srv.file = { rev: 'same', state: stateOf(['文件里的']) };
  syncSetup(srv);
  memory[store.KEY] = JSON.stringify(stateOf(['文件里的', '断线时改的']));
  memory['vd.workbench.sync'] = JSON.stringify({ rev: 'same', dirty: true });
  store.init();
  assert.strictEqual(hasTitle(store.state, '断线时改的'), true);
  sync.flushNow();
  assert.strictEqual(hasTitle(srv.file.state, '断线时改的'), true);
  assert.deepStrictEqual([sync.status, sync.dirty], ['idle', false]);
});
test('断线期间文件被别处改过：重新打开时进入冲突状态，不悄悄覆盖', function () {
  var srv = fakeServer();
  srv.file = { rev: 'new', state: stateOf(['别处改的']) };
  syncSetup(srv);
  memory[store.KEY] = JSON.stringify(stateOf(['原来的', '断线时改的']));
  memory['vd.workbench.sync'] = JSON.stringify({ rev: 'old', dirty: true });
  store.init();
  assert.strictEqual(sync.status, 'conflict');
  assert.strictEqual(hasTitle(store.state, '断线时改的'), true);
  assert.deepStrictEqual(JSON.parse(memory['vd.workbench.sync']), { rev: 'old', dirty: true, conflict: true });
  sync._reset();
  sync.transport = srv.transport;
  store.init();
  sync.flushNow();
  assert.strictEqual(sync.status, 'conflict');
  assert.strictEqual(hasTitle(store.state, '断线时改的'), true);
  assert.strictEqual(hasTitle(srv.file.state, '别处改的'), true);
  assert.strictEqual(puts(srv), 0);
});
test('数据文件读不出来：先给空白数据等人处理，期间不往文件里写；决定放弃后才覆盖', function () {
  var srv = fakeServer();
  srv.file = { rev: 'bad', state: null };
  srv.damaged = true;
  syncSetup(srv);
  store.init();
  assert.strictEqual(sync.status, 'damaged');
  assert.deepStrictEqual([store.state.demo, store.state.items.length], [false, 0]);
  assert.ok(sync.bannerHTML().indexOf('数据文件读不出来') >= 0);
  model.createItem(store.state, { title: '空白数据上改的' });
  store.save();
  sync.flushNow();
  assert.strictEqual(puts(srv), 0);
  sync.onAct('overwrite');
  assert.deepStrictEqual([srv.quarantined, sync.status, sync.dirty], [true, 'idle', false]);
  assert.strictEqual(hasTitle(srv.file.state, '空白数据上改的'), true);
});
test('服务启动时自动恢复过数据：页面顶部给出提示，可以关掉', function () {
  var srv = fakeServer();
  srv.notice = '数据文件损坏，已自动用最近一份快照恢复';
  syncSetup(srv);
  store.init();
  assert.ok(sync.bannerHTML().indexOf('最近一份快照恢复') >= 0);
  sync.onAct('dismiss');
  assert.strictEqual(sync.bannerHTML(), '');
});
test('清空、导入备份之前先留快照：数据在文件里时先通知服务，否则直接继续', function () {
  var srv = fakeServer();
  syncSetup(srv, 'file:');
  var order = [];
  sync.snapshot(function () { order.push('local'); });
  assert.deepStrictEqual(order, ['local']);
  assert.strictEqual(srv.calls.length, 0);
  syncSetup(srv);
  sync.mode = 'server';
  sync.snapshot(function () { order.push('server'); });
  assert.deepStrictEqual(order, ['local', 'server']);
  assert.strictEqual(srv.calls[0].method + ' ' + srv.calls[0].url, 'POST /api/snapshot');
});
test('等待在途保存后按新指纹留快照，失败时保留当前台账', function () {
  var srv = fakeServer();
  srv.file = { rev: 'old', state: stateOf(['旧内容']) };
  syncSetup(srv);
  store.init();
  var pending = [], replacements = 0;
  srv.answer = function (reply) { pending.push(reply); };
  model.createItem(store.state, { title: '刚录入的内容' });
  store.save();
  sync.flushNow();
  sync.snapshot(function () { replacements++; });
  assert.strictEqual(pending.length, 1);
  assert.strictEqual(srv.calls[srv.calls.length - 1].method, 'PUT');
  pending.shift()();
  var last = srv.calls[srv.calls.length - 1];
  assert.deepStrictEqual([last.method, last.url, last.body.rev, replacements], ['POST', '/api/snapshot', srv.file.rev, 0]);
  srv.snapshotError = true;
  pending.shift()();
  assert.strictEqual(replacements, 0);
  assert.ok(hasTitle(store.state, '刚录入的内容'));
  srv.answer = null;
  srv.snapshotError = false;
  sync.snapshot(function () { replacements++; });
  assert.strictEqual(replacements, 1);
});
test('没有有效快照的启动恢复从空台账开始', function () {
  var srv = fakeServer();
  srv.recoveredEmpty = true;
  syncSetup(srv);
  store.init();
  sync.flushNow();
  assert.strictEqual(srv.file.state.demo, false);
  assert.deepStrictEqual(srv.file.state.items, []);
});
test('顶栏的状态标记：各种状态下显示的文字', function () {
  var srv = fakeServer();
  syncSetup(srv, 'file:');
  store.init();
  assert.ok(sync.pillHTML().indexOf('数据在浏览器') >= 0);
  syncSetup(srv);
  store.init();
  assert.ok(/is-saving/.test(sync.pillHTML()), '第一次使用，初始数据还没写进文件时显示保存中');
  sync.flushNow();
  assert.ok(/is-ok/.test(sync.pillHTML()));
  srv.down = true;
  store.save();
  sync.flushNow();
  assert.ok(sync.pillHTML().indexOf('未连接数据服务') >= 0);
  sync.service = 'http://127.0.0.1:18765/';
  sync.mode = 'local';
  assert.ok(sync.pillHTML().indexOf('http://127.0.0.1:18765/') >= 0);
});

sync._reset();
delete globalThis.location;
delete globalThis.document;
delete globalThis.confirm;

console.log('\n通过 ' + passed + ' 个，失败 ' + failed + ' 个');
process.exitCode = failed ? 1 : 0;
