/* 输入文件解析：把爱工作生成的总结文件（JSON，或 Markdown / 纯文本兜底）解析成候选事项 */
(function (global) {
  'use strict';
  var VD = (global.VD = global.VD || {});
  var util = VD.util;
  var importer = (VD.importer = {});

  importer.FORMAT = 'iwork-summary';
  var TYPES = ['进展', '待办', '风险', '会议', '临时协调'];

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
    var title = text(pick(raw, ['title', '标题', '事项', '事项名称', 'name', 'subject']));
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
      itemId: util.normItemId(pick(raw, ['itemId', 'itemid', 'matchItemId', '事项编号', '事项ID'])),
      people: Array.isArray(raw.people) ? raw.people.map(text).filter(Boolean) : [],
      email: email,
      im: im,
      count: count
    }, pick(raw, ['date', '日期', 'time', '时间', 'occurredAt']));
  }

  function parseJSON(text, fileName) {
    var data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return { ok: false, error: 'JSON 格式有误：' + e.message };
    }
    var list = null;
    if (Array.isArray(data)) list = data;
    else if (data && Array.isArray(data.items)) list = data.items;
    else if (data && Array.isArray(data.matters)) list = data.matters;
    if (!list) return { ok: false, error: '没有找到事项列表（应为 items 数组）' };
    var cands = [], skipped = 0;
    list.forEach(function (raw) {
      var c = toCandidate(raw);
      if (c) cands.push(c);
      else skipped++;
    });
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

  importer.parse = function (text, fileName) {
    var t = String(text || '').replace(/^\ufeff/, '').trim();
    if (!t) return { ok: false, error: '文件是空的' };
    var result = t.charAt(0) === '{' || t.charAt(0) === '[' ? parseJSON(t, fileName) : parseText(t, fileName);
    if (result.ok) {
      result.meta.kind = result.kind;
      result.meta.fingerprint = fingerprint(t.replace(/\r\n?/g, '\n'));
      result.meta.rowCount = result.candidates.length;
      result.candidates.forEach(function (c, i) { c.sourceRow = i + 1; });
    }
    return result;
  };
})(typeof window !== 'undefined' ? window : globalThis);
