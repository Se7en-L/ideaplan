/* 不依赖任何库的 Excel（.xlsx）写出。xlsx 本质上是一个 zip 包，里面是几个 XML 文件。
   这里的 zip 用"只存储、不压缩"的写法，Excel、WPS 和各种解压工具都认。
   只支持文字和数字两种单元格、加粗表头、自动列宽、冻结首行，不做颜色和图表。

   用法：VD.xlsx.build([{ name: '工作表名', columns: ['列1', '列2'], rows: [['a', 1], ['b', 2]] }])
   返回二进制字符串（每个字符一个字节），交给 util.downloadBytes 保存 */
(function (global) {
  'use strict';
  var VD = (global.VD = global.VD || {});
  var xlsx = (VD.xlsx = {});

  var MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  var REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  var XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

  /* ---------- zip ---------- */

  var CRC = (function () {
    var t = [], n, k, c;
    for (n = 0; n < 256; n++) {
      c = n;
      for (k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function u16(n) { return String.fromCharCode(n & 255, (n >> 8) & 255); }
  function u32(n) { return String.fromCharCode(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255); }

  /* 文字转成 UTF-8 字节（每个字符一个字节）。分段拼，免得一次传的参数太多 */
  function utf8(s) {
    var out = [], buf = [], i, c;
    function push(code) {
      buf.push(code);
      if (buf.length >= 32768) { out.push(String.fromCharCode.apply(null, buf)); buf = []; }
    }
    s = String(s);
    for (i = 0; i < s.length; i++) {
      c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        c = 0x10000 + ((c - 0xd800) << 10) + (s.charCodeAt(i + 1) - 0xdc00);
        i++;
      }
      if (c < 0x80) push(c);
      else if (c < 0x800) { push(0xc0 | (c >> 6)); push(0x80 | (c & 63)); }
      else if (c < 0x10000) { push(0xe0 | (c >> 12)); push(0x80 | ((c >> 6) & 63)); push(0x80 | (c & 63)); }
      else { push(0xf0 | (c >> 18)); push(0x80 | ((c >> 12) & 63)); push(0x80 | ((c >> 6) & 63)); push(0x80 | (c & 63)); }
    }
    out.push(String.fromCharCode.apply(null, buf));
    return out.join('');
  }
  function crc32(bin) {
    var c = 0xffffffff, i;
    for (i = 0; i < bin.length; i++) c = CRC[(c ^ bin.charCodeAt(i)) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  /* zip 里的时间戳：统一用生成的那一刻 */
  function stamp() {
    var d = new Date();
    return {
      time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
      date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
    };
  }

  function zip(entries) {
    var local = [], central = [], offset = 0, st = stamp();
    entries.forEach(function (e) {
      var name = utf8(e.name), data = utf8(e.data), crc = crc32(data);
      var lh = u32(0x04034b50) + u16(20) + u16(0) + u16(0) + u16(st.time) + u16(st.date)
        + u32(crc) + u32(data.length) + u32(data.length) + u16(name.length) + u16(0);
      local.push(lh, name, data);
      central.push(u32(0x02014b50) + u16(20) + u16(20) + u16(0) + u16(0) + u16(st.time) + u16(st.date)
        + u32(crc) + u32(data.length) + u32(data.length) + u16(name.length) + u16(0) + u16(0) + u16(0) + u16(0) + u32(0) + u32(offset));
      central.push(name);
      offset += lh.length + name.length + data.length;
    });
    var cd = central.join('');
    return local.join('') + cd
      + u32(0x06054b50) + u16(0) + u16(0) + u16(entries.length) + u16(entries.length) + u32(cd.length) + u32(offset) + u16(0);
  }

  /* ---------- XML ---------- */

  /* XML 里不能出现的控制字符直接去掉；换行写成字符引用，Excel 才会保留 */
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '').replace(/\n/g, '&#10;');
  }

  /* 第 i 列的列名：0 → A，25 → Z，26 → AA */
  function colName(i) {
    var s = '', n = i + 1, m;
    while (n > 0) {
      m = (n - 1) % 26;
      s = String.fromCharCode(65 + m) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }
  /* 显示宽度：中文等全角字符算 2 */
  function width(s) {
    var w = 0, i;
    s = String(s === null || s === undefined ? '' : s);
    for (i = 0; i < s.length; i++) w += s.charCodeAt(i) > 0x2e80 ? 2 : 1;
    return w;
  }

  function sheetXml(sheet) {
    var cols = sheet.columns || [], rows = sheet.rows || [], widths = [], parts = [], r, c;
    for (c = 0; c < cols.length; c++) widths[c] = width(cols[c]);
    for (r = 0; r < rows.length; r++) {
      for (c = 0; c < cols.length; c++) {
        if (widths[c] < width(rows[r][c])) widths[c] = width(rows[r][c]);
      }
    }
    function cell(ref, v, bold) {
      var style = bold ? ' s="1"' : '';
      if (v === null || v === undefined || v === '') return '';
      if (typeof v === 'number' && isFinite(v)) return '<c r="' + ref + '"' + style + '><v>' + v + '</v></c>';
      return '<c r="' + ref + '" t="inlineStr"' + style + '><is><t xml:space="preserve">' + esc(v) + '</t></is></c>';
    }
    parts.push('<row r="1">' + cols.map(function (h, i) { return cell(colName(i) + '1', h, true); }).join('') + '</row>');
    rows.forEach(function (row, i) {
      var cells = '';
      for (var k = 0; k < cols.length; k++) cells += cell(colName(k) + (i + 2), row[k], false);
      if (cells) parts.push('<row r="' + (i + 2) + '">' + cells + '</row>');
    });
    var last = rows.length ? colName(cols.length - 1) + (rows.length + 1) : 'A1';
    return XML_HEAD
      + '<worksheet xmlns="' + MAIN_NS + '">'
      + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
      + '<sheetFormatPr defaultRowHeight="16"/>'
      + '<cols>' + cols.map(function (h, i) {
        return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + Math.min(60, Math.max(8, widths[i] + 2)).toFixed(1) + '" customWidth="1"/>';
      }).join('') + '</cols>'
      + '<sheetData>' + parts.join('') + '</sheetData>'
      + (rows.length ? '<autoFilter ref="A1:' + last + '"/>' : '')
      + '</worksheet>';
  }

  var STYLES = XML_HEAD
    + '<styleSheet xmlns="' + MAIN_NS + '">'
    + '<fonts count="2"><font><sz val="11"/><name val="微软雅黑"/><family val="2"/></font><font><b/><sz val="11"/><name val="微软雅黑"/><family val="2"/></font></fonts>'
    + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
    + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
    + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>'
    + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
    + '</styleSheet>';

  var ROOT_RELS = XML_HEAD
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="' + REL_NS + '/officeDocument" Target="xl/workbook.xml"/>'
    + '</Relationships>';

  xlsx.build = function (sheets) {
    var entries = [], used = {};   // 工作表名最长 31 个字符，不能重复，不能含 []:*?/\
    var types = [XML_HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'];
    var book = [XML_HEAD + '<workbook xmlns="' + MAIN_NS + '" xmlns:r="' + REL_NS + '"><sheets>'];
    var rels = [XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'];
    (sheets || []).forEach(function (sheet, i) {
      var n = i + 1, name = String(sheet.name || '').replace(/[\[\]:*?\/\\]/g, ' ').trim();
      if (name) {
        name = name.length > 31 ? name.slice(0, 31) : name;
        var base = name, k = 2;
        while (used[name.toLowerCase()]) { name = base.slice(0, 28) + ' (' + k + ')'; k++; }
        used[name.toLowerCase()] = true;
      }
      types.push('<Override PartName="/xl/worksheets/sheet' + n + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>');
      book.push('<sheet name="' + esc(name || 'Sheet' + n) + '" sheetId="' + n + '" r:id="rId' + n + '"/>');
      rels.push('<Relationship Id="rId' + n + '" Type="' + REL_NS + '/worksheet" Target="worksheets/sheet' + n + '.xml"/>');
      entries.push({ name: 'xl/worksheets/sheet' + n + '.xml', data: sheetXml(sheet) });
    });
    book.push('</sheets></workbook>');
    rels.push('<Relationship Id="rId' + ((sheets || []).length + 1) + '" Type="' + REL_NS + '/styles" Target="styles.xml"/></Relationships>');
    entries.unshift(
      { name: 'xl/workbook.xml', data: book.join('') },
      { name: 'xl/_rels/workbook.xml.rels', data: rels.join('') },
      { name: 'xl/styles.xml', data: STYLES },
      { name: '_rels/.rels', data: ROOT_RELS },
      { name: '[Content_Types].xml', data: types.join('') + '</Types>' }
    );
    return zip(entries);
  };
})(typeof window !== 'undefined' ? window : globalThis);
