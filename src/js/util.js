/* 通用工具：日期与周、字符串、DOM、文件。纯原生实现，不依赖第三方库。 */
(function (global) {
  'use strict';
  var VD = (global.VD = global.VD || {});
  var util = (VD.util = {});

  util.pad = function (n, w) {
    var s = String(n);
    w = w || 2;
    while (s.length < w) s = '0' + s;
    return s;
  };

  /* ---------- 日期与周：周一为每周第一天，周编号采用 ISO 周 ---------- */
  util.today = function () {
    var t = new Date();
    return new Date(t.getFullYear(), t.getMonth(), t.getDate());
  };
  util.nowKey = function () {
    return util.toDateKey(util.today());
  };
  util.parseDate = function (s) {
    if (s === null || s === undefined || s === '') return null;
    if (s instanceof Date) return isNaN(s.getTime()) ? null : new Date(s.getFullYear(), s.getMonth(), s.getDate());
    var m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?=$|[T\s]\d{1,2}:\d{2})/.exec(String(s).trim());
    if (!m) return null;
    var d = new Date(+m[1], +m[2] - 1, +m[3]);
    /* Date 自动把 2 月 30 日滚入 3 月。导入前要核对原来的年月日。 */
    return d.getFullYear() === +m[1] && d.getMonth() + 1 === +m[2] && d.getDate() === +m[3] ? d : null;
  };
  util.toDateKey = function (d) {
    return d.getFullYear() + '-' + util.pad(d.getMonth() + 1) + '-' + util.pad(d.getDate());
  };
  util.createdTimeLabel = function (item) {
    var original = item.createdAtTime;
    if (typeof original === 'string' && original) return original;
    if (typeof original === 'number') {
      var time = new Date(original);
      if (!isNaN(time.getTime())) return time.toISOString();
    }
    return item.createdAt || '';
  };
  util.addDays = function (d, n) {
    var x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    x.setDate(x.getDate() + n);
    return x;
  };
  util.dayDiff = function (fromKey, toKey) {
    var a = util.parseDate(fromKey), b = util.parseDate(toKey);
    if (!a || !b) return 0;
    return Math.round((b - a) / 86400000);
  };
  util.isoWeek = function (d) {
    var t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    var day = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - day);
    var yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
    return { year: t.getUTCFullYear(), week: Math.ceil(((t - yearStart) / 86400000 + 1) / 7) };
  };
  util.weekKey = function (d) {
    var w = util.isoWeek(d || util.today());
    return w.year + '-W' + util.pad(w.week);
  };
  util.weekStart = function (key) {
    var m = /^(\d{4})-W(\d{1,2})$/.exec(key);
    if (!m) return null;
    var jan4 = new Date(+m[1], 0, 4);
    return util.addDays(jan4, -((jan4.getDay() + 6) % 7) + (+m[2] - 1) * 7);
  };
  util.weekRange = function (key) {
    var s = util.weekStart(key);
    return s ? { start: s, end: util.addDays(s, 6) } : null;
  };
  util.weekLabel = function (key) {
    var r = util.weekRange(key);
    return r ? util.fmtMD(r.start) + ' ~ ' + util.fmtMD(r.end) : key;
  };
  util.fmtMD = function (d) {
    return (d.getMonth() + 1) + '月' + d.getDate() + '日';
  };
  util.weekShort = function (key) {
    var s = util.weekStart(key);
    return s ? (s.getMonth() + 1) + '/' + s.getDate() : key;
  };
  util.weeksBack = function (n, endKey) {
    var end = endKey || util.weekKey();
    var start = util.addDays(util.weekStart(end), -7 * (n - 1));
    var out = [];
    for (var i = 0; i < n; i++) out.push(util.weekKey(util.addDays(start, 7 * i)));
    return out;
  };
  util.inWeek = function (dateKey, week) {
    var d = util.parseDate(dateKey), s = util.weekStart(week);
    if (!d || !s) return false;
    var e = util.addDays(s, 7);
    return d >= s && d < e;
  };

  /* ---------- 月份与时期：月编号形如 2026-12。范围统一用 { start, end }，左闭右开 ---------- */
  util.monthKey = function (d) {
    var t = d || util.today();
    return t.getFullYear() + '-' + util.pad(t.getMonth() + 1);
  };
  util.monthStart = function (key) {
    var m = /^(\d{4})-(\d{1,2})$/.exec(String(key === null || key === undefined ? '' : key).trim());
    if (!m || +m[2] < 1 || +m[2] > 12) return null;
    return new Date(+m[1], +m[2] - 1, 1);
  };
  util.monthRange = function (key) {
    var s = util.monthStart(key);
    return s ? { start: s, end: new Date(s.getFullYear(), s.getMonth() + 1, 1) } : null;
  };
  util.monthLabel = function (key) {
    var s = util.monthStart(key);
    return s ? s.getFullYear() + '年' + (s.getMonth() + 1) + '月' : String(key);
  };
  util.shiftMonth = function (key, n) {
    var s = util.monthStart(key);
    return s ? util.monthKey(new Date(s.getFullYear(), s.getMonth() + n, 1)) : key;
  };
  /* 结束于 endKey（默认本月）的 n 个月，升序 */
  util.monthsBack = function (n, endKey) {
    var end = util.monthStart(endKey || util.monthKey()), out = [], i;
    if (!end) return out;
    for (i = n - 1; i >= 0; i--) out.push(util.monthKey(new Date(end.getFullYear(), end.getMonth() - i, 1)));
    return out;
  };
  util.yearKey = function (d) {
    return String((d || util.today()).getFullYear());
  };
  util.yearRange = function (key) {
    var m = /^(\d{4})$/.exec(String(key === null || key === undefined ? '' : key).trim());
    return m ? { start: new Date(+m[1], 0, 1), end: new Date(+m[1] + 1, 0, 1) } : null;
  };
  /* 时期：type 为 'month' 时 key 形如 '2026-12'，为 'year' 时形如 '2026'。写法不对时返回 null */
  util.period = function (type, key) {
    var r = type === 'year' ? util.yearRange(key) : util.monthRange(key);
    if (!r) return null;
    return {
      type: type, key: String(key),
      label: type === 'year' ? key + '年度' : util.monthLabel(key),
      start: r.start, end: r.end,
      startKey: util.toDateKey(r.start), endKey: util.toDateKey(r.end)
    };
  };
  util.periodKeyNow = function (type) {
    return type === 'year' ? util.yearKey() : util.monthKey();
  };
  util.shiftPeriod = function (type, key, n) {
    return type === 'year' ? String(+key + n) : util.shiftMonth(key, n);
  };
  /* 日期是否落在一个范围内。日期编号是定长的 YYYY-MM-DD，所以直接比字符串 */
  util.inRange = function (dateKey, range) {
    var k = dateKey === null || dateKey === undefined ? '' : String(dateKey);
    return !!k && k >= range.startKey && k < range.endKey;
  };

  /* ---------- 字符串 ---------- */
  util.esc = function (s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var PUNCT = /[\s\u2000-\u206f\u3000-\u303f\uff00-\uffef!-\/:-@\[-`{-~]/g;
  util.norm = function (s) {
    return String(s === null || s === undefined ? '' : s).toLowerCase().replace(PUNCT, '');
  };
  util.escapeRe = function (s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  };
  /* 事项编号归一：i3、i-3、I-0003 都认成 I-0003，不是编号就返回空 */
  util.normItemId = function (v) {
    var s = String(v === null || v === undefined ? '' : v).trim().toUpperCase().replace(/^I-?/, '');
    return /^\d{1,6}$/.test(s) ? 'I-' + util.pad(+s, 4) : '';
  };

  /* ---------- DOM ---------- */
  util.toast = function (msg) {
    var root = document.getElementById('toast-root');
    if (!root) return;
    var d = document.createElement('div');
    d.className = 'toast';
    d.textContent = msg;
    root.appendChild(d);
    setTimeout(function () { d.className = 'toast out'; }, 2200);
    setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, 2600);
  };

  /* ---------- 文件 ---------- */
  function saveBlob(name, blob) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 0);
  }
  util.download = function (name, text, mime) {
    saveBlob(name, new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' }));
  };
  /* 下载二进制内容。bin 是每个字符一个字节（取值 0 到 255）的字符串 */
  util.downloadBytes = function (name, bin, mime) {
    var n = bin.length, bytes = new Uint8Array(n), i;
    for (i = 0; i < n; i++) bytes[i] = bin.charCodeAt(i) & 0xff;
    saveBlob(name, new Blob([bytes], { type: mime || 'application/octet-stream' }));
  };
  util.readText = function (file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result)); };
      r.onerror = function () { reject(new Error('读取失败：' + file.name)); };
      r.readAsText(file, 'utf-8');
    });
  };
  util.toCSV = function (rows) {
    var body = rows.map(function (r) {
      return r.map(function (c) {
        var s = c === null || c === undefined ? '' : String(c);
        return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(',');
    }).join('\r\n');
    return '\ufeff' + body;
  };
  util.copyText = function (text, done) {
    function fallback() {
      var ta = document.createElement('textarea');
      var ok = false;
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (done) done(ok);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { if (done) done(true); }, fallback);
    } else {
      fallback();
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
