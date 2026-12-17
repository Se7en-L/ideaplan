/* 存储：整个工作台的状态是一个 JSON 对象，可以导出成文件、再导入回来。
   双击打开时它存在浏览器本地；由本地数据服务打开时，同步层（sync.js）会把每次改动写进数据文件，浏览器里只留一份副本 */
(function (global) {
  'use strict';
  var VD = (global.VD = global.VD || {});
  var util = VD.util;
  var model = VD.model;
  var KEY = 'vd.workbench.v1';
  var store = (VD.store = { state: null, available: true, KEY: KEY });

  function clone(v) { return JSON.parse(JSON.stringify(v)); }
  function object(v) { return v && typeof v === 'object' && !Array.isArray(v); }
  function dateValid(value) {
    var date = typeof value === 'string' && util.parseDate(value);
    return date && util.toDateKey(date) === value;
  }

  function blank() {
    return {
      version: 1,
      seq: 0,
      demo: false,
      createdAt: Date.now(),
      settings: model.defaultSettings(),
      items: [],
      logs: [],
      investments: [],
      sources: []
    };
  }

  /* 兼容旧版本的数据和缺字段的数据。每次加载、每次导入备份都会过一遍 */
  function normalize(state) {
    var defs = model.defaultSettings();
    ['items', 'logs', 'investments', 'sources'].forEach(function (k) {
      if (!Array.isArray(state[k])) state[k] = [];
    });
    if (!Number.isSafeInteger(state.seq) || state.seq < 0 || state.seq >= Number.MAX_SAFE_INTEGER) state.seq = 0;
    if (!object(state.settings)) state.settings = {};
    if (!Array.isArray(state.settings.directions) || !state.settings.directions.length) {
      state.settings.directions = defs.directions;
    }
    var s = state.settings;
    if (!Array.isArray(s.roles) || !s.roles.length) s.roles = defs.roles;
    if (!Array.isArray(s.statuses) || !s.statuses.length) s.statuses = defs.statuses;
    if (!Number.isFinite(s.targetShare) || s.targetShare < 0 || s.targetShare > 100) s.targetShare = defs.targetShare;
    if (state.version === undefined) state.version = 1;

    /* 类别：1.0 版是字符串数组，现在每一项带关键词等设置。按默认顺序排列，因为排在前面的优先匹配 */
    if (!Array.isArray(s.categories) || !s.categories.length) s.categories = clone(defs.categories);
    if (typeof s.categories[0] === 'string') {
      var names = s.categories;
      s.categories = defs.categories.filter(function (c) { return names.indexOf(c.name) >= 0; }).map(clone)
        .concat(names.filter(function (n) {
          return !defs.categories.some(function (c) { return c.name === n; });
        }).map(function (n) { return { name: n, keywords: [], types: [], support: false }; }));
    }
    s.categories.forEach(function (c) {
      if (!Array.isArray(c.keywords)) c.keywords = [];
      if (!Array.isArray(c.types)) c.types = [];
      c.support = !!c.support;
    });
    /* 默认类别：原来的设置还有效就保留；没有设置或已失效时，优先用内置的默认类别 */
    function pickDefault(current, preferred, fallback) {
      if (model.categoryByName(s, current)) return current;
      if (model.categoryByName(s, preferred)) return preferred;
      return fallback;
    }
    s.defaultCategoryStrategic = pickDefault(
      s.defaultCategoryStrategic, defs.defaultCategoryStrategic, s.categories[s.categories.length - 1].name);
    s.defaultCategoryOther = pickDefault(
      s.defaultCategoryOther, defs.defaultCategoryOther,
      (s.categories.filter(function (c) { return c.support; })[0] || s.categories[0]).name);

    /* 方向：1.0 版没有兜底标记，给原来的"非战略"补上 */
    if (!s.directions.some(function (d) { return d.fallback; })) {
      var fb = s.directions.filter(function (d) { return !d.strategic; })[0] || s.directions[s.directions.length - 1];
      fb.fallback = true;
    }
    s.directions.forEach(function (d) {
      if (!Array.isArray(d.keywords)) d.keywords = [];
      if (d.fallback) d.strategic = false;
    });

    /* 事项指向了不存在的方向或类别时（例如手工改过数据），退回兜底方向和默认类别 */
    var ids = Object.create(null), fbId = model.fallbackDir(s).id;
    var sourcesById, logsByItem;
    s.directions.forEach(function (d) { ids[d.id] = 1; });
    state.items.forEach(function (it) {
      var match = /^I-(\d+)$/.exec(it.id);
      if (match) state.seq = Math.max(state.seq, +match[1]);
      if (!Array.isArray(it.comm)) it.comm = [];
      if (!Array.isArray(it.sourceIds)) it.sourceIds = [];
      if (!ids[it.directionId]) it.directionId = fbId;
      if (!model.categoryByName(s, it.category)) it.category = s.defaultCategoryOther;
      if (!it.origin && it.sourceIds.length && !sourcesById) {
        sourcesById = model.indexSources(state);
        logsByItem = model.indexLogs(state);
      }
      model.rememberItemOrigin(state, it, sourcesById, logsByItem);
    });
    return state;
  }

  function checkState(state) {
    if (!object(state) || !object(state.settings) || !Array.isArray(state.items)) {
      throw new Error('需要 settings 对象和 items 数组');
    }
    if (state.version !== undefined && state.version !== 1) throw new Error('不支持数据版本 ' + state.version);
    var ids = Object.create(null);
    var dates = ['createdAt', 'updatedAt', 'doneAt', 'dueDate'];
    state.items.forEach(function (item, index) {
      var number = object(item) && typeof item.id === 'string' && /^I-\d{4,}$/.test(item.id) && +item.id.slice(2);
      if (!Number.isSafeInteger(number) || number <= 0 || number >= Number.MAX_SAFE_INTEGER ||
          item.id !== 'I-' + util.pad(number, 4)) {
        throw new Error('第 ' + (index + 1) + ' 条事项的编号无效');
      }
      if (ids[item.id]) throw new Error('事项编号重复 ' + item.id);
      ids[item.id] = true;
      dates.forEach(function (key) {
        if (item[key] != null && item[key] !== '' && !dateValid(item[key])) throw new Error(item.id + ' 的日期无效（' + key + '）');
      });
      if (item.origin !== undefined && (!object(item.origin) || !dateValid(item.origin.date) ||
          typeof item.origin.basis !== 'string' || typeof item.origin.sourceName !== 'string')) {
        throw new Error(item.id + ' 的归属日期或来源无效');
      }
      if (item.comm !== undefined && (!Array.isArray(item.comm) || item.comm.some(function (entry) {
        return !object(entry) || !dateValid(entry.date);
      }))) throw new Error(item.id + ' 的沟通记录无效');
      if (item.sourceIds !== undefined && !Array.isArray(item.sourceIds)) throw new Error(item.id + ' 的来源列表无效');
    });
    ['logs', 'sources', 'investments'].forEach(function (key) {
      var rows = state[key];
      if (rows !== undefined && (!Array.isArray(rows) || rows.some(function (row) { return !object(row); }))) {
        throw new Error('数据列表无效（' + key + '）');
      }
    });
    (state.logs || []).forEach(function (log, index) {
      if (!ids[log.itemId]) throw new Error('第 ' + (index + 1) + ' 条进展关联的事项不存在');
      if (!dateValid(log.date)) throw new Error('第 ' + (index + 1) + ' 条进展的日期无效');
    });
    var weeks = Object.create(null);
    (state.investments || []).forEach(function (iv) {
      var start = typeof iv.week === 'string' && util.weekStart(iv.week);
      if (!start || util.weekKey(start) !== iv.week || weeks[iv.week]) throw new Error('复盘周无效或重复（' + iv.week + '）');
      weeks[iv.week] = true;
      if (!object(iv.shares)) throw new Error(iv.week + ' 的投入比例无效');
      var total = 0;
      Object.keys(iv.shares).forEach(function (id) {
        var share = iv.shares[id];
        if (!Number.isInteger(share) || share < 0 || share > 100) throw new Error(iv.week + ' 的投入比例无效');
        total += share;
      });
      if (total !== 100) throw new Error(iv.week + ' 的投入比例合计须为 100%');
    });
    var settings = state.settings;
    if (settings.directions !== undefined) {
      if (!Array.isArray(settings.directions)) throw new Error('方向列表无效');
      var directions = Object.create(null);
      settings.directions.forEach(function (dir) {
        if (!object(dir) || typeof dir.id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(dir.id) || directions[dir.id]) {
          throw new Error('方向编号无效或重复');
        }
        directions[dir.id] = true;
      });
    }
    if (settings.categories !== undefined && (!Array.isArray(settings.categories) || !(
      settings.categories.every(function (cat) { return typeof cat === 'string' && cat; }) ||
      settings.categories.every(function (cat) { return object(cat) && typeof cat.name === 'string' && cat.name; })
    ))) throw new Error('类别列表无效');
  }

  /* 初始化。数据在文件里时要先向本地数据服务加载，可能要等一会儿，所以加载完才调 done */
  store.init = function (done) {
    done = done || function () {};
    if (VD.sync) return VD.sync.init(done);
    initLocal();
    done();
  };
  store.initLocal = initLocal;

  /* 数据存在浏览器里时的初始化 */
  function initLocal() {
    var raw = null, parsed = null;
    try { raw = global.localStorage.getItem(KEY); } catch (e) { store.available = false; }
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        parsed = null;
      }
    }
    if (parsed && object(parsed.settings) && Array.isArray(parsed.items)) {
      store.state = normalize(parsed);
    } else {
      store.state = blank();
      if (VD.demo) VD.demo.seed(store.state);
    }
    store.save();
  }

  /* 用一份数据（或者空白的初始数据）替换当前状态。noDemo 为 true 时，空白不放演示数据 */
  store.adopt = function (state, noDemo) {
    if (state) {
      store.state = normalize(state);
    } else {
      store.state = blank();
      if (!noDemo && VD.demo) VD.demo.seed(store.state);
    }
    store.save();
  };

  store.save = function () {
    if (!store.state) return;
    /* 浏览器里始终留一份最新的副本：数据在文件里时，它是断线期间的缓冲 */
    try {
      global.localStorage.setItem(KEY, JSON.stringify(store.state));
      store.available = true;
    } catch (e) {
      store.available = false;
    }
    if (VD.sync) VD.sync.markDirty();
  };

  store.exportJSON = function () {
    return JSON.stringify(store.state, null, 2);
  };

  /* 先用独立对象校验和升级，确认备份后才替换台账 */
  store.prepareImportJSON = function (text) {
    var parsed;
    try {
      parsed = JSON.parse(String(text).replace(/^\ufeff/, ''));
    } catch (e) {
      return { ok: false, error: '不是有效的 JSON：' + e.message };
    }
    try {
      checkState(parsed);
      return { ok: true, state: normalize(parsed) };
    } catch (e) {
      return { ok: false, error: '备份校验失败：' + e.message };
    }
  };
  store.importJSON = function (text) {
    var result = store.prepareImportJSON(text);
    if (!result.ok) return result;
    store.adopt(result.state);
    return { ok: true };
  };

  /* withDemo 为 true 时载入演示数据，否则得到一份空白工作台 */
  store.reset = function (withDemo, keepSettings) {
    var settings = keepSettings && store.state && store.state.settings;
    store.state = blank();
    if (settings) store.state.settings = settings;
    if (withDemo && VD.demo) VD.demo.seed(store.state);
    store.save();
  };

  /* 保留业务记录，把已无对应方向或类别的事项转到默认位置 */
  store.restoreDefaultSettings = function () {
    var state = store.state;
    var defaults = model.defaultSettings();
    var fallback = model.fallbackDir(defaults).id;
    state.investments.forEach(function (iv) {
      var shares = {};
      Object.keys(iv.shares).forEach(function (id) {
        var target = model.dirById(defaults, id) ? id : fallback;
        shares[target] = (shares[target] || 0) + iv.shares[id];
      });
      iv.shares = shares;
    });
    state.settings = defaults;
    normalize(state);
    store.save();
  };
})(typeof window !== 'undefined' ? window : globalThis);
