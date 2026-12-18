/* 看板建议的日期边界与数据口径。运行 node test/advice-check.js。 */
var assert = require('node:assert/strict');
require('../src/js/util.js');
require('../src/js/model.js');
require('../src/js/advice.js');

var VD = globalThis.VD;
var now = new Date(2026, 11, 16);
var week = VD.util.weekKey(now);
var previousWeek = VD.util.weekKey(VD.util.addDays(now, -7));
var futureWeek = VD.util.weekKey(VD.util.addDays(now, 7));
var state = { settings: VD.model.defaultSettings(), seq: 0, items: [], logs: [], sources: [], investments: [] };

function create(id, fields) {
  return VD.model.createItem(state, Object.assign({
    id: id, title: id, directionId: 'direct', status: '进行中',
    createdAt: '2026-11-20', updatedAt: '2026-12-16', nextStep: '验收'
  }, fields));
}

var noNext = create('I-001', { nextStep: '  ', createdAt: '2026-12-15' });
var atCutoff = create('I-002');
var recent = create('I-003');
var noLogs = create('I-004', { createdAt: '2026-12-02' });
var recentlyCreated = create('I-005', { createdAt: '2026-12-03' });
create('I-006', { nextStep: '', status: '已完成' });
create('I-007', { nextStep: '', status: '未开始' });
create('I-008', { nextStep: '', directionId: 'other', comm: [{ date: '2026-12-16', count: 10000 }] });
create('I-009', { nextStep: '', createdAt: '2026-12-17' });

state.logs = [
  { itemId: atCutoff.id, text: '联调', date: '2026-12-02' },
  { itemId: atCutoff.id, text: '排期', date: '2026-12-01' },
  { itemId: recent.id, text: '验收排期', date: '2026-12-03' },
  { itemId: recentlyCreated.id, text: '历史讨论', date: '2026-11-21' },
  { itemId: atCutoff.id, text: '未来的记录', date: '2026-12-17' },
  { itemId: atCutoff.id, text: ' ', date: '2026-12-16' }
];

var snapshot = JSON.stringify(state);
var current = VD.advice.forWeek(state, week, now);
assert.deepEqual(current.missingNext.map(function (item) { return item.id; }), [noNext.id]);
assert.deepEqual(current.staleProgress.map(function (entry) { return entry.item.id; }), [atCutoff.id, noLogs.id]);
assert.equal(current.staleProgress[0].lastProgress, '2026-12-02');
assert.equal(current.staleProgress[0].days, 14);
assert.equal(current.staleProgress[1].lastProgress, '');
assert.equal(current.investment, null);
assert.equal(JSON.stringify(state), snapshot);

VD.model.saveInvestment(state, previousWeek, { direct: 65, other: 35 });
VD.model.saveInvestment(state, week, { direct: 70, other: 30 });
VD.model.saveInvestment(state, futureWeek, { direct: 10, other: 90 });
assert.equal(VD.advice.forWeek(state, week, now).investment, null);
assert.equal(VD.advice.forWeek(state, futureWeek, now).investment, null);
var historical = VD.advice.forWeek(state, previousWeek, now);
assert.deepEqual(historical.investment, { other: 35, limit: 30 });
assert.deepEqual(historical.missingNext, []);
assert.deepEqual(historical.staleProgress, []);

state.settings.targetShare = 80;
assert.deepEqual(VD.advice.forWeek(state, week, now).investment, { other: 30, limit: 20 });
console.log('管理建议通过 · 记录日期、14 天边界、所选周复盘、投入目标');
