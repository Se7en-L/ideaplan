/* 输入文件解析：把爱工作生成的总结文件（JSON，或 Markdown / 纯文本兜底）解析成候选事项 */
(function (global) {
  'use strict';
  var VD = (global.VD = global.VD || {});
  var util = VD.util;
  var importer = (VD.importer = {});

  importer.FORMAT = 'iwork-summary';
  var TYPES = ['进展', '待办', '风险', '会议', '临时协调'];
  var TITLE_KEYS = ['title', '标题', '事项', '事项名称', 'name', 'subject'];
  var EVENT_DATE_KEYS = ['date', '日期', 'time', '时间', 'occurredAt'];
  var ITEM_ID_KEYS = ['id', '编号'];
  var ITEM_TARGET_KEYS = ['itemId', 'itemid', 'matchItemId', '事项编号', '事项ID'];
  var LOG_KEYS = ['logs', 'progressLogs', '进展记录'];
  var ITEM_DATES = [
    ['createdAt', ['createdAt', '创建时间', '创建日期']],
    ['updatedAt', ['updatedAt', '更新时间', '更新日期']],
    ['doneAt', ['doneAt', '完成时间', '完成日期']],
    ['dueDate', ['dueDate', '截止日期', '截止时间']]
  ];
  var ITEM_TEXT = [
    ['nextStep', ['nextStep', '下一步']],
    ['status', ['status', '状态']],
    ['directionId', ['directionId', '方向编号']],
    ['role', ['role', '角色']],
    ['category', ['category', '类别', '分类']],
    ['owner', ['owner', '负责人']],
    ['valueTech', ['valueTech', '科技价值']],
    ['valueBiz', ['valueBiz', '业务增量']]
  ];

  function own(obj, key) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }
  function record(obj) {
    return obj && typeof obj === 'object' && !Array.isArray(obj);
  }
  function supplied(obj, keys) {
    return keys.find(function (k) { return own(obj, k); });
  }

  function pick(obj, keys) {
    for (var i = 0; i < keys.length; i++) {
      if (obj && obj[keys[i]] !== undefined && obj[keys[i]] !== null && obj[keys[i]] !== '') return obj[keys[i]];
    }
    return null;
  }
  function text(v) {
    if (v === null || v === undefined) return '';
    if (Array.isArray(v)) return v.map(text).join('、');
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v).trim();
  }
  function num(v) {
    var n = parseFloat(v);
    return isNaN(n) ? 0 : Math.max(0, Math.round(n));
  }
  function dateKey(v) {
    var d = util.parseDate(v);
    return d ? util.toDateKey(d) : '';
  }

  /* 事项日期供现有报表使用，带时间的创建值有单独字段保留。 */
  function structuredDate(value) {
    if (typeof value === 'number' && Number.isSafeInteger(value)) {
      var date = dateKey(new Date(value));
      return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '';
    }
    if (typeof value !== 'string') return '';
    var m = /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):?(\d{2}))?)?$/.exec(value.trim());
    if (!m || +m[1] >= 24 || +m[2] >= 60 || +m[3] >= 60 || +m[4] >= 24 || +m[5] >= 60) return '';
    return dateKey(value);
  }

  function requireDate(value, path) {
    var date = structuredDate(value);
    if (!date) throw new Error(path + '日期无效');
    return date;
  }

  function requireString(value, path, allowEmpty) {
    if (allowEmpty && value === null) return '';
    if (typeof value !== 'string' || (!allowEmpty && !value.trim())) {
      throw new Error(path + '应为' + (allowEmpty ? '文字' : '非空文字'));
    }
    return value;
  }

  function idText(value, path) {
    if (Number.isSafeInteger(value)) return String(value);
    return requireString(value, path, false).trim();
  }

  function nativeItemId(value) {
    var id = util.normItemId(value);
    if (id && id !== 'I-0000') return id;
    /* 合法的工作台编号也可能超过六位。 */
    if (/^I-\d{4,}$/.test(value)) {
      var n = Number(value.slice(2));
      if (n > 0 && n < Number.MAX_SAFE_INTEGER && Number.isSafeInteger(n) && util.pad(n, 4) === value.slice(2)) return value;
    }
    return '';
  }

  function itemReference(value) {
    return nativeItemId(value) || value;
  }

  function readLog(raw, path) {
    if (!record(raw)) throw new Error(path + '应为含日期和内容的对象');
    var date = supplied(raw, ['date', '日期', '时间', '记录时间']);
    var body = supplied(raw, ['text', '内容', '进展', '说明']);
    var id = supplied(raw, ['id', '记录编号']);
    var value = date ? raw[date] : null;
    var log = { date: requireDate(value, path + '的'), text: requireString(body ? raw[body] : null, path + '的内容', false) };
    if (id) log.id = idText(raw[id], path + '的编号');
    if (own(raw, 'at')) {
      var at = raw.at;
      if (typeof at === 'string' && structuredDate(at)) at = Date.parse(at);
      if (!Number.isSafeInteger(at) || !structuredDate(at)) throw new Error(path + '的记录时间 at 无效');
      log.at = at;
    } else if (typeof value === 'number') {
      log.at = value;
    } else if (/[T ]\d{1,2}:/.test(value)) {
      var timestamp = Date.parse(value);
      if (Number.isSafeInteger(timestamp)) log.at = timestamp;
    }
    if (own(raw, 'kind')) {
      if (raw.kind !== 'import' && raw.kind !== 'manual') throw new Error(path + '的类型 kind 须为 import 或 manual');
      log.kind = raw.kind;
    }
    return log;
  }

  function readOrigin(raw, path) {
    if (!record(raw)) throw new Error(path + '应为含 date、basis 和 sourceName 的对象');
    return {
      date: requireDate(raw.date, path + '的'),
      basis: requireString(raw.basis, path + '的依据', false),
      sourceName: own(raw, 'sourceName') ? requireString(raw.sourceName, path + '的文件名', true) : ''
    };
  }

  function readComm(raw, path) {
    if (!Array.isArray(raw)) throw new Error(path + '应为数组');
    return raw.map(function (row, i) {
      var label = path + '第 ' + (i + 1) + ' 条';
      if (!record(row) || !Number.isSafeInteger(row.count) || row.count < 0) {
        throw new Error(label + '的沟通量 count 须为非负整数');
      }
      return { date: requireDate(row.date, label + '的'), count: row.count };
    });
  }

  function readStructured(raw, path) {
    var item = {}, idKey = supplied(raw, ITEM_ID_KEYS);
    if (idKey) item.id = idText(raw[idKey], path + '的编号');
    ITEM_DATES.forEach(function (field) {
      var key = supplied(raw, field[1]);
      if (!key) return;
      var value = raw[key], name = field[0];
      if ((name === 'doneAt' || name === 'dueDate') && (value === null || value === '')) {
        item[name] = name === 'doneAt' ? null : '';
      } else {
        item[name] = requireDate(value, path + '的 ' + key + ' ');
        if (name === 'createdAt' && (typeof value === 'number' || /[T ]\d{1,2}:/.test(value))) item.createdAtTime = value;
      }
    });
    if (own(raw, 'createdAtTime')) {
      var timeDate = requireDate(raw.createdAtTime, path + '的创建时间 ');
      item.createdAtTime = raw.createdAtTime;
      if (!item.createdAt) item.createdAt = timeDate;
    }
    ITEM_TEXT.forEach(function (field) {
      var key = supplied(raw, field[1]);
      if (key) {
        var optionalText = ['nextStep', 'owner', 'valueTech', 'valueBiz'].indexOf(field[0]) >= 0;
        item[field[0]] = requireString(raw[key], path + '的 ' + key + ' ', optionalText);
      }
    });
    if (own(raw, 'origin')) item.origin = readOrigin(raw.origin, path + '的归属信息');
    if (own(raw, 'comm')) item.comm = readComm(raw.comm, path + '的沟通记录');
    var logsKey = supplied(raw, LOG_KEYS);
    if (logsKey) {
      var logs = raw[logsKey];
      if (!Array.isArray(logs)) throw new Error(path + '的进展记录应为数组');
      item.logs = logs.map(function (log, i) { return readLog(log, path + '的第 ' + (i + 1) + ' 条进展'); });
    }
    return Object.keys(item).length ? item : null;
  }

  function attachTopLogs(data, byId) {
    var logsKey = supplied(data, LOG_KEYS);
    if (!logsKey) return;
    if (!Array.isArray(data[logsKey])) throw new Error('文件顶层的进展记录应为数组');
    data[logsKey].forEach(function (raw, i) {
      var path = '顶层第 ' + (i + 1) + ' 条进展';
      var idKey = supplied(raw, ITEM_TARGET_KEYS);
      if (!idKey) throw new Error(path + '缺少关联事项编号 itemId');
      var id = idText(raw[idKey], path + '的关联事项编号');
      var holder = byId[itemReference(id)];
      if (!holder) throw new Error(path + (holder === null ? '的关联事项编号不唯一 ' : '找不到关联事项 ') + id);
      var item = holder.item || (holder.item = {});
      if (!item.logs) item.logs = [];
      item.logs.push(readLog(raw, path));
    });
  }

  /* 缺日期可用导入日，填错日期则保留原文，等用户逐行修正。 */
  function setDate(c, value) {
    var raw = text(value);
    c.missingDate = !raw;
    c.date = raw ? dateKey(raw) : util.nowKey();
    c.invalidDate = c.date ? '' : raw;
    return c;
  }

  /* 一条原始记录 → 候选事项。字段名做了兼容，中英文都可以 */
  function toCandidate(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var title = text(pick(raw, TITLE_KEYS));
    var summary = text(pick(raw, ['summary', '摘要', '内容', '描述', 'detail', 'desc']));
    if (!title && summary) title = summary.length > 30 ? summary.slice(0, 30) + '…' : summary;
    if (!title) return null;
    var channels = Array.isArray(raw.channels) ? raw.channels : [];
    var email = 0, im = 0;
    channels.forEach(function (c) {
      var n = num(c && c.count);
      if (c && /mail|邮件/i.test(text(c.type))) email += n;
      else im += n;
    });
    if (!channels.length) {
      email = num(pick(raw, ['emailCount', 'email_count', '邮件数']));
      im = num(pick(raw, ['imCount', 'msgCount', 'messageCount', 'message_count', '消息数']));
    }
    var count = email + im || num(pick(raw, ['count', '数量']));
    var type = text(pick(raw, ['type', '类型', 'kind']));
    return setDate({
      title: title,
      summary: summary,
      type: type,
      todo: text(pick(raw, ['todo', '待办', '下一步', 'nextStep', 'action'])),
      itemId: util.normItemId(pick(raw, ITEM_TARGET_KEYS)),
      people: Array.isArray(raw.people) ? raw.people.map(text).filter(Boolean) : [],
      email: email,
      im: im,
      count: count
    }, pick(raw, EVENT_DATE_KEYS));
  }

  function finishStructured(holder) {
    var c = holder.candidate, item = holder.item;
    if (!item) return c;
    c.structured = item;
    var titleKey = supplied(holder.raw, TITLE_KEYS);
    if (titleKey && holder.raw[titleKey] != null && holder.raw[titleKey] !== '') {
      item.title = requireString(holder.raw[titleKey], holder.path + '的标题', false).trim();
    }
    if (own(item, 'nextStep')) c.todo = item.nextStep;
    var target = pick(holder.raw, ITEM_TARGET_KEYS);
    if (!item.id && target !== null) item.id = idText(target, holder.path + '的事项编号');
    c.itemId = target === null ? nativeItemId(item.id || '') : nativeItemId(String(target));
    var logDate = (item.logs || []).reduce(function (latest, log) {
      return log.date > latest ? log.date : latest;
    }, '');
    var event = pick(holder.raw, EVENT_DATE_KEYS);
    var date = event === null ? item.updatedAt || logDate || item.doneAt || item.createdAt
      : requireDate(event, holder.path + '的业务');
    return setDate(c, date);
  }

  function parseJSON(text, fileName) {
    var data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return { ok: false, error: 'JSON 格式有误：' + e.message };
    }
    if (record(data) && own(data, 'items') && own(data, 'settings')) {
      return { ok: false, backup: true, error: '这是工作台备份，请用“设置 → 导入备份”完整恢复数据' };
    }
    var list = null;
    if (Array.isArray(data)) list = data;
    else if (data && Array.isArray(data.items)) list = data.items;
    else if (data && Array.isArray(data.matters)) list = data.matters;
    if (!list) return { ok: false, error: '没有找到事项列表（应为 items 数组）' };
    var cands, skipped = 0;
    try {
      var byId = Object.create(null), declaredIds = Object.create(null), holders = [];
      list.forEach(function (raw, i) {
        var path = '第 ' + (i + 1) + ' 条事项';
        var item = readStructured(raw, path), c = toCandidate(raw);
        if (!c) {
          if (item) throw new Error(path + '缺少标题');
          skipped++;
          return;
        }
        var holder = { raw: raw, candidate: c, item: item, path: path };
        holders.push(holder);
        var id = item && item.id;
        if (id) {
          var normalized = itemReference(id);
          if (declaredIds[normalized]) throw new Error(path + '的编号重复 ' + id);
          declaredIds[normalized] = true;
        } else if (item || supplied(data, LOG_KEYS)) {
          var key = supplied(raw, ITEM_TARGET_KEYS);
          if (key) id = idText(raw[key], path + '的事项编号');
        }
        if (id) {
          var ref = itemReference(id);
          byId[ref] = own(byId, ref) ? null : holder;
        }
      });
      attachTopLogs(data, byId);
      cands = holders.map(finishStructured);
    } catch (e) {
      return { ok: false, error: e.message };
    }
    var period = (data && data.period) || {};
    var src = (data && data.source) || {};
    return {
      ok: true,
      kind: 'json',
      meta: {
        name: fileName,
        format: (data && data.format) || '',
        version: (data && data.version) || '',
        generatedAt: (data && data.generatedAt) || null,
        fileCreatedAt: structuredDate(data && data.createdAt),
        periodFrom: dateKey(period.from),
        periodTo: dateKey(period.to),
        email: num(src.email),
        im: num(src.im)
      },
      candidates: cands,
      skipped: skipped
    };
  }

  var DATE_RE = /^\d{4}[-/.]\d+[-/.]\d+$/;
  var LIST_RE = /^(?:[-*•·]|\d{1,3}[.、)）])\s*(.*)$/;
  var ITEM_ID_RE = /^[iI]-?\d{1,6}$/;

  /* 文本行格式：标题 | 日期 | 类型 | 摘要 | 待办。分隔符也可以是全角竖线或 Tab */
  function lineToCandidate(body) {
    var fields = body.split(/\s*[|｜\t]\s*/).map(function (x) { return x.trim(); }).filter(Boolean);
    var c = setDate({ title: fields.shift() || '', summary: '', todo: '', type: '', itemId: '', people: [], email: 0, im: 0, count: 0 });
    var hasDate = false;
    fields.forEach(function (f) {
      if (!hasDate && DATE_RE.test(f)) { setDate(c, f); hasDate = true; return; }
      if (!c.itemId && ITEM_ID_RE.test(f)) { c.itemId = util.normItemId(f); return; }
      if (!c.type && TYPES.indexOf(f) >= 0) { c.type = f; return; }
      if (!c.summary) { c.summary = f; return; }
      c.todo = c.todo ? c.todo + '；' + f : f;
    });
    if (!fields.length) {
      var m = /^([^：:]{2,40})[：:]\s*(.+)$/.exec(c.title);
      if (m) { c.title = m[1].trim(); c.summary = m[2].trim(); }
    }
    return c.title ? c : null;
  }

  function parseText(text, fileName) {
    var lines = text.split(/\r?\n/);
    var cands = [], skipped = 0, email = 0, im = 0;
    var meta = { name: fileName, format: 'text', version: '', generatedAt: null, periodFrom: '', periodTo: '', email: 0, im: 0 };
    lines.forEach(function (line) {
      var s = line.trim();
      if (!s) return;
      var isItem = LIST_RE.test(s);
      if (!isItem) {
        var em = /邮件\s*(\d+)/.exec(s), ms = /消息\s*(\d+)/.exec(s);
        if (em) email = num(em[1]);
        if (ms) im = num(ms[1]);
        var pr = /(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})\s*[~至到]\s*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/.exec(s);
        if (pr) { meta.periodFrom = dateKey(pr[1]); meta.periodTo = dateKey(pr[2]); }
        return;
      }
      var body = LIST_RE.exec(s)[1]
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/\[(.+?)\]\([^)]*\)/g, '$1')
        .replace(/`/g, '')
        .trim();
      var c = body ? lineToCandidate(body) : null;
      if (c) cands.push(c);
      else skipped++;
    });
    meta.email = email;
    meta.im = im;
    return { ok: true, kind: 'text', meta: meta, candidates: cands, skipped: skipped };
  }

  /* 离线版也能同步计算。指纹仅用于提示重复，不承担完整性校验。 */
  function fingerprint(t) {
    var a = 2166136261, b = 5381;
    for (var i = 0; i < t.length; i++) {
      var x = t.charCodeAt(i);
      a = Math.imul(a ^ x, 16777619);
      b = Math.imul(b, 33) ^ x;
    }
    return [t.length, a >>> 0, b >>> 0].join('-');
  }

  importer.parse = function (text, fileName, lastModified) {
    var t = String(text || '').replace(/^\ufeff/, '').trim();
    if (!t) return { ok: false, error: '文件是空的' };
    var result = t.charAt(0) === '{' || t.charAt(0) === '[' ? parseJSON(t, fileName) : parseText(t, fileName);
    if (result.ok) {
      result.meta.kind = result.kind;
      result.meta.fingerprint = fingerprint(t.replace(/\r\n?/g, '\n'));
      result.meta.rowCount = result.candidates.length;
      /* 浏览器只提供最后修改时间，归属判断也保留这个区别。 */
      if (Number.isFinite(lastModified) && lastModified > 0) {
        var modifiedDate = dateKey(new Date(lastModified));
        if (modifiedDate) result.meta.fileModifiedAt = modifiedDate;
      }
      result.candidates.forEach(function (c, i) { c.sourceRow = i + 1; });
    }
    return result;
  };
})(typeof window !== 'undefined' ? window : globalThis);
