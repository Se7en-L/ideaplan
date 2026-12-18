/* 月度统计：把事项、进展记录、周复盘按月或按年汇总成数字和清单，并生成汇报用的文字稿和 Excel 的各张表。
   不涉及界面，能在 Node 里直接测。口径见程序设计说明书 6.6。 */
(function (global) {
  'use strict';
  var VD = (global.VD = global.VD || {});
  var util = VD.util, model = VD.model;
  var stats = (VD.stats = {});

  var UNKNOWN = '（未指定）';
  var CN = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];

  /* ---------- 小工具 ---------- */

  function byDateAsc(a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : a.at - b.at; }
  function byDoneDesc(a, b) { return a.doneAt < b.doneAt ? 1 : a.doneAt > b.doneAt ? -1 : 0; }
  function isStrategic(state, it) { return model.isStrategicDir(state, it.directionId); }
  function strategicFirst(state, a, b) {
    var sa = isStrategic(state, a) ? 0 : 1, sb = isStrategic(state, b) ? 0 : 1;
    return sa !== sb ? sa - sb : model.sortByPriority(a, b);
  }
  function lastLog(b, it) {
    var ls = b.logs[it.id];
    return ls && ls.length ? ls[ls.length - 1] : null;
  }
  function riskReason(reason) { return reason === '卡点' || reason.indexOf('逾期') === 0; }

  /* 两个左闭右开区间重叠的天数 */
  function overlapDays(a, b) {
    var s = a.startKey > b.startKey ? a.startKey : b.startKey;
    var e = a.endKey < b.endKey ? a.endKey : b.endKey;
    return s < e ? util.dayDiff(s, e) : 0;
  }

  /* ---------- 基础数字 ---------- */

  /* 周复盘的结果按"落在这个范围内的天数"加权平均。一周都没复盘过时 shares 为 null */
  function investment(state, eff) {
    var acc = {}, weight = 0, weeks = 0, reviewed = 0;
    state.settings.directions.forEach(function (d) { acc[d.id] = 0; });
    var first = util.parseDate(eff.startKey);
    if (first && eff.startKey < eff.endKey) {
      for (var ws = util.weekStart(util.weekKey(first)); util.toDateKey(ws) < eff.endKey; ws = util.addDays(ws, 7)) {
        var w = { startKey: util.toDateKey(ws), endKey: util.toDateKey(util.addDays(ws, 7)) };
        var days = overlapDays(w, eff);
        if (days <= 0) continue;
        weeks++;
        var iv = model.getInvestment(state, util.weekKey(ws));
        if (!iv) continue;
        reviewed++;
        weight += days;
        state.settings.directions.forEach(function (d) { acc[d.id] += (+iv.shares[d.id] || 0) * days; });
      }
    }
    if (!weight) return { shares: null, strategic: null, other: null, weeks: weeks, reviewed: 0, coverage: 0 };
    var shares = model.normalize100(acc);
    var strategic = model.strategicShare(state, shares);
    return { shares: shares, strategic: strategic, other: 100 - strategic, weeks: weeks, reviewed: reviewed, coverage: Math.round(100 * reviewed / weeks) };
  }

  /* 一个时期的基础数字：活跃、新建、完成，以及投入占比。完整统计和逐月趋势都从这里出发 */
  function base(state, p, logs) {
    var todayKey = util.nowKey();
    var isCurrent = p.startKey <= todayKey && todayKey < p.endKey;
    /* 所有已发生的活动共用这个左闭右开的范围，计划的截止日期可以晚于今天。 */
    var end = p.endKey > todayKey ? util.addDays(util.today(), 1) : p.end;
    var eff = { startKey: p.startKey, endKey: util.toDateKey(end) };
    var active = [], created = [], done = [], periodLogs = {}, logCount = 0;
    state.items.forEach(function (it) {
      var ls = (logs[it.id] || []).filter(function (l) { return util.inRange(l.date, eff); }).sort(byDateAsc);
      var isCreated = util.inRange(it.createdAt, eff), isDone = util.inRange(it.doneAt, eff);
      if (!isCreated && !isDone && ls.length === 0 && !util.inRange(it.updatedAt, eff)) return;
      periodLogs[it.id] = ls;
      logCount += ls.length;
      active.push(it);
      if (isCreated) created.push(it);
      if (isDone) done.push(it);
    });
    done.sort(byDoneDesc);
    return {
      type: p.type, key: p.key, label: p.label, startKey: p.startKey, endKey: p.endKey,
      isCurrent: isCurrent, effective: eff,
      asOf: util.toDateKey(util.addDays(end, -1)),
      active: active, created: created, done: done, logs: periodLogs, logCount: logCount,
      inv: investment(state, eff)
    };
  }

  /* 按某个字段分组计数。order 是分组的显示顺序，没列到的排在后面、按数量多少排 */
  function group(b, keyOf, order, shares) {
    var map = Object.create(null), rows = [], rank = Object.create(null);
    (order || []).forEach(function (k, i) { rank[k] = i; });
    function rowFor(k) {
      if (!map[k]) {
        map[k] = { key: k, name: k, active: 0, created: 0, done: 0, blocked: 0, open: 0, items: [] };
        rows.push(map[k]);
      }
      return map[k];
    }
    /* 手工复盘可以给本期无活跃事项的方向分配投入。 */
    if (shares) order.forEach(function (k) { if (shares[k] > 0) rowFor(k); });
    b.active.forEach(function (it) {
      var row = rowFor(keyOf(it) || UNKNOWN);
      row.active++;
      row.items.push(it);
      if (util.inRange(it.createdAt, b.effective)) row.created++;
      if (util.inRange(it.doneAt, b.effective)) row.done++;
      if (it.status === '卡点') row.blocked++;
      if (model.isOpen(it)) row.open++;
    });
    rows.sort(function (a, c) {
      var ra = a.key in rank ? rank[a.key] : Infinity, rc = c.key in rank ? rank[c.key] : Infinity;
      return ra !== rc ? ra - rc : c.active - a.active;
    });
    return rows;
  }

  function heat(state, p) {
    var counts = {}, total = 0;
    state.settings.directions.forEach(function (d) { counts[d.id] = 0; });
    state.items.forEach(function (it) {
      var id = model.dir(state, it.directionId).id;   // 指向了不存在的方向时归到兜底方向
      (it.comm || []).forEach(function (c) {
        if (util.inRange(c.date, p)) {
          counts[id] = (counts[id] || 0) + (c.count || 0);
          total += c.count || 0;
        }
      });
    });
    return { counts: counts, total: total, shares: model.normalize100(counts) };
  }

  /* 成果可由编号回查。优先引用本期进展的来源，没有时注明只是事项关联文件。 */
  function resultEvidence(state, b) {
    var sources = Object.create(null), evidence = Object.create(null);
    state.sources.forEach(function (s) { sources[s.id] = s; });
    b.done.forEach(function (it) {
      var ls = b.logs[it.id], names = [], last = lastLog(b, it);
      function add(id) {
        var file = sources[id];
        if (file && file.name && names.indexOf(file.name) < 0) names.push(file.name);
      }
      ls.forEach(function (l) { if (l.sourceId) add(l.sourceId); });
      var matched = names.length > 0;
      if (!matched) (it.sourceIds || []).forEach(add);
      evidence[it.id] = {
        progress: last ? last.date + ' ' + last.text : '',
        source: names.length ? (matched ? '进展来源 ' : '事项关联文件 ') + names.join('、') : ''
      };
    });
    return evidence;
  }

  /* 只给短摘要预选。优先下期到期，再看没有固定截止日的在办项；可由用户改选。 */
  function suggestPlans(b) {
    var next = util.period(b.type, util.shiftPeriod(b.type, b.key, 1));
    return b.lists.nextUp.filter(function (it) {
      return it.nextStep && (!it.dueDate || (next && util.inRange(it.dueDate, next)));
    }).sort(function (a, c) {
      var da = a.dueDate || '9999', dc = c.dueDate || '9999';
      return da < dc ? -1 : da > dc ? 1 : 0;
    }).slice(0, 3);
  }

  /* ---------- 一个时期的完整统计 ---------- */

  stats.period = function (state, type, key) {
    var p = util.period(type, key);
    if (!p) return null;
    var s = state.settings, logs = model.indexLogs(state), b = base(state, p, logs);
    function count(list, fn) {
      var n = 0;
      list.forEach(function (it) { if (fn(it)) n++; });
      return n;
    }
    b.target = s.targetShare;
    b.totals = {
      active: b.active.length, created: b.created.length, done: b.done.length,
      activeStrategic: count(b.active, function (it) { return isStrategic(state, it); }),
      createdStrategic: count(b.created, function (it) { return isStrategic(state, it); }),
      doneStrategic: count(b.done, function (it) { return isStrategic(state, it); }),
      open: count(b.active, function (it) { return model.isOpen(it); }),
      blocked: count(b.active, function (it) { return it.status === '卡点'; }),
      overdue: count(b.active, function (it) { return model.isOverdue(it); }),
      logs: b.logCount
    };
    b.heat = heat(state, b.effective);

    var dirId = function (it) { return model.dir(state, it.directionId).id; };   // 指向了不存在的方向时归到兜底方向
    b.byDir = group(b, dirId, s.directions.map(function (d) { return d.id; }), b.inv.shares).map(function (row) {
      var d = model.dirById(s, row.key);
      row.name = d.name;
      row.color = d.color;
      row.strategic = d.strategic;
      row.share = b.inv.shares ? b.inv.shares[row.key] || 0 : null;
      row.heat = b.heat.counts[row.key] || 0;
      return row;
    });
    b.byCat = group(b, function (it) { return it.category; }, model.categoryNames(s));
    b.byStatus = group(b, function (it) { return it.status; }, s.statuses);
    b.byRole = group(b, function (it) { return it.role; }, s.roles);
    b.byOwner = group(b, function (it) { return it.owner; });

    /* 清单 */
    var activeIds = {};
    b.active.forEach(function (it) { activeIds[it.id] = true; });
    var lists = b.lists = {};
    lists.currentRisk = model.attention(state).filter(function (a) { return a.reasons.some(riskReason); });
    lists.risk = lists.currentRisk.filter(function (a) { return activeIds[a.item.id]; });
    lists.focus = b.active.filter(function (it) {
      return model.isOpen(it) && isStrategic(state, it) && b.logs[it.id].length > 0;
    }).map(function (it) { return { item: it, last: lastLog(b, it) }; })
      .sort(function (x, y) { return model.sortByPriority(x.item, y.item); });
    lists.nextUp = state.items.filter(function (it) { return model.isOpen(it) && it.createdAt <= b.asOf; }).sort(function (a, c) {
      return strategicFirst(state, a, c);
    });
    lists.plans = suggestPlans(b);
    b.evidence = resultEvidence(state, b);
    b.valueMissing = b.done.filter(function (it) { return !it.valueTech || !it.valueBiz; });

    /* 上一个同期（上月或上年），用来算"较上期" */
    b.prev = null;
    var pp = util.period(type, util.shiftPeriod(type, key, -1));
    if (pp) {
      var pb = base(state, pp, logs);
      b.prev = { label: pp.label, active: pb.active.length, created: pb.created.length, done: pb.done.length, strategic: pb.inv.strategic };
      b.delta = {
        active: b.totals.active - pb.active.length,
        created: b.totals.created - pb.created.length,
        done: b.totals.done - pb.done.length,
        strategic: b.inv.strategic !== null && pb.inv.strategic !== null ? b.inv.strategic - pb.inv.strategic : null
      };
    }
    return b;
  };

  /* ---------- 逐月趋势 ---------- */

  /* 结束于 key 的 12 个月（按年时是这一年的 12 个月）。每个月的数字按当月当时的范围算 */
  stats.trend = function (state, type, key) {
    var keys = type === 'year' ? util.monthsBack(12, key + '-12') : util.monthsBack(12, key);
    var todayKey = util.nowKey(), logs = model.indexLogs(state);
    return keys.map(function (k) {
      var p = util.period('month', k), b = base(state, p, logs);
      var by = { activeBy: {}, doneBy: {} };   // 趋势图按方向分色用
      function tally(name, list) {
        list.forEach(function (it) {
          var id = model.dir(state, it.directionId).id;
          by[name][id] = (by[name][id] || 0) + 1;
        });
      }
      tally('activeBy', b.active);
      tally('doneBy', b.done);
      return {
        key: k, label: util.monthLabel(k), future: p.startKey > todayKey,
        shares: b.inv.shares, strategic: b.inv.strategic, reviewed: b.inv.reviewed, weeks: b.inv.weeks,
        active: b.active.length, created: b.created.length, done: b.done.length,
        activeBy: by.activeBy, doneBy: by.doneBy
      };
    });
  };

  /* ---------- 文字稿 ---------- */

  function cell(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[|\r\n]+/g, ' ').trim();
  }
  /* 去掉句末的句号、分号：后面还要接"下一步"时，避免出现两个句号 */
  function clip(s) {
    return String(s || '').replace(/\s+/g, ' ').trim().replace(/[。．.；;！!]$/, '');
  }
  function valueText(it) {
    var parts = [];
    if (it.valueTech) parts.push('科技价值：' + it.valueTech);
    if (it.valueBiz) parts.push('业务增量：' + it.valueBiz);
    return parts.length ? '（' + parts.join('；') + '）' : '';
  }

  function coverage(inv) {
    return '已复盘 ' + inv.reviewed + ' / ' + inv.weeks + ' 周' + (inv.reviewed < inv.weeks ? '，未复盘周未计入投入占比' : '');
  }

  /* 摘要保留原始业务增量和编号，不从沟通量推测结果。显式空数组表示用户取消了全部承诺。 */
  stats.summary = function (state, b, planIds) {
    function rank(it) {
      return (it.valueBiz ? 8 : 0) + (it.valueTech ? 4 : 0) + (isStrategic(state, it) ? 2 : 0)
        + (it.role === model.DIRECT_ROLE ? 1 : 0);
    }
    function title(it) { return cell(it.title) + '（' + it.id + (it.owner ? '，' + cell(it.owner) : '') + '）'; }
    var results = b.done.slice().sort(function (a, c) { return rank(c) - rank(a) || byDoneDesc(a, c); }).slice(0, 3);
    var plans = planIds ? b.lists.nextUp.filter(function (it) { return planIds.indexOf(it.id) >= 0; }) : b.lists.plans;
    var inv = b.inv, out = [
      '# ' + b.label + ' 工作摘要', '',
      '截至 ' + b.asOf + '，完成 ' + b.totals.done + ' 件。'
        + (inv.strategic === null ? '暂无高价值投入占比' : '高价值投入占比 ' + inv.strategic + '%')
        + '（' + coverage(inv) + '）。', '', '## 主要成果'
    ];
    if (!results.length) out.push('本期暂无完成事项。');
    results.forEach(function (it) {
      out.push('- ' + title(it) + '：' + (cell(it.valueBiz || it.valueTech) || '价值待补充'));
    });
    out.push('', '## 需要协调的事项');
    if (!b.lists.risk.length) out.push('本期活跃事项中暂无卡点或逾期。');
    b.lists.risk.slice(0, 3).forEach(function (r) {
      out.push('- ' + title(r.item) + '：' + cell(r.item.nextStep || '待确认协调方案') + '（' + r.reasons.join('、') + '）');
    });
    if (b.lists.risk.length > 3) out.push('另有 ' + (b.lists.risk.length - 3) + ' 件，详见完整素材稿。');
    out.push('', '## 下期承诺');
    if (!plans.length) out.push('待确认。');
    plans.forEach(function (it) {
      out.push('- ' + title(it) + '：' + cell(it.nextStep || '下一步待确认') + (it.dueDate ? '（截止 ' + it.dueDate + '）' : ''));
    });
    return out.join('\n');
  };

  stats.project = function (state, b) {
    var today = util.nowKey(), out = ['# ' + b.label + ' 项目管理版', ''];
    if (b.startKey > today) {
      out.push('所选时期尚未开始。');
      return out.join('\n');
    }
    var t = b.totals, doneIds = new Set(b.done.map(function (it) { return it.id; }));
    var activeIds = new Set(b.active.map(function (it) { return it.id; }));
    var followup = b.lists.nextUp.filter(function (it) { return b.isCurrent || activeIds.has(it.id); });
    var followupIds = new Set(followup.map(function (it) { return it.id; }));
    var risks = b.lists.currentRisk.filter(function (r) { return followupIds.has(r.item.id); });
    var sources = model.indexSources(state);

    function table(columns, rows) {
      out.push('| ' + columns.join(' | ') + ' |', '| ' + columns.map(function () { return '---'; }).join(' | ') + ' |');
      rows.forEach(function (row) { out.push('| ' + row.map(cell).join(' | ') + ' |'); });
      out.push('');
    }
    function sourceName(log) {
      var source = log && sources[log.sourceId];
      return source && source.name || '';
    }
    function progressRow(it) {
      var last = lastLog(b, it), notes = [], evidence = [];
      if (doneIds.has(it.id)) {
        var archive = VD.value && VD.value.get(it);
        var outcome = archive && archive.outcome;
        notes.push(it.doneAt + ' 完成');
        if (outcome) notes.push('档案成果 ' + outcome);
        else if (it.valueBiz || it.valueTech) notes.push(it.valueBiz || it.valueTech);
        if (archive && archive.logIds.length) {
          var selected = b.logs[it.id].filter(function (log) { return archive.logIds.indexOf(log.id) >= 0; }).pop();
          if (selected && selected !== last) notes.push('档案证据 ' + selected.date + ' ' + selected.text);
          if (sourceName(selected)) evidence.push(sourceName(selected));
        }
      }
      if (last) notes.push(last.date + ' ' + last.text);
      if (sourceName(last) && evidence.indexOf(sourceName(last)) < 0) evidence.push(sourceName(last));
      if (!notes.length) {
        notes.push(util.inRange(it.createdAt, b.effective) ? it.createdAt + ' 新建' : it.updatedAt + ' 更新台账');
      }
      return [it.id, it.title, it.owner || '待确认', notes.join(' · '), evidence.join('、')];
    }
    function actionRow(it, status) {
      return [it.id, it.title, model.dir(state, it.directionId).name, it.owner || '待确认', status,
        it.dueDate || '待确认', cell(it.nextStep) || '待确认'];
    }
    var actions = ['编号', '事项', '方向', '负责人', '当前状态', '截止日期', '下一步'];
    out.push('> 期内活动截至 ' + b.asOf + '。方向、负责人和档案成果取当前台账。', '',
      '## 期内概览', '', '活跃 ' + t.active + ' 件，新建 ' + t.created + ' 件，完成 ' + t.done + ' 件，进展 ' + t.logs + ' 条。', '',
      '## 分方向进展', '');
    var directions = b.byDir.filter(function (d) { return d.active; }).sort(function (a, c) {
      return Number(c.strategic) - Number(a.strategic);
    });
    if (!directions.length) out.push('本期暂无活跃事项。', '');
    directions.forEach(function (d) {
      var items = d.items.slice().sort(function (a, c) {
        return Number(doneIds.has(c.id)) - Number(doneIds.has(a.id)) || model.sortByPriority(a, c);
      });
      out.push('### ' + cell(d.name) + '（活跃 ' + d.active + ' 件，完成 ' + d.done + ' 件）', '');
      table(['编号', '事项', '负责人', '本期交付与进展', '来源文件'], items.map(progressRow));
    });

    out.push('## 当前卡点与逾期', '',
      '> 状态截至 ' + today + '。' + (b.isCurrent ? '包含当前在办事项。' : '范围为本期活跃且当前仍在办的事项。'), '');
    if (!risks.length) out.push('暂无卡点或逾期事项。', '');
    else {
      var riskColumns = actions.slice();
      riskColumns[4] = '当前风险';
      table(riskColumns, risks.map(function (r) { return actionRow(r.item, r.reasons.filter(riskReason).join('、')); }));
    }
    out.push('## 后续行动', '', '按当前计划列出在办事项，战略方向优先。', '');
    if (!followup.length) out.push('暂无在办事项。');
    else table(actions, followup.map(function (it) { return actionRow(it, it.status); }));
    return out.join('\n').trimEnd();
  };

  stats.draft = function (state, b, trend) {
    var year = b.type === 'year', t = b.totals, inv = b.inv, out = [];
    var when = year ? '全年' : (b.isCurrent ? '本月' : (+b.key.slice(5) + '月')), last = year ? '上年' : '上月';
    var n = 0;
    function w(s) { out.push(s); }
    function head(title) { n++; w('## ' + CN[n - 1] + '、' + title); }
    function dirName(it) { return model.dir(state, it.directionId).name; }

    w('# ' + b.label + (year ? ' 工作总结' : ' 工作小结') + '（素材稿）');
    w('');
    w('> 数据截至 ' + b.asOf + '。按事项当前方向分组，卡点和计划反映当前情况。数字和表述请核对后再使用。');
    w('');
    head(when + '概览');
    w('- ' + coverage(inv) + '。');
    if (inv.strategic !== null) {
      var parts = state.settings.directions.filter(function (d) { return d.strategic && inv.shares[d.id] > 0; })
        .map(function (d) { return d.name + ' ' + inv.shares[d.id] + '%'; });
      w('- ' + when + '高价值投入占比 ' + inv.strategic + '%（目标 ' + b.target + '%）' + (parts.length ? '，其中 ' + parts.join('、') : '') + '。');
      if (b.prev && b.prev.strategic !== null) {
        var diff = inv.strategic - b.prev.strategic;
        w('- ' + last + '是 ' + b.prev.strategic + '%，'
          + (diff > 0 ? '提高 ' + diff + ' 个百分点。' : diff < 0 ? '下降 ' + (-diff) + ' 个百分点。' : '持平。'));
      }
    } else {
      w('- ' + when + '还没有周复盘数据，高价值投入占比暂时算不出来。');
    }
    w('- ' + when + '共推进事项 ' + t.active + ' 件：完成 ' + t.done + ' 件（其中战略方向 ' + t.doneStrategic + ' 件），新建 ' + t.created + ' 件。');
    if (b.prev) w('- ' + last + '：推进 ' + b.prev.active + ' 件，完成 ' + b.prev.done + ' 件，新建 ' + b.prev.created + ' 件。');
    w('- 记录进展 ' + t.logs + ' 条；邮件和消息 ' + b.heat.total + ' 条（仅作参考）。');
    if (b.lists.risk.length) {
      w('- 目前有 ' + t.blocked + ' 件卡点、' + t.overdue + ' 件逾期，见"卡点与风险"。');
    }
    w('');

    if (year && trend) {
      head('各月完成情况');
      w('| 月份 | 高价值占比 | 活跃 | 完成 | 新建 | 已复盘周数 / 总周数 |');
      w('|---|---|---|---|---|---|');
      trend.forEach(function (m) {
        if (m.future) return;
        w('| ' + m.label + ' | ' + (m.strategic === null ? '未复盘' : m.strategic + '%') + ' | ' + m.active + ' | ' + m.done + ' | ' + m.created + ' | ' + m.reviewed + ' / ' + m.weeks + ' |');
      });
      w('');
    }

    head('分方向进展');
    b.byDir.forEach(function (d) {
      var items = d.items;
      w('### ' + d.name + (d.strategic ? '' : '（支撑事务）') + (d.share !== null ? '，投入 ' + d.share + '%' : ''));
      if (!items.length) w('本期有复盘投入，暂无活跃事项。');
      b.done.filter(function (it) { return model.dir(state, it.directionId).id === d.key; }).forEach(function (it) {
        w('- 已完成：' + it.title + valueText(it) + '（' + it.doneAt + ' 完成' + (it.owner ? '，' + it.owner : '') + '）');
      });
      items.filter(function (it) { return !model.isOpen(it) && !util.inRange(it.doneAt, b.effective); }).forEach(function (it) {
        var lg = lastLog(b, it);
        if (lg) w('- 本期进展：' + it.title + '。' + clip(lg.text) + '。');
        else if (util.inRange(it.createdAt, b.effective)) w('- 本期新建：' + it.title);
        else w('- ' + it.title + '（本期更新了台账，未记录具体进展）');
      });
      items.filter(function (it) { return model.isOpen(it); }).sort(function (a, c) { return model.sortByPriority(a, c); }).forEach(function (it) {
        var lg = lastLog(b, it), text = '- ' + (it.status === '卡点' ? '卡点' : '推进中') + '：' + it.title;
        if (lg) text += '。最新进展：' + clip(lg.text);
        if (it.nextStep) text += '。下一步：' + clip(it.nextStep);
        w(text + '。');
      });
      w('');
    });

    head('成果清单');
    if (!b.done.length) {
      w('（' + when + '没有完成的事项）');
      w('');
    } else {
      w('| 事项 | 方向 | 负责人 | 完成日期 | 科技价值 | 业务增量 | 编号 | 本期最近进展 | 来源 |');
      w('|---|---|---|---|---|---|---|---|---|');
      b.done.forEach(function (it) {
        var ev = b.evidence[it.id];
        w('| ' + cell(it.title) + ' | ' + cell(dirName(it)) + ' | ' + cell(it.owner) + ' | ' + it.doneAt + ' | '
          + cell(it.valueTech || '（待补充）') + ' | ' + cell(it.valueBiz || '（待补充）') + ' | '
          + cell(it.id) + ' | ' + cell(ev.progress) + ' | ' + cell(ev.source || '台账') + ' |');
      });
      w('');
    }

    head('卡点与风险');
    if (!b.lists.risk.length) {
      w('（目前没有卡点或逾期的事项）');
    } else {
      b.lists.risk.forEach(function (r) {
        w('- ' + r.item.title + '（' + dirName(r.item) + '）：' + r.reasons.join('、') + (r.item.nextStep ? '。下一步：' + r.item.nextStep : ''));
      });
    }
    w('');

    head(year || !b.isCurrent ? '下一步重点' : '下月重点');
    if (!b.lists.nextUp.length) {
      w('（目前没有在办的事项）');
    } else {
      b.lists.nextUp.forEach(function (it) {
        w('- ' + it.title + '（' + dirName(it) + (it.dueDate ? '，截止 ' + it.dueDate : '') + '）：' + (it.nextStep || '还没定下一步'));
      });
    }
    return out.join('\n');
  };

  /* ---------- Excel 的各张表 ---------- */

  stats.sheets = function (state, b, trend) {
    var t = b.totals, prev = b.prev, change = b.delta || {};
    function val(v) { return v === null || v === undefined ? '' : v; }
    function dim(title, rows, withShare) {
      var columns = [title, '活跃', '完成', '新建', '卡点', '在办'];
      if (withShare) columns.splice(1, 0, '投入占比');
      return {
        name: withShare ? '分方向' : '分' + title,
        columns: columns,
        rows: rows.map(function (r) {
          var row = [r.name];
          if (withShare) row.push(val(r.share));
          return row.concat([r.active, r.done, r.created, r.blocked, r.open]);
        })
      };
    }
    var overview = {
      name: '概览',
      columns: ['指标', b.label, prev ? prev.label : '上期', '变化'],
      rows: [
        ['高价值投入占比（%）', val(b.inv.strategic), prev ? val(prev.strategic) : '', val(change.strategic)],
        ['周复盘覆盖（周）', b.inv.reviewed + ' / ' + b.inv.weeks, '', ''],
        ['活跃事项', t.active, prev ? prev.active : '', val(change.active)],
        ['本期完成', t.done, prev ? prev.done : '', val(change.done)],
        ['　其中战略方向', t.doneStrategic, '', ''],
        ['本期新建', t.created, prev ? prev.created : '', val(change.created)],
        ['　其中战略方向', t.createdStrategic, '', ''],
        ['当前卡点', t.blocked, '', ''],
        ['当前逾期', t.overdue, '', ''],
        ['进展记录（条）', t.logs, '', ''],
        ['邮件和消息（条）', b.heat.total, '', ''],
        ['统计截至', b.asOf, '', ''],
        ['分组口径', '按事项当前属性分组', '', '']
      ]
    };
    var dirName = function (it) { return model.dir(state, it.directionId).name; };
    var sourceIndex = model.indexSources(state), logIndex = model.indexLogs(state);
    var detail = {
      name: '事项明细',
      columns: ['编号', '标题', '方向', '类别', '状态', '角色', '负责人', '创建日期', '完成日期', '本期进展记录', '科技价值', '业务增量', '下一步',
        '所属周', '归属日期', '归属月份', '归属来源'],
      rows: b.active.slice().sort(function (a, c) { return strategicFirst(state, a, c); }).map(function (it) {
        var origin = model.itemOrigin(state, it, sourceIndex, logIndex);
        return [it.id, it.title, dirName(it), it.category, it.status, it.role, it.owner, it.createdAt, it.doneAt && it.doneAt <= b.asOf ? it.doneAt : '',
          b.logs[it.id].length, it.valueTech, it.valueBiz, it.nextStep, origin.week, origin.date, origin.month,
          [origin.basis, origin.sourceName].filter(Boolean).join(' · ')];
      })
    };
    var results = {
      name: '成果清单',
      columns: ['编号', '标题', '方向', '负责人', '完成日期', '科技价值', '业务增量', '本期最近进展', '来源'],
      rows: b.done.map(function (it) {
        var ev = b.evidence[it.id];
        return [it.id, it.title, dirName(it), it.owner, it.doneAt, it.valueTech, it.valueBiz, ev.progress, ev.source || '台账'];
      })
    };
    var plan = {
      name: '风险与计划',
      columns: ['类别', '编号', '标题', '方向', '负责人', '截止日期', '下一步'],
      rows: b.lists.risk.map(function (r) {
        return [r.reasons.join('、'), r.item.id, r.item.title, dirName(r.item), r.item.owner, r.item.dueDate, r.item.nextStep];
      }).concat(b.lists.nextUp.map(function (it) {
        return ['下期重点', it.id, it.title, dirName(it), it.owner, it.dueDate, it.nextStep];
      }))
    };
    var months = {
      name: '月度趋势',
      columns: ['月份', '高价值占比（%）', '活跃', '完成', '新建', '周复盘覆盖（周）'],
      rows: (trend || []).map(function (m) {
        if (m.future) return [m.label, '', '', '', '', ''];
        return [m.label, val(m.strategic), m.active, m.done, m.created, m.reviewed + ' / ' + m.weeks];
      })
    };
    return [
      overview,
      dim('方向', b.byDir, true),
      dim('类别', b.byCat),
      dim('状态', b.byStatus),
      dim('角色', b.byRole),
      dim('负责人', b.byOwner),
      months, detail, results, plan
    ];
  };
})(typeof window !== 'undefined' ? window : globalThis);
