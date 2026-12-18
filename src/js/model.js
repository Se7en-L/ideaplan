/* 领域模型：设置、事项、投入、指标计算、导入建议与落库。不涉及界面。 */
(function (global) {
  'use strict';
  var VD = (global.VD = global.VD || {});
  var util = VD.util;
  var model = (VD.model = {});

  model.STATUS_KEYS = { '未开始': 'todo', '进行中': 'doing', '卡点': 'blocked', '待投产': 'release', '已完成': 'done', '已搁置': 'parked' };
  model.CLOSED = { '已完成': true, '已搁置': true };
  model.DIRECT_ROLE = '直接产出';
  model.SUPPORT_ROLE = '支撑保障';

  model.defaultSettings = function () {
    return {
      targetShare: 70,
      roles: ['直接产出', '支撑保障'],
      /* 类别可以增删改。keywords 用于导入时预填类别，排在前面的类别优先匹配；
         types 是直接归到这个类别的记录类型；support 表示战略方向里属于这个类别的事项默认算"支撑保障" */
      categories: [
        { name: '汇报会议', keywords: ['会议', '晨会', '周会', '例会', '月会', '汇报', '周报', '月报', '纪要', '参会', '开会', '述职'], types: ['会议'], support: true },
        { name: '公共事项', keywords: ['考核', '填报', '材料合并', '迎检', '审计', '科室'], types: [], support: true },
        { name: '临时事项', keywords: ['协调', '临时', '配合', '突发', '故障', '应急', '支援'], types: ['临时协调'], support: true },
        { name: '团队管理', keywords: ['立项', '结项', '需求', '团队', '成员', '面试', '入职', '排期', '人力', '绩效', '导师'], types: [], support: false }
      ],
      /* 关键词和类型都没命中时，新建事项归到哪个类别 */
      defaultCategoryStrategic: '团队管理',
      defaultCategoryOther: '公共事项',
      statuses: ['未开始', '进行中', '卡点', '待投产', '已完成', '已搁置'],
      /* fallback 标记兜底方向：没有命中任何关键词的事项归到这里，它不能删除，也始终不算高价值 */
      directions: [
        { id: 'direct', name: '直客融资', strategic: true, fallback: false, color: '#2f6fed', keywords: ['直客', '汽车金融', '经销商', '预审', '放款', '授信', '车贷'] },
        { id: 'collect', name: '催收挽损', strategic: true, fallback: false, color: '#e8891c', keywords: ['催收', '挽损', '逾期', '不良', '资产保全', '委外', '预警'] },
        { id: 'ai', name: 'AI赋能', strategic: true, fallback: false, color: '#7c4dff', keywords: ['AI', '大模型', '智能体', 'Agent', '智能', '提示词', '数字员工', '知识库'] },
        { id: 'other', name: '非战略', strategic: false, fallback: true, color: '#98a2b3', keywords: [] }
      ]
    };
  };

  /* ---------- 查找 ---------- */
  /* 兜底方向：有且只有一个 */
  model.fallbackDir = function (settings) {
    var ds = settings.directions, i;
    for (i = 0; i < ds.length; i++) if (ds[i].fallback) return ds[i];
    for (i = 0; i < ds.length; i++) if (!ds[i].strategic) return ds[i];
    return ds[ds.length - 1];
  };
  model.dirById = function (settings, id) {
    if (!id || !settings) return null;
    var ds = settings.directions;
    for (var i = 0; i < ds.length; i++) if (ds[i].id === id) return ds[i];
    return null;
  };
  /* 找不到方向时退回兜底方向，保证界面不会因为数据缺项而报错 */
  model.dir = function (state, id) {
    return model.dirById(state.settings, id) || model.fallbackDir(state.settings);
  };
  model.categoryNames = function (settings) {
    return settings.categories.map(function (c) { return c.name; });
  };
  model.categoryByName = function (settings, name) {
    var cs = settings.categories;
    for (var i = 0; i < cs.length; i++) if (cs[i].name === name) return cs[i];
    return null;
  };
  model.isStrategicDir = function (state, id) {
    return model.dir(state, id).strategic === true;
  };
  model.isOpen = function (item) {
    return !model.CLOSED[item.status];
  };
  model.itemById = function (state, id) {
    for (var i = 0; i < state.items.length; i++) if (state.items[i].id === id) return state.items[i];
    return null;
  };
  model.logsOf = function (state, itemId) {
    return state.logs.filter(function (l) { return l.itemId === itemId; });
  };
  model.indexLogs = function (state) {
    var byItem = Object.create(null);
    state.logs.forEach(function (log) {
      (byItem[log.itemId] || (byItem[log.itemId] = [])).push(log);
    });
    return byItem;
  };
  model.sourceById = function (state, id) {
    for (var i = 0; i < state.sources.length; i++) if (state.sources[i].id === id) return state.sources[i];
    return null;
  };
  model.indexSources = function (state) {
    var byId = Object.create(null);
    state.sources.forEach(function (source) {
      if (source && source.id) byId[source.id] = source;
    });
    return byId;
  };

  /* 归属日期在事项建立时确定，用于按来源归属周和月。业务创建、进展与完成日期保持独立。 */
  function originDate(value) {
    var date = typeof value === 'string' && util.parseDate(value);
    return date ? util.toDateKey(date) : '';
  }

  function dateInFilename(name) {
    var filename = typeof name === 'string' ? name.split(/[\\/]/).pop() : '';
    var pattern = /(?:^|\D)(\d{4}(?:[-_.]\d{1,2}[-_.]\d{1,2}|年\d{1,2}月\d{1,2}日|\d{4}))(?=\D|$)/g;
    var match, latest = '';
    while ((match = pattern.exec(filename))) {
      var part = match[1].replace(/[_.年月]/g, '-').replace(/日$/, '');
      if (/^\d{8}$/.test(part)) part = part.slice(0, 4) + '-' + part.slice(4, 6) + '-' + part.slice(6);
      latest = originDate(part) || latest;
    }
    return latest;
  }

  function describeOrigin(createdAt, source) {
    var name = source && typeof source.name === 'string' ? source.name : '';
    if (source) {
      var candidates = [
        ['文件生成日期', originDate(source.generatedAt)],
        ['文件内创建日期', originDate(source.fileCreatedAt) || originDate(source.createdAt)],
        ['来源周期截止日期', originDate(source.periodTo)],
        ['文件名日期', dateInFilename(name)],
        ['文件最后修改日期', originDate(source.fileModifiedAt)]
      ];
      var chosen = candidates.find(function (candidate) { return candidate[1]; });
      if (chosen) return { date: chosen[1], basis: chosen[0], sourceName: name };
    }
    var date = originDate(createdAt);
    return { date: date, basis: date ? '事项创建日期' : '日期未知', sourceName: name };
  }

  function legacyOriginSource(state, item, sourcesById, logsByItem) {
    var sourceId = item.sourceIds && item.sourceIds[0];
    var createdAt = originDate(item.createdAt);
    if (!sourceId || !createdAt) return null;
    var source = sourcesById ? sourcesById[sourceId] : model.sourceById(state, sourceId);
    if (!source || (source.stats && source.stats.created === 0)) return null;

    /* 旧数据只记了关联过的来源，需要创建日的导入记录或沟通记录作佐证。 */
    var logs = logsByItem ? (logsByItem[item.id] || []) : model.logsOf(state, item.id);
    var first = logs.findIndex(function (log) { return log.sourceId === sourceId; });
    var before = first < 0 ? logs : logs.slice(0, first);
    if (before.some(function (log) {
      var date = originDate(log.date);
      return !log.sourceId && date && date <= createdAt;
    })) return null;
    if (first >= 0 && originDate(logs[first].date) === createdAt) return source;
    if (first < 0 && (item.comm || []).some(function (entry) {
      return entry.sourceId === sourceId && originDate(entry.date) === createdAt;
    })) return source;
    return null;
  }

  function originRecord(state, item, sourcesById, logsByItem) {
    var stored = item.origin;
    if (stored && stored.date && originDate(stored.date) === stored.date &&
        typeof stored.basis === 'string' && typeof stored.sourceName === 'string') return stored;
    return describeOrigin(item.createdAt, legacyOriginSource(state, item, sourcesById, logsByItem));
  }

  model.itemOrigin = function (state, item, sourcesById, logsByItem) {
    var origin = originRecord(state, item, sourcesById, logsByItem), date = util.parseDate(origin.date);
    return {
      date: origin.date,
      week: date ? util.weekKey(date) : '',
      month: date ? util.monthKey(date) : '',
      basis: origin.basis,
      sourceName: origin.sourceName
    };
  };

  model.rememberItemOrigin = function (state, item, sourcesById, logsByItem) {
    var origin = originRecord(state, item, sourcesById, logsByItem);
    if (origin.date) item.origin = origin;
  };

  /* ---------- 事项 ---------- */
  model.nextId = function (state) {
    state.seq = (state.seq || 0) + 1;
    return 'I-' + util.pad(state.seq, 4);
  };
  /* 不入库的事项模板，方向和类别取设置里的默认值；编号在入库时分配 */
  model.newItem = function (state) {
    var now = util.nowKey();
    var s = state ? state.settings : model.defaultSettings();
    return {
      id: '',
      title: '',
      directionId: model.fallbackDir(s).id,
      role: model.SUPPORT_ROLE,
      category: s.defaultCategoryOther,
      status: '未开始',
      nextStep: '',
      dueDate: '',
      owner: '',
      valueTech: '',
      valueBiz: '',
      createdAt: now,
      updatedAt: now,
      doneAt: null,
      sourceIds: [],
      comm: []
    };
  };
  model.insertItem = function (state, item) {
    if (!item.id) item.id = model.nextId(state);
    if (!item.origin) model.rememberItemOrigin(state, item);
    state.items.push(item);
    return item;
  };
  model.createItem = function (state, attrs) {
    var it = model.newItem(state);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) { it[k] = attrs[k]; });
    }
    return model.insertItem(state, it);
  };
  model.deleteItem = function (state, id) {
    state.items = state.items.filter(function (x) { return x.id !== id; });
    state.logs = state.logs.filter(function (l) { return l.itemId !== id; });
  };
  model.touch = function (item) {
    item.updatedAt = util.nowKey();
  };
  model.setStatus = function (state, item, status) {
    item.status = status;
    if (status === '已完成') {
      if (!item.doneAt) item.doneAt = util.nowKey();
    } else {
      item.doneAt = null;
    }
    model.touch(item);
  };
  function newLogId() {
    return 'L-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }
  model.appendLog = function (state, item, text, date, sourceId, kind) {
    var log = {
      id: newLogId(),
      itemId: item.id,
      date: date || util.nowKey(),
      text: text,
      sourceId: sourceId || null,
      kind: kind || 'manual',
      at: Date.now()
    };
    state.logs.push(log);
    if (log.kind !== 'import') model.touch(item);
    return log;
  };
  model.isOverdue = function (item) {
    return !!(item.dueDate && model.isOpen(item) && item.dueDate < util.nowKey());
  };
  model.needsNextStep = function (item) {
    return model.isOpen(item) && item.status !== '未开始' && !item.nextStep;
  };
  model.needsAttention = function (item) {
    return model.isOpen(item) && (item.status === '卡点' || model.isOverdue(item) || model.needsNextStep(item));
  };
  /* 把 from 的进展记录、沟通量、来源和价值档案并入 to，然后删除 from */
  model.mergeInto = function (state, fromId, toId) {
    var from = model.itemById(state, fromId), to = model.itemById(state, toId);
    if (!from || !to || from === to) return false;
    model.rememberItemOrigin(state, to);
    state.logs.forEach(function (l) { if (l.itemId === fromId) l.itemId = toId; });
    to.comm = to.comm || [];
    (from.comm || []).forEach(function (c) { to.comm.push(c); });
    to.sourceIds = to.sourceIds || [];
    (from.sourceIds || []).forEach(function (sid) {
      if (to.sourceIds.indexOf(sid) < 0) to.sourceIds.push(sid);
    });
    if (VD.value) VD.value.merge(from, to);
    model.appendLog(state, to, '合并事项：' + from.title, null, null, 'manual');
    model.deleteItem(state, fromId);
    return true;
  };

  /* ---------- 周投入 ---------- */
  model.getInvestment = function (state, week) {
    for (var i = 0; i < state.investments.length; i++) {
      if (state.investments[i].week === week) return state.investments[i];
    }
    return null;
  };
  model.latestInvestmentBefore = function (state, week) {
    var best = null;
    state.investments.forEach(function (iv) {
      if (iv.week < week && (!best || iv.week > best.week)) best = iv;
    });
    return best;
  };
  model.saveInvestment = function (state, week, shares, note) {
    var iv = model.getInvestment(state, week);
    if (iv) {
      iv.shares = shares;
      iv.note = note || '';
      iv.savedAt = Date.now();
    } else {
      iv = { week: week, shares: shares, note: note || '', savedAt: Date.now() };
      state.investments.push(iv);
    }
    return iv;
  };
  /* 把一组数值按比例折算成加起来等于 100 的整数 */
  model.normalize100 = function (values) {
    var ids = Object.keys(values), total = 0, i;
    for (i = 0; i < ids.length; i++) total += +values[ids[i]] || 0;
    if (total <= 0) return null;
    var entries = ids.map(function (id) {
      var exact = (+values[id] || 0) * 100 / total, fl = Math.floor(exact);
      return { id: id, value: fl, frac: exact - fl };
    });
    var sum = 0;
    for (i = 0; i < entries.length; i++) sum += entries[i].value;
    var left = 100 - sum;
    var order = entries.slice().sort(function (a, b) { return b.frac - a.frac; });
    for (i = 0; i < left; i++) order[i].value += 1;
    var out = {};
    for (i = 0; i < entries.length; i++) out[entries[i].id] = entries[i].value;
    return out;
  };
  model.sharesOf = function (state, week) {
    var iv = model.getInvestment(state, week), out = {};
    state.settings.directions.forEach(function (d) {
      out[d.id] = iv && iv.shares[d.id] ? iv.shares[d.id] : 0;
    });
    return out;
  };
  model.strategicShare = function (state, shares) {
    var n = 0;
    state.settings.directions.forEach(function (d) {
      if (d.strategic) n += shares[d.id] || 0;
    });
    return n;
  };

  /* ---------- 活跃与热度 ---------- */
  model.activityDates = function (state, item) {
    var dates = [item.createdAt, item.updatedAt, item.doneAt];
    model.logsOf(state, item.id).forEach(function (l) { dates.push(l.date); });
    return dates.filter(Boolean);
  };
  model.activeInWeek = function (state, item, week) {
    return model.activityDates(state, item).some(function (d) { return util.inWeek(d, week); });
  };
  model.activeIdsInWeek = function (state, week) {
    var ids = Object.create(null), start = util.weekStart(week);
    if (!start) return ids;
    var range = { startKey: util.toDateKey(start), endKey: util.toDateKey(util.addDays(start, 7)) };
    function withinWeek(date) {
      return util.inRange(date, range);
    }
    state.logs.forEach(function (log) {
      if (withinWeek(log.date)) ids[log.itemId] = true;
    });
    state.items.forEach(function (item) {
      if (withinWeek(item.createdAt) || withinWeek(item.updatedAt) || withinWeek(item.doneAt)) ids[item.id] = true;
    });
    return ids;
  };
  /* 按本周活跃事项数预填投入比例 */
  model.suggestShares = function (state, week, activeIds) {
    var counts = {}, dirs = state.settings.directions;
    activeIds = activeIds || model.activeIdsInWeek(state, week);
    dirs.forEach(function (d) { counts[d.id] = 0; });
    state.items.forEach(function (it) {
      if (it.status === '已搁置') return;
      if (activeIds[it.id]) counts[it.directionId] = (counts[it.directionId] || 0) + 1;
    });
    var shares = model.normalize100(counts);
    if (!shares) {
      var prev = model.latestInvestmentBefore(state, week);
      shares = {};
      dirs.forEach(function (d) { shares[d.id] = prev && prev.shares[d.id] || 0; });
    }
    return { counts: counts, shares: shares };
  };
  /* 沟通热度：按导入文件带来的邮件和消息数量统计，只作旁证 */
  model.heat = function (state, week) {
    var counts = {}, total = 0;
    state.settings.directions.forEach(function (d) { counts[d.id] = 0; });
    state.items.forEach(function (it) {
      (it.comm || []).forEach(function (c) {
        if (util.inWeek(c.date, week)) {
          counts[it.directionId] = (counts[it.directionId] || 0) + (c.count || 0);
          total += c.count || 0;
        }
      });
    });
    return { counts: counts, total: total, shares: model.normalize100(counts) };
  };

  /* ---------- 看板指标 ---------- */
  function rank(it) {
    return it.status === '卡点' ? 0 : it.status === '进行中' ? 1 : it.status === '待投产' ? 2 : it.status === '未开始' ? 3 : 4;
  }
  model.sortByPriority = function (a, b) {
    var oa = model.isOverdue(a) ? 0 : 1, ob = model.isOverdue(b) ? 0 : 1;
    if (oa !== ob) return oa - ob;
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    return a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0;
  };

  model.attention = function (state) {
    var out = [];
    state.items.forEach(function (it) {
      if (!model.isOpen(it)) return;
      var reasons = [], r = 9;
      if (it.status === '卡点') { reasons.push('卡点'); r = 0; }
      if (model.isOverdue(it)) { reasons.push('逾期 ' + util.dayDiff(it.dueDate, util.nowKey()) + ' 天'); r = Math.min(r, 1); }
      if (model.needsNextStep(it)) { reasons.push('缺下一步'); r = Math.min(r, 2); }
      if (reasons.length) out.push({ item: it, reasons: reasons, rank: r });
    });
    out.sort(function (a, b) {
      var sa = model.isStrategicDir(state, a.item.directionId) ? 0 : 1;
      var sb = model.isStrategicDir(state, b.item.directionId) ? 0 : 1;
      if (sa !== sb) return sa - sb;
      if (a.rank !== b.rank) return a.rank - b.rank;
      return (a.item.dueDate || '9999').localeCompare(b.item.dueDate || '9999') || a.item.id.localeCompare(b.item.id);
    });
    return out;
  };

  model.isStale = function (item, staleBefore) {
    return model.isOpen(item) && !!item.updatedAt && item.updatedAt < staleBefore;
  };

  model.dashboard = function (state, week) {
    var dirs = state.settings.directions;
    var range = util.weekRange(week);
    var dates = { startKey: util.toDateKey(range.start), endKey: util.toDateKey(util.addDays(range.end, 1)) };
    var staleBefore = util.toDateKey(util.addDays(util.today(), -14));
    var prevWeek = util.weekKey(util.addDays(range.start, -7));
    var iv = model.getInvestment(state, week);
    var prevIv = model.getInvestment(state, prevWeek);
    var activeIds = model.activeIdsInWeek(state, week);
    var shares = model.sharesOf(state, week);
    var strategic = model.strategicShare(state, shares);
    var prevStrategic = prevIv ? model.strategicShare(state, prevIv.shares) : null;
    var other = 0, prevOther = null;
    dirs.forEach(function (d) { if (!d.strategic) other += shares[d.id]; });
    if (prevIv) {
      prevOther = 0;
      dirs.forEach(function (d) { if (!d.strategic) prevOther += prevIv.shares[d.id] || 0; });
    }
    function zero() { return { open: 0, blocked: 0, direct: 0, support: 0, added: 0, done: 0, active: 0 }; }
    var counts = Object.create(null), openByDirection = Object.create(null);
    var due = [], stale = [];
    var totals = { open: 0, openStrategic: 0, blockedStrategic: 0, directOpen: 0, added: 0, done: 0, doneStrategic: 0 };
    dirs.forEach(function (d) { counts[d.id] = zero(); });
    state.items.forEach(function (it) {
      var c = counts[it.directionId] || (counts[it.directionId] = zero());
      if (activeIds[it.id]) c.active++;
      var sd = model.isStrategicDir(state, it.directionId);
      if (model.isOpen(it)) {
        (openByDirection[it.directionId] || (openByDirection[it.directionId] = [])).push(it);
        if (util.inRange(it.dueDate, dates)) due.push(it);
        if (model.isStale(it, staleBefore)) stale.push(it);
        c.open++;
        totals.open++;
        if (sd) {
          totals.openStrategic++;
          if (it.role === model.DIRECT_ROLE) totals.directOpen++;
        }
        if (it.status === '卡点') {
          c.blocked++;
          if (sd) totals.blockedStrategic++;
        }
        if (it.role === model.DIRECT_ROLE) c.direct++;
        else c.support++;
      }
      if (util.inRange(it.createdAt, dates)) { c.added++; totals.added++; }
      if (util.inRange(it.doneAt, dates)) {
        c.done++;
        totals.done++;
        if (sd) totals.doneStrategic++;
      }
    });
    var columns = dirs.map(function (d) {
      var items = openByDirection[d.id] || [];
      items.sort(model.sortByPriority);
      return { dir: d, counts: counts[d.id] || zero(), items: items, share: shares[d.id] || 0 };
    });
    var weeks = util.weeksBack(8, week);
    var trend = weeks.map(function (wk) {
      var x = model.getInvestment(state, wk);
      return { week: wk, shares: x ? x.shares : null, strategic: x ? model.strategicShare(state, x.shares) : null };
    });
    due.sort(function (a, b) { return a.dueDate.localeCompare(b.dueDate) || model.sortByPriority(a, b); });
    stale.sort(function (a, b) { return a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id); });
    return {
      week: week,
      isCurrent: week === util.weekKey(),
      reviewed: !!iv,
      target: state.settings.targetShare,
      shares: shares,
      draft: iv ? null : model.suggestShares(state, week, activeIds).shares,
      strategic: strategic,
      delta: prevIv ? strategic - prevStrategic : null,
      other: other,
      otherDelta: prevIv ? other - prevOther : null,
      totals: totals,
      counts: counts,
      columns: columns,
      weeks: weeks,
      trend: trend,
      heat: model.heat(state, week),
      attention: model.attention(state),
      due: due,
      stale: stale
    };
  };

  /* ---------- 类别与方向的增删改 ---------- */
  model.DIRECTION_COLORS = ['#0ea5a4', '#db2777', '#16a34a', '#ca8a04', '#2563eb', '#9333ea', '#0891b2', '#ea580c'];
  /* 新方向的默认颜色：从固定的调色板里挑一个还没被用到的 */
  model.pickDirectionColor = function (settings) {
    var used = {};
    settings.directions.forEach(function (d) { used[d.color] = 1; });
    var free = model.DIRECTION_COLORS.filter(function (c) { return !used[c]; });
    return free[0] || model.DIRECTION_COLORS[settings.directions.length % model.DIRECTION_COLORS.length];
  };
  function cleanName(v) {
    return String(v === null || v === undefined ? '' : v).trim();
  }
  /* 关键词、类型这类列表：数组原样清洗，字符串按逗号、顿号、空格拆开 */
  function splitList(v) {
    var arr = Array.isArray(v) ? v : String(v || '').split(/[,，、\s]+/);
    return arr.map(cleanName).filter(Boolean);
  }

  model.addCategory = function (state, name) {
    name = cleanName(name);
    if (!name) return { ok: false, error: '请填写类别名称' };
    if (model.categoryByName(state.settings, name)) return { ok: false, error: '已经有叫"' + name + '"的类别' };
    state.settings.categories.push({ name: name, keywords: [], types: [], support: false });
    return { ok: true, name: name };
  };
  /* 事项记的是类别名称，所以改名时要把它名下的事项一起改；默认类别也跟着改 */
  model.renameCategory = function (state, oldName, newName) {
    newName = cleanName(newName);
    if (!newName) return { ok: false, error: '名称不能为空' };
    var cat = model.categoryByName(state.settings, oldName);
    if (!cat) return { ok: false, error: '找不到这个类别' };
    if (newName === oldName) return { ok: true, moved: 0 };
    if (model.categoryByName(state.settings, newName)) return { ok: false, error: '已经有叫"' + newName + '"的类别' };
    cat.name = newName;
    var s = state.settings, moved = 0;
    if (s.defaultCategoryStrategic === oldName) s.defaultCategoryStrategic = newName;
    if (s.defaultCategoryOther === oldName) s.defaultCategoryOther = newName;
    state.items.forEach(function (it) {
      if (it.category === oldName) { it.category = newName; moved++; }
    });
    return { ok: true, moved: moved };
  };
  model.updateCategory = function (state, name, patch) {
    var cat = model.categoryByName(state.settings, name);
    if (!cat) return { ok: false, error: '找不到这个类别' };
    if (patch.keywords !== undefined) cat.keywords = splitList(patch.keywords);
    if (patch.types !== undefined) cat.types = splitList(patch.types);
    if (patch.support !== undefined) cat.support = !!patch.support;
    return { ok: true };
  };
  /* 删除类别。它名下有事项时，必须指定 target，把这些事项移过去；至少保留一个类别 */
  model.removeCategory = function (state, name, target) {
    var s = state.settings;
    if (!model.categoryByName(s, name)) return { ok: false, error: '找不到这个类别' };
    if (s.categories.length <= 1) return { ok: false, error: '至少要保留一个类别' };
    var moved = 0, i;
    for (i = 0; i < state.items.length; i++) if (state.items[i].category === name) moved++;
    if (moved > 0 && (!target || target === name || !model.categoryByName(s, target))) {
      return { ok: false, error: '请选择把这些事项移到哪个类别' };
    }
    state.items.forEach(function (it) { if (it.category === name) it.category = target; });
    s.categories = s.categories.filter(function (c) { return c.name !== name; });
    if (s.defaultCategoryStrategic === name) s.defaultCategoryStrategic = target || s.categories[0].name;
    if (s.defaultCategoryOther === name) s.defaultCategoryOther = target || s.categories[0].name;
    return { ok: true, moved: moved };
  };

  model.addDirection = function (state, attrs) {
    attrs = attrs || {};
    var ds = state.settings.directions, name = cleanName(attrs.name);
    if (!name) return { ok: false, error: '请填写方向名称' };
    if (ds.some(function (d) { return d.name === name; })) return { ok: false, error: '已经有叫"' + name + '"的方向' };
    var color = /^#[0-9a-f]{6}$/i.test(attrs.color || '') ? attrs.color : model.pickDirectionColor(state.settings);
    var d = {
      id: 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      name: name,
      strategic: !!attrs.strategic,
      fallback: false,
      color: color,
      keywords: splitList(attrs.keywords)
    };
    /* 新方向排在兜底方向前面 */
    var at = ds.indexOf(model.fallbackDir(state.settings));
    if (at < 0) ds.push(d);
    else ds.splice(at, 0, d);
    return { ok: true, id: d.id };
  };
  model.updateDirection = function (state, id, patch) {
    var d = model.dirById(state.settings, id);
    if (!d) return { ok: false, error: '找不到这个方向' };
    if (patch.name !== undefined) {
      var name = cleanName(patch.name);
      if (!name) return { ok: false, error: '名称不能为空' };
      var dup = state.settings.directions.some(function (x) { return x !== d && x.name === name; });
      if (dup) return { ok: false, error: '已经有叫"' + name + '"的方向' };
      d.name = name;
    }
    if (patch.color !== undefined && /^#[0-9a-f]{6}$/i.test(patch.color)) d.color = patch.color;
    if (patch.keywords !== undefined) d.keywords = splitList(patch.keywords);
    /* 兜底方向始终不算高价值 */
    if (patch.strategic !== undefined && !d.fallback) d.strategic = !!patch.strategic;
    return { ok: true };
  };
  /* 删除方向。它名下有事项或投入比例时，必须指定 targetId，把这些数据并过去 */
  model.removeDirection = function (state, id, targetId) {
    var ds = state.settings.directions, d = model.dirById(state.settings, id);
    if (!d) return { ok: false, error: '找不到这个方向' };
    if (d.fallback) return { ok: false, error: '兜底方向不能删除：没有命中关键词的事项都要归到它' };
    if (ds.length <= 1) return { ok: false, error: '至少要保留一个方向' };
    var moved = 0, shares = 0;
    state.items.forEach(function (it) { if (it.directionId === id) moved++; });
    state.investments.forEach(function (iv) { shares += iv.shares[id] || 0; });
    if ((moved > 0 || shares > 0) && (!targetId || targetId === id || !model.dirById(state.settings, targetId))) {
      return { ok: false, error: '请选择把这些事项移到哪个方向' };
    }
    state.items.forEach(function (it) { if (it.directionId === id) it.directionId = targetId; });
    state.investments.forEach(function (iv) {
      if (iv.shares[id]) iv.shares[targetId] = (iv.shares[targetId] || 0) + iv.shares[id];
      delete iv.shares[id];
    });
    state.settings.directions = ds.filter(function (x) { return x.id !== id; });
    return { ok: true, moved: moved };
  };

  /* ---------- 导入建议 ---------- */
  /* 匹配时忽略的通用词：单独出现说明不了"是同一件事" */
  var STOP = ('推进 沟通 会议 同步 完成 进行 相关 问题 支持 跟进 确定 讨论 协调 确认 上线 线上 排期 需求 项目 工作 情况 进展 材料 报告 计划 方案 数据 对接 系统 平台 流程 功能 版本 环境 评审 测试 待定 反馈 整理 汇总 准备 落实 推动 开展 实施 部署 联调 开发 设计 文档 培训 例会 周会 晨会 周报 月报 考核 汇报 待办 风险 事项 任务 业务 科技 人员 时间 进度 说明 需要 已经 目前 后续 继续 临时 处理 配合 相关方').split(' ');

  model.suggestDirection = function (settings, text) {
    var raw = String(text || ''), lower = raw.toLowerCase(), normalized = util.norm(raw);
    var bestId = null, bestScore = 0;
    settings.directions.forEach(function (d) {
      if (!d.strategic) return;
      var score = 0;
      (d.keywords || []).forEach(function (k) {
        var n = util.norm(k);
        if (!n) return;
        if (/^[a-z0-9]+$/i.test(k)) {
          /* 英文关键词按整词匹配，避免 ai 命中 email 之类 */
          if (new RegExp('(^|[^a-z0-9])' + util.escapeRe(n) + '($|[^a-z0-9])').test(lower)) score += n.length + 1;
        } else if (normalized.indexOf(n) >= 0) {
          score += n.length;
        }
      });
      if (score > bestScore) { bestScore = score; bestId = d.id; }
    });
    return bestId || model.fallbackDir(settings).id;
  };

  function hit(text, kws) {
    for (var j = 0; j < kws.length; j++) {
      if (kws[j] && text.indexOf(kws[j]) >= 0) return true;
    }
    return false;
  }
  /* 类别：先看记录类型直接对应哪个类别，再按关键词从前往后找，都没命中用默认类别 */
  model.suggestCategory = function (cand, isStrategic, settings) {
    var cats = settings.categories, t = cand.type || '', i, j;
    for (i = 0; i < cats.length; i++) {
      var types = cats[i].types || [];
      for (j = 0; j < types.length; j++) {
        if (types[j] && t.indexOf(types[j]) >= 0) return cats[i].name;
      }
    }
    var text = cand.title + ' ' + (cand.summary || '');
    for (i = 0; i < cats.length; i++) {
      if (hit(text, cats[i].keywords || [])) return cats[i].name;
    }
    return isStrategic ? settings.defaultCategoryStrategic : settings.defaultCategoryOther;
  };

  model.suggestRole = function (cand, category, isStrategic, settings) {
    if (!isStrategic) return model.SUPPORT_ROLE;
    var cat = model.categoryByName(settings, category);
    if (cat && cat.support) return model.SUPPORT_ROLE;
    /* 战略方向里偏支撑性的活动，默认不算直接产出 */
    if (/培训|推广|开通|宣讲|账号|例会|值守|值班/.test(cand.title)) return model.SUPPORT_ROLE;
    return model.DIRECT_ROLE;
  };

  function unclearStatus(cand) {
    var text = cand.title + ' ' + (cand.summary || '');
    return /(?:未|没有|并非|不曾|无法|未能|尚未能)(?:完全|正式|顺利|全部)?(?:达成一致|确认|解决|关闭|闭环|恢复|排入|明确|落实|完成|上线|投产|解除|消除)/.test(text)
      || /(?:已解除|已解决|已闭环|已完成|已上线).{0,12}(?:但|仍有|仍需|尚有|还有)/.test(text);
  }

  model.suggestStatus = function (cand, current) {
    var t = (cand.type || '') + ' ' + cand.title;
    var text = t + ' ' + (cand.summary || '');
    /* 否定和解除要先于“风险”和“达成一致”判断，语义混杂时保留原值。 */
    if (unclearStatus(cand)) return current || (cand.type === '风险' ? '卡点' : '进行中');
    if (/(?:风险|卡点|阻塞)(?:已经|已|现已)?(?:解除|消除|解决|关闭|闭环)|(?:已解除|已消除)(?:该|此)?风险/.test(text)) {
      return current && current !== '卡点' ? current : '进行中';
    }
    if (/风险|卡点|阻塞|受阻|逾期|未定/.test(t)) return '卡点';
    if (/待投产|待上线|待发布|待安检/.test(t)) return '待投产';
    if (/已完成|已上线|已投产|正式上线|顺利上线/.test(t)) return '已完成';
    /* 原来卡住的事，这次说的是"谈拢了"，建议转回进行中 */
    if (current === '卡点' && cand.type !== '风险' && /达成一致|已确认|已解决|已关闭|已闭环|已恢复|已排入|已明确|已落实/.test(text)) {
      return '进行中';
    }
    return current || '进行中';
  };

  function ignoredPhrases(settings) {
    var ignored = Object.create(null);
    STOP.forEach(function (phrase) { ignored[phrase] = true; });
    settings.directions.forEach(function (d) {
      (d.keywords || []).forEach(function (k) { ignored[util.norm(k)] = true; });
    });
    return ignored;
  }

  /* 每个位置取最长的相同片段。忽略通用词和方向关键词，按覆盖标题的比例计分。 */
  function normalizedScore(content, title, ignored) {
    var pos = 0, kept = 0, covered = 0;
    if (title.length < 2) return 0;
    while (pos < content.length - 1) {
      if (title.indexOf(content.substr(pos, 2)) < 0) {
        pos++;
        continue;
      }
      var size = Math.min(content.length - pos, title.length, 12);
      while (size > 2 && title.indexOf(content.substr(pos, size)) < 0) size--;
      if (!ignored[content.substr(pos, size)]) {
        kept++;
        covered += size;
      }
      pos += size;
    }
    var score = Math.min(covered / title.length, 1);
    /* 只对得上一个两字词（比如“团队”），压到阈值以下。 */
    return kept === 1 && covered === 2 ? Math.min(score, 0.4) : score;
  }

  model.matchScore = function (state, text, item) {
    return normalizedScore(util.norm(text), util.norm(item.title), ignoredPhrases(state.settings));
  };

  /* 同一批导入共用标题和词组索引。索引只用于跳过没有相同两字片段的标题。 */
  model.prepareMatching = function (state) {
    var context = { entries: [], byPair: Object.create(null), byId: Object.create(null), ignored: ignoredPhrases(state.settings) };
    state.items.forEach(function (item) {
      if (!context.byId[item.id]) context.byId[item.id] = item;
      if (!model.isOpen(item)) return;
      var title = util.norm(item.title), index = context.entries.length;
      context.entries.push({ item: item, title: title });
      for (var i = 0; i < title.length - 1; i++) {
        var pair = title.substr(i, 2);
        var matches = context.byPair[pair] || (context.byPair[pair] = []);
        if (matches[matches.length - 1] !== index) matches.push(index);
      }
    });
    return context;
  };

  model.MATCH_THRESHOLD = 0.5;
  var MATCH_CLOSE_GAP = 0.1, MAX_MATCHES = 3;

  /* cand 可以是一段文字，也可以是候选事项。标题对得上算满分，摘要里对上的按八折计 */
  model.findMatch = function (state, cand, context) {
    context = context || model.prepareMatching(state);
    if (!context.entries.length) return null;
    var title = typeof cand === 'string' ? cand : cand.title;
    var summary = typeof cand === 'string' ? '' : (cand.summary || '');
    var named = util.norm(title), content = summary ? util.norm(title + ' ' + summary) : named;
    var possible = [], pairs = Object.create(null), top = [];
    var best = { item: context.entries[0].item, score: 0 };
    for (var j = 0; j < content.length - 1; j++) {
      var pair = content.substr(j, 2);
      if (pairs[pair]) continue;
      pairs[pair] = true;
      var indexes = context.byPair[pair] || [];
      for (var k = 0; k < indexes.length; k++) possible[indexes[k]] = true;
    }
    context.entries.forEach(function (entry, index) {
      if (!possible[index]) return;
      var score = normalizedScore(named, entry.title, context.ignored);
      if (named !== content && score < 0.8) {
        score = Math.max(score, 0.8 * normalizedScore(content, entry.title, context.ignored));
      }
      if (score > best.score) best = { item: entry.item, score: score };
      if (score < model.MATCH_THRESHOLD) return;
      var at = top.length;
      while (at > 0 && top[at - 1].score < score) at--;
      if (at >= MAX_MATCHES) return;
      top.splice(at, 0, { item: entry.item, score: score });
      if (top.length > MAX_MATCHES) top.pop();
    });
    var alternatives = top.slice(1).filter(function (match) {
      return best.score - match.score <= MATCH_CLOSE_GAP + Number.EPSILON;
    });
    if (alternatives.length) best.alternatives = alternatives;
    return best;
  };

  var IMPORT_LABELS = { directionId: '方向', category: '类别', role: '角色', status: '状态' };

  function importLabels(settings, data) {
    if (!data) return {};
    var dir = model.dirById(settings, data.directionId) || settings.directions.find(function (direction) {
      return direction.name === data.directionId;
    });
    return {
      directionId: dir && dir.id,
      category: model.categoryByName(settings, data.category) ? data.category : null,
      role: settings.roles.indexOf(data.role) >= 0 ? data.role : null,
      status: settings.statuses.indexOf(data.status) >= 0 ? data.status : null
    };
  }

  function nativeItemId(value) {
    var match = /^(?:I-?)?(\d+)$/i.exec(String(value || ''));
    var n = match && +match[1];
    return Number.isSafeInteger(n) && n > 0 && n < Number.MAX_SAFE_INTEGER - 1 ? 'I-' + util.pad(n, 4) : '';
  }

  /* 新建优先采用文件指定的标签，缺字段时按关键词和类型建议 */
  model.suggestFresh = function (state, cand) {
    var data = cand.structured, labels = importLabels(state.settings, data);
    var directionId = labels.directionId || model.suggestDirection(state.settings, cand.title + ' ' + (cand.summary || ''));
    var isStrategic = model.isStrategicDir(state, directionId);
    var category = labels.category || model.suggestCategory(cand, isStrategic, state.settings);
    return {
      directionId: directionId,
      category: category,
      role: labels.role || model.suggestRole(cand, category, isStrategic, state.settings),
      status: labels.status || (data && data.doneAt ? '已完成' : model.suggestStatus(cand, null))
    };
  };

  /* 结构化记录只更新给定的标签。总结记录继续按原有规则建议状态 */
  model.inheritTarget = function (cand, item, state) {
    var data = cand.structured, labels = data ? importLabels(state ? state.settings : model.defaultSettings(), data) : {};
    return {
      directionId: labels.directionId || item.directionId,
      role: labels.role || item.role,
      category: labels.category || item.category,
      status: labels.status || (data ? (data.doneAt ? '已完成' : item.status) : model.suggestStatus(cand, item.status))
    };
  };

  /* 对一条候选内容给出全套建议：新建还是更新、挂在哪个方向、各种标签 */
  model.suggest = function (state, cand, context) {
    var data = cand.structured;
    var match = null, eid = data ? nativeItemId(cand.itemId || data.id) : util.normItemId(cand.itemId);
    if (eid) {
      var explicit = context ? context.byId[eid] : model.itemById(state, eid);
      if (explicit) match = { item: explicit, score: 1, explicit: true };
    }
    if (!match && !(data && data.id)) {
      var best = model.findMatch(state, cand, context);
      if (best && best.score >= model.MATCH_THRESHOLD) match = best;
    }
    var out;
    if (match) {
      out = model.inheritTarget(cand, match.item, state);
    } else {
      out = model.suggestFresh(state, cand);
    }
    out.action = match ? 'update' : 'new';
    out.itemId = match ? match.item.id : '';
    out.matchInfo = match ? { itemId: match.item.id, title: match.item.title, score: match.score, explicit: !!match.explicit } : null;
    if (match && match.alternatives) {
      out.matchInfo.alternatives = match.alternatives.map(function (other) {
        return { itemId: other.item.id, score: other.score };
      });
    }
    out.nextStep = data && typeof data.nextStep === 'string' ? data.nextStep : cand.todo || '';
    return out;
  };

  /* ---------- 导入核对与落库 ---------- */
  function progressText(c) {
    var parts = [];
    if (c.summary) parts.push(c.summary);
    if (c.todo) parts.push('待办：' + c.todo);
    return parts.join('\n') || c.title;
  }

  function recordKey(id, date, text) {
    return JSON.stringify([id, date, String(text).trim().replace(/\s+/g, ' ')]);
  }

  function latestDate(it) {
    return [it.createdAt || '', it.updatedAt || '', it.doneAt || ''].sort()[2];
  }

  model.importAction = function (row) {
    return row.review && row.review.duplicate && !row.includeDuplicate ? 'ignore' : row.action;
  };

  /* 预览和提交共用规则。只改待确认行，不提前改台账。 */
  model.reviewImports = function (state, rows) {
    var files = new Map(), seen = new Set(), items = new Map(), latest = new Map();
    /* 同一文件分几次确认时，只跳过已写入的行。合并历次确认的行号。 */
    function fileIndex(meta) {
      if (!meta.fingerprint) return null;
      if (!files.has(meta.fingerprint)) files.set(meta.fingerprint, { name: meta.name, accepted: new Set() });
      return files.get(meta.fingerprint);
    }
    state.sources.forEach(function (s) {
      var f = fileIndex(s);
      if (!f) return;
      f.stored = true;
      if (!Array.isArray(s.acceptedRows)) f.all = true;
      else s.acceptedRows.forEach(function (row) { f.accepted.add(row); });
    });
    state.items.forEach(function (it) {
      items.set(it.id, it);
      latest.set(it.id, latestDate(it));
    });
    state.logs.forEach(function (log) {
      if (log.kind !== 'import' && !log.sourceId) return;
      seen.add(recordKey(log.itemId, log.date, log.text));
      var it = items.get(log.itemId);
      if (it) seen.add(recordKey('new:' + it.title, log.date, log.text));
    });

    rows.forEach(function (r) {
      var c = r.cand, meta = r.meta || {}, id = r.action === 'update' ? r.itemId : '';
      var check = r.review = { notes: [], level: 'clear', duplicate: '', error: '', protect: false };
      var key = recordKey(id || 'new:' + c.title, c.date, progressText(c));
      var prior = fileIndex(meta);
      if (prior && (prior.all || prior.accepted.has(c.sourceRow))) check.duplicate = '文件内容与「' + prior.name + '」相同，该条已处理';
      else if (!c.structured && seen.has(key)) check.duplicate = '同一事项、日期和正文已出现，疑似重复';
      else if (prior && prior.stored) check.retry = true;
      var parsed = util.parseDate(c.date);
      if (!parsed || util.toDateKey(parsed) !== c.date) {
        check.error = '日期无效' + (c.invalidDate ? '（' + c.invalidDate + '）' : '') + '，请更正或忽略';
      } else if (r.action === 'update' && !items.has(id)) {
        check.error = '请重新选择要更新的事项';
      }
      if (check.error || model.importAction(r) === 'ignore') return;
      if (prior && c.sourceRow) prior.accepted.add(c.sourceRow);
      if (!c.structured) seen.add(key);
      /* 先找到同批次该事项的最新日期，以免文件选择顺序影响当前状态。 */
      if (id && c.date > latest.get(id)) latest.set(id, c.date);
    });

    var plannedIds = new Set();
    rows.forEach(function (r) {
      var c = r.cand, check = r.review, notes = check.notes;
      var it = r.action === 'update' && items.get(r.itemId);
      if (check.error) notes.push(check.error);
      if (check.duplicate) notes.push(check.duplicate + (r.includeDuplicate ? '，已选择仍导入' : '，默认跳过'));
      if (it) {
        var closed = !model.isOpen(it), older = c.date && c.date < latest.get(it.id);
        if (closed || older) {
          check.protect = true;
          notes.push((closed ? '事项' + it.status : '早于最新进展 ' + latest.get(it.id))
            + (r.allowUpdate ? '，已允许修改现状' : '，仅追加进展和沟通量'));
        }
      }
      if (notes.length) check.level = 'conflict';
      if (check.retry) notes.push('上次未导入这一条，可单独补录');
      if (c.missingDate) notes.push('缺少日期，采用导入日 ' + c.date);
      if (c.structured) {
        var data = c.structured, labels = importLabels(state.settings, data);
        Object.keys(IMPORT_LABELS).forEach(function (key) {
          if (data[key] && !labels[key]) {
            notes.push('文件中的' + IMPORT_LABELS[key] + '「' + data[key] + '」未在当前设置找到，请核对预填值');
          }
        });
        var suppliedId = nativeItemId(data.id);
        if (data.id && model.importAction(r) === 'new') {
          if (!suppliedId || items.has(suppliedId) || plannedIds.has(suppliedId)) {
            notes.push('文件编号「' + data.id + '」无法用于新建，将分配台账编号');
          } else {
            plannedIds.add(suppliedId);
          }
        }
        if (labels.status && data.doneAt !== undefined && (labels.status === '已完成') !== !!data.doneAt) {
          notes.push('文件的状态和完成日期不一致，完成日期按文件保存，请核对状态');
        }
      } else {
        if (unclearStatus(c)) notes.push('状态表述含否定或转折，请核对');
        if (c.itemId && !items.has(c.itemId)) notes.push('未找到指定编号 ' + c.itemId);
      }
      if (r.matchInfo && !r.matchInfo.explicit && r.itemId === r.matchInfo.itemId && it) {
        var alternatives = (r.matchInfo.alternatives || []).map(function (other) {
          return items.get(other.itemId);
        }).filter(function (item) {
          return item && model.isOpen(item);
        });
        if (alternatives.length) {
          check.level = 'conflict';
          notes.push('多个事项的标题匹配分数接近，请核对归属。其他候选为 ' + alternatives.map(function (item) {
            return item.id + ' ' + item.title;
          }).join('、'));
        } else {
          notes.push('按标题相似度 ' + r.matchInfo.score.toFixed(2) + ' 匹配，请核对');
        }
      }
      if (check.level === 'clear' && (notes.length || r.action === 'new')) check.level = 'review';
    });
  };

  function newSource(meta) {
    var source = {
      id: 'S-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: meta.name || '未命名文件',
      kind: meta.kind || 'json',
      format: meta.format || '',
      fingerprint: meta.fingerprint || '',
      acceptedRows: [],
      generatedAt: meta.generatedAt || null,
      periodFrom: meta.periodFrom || '',
      periodTo: meta.periodTo || '',
      email: meta.email || 0,
      im: meta.im || 0,
      importedAt: util.nowKey(),
      stats: { created: 0, updated: 0, ignored: 0 }
    };
    var fileCreatedAt = originDate(meta.fileCreatedAt) || originDate(meta.createdAt);
    if (fileCreatedAt) source.fileCreatedAt = fileCreatedAt;
    if (meta.fileModifiedAt) source.fileModifiedAt = meta.fileModifiedAt;
    return source;
  }

  function allocateImportIds(state, rows) {
    var used = new Set(state.items.map(function (item) { return item.id; }));
    var reserved = new Set();
    rows.forEach(function (row) {
      var data = row.cand.structured;
      if (data && model.importAction(row) === 'new') {
        var id = nativeItemId(data.id);
        if (id) reserved.add(id);
      }
    });
    return function (data) {
      var proposed = data && nativeItemId(data.id);
      if (proposed && !used.has(proposed)) {
        state.seq = Math.max(state.seq || 0, +proposed.slice(2));
      } else {
        do { proposed = model.nextId(state); } while (used.has(proposed) || reserved.has(proposed));
      }
      used.add(proposed);
      return proposed;
    };
  }

  function createdItem(state, cand, id, source) {
    var data = cand.structured, date = cand.date;
    var createdAt = (data && data.createdAt) || date;
    var origin = data && data.origin;
    return model.createItem(state, {
      id: id,
      title: cand.title,
      createdAt: createdAt,
      updatedAt: date,
      origin: origin ? { date: origin.date, basis: origin.basis, sourceName: origin.sourceName } : describeOrigin(createdAt, source)
    });
  }

  function applyStructuredFields(item, row, data) {
    ['title', 'owner', 'dueDate', 'valueTech', 'valueBiz'].forEach(function (key) {
      if (data[key] !== undefined) item[key] = data[key];
    });
    if (data.createdAt) {
      if (item.createdAt !== data.createdAt && data.createdAtTime === undefined) delete item.createdAtTime;
      item.createdAt = data.createdAt;
    }
    if (data.createdAtTime !== undefined) item.createdAtTime = data.createdAtTime;
    if (data.nextStep !== undefined || row.nextStepEdited || row.cand.todo) {
      item.nextStep = typeof row.nextStep === 'string' ? row.nextStep
        : data.nextStep !== undefined ? data.nextStep : row.cand.todo || '';
    }
  }

  function applyImportLabels(settings, item, row, action) {
    var data = row.cand.structured, labels = importLabels(settings, data);
    var edited = row.editedLabels || {};
    Object.keys(IMPORT_LABELS).forEach(function (key) {
      if (!data || action === 'new' || labels[key] || edited[key] || (key === 'status' && data.doneAt)) {
        item[key] = row[key];
      }
    });
  }

  function logContentKey(itemId, log) {
    return JSON.stringify([itemId, log.date, log.text]);
  }

  function logIdentityKey(itemId, id, log) {
    return JSON.stringify([id, logContentKey(itemId, log)]);
  }

  function indexImportLogs(state) {
    var ids = new Set(), contents = new Set(), identities = new Set();
    function remember(log) {
      ids.add(log.id);
      contents.add(logContentKey(log.itemId, log));
      identities.add(logIdentityKey(log.itemId, log.importedId || log.id, log));
    }
    state.logs.forEach(remember);
    return { ids: ids, contents: contents, identities: identities, remember: remember };
  }

  function appendStructuredLogs(state, item, entries, source, index, includeDuplicate) {
    entries.forEach(function (entry) {
      var repeated = entry.id ? index.identities.has(logIdentityKey(item.id, entry.id, entry))
        : index.contents.has(logContentKey(item.id, entry));
      if (repeated && !includeDuplicate) return;
      var saved = model.appendLog(state, item, entry.text, entry.date, source.id, 'import');
      if (entry.id && !index.ids.has(entry.id)) {
        saved.id = entry.id;
      } else {
        while (index.ids.has(saved.id)) saved.id = newLogId();
        if (entry.id) saved.importedId = entry.id;
      }
      if (entry.kind !== undefined) saved.kind = entry.kind;
      if (entry.at !== undefined) saved.at = entry.at;
      index.remember(saved);
    });
  }

  function appendStructuredComm(item, entries, source, includeDuplicate) {
    var existing = new Map();
    function key(entry) { return JSON.stringify([entry.date, entry.count]); }
    if (!includeDuplicate) {
      item.comm.forEach(function (entry) {
        var id = key(entry);
        existing.set(id, (existing.get(id) || 0) + 1);
      });
    }
    entries.forEach(function (entry) {
      var id = key(entry), remaining = existing.get(id) || 0;
      if (remaining) existing.set(id, remaining - 1);
      else item.comm.push({ date: entry.date, count: entry.count, sourceId: source.id });
    });
  }

  model.commitBatch = function (state, rows) {
    model.reviewImports(state, rows);
    var bad = rows.find(function (r) { return model.importAction(r) !== 'ignore' && r.review.error; });
    if (bad) return { error: bad.review.error };
    var sources = new Map(), res = { created: 0, updated: 0, ignored: 0, history: 0 };
    var allocateId = allocateImportIds(state, rows);
    var progress = rows.some(function (row) {
      return row.cand.structured && Array.isArray(row.cand.structured.logs);
    }) ? indexImportLogs(state) : null;
    rows.forEach(function (d) {
      if (!sources.has(d.meta)) sources.set(d.meta, newSource(d.meta || {}));
      var src = sources.get(d.meta), action = model.importAction(d);
      if (action === 'ignore') { res.ignored++; src.stats.ignored++; return; }
      var item = action === 'update' ? model.itemById(state, d.itemId) : null;
      var c = d.cand, date = c.date, data = c.structured;
      if (c.sourceRow) src.acceptedRows.push(c.sourceRow);
      /* 同一天有多条时，也不能未经确认重开本批刚刚关闭的事项。 */
      var history = item && (d.keepCurrentState || d.review.protect || !model.isOpen(item)) && !d.allowUpdate;
      if (item) {
        model.rememberItemOrigin(state, item);
        res.updated++;
        src.stats.updated++;
      } else {
        item = createdItem(state, c, allocateId(data), src);
        res.created++;
        src.stats.created++;
      }
      if (history) {
        res.history++;
      } else {
        var previousStatus = item.status;
        applyImportLabels(state.settings, item, d, action);
        if (data) applyStructuredFields(item, d, data);
        else if (d.nextStep) item.nextStep = d.nextStep;
        if (data && data.doneAt !== undefined) {
          item.doneAt = data.doneAt;
        } else if (!data || action === 'new' || item.status !== previousStatus) {
          if (item.status === '已完成') {
            if (!item.doneAt) item.doneAt = date;
          } else {
            item.doneAt = null;
          }
        }
      }
      item.sourceIds = item.sourceIds || [];
      if (item.sourceIds.indexOf(src.id) < 0) item.sourceIds.push(src.id);
      item.comm = item.comm || [];
      if (data && Array.isArray(data.comm)) appendStructuredComm(item, data.comm, src, d.includeDuplicate);
      else if (c.count > 0) item.comm.push({ date: date, count: c.count, sourceId: src.id });
      if (data && Array.isArray(data.logs)) {
        appendStructuredLogs(state, item, data.logs, src, progress, d.includeDuplicate);
      } else if (!data || c.summary) {
        var log = model.appendLog(state, item, progressText(c), date, src.id, 'import');
        if (progress) progress.remember(log);
      }
      if (!data || !history) {
        var last = latestDate(item);
        item.updatedAt = data && data.updatedAt ? data.updatedAt : date > last ? date : last;
      }
    });
    sources.forEach(function (src, meta) {
      if (!src.acceptedRows.length || (meta && meta.rowCount === src.acceptedRows.length)) delete src.acceptedRows;
      if (src.stats.created || src.stats.updated) state.sources.push(src);
    });
    return res;
  };

  /* 保留单文件入口，和多文件共用相同的校验、去重和保护。 */
  model.commit = function (state, meta, decisions) {
    return model.commitBatch(state, decisions.map(function (d) { return Object.assign({}, d, { meta: meta }); }));
  };
})(typeof window !== 'undefined' ? window : globalThis);
