/* 根据事项的进展记录和已保存的周复盘生成看板建议。 */
(function (global) {
  'use strict';
  var VD = global.VD;
  var util = VD.util, model = VD.model;
  var advice = (VD.advice = {});
  var PROGRESS_DAYS = 14;

  function dateKey(value) {
    var date = util.parseDate(value);
    return date ? util.toDateKey(date) : '';
  }

  function investmentAdvice(state, week) {
    if (!model.getInvestment(state, week)) return null;
    var shares = model.sharesOf(state, week);
    var total = Object.keys(shares).reduce(function (sum, id) { return sum + shares[id]; }, 0);
    var target = state.settings.targetShare;
    var strategic = model.strategicShare(state, shares);
    if (total !== 100 || strategic >= target) return null;
    return { other: total - strategic, limit: +(100 - target).toFixed(6) };
  }

  advice.forWeek = function (state, week, now) {
    now = now || util.today();
    var currentWeek = util.weekKey(now);
    var result = { missingNext: [], staleProgress: [], investment: null, progressDays: PROGRESS_DAYS };
    if (week <= currentWeek) result.investment = investmentAdvice(state, week);
    // 事项的状态和下一步是当前值，回看历史周时只核对该周复盘。
    if (week !== currentWeek) return result;

    var asOf = util.toDateKey(now);
    var cutoff = util.toDateKey(util.addDays(now, -PROGRESS_DAYS));
    var lastProgress = Object.create(null);
    state.logs.forEach(function (log) {
      if (!String(log.text || '').trim()) return;
      var day = dateKey(log.date);
      if (day && day <= asOf && day > (lastProgress[log.itemId] || '')) lastProgress[log.itemId] = day;
    });
    state.items.forEach(function (item) {
      if (!model.isOpen(item) || item.status === '未开始' || !model.isStrategicDir(state, item.directionId)) return;
      var created = dateKey(item.createdAt);
      if (created > asOf) return;
      if (!String(item.nextStep || '').trim()) result.missingNext.push(item);
      var last = lastProgress[item.id] || '';
      var trackedSince = last > created ? last : created;
      if (trackedSince && trackedSince <= cutoff) {
        result.staleProgress.push({ item: item, lastProgress: last, created: created, days: util.dayDiff(trackedSince, asOf) });
      }
    });
    result.missingNext.sort(model.sortByPriority);
    result.staleProgress.sort(function (a, b) { return b.days - a.days || a.item.id.localeCompare(b.item.id); });
    return result;
  };
})(typeof window !== 'undefined' ? window : globalThis);
