/* Excel 导出的实机检查：用演示数据真的生成 xlsx 文件，再用 Python 标准库（zipfile 和 xml.etree）打开，
   逐个解析里面的 XML，核对 zip 完整性、工作表名、每个单元格的内容、加粗表头、冻结首行、筛选范围。
   另外用一份"难缠"的内容（特殊字符、换行、表情、超长文字、30 列、不合规和重复的工作表名）再生成一份，确认也能打开。
   用法：node test/xlsx-check.js    需要本机有 Python 3，可用环境变量 VD_PYTHON 指定解释器路径。 */
var fs = require('fs');
var os = require('os');
var path = require('path');
var vm = require('vm');
var assert = require('assert');
var childProcess = require('child_process');

var root = path.join(__dirname, '..');
['util', 'model', 'demo', 'stats', 'xlsx'].forEach(function (name) {
  vm.runInThisContext(fs.readFileSync(path.join(root, 'src', 'js', name + '.js'), 'utf8'), { filename: name + '.js' });
});
var VD = globalThis.VD;
var work = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-xlsx-check-'));
var failed = 0;

function expect(name, ok, detail) {
  console.log('  ' + (ok ? 'ok   ' : 'FAIL ') + name + (detail ? '  ' + detail : ''));
  if (!ok) failed++;
}

function findPython() {
  var candidates = [];
  if (process.env.VD_PYTHON) candidates.push({ cmd: process.env.VD_PYTHON, args: [] });
  candidates.push({ cmd: 'py', args: ['-3'] });
  candidates.push({ cmd: 'python', args: [] });
  for (var i = 0; i < candidates.length; i++) {
    var c = candidates[i];
    var out = childProcess.spawnSync(c.cmd, c.args.concat(['--version']), { encoding: 'utf8', timeout: 15000 });
    if (out.status === 0 && /Python 3\./.test((out.stdout || '') + (out.stderr || ''))) return c;
  }
  return null;
}

/* ---------- 期望值：和写出的规则一一对应，再用 Python 读回来的内容逐格比较 ---------- */

function clean(s) {
  return String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\r]/g, '');
}
/* 单元格里应该看到的内容：空的单元格不写，数字是数字的文本形式，文字去掉控制字符 */
function cellText(v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number' && isFinite(v)) return String(v);
  return clean(String(v));
}
function colName(i) {
  var s = '', n = i + 1, m;
  while (n > 0) {
    m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
/* 把 sheets 变成 Python 那边期望的样子：{ name, cells: { 'B3': '文字' } }，首行另算 */
function expected(sheets) {
  return sheets.map(function (sheet) {
    var cells = {}, r, k, text;
    for (r = -1; r < sheet.rows.length; r++) {
      var row = r < 0 ? sheet.columns : sheet.rows[r];
      for (k = 0; k < sheet.columns.length; k++) {
        text = cellText(row[k]);
        if (text !== '') cells[colName(k) + (r + 2)] = text;
      }
    }
    return {
      name: sheet.name, cells: cells, cols: sheet.columns.length, rows: sheet.rows.length,
      filter: sheet.rows.length ? 'A1:' + colName(sheet.columns.length - 1) + (sheet.rows.length + 1) : ''
    };
  });
}

/* ---------- Python 那边的检查，只用标准库 ---------- */
var PY = [
  'import json, sys, zipfile',
  'import xml.etree.ElementTree as ET',
  'for stream in (sys.stdout, sys.stderr):',
  '    try:',
  '        stream.reconfigure(encoding="utf-8")   # 让报错里的中文可读',
  '    except Exception:',
  '        pass',
  '',
  'M = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"',
  'R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"',
  'P = "{http://schemas.openxmlformats.org/package/2006/relationships}"',
  'CT = "{http://schemas.openxmlformats.org/package/2006/content-types}"',
  '',
  'def value(c):',
  '    v = c.find(M + "v")',
  '    if v is not None:',
  '        return v.text or ""',
  '    return "".join(t.text or "" for t in c.iter(M + "t"))',
  '',
  'def main(path, expect_path):',
  '    expect = json.load(open(expect_path, encoding="utf-8"))',
  '    z = zipfile.ZipFile(path)',
  '    bad = z.testzip()',
  '    assert bad is None, "CRC 不对：" + str(bad)',
  '    names = z.namelist()',
  '    assert len(names) == len(set(names)), "zip 里有重名的文件"',
  '    for n in names:',
  '        if n.endswith(".xml") or n.endswith(".rels"):',
  '            ET.fromstring(z.read(n))   # 解析不了会直接抛异常',
  '    wb = ET.fromstring(z.read("xl/workbook.xml"))',
  '    rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))',
  '    types = ET.fromstring(z.read("[Content_Types].xml"))',
  '    overrides = set(e.get("PartName") for e in types.iter(CT + "Override"))',
  '    targets = dict((e.get("Id"), e.get("Target")) for e in rels.iter(P + "Relationship"))',
  '    sheets = list(wb.iter(M + "sheet"))',
  '    assert [s.get("name") for s in sheets] == [e["name"] for e in expect], "工作表名不对"',
  '    assert "/xl/styles.xml" in overrides and "/xl/workbook.xml" in overrides',
  '    styles = ET.fromstring(z.read("xl/styles.xml"))',
  '    xfs = list(styles.find(M + "cellXfs"))',
  '    assert len(xfs) >= 2 and xfs[1].get("fontId") == "1", "加粗样式不对"',
  '    bold = list(styles.iter(M + "font"))[1]',
  '    assert bold.find(M + "b") is not None, "第二种字体不是加粗"',
  '    cells_seen = 0',
  '    for s, e in zip(sheets, expect):',
  '        target = targets[s.get(R + "id")]',
  '        part = target.lstrip("/") if target.startswith("/") else "xl/" + target',
  '        assert "/" + part in overrides, "缺少内容类型声明：" + part',
  '        ws = ET.fromstring(z.read(part))',
  '        got = {}',
  '        for row in ws.iter(M + "row"):',
  '            for c in row.findall(M + "c"):',
  '                got[c.get("r")] = value(c)',
  '                if c.get("t") is not None:',
  '                    assert c.get("t") == "inlineStr" and c.find(M + "is") is not None, c.get("r")',
  '                if int(c.get("r").lstrip("ABCDEFGHIJKLMNOPQRSTUVWXYZ")) == 1:',
  '                    assert c.get("s") == "1", "表头没有加粗：" + c.get("r")',
  '                else:',
  '                    assert c.get("s") in (None, "0"), c.get("r")',
  '        cells_seen += len(got)',
  '        assert got == e["cells"], "单元格内容不对，工作表 " + e["name"] + "：第一次差异在 " + diff(got, e["cells"])',
  '        pane = ws.find(M + "sheetViews/" + M + "sheetView/" + M + "pane")',
  '        assert pane is not None and pane.get("state") == "frozen" and pane.get("ySplit") == "1", "没有冻结首行"',
  '        widths = list(ws.iter(M + "col"))',
  '        assert len(widths) == e["cols"] and all(c.get("customWidth") == "1" for c in widths), "列宽不对"',
  '        assert all(8 <= float(c.get("width")) <= 60 for c in widths)',
  '        af = ws.find(M + "autoFilter")',
  '        if e["filter"]:',
  '            assert af is not None and af.get("ref") == e["filter"], "筛选范围不对：" + str(af.get("ref") if af is not None else None)',
  '        else:',
  '            assert af is None, "没有数据行时不该有筛选"',
  '    return cells_seen',
  '',
  'def diff(a, b):',
  '    for k in sorted(set(a) | set(b)):',
  '        if a.get(k) != b.get(k):',
  '            return k + "  期望 " + repr(b.get(k)) + "  实际 " + repr(a.get(k))',
  '    return ""',
  '',
  'print(json.dumps({"cells": main(sys.argv[1], sys.argv[2])}))'
].join('\n');

function checkWithPython(python, file, sheets, label) {
  var exp = path.join(work, path.basename(file) + '.json');
  fs.writeFileSync(exp, JSON.stringify(expected(sheets)), 'utf8');
  var script = path.join(work, 'check_xlsx.py');
  fs.writeFileSync(script, PY, 'utf8');
  var out = childProcess.spawnSync(python.cmd, python.args.concat(['-I', script, file, exp]), { encoding: 'utf8', timeout: 60000 });
  var ok = out.status === 0;
  var result = ok ? JSON.parse(out.stdout) : null;
  expect(label, ok, ok ? result.cells + ' 个单元格逐格一致' : ((out.stderr || '') + (out.stdout || '')).trim().split('\n').slice(-3).join(' | '));
  return ok;
}

function main() {
  var state = { version: 1, seq: 0, demo: false, settings: VD.model.defaultSettings(), items: [], logs: [], investments: [], sources: [] };
  VD.demo.seed(state);
  var monthKey = VD.util.monthKey(), yearKey = VD.util.yearKey();

  console.log('月度（' + monthKey + '）和年度（' + yearKey + '）：演示数据生成');
  [['工作统计_' + monthKey, 'month', monthKey], ['工作统计_' + yearKey + '年度', 'year', yearKey]].forEach(function (one) {
    var b = VD.stats.period(state, one[1], one[2]), trend = VD.stats.trend(state, one[1], one[2]);
    var sheets = VD.stats.sheets(state, b, trend);
    var bin = VD.xlsx.build(sheets);
    expect(one[0] + '.xlsx：zip 包的开头和结尾标记正确', bin.substr(0, 4) === 'PK\u0003\u0004' && bin.indexOf('PK\u0005\u0006') === bin.length - 22, bin.length + ' 字节');
    expect(one[0] + '.xlsx：10 张工作表', sheets.length === 10 && sheets.map(function (s) { return s.name; }).join(',') === '概览,分方向,分类别,分状态,分角色,分负责人,月度趋势,事项明细,成果清单,风险与计划', sheets.map(function (s) { return s.name + '(' + s.rows.length + '行)'; }).join(' '));
    fs.writeFileSync(path.join(work, one[0] + '.xlsx'), Buffer.from(bin, 'latin1'));
  });

  console.log('难缠的内容');
  var long = '';
  for (var i = 0; i < 40000; i++) long += '长文本测试' + (i % 10);
  var wide = [];
  for (var k = 1; k <= 30; k++) wide.push('第' + k + '列');
  var longName = '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十' + 'XYZ';
  var tricky = [
    { name: '特殊字符', columns: ['内容', '数字', '空'], rows: [
      ['<b>&"\'</b>', 1.5, ''],
      ['第一行\n第二行\r\n第三行', -3, null],
      ['控制字符\u0001\u0002去掉\t制表保留', 0, undefined],
      ['表情😀和中文', 123456789012, ''],
      [long, NaN, Infinity]
    ] },
    { name: 'a[b]:c?d/e\\f*g', columns: ['A'], rows: [['工作表名不合规']] },
    { name: longName, columns: ['A'], rows: [['名字超长']] },
    { name: '重复', columns: ['A'], rows: [] },
    { name: '重复', columns: ['A', 'B'], rows: [['第二张同名', 'x']] },
    { name: '三十列', columns: wide, rows: [wide.slice(), wide.slice(0, 29).concat(['末尾'])] }
  ];
  var tbin = VD.xlsx.build(tricky);
  fs.writeFileSync(path.join(work, '难缠的内容.xlsx'), Buffer.from(tbin, 'latin1'));
  var tnames = [];
  for (var t = 0; t < tricky.length; t++) {
    var n = tricky[t].name.replace(/[\[\]:*?\/\\]/g, ' ').trim();
    n = n.length > 31 ? n.slice(0, 31) : n;
    if (tnames.indexOf(n) >= 0) n = n.slice(0, 28) + ' (2)';
    tnames.push(n);
  }
  var tsheets = tricky.map(function (s, i) { return { name: tnames[i], columns: s.columns, rows: s.rows }; });
  expect('工作表名被整理成合法且不重复的名字', tnames.join('|') === '特殊字符|a b  c d e f g|' + longName.slice(0, 31) + '|重复|重复 (2)|三十列', tnames.join('|'));

  var python = findPython();
  if (!python) {
    console.log('没有找到 Python 3。可以用环境变量 VD_PYTHON 指定解释器路径。');
    failed++;
    return;
  }
  console.log('Python：' + python.cmd + ' ' + python.args.join(' '));
  checkWithPython(python, path.join(work, '工作统计_' + monthKey + '.xlsx'), VD.stats.sheets(state, VD.stats.period(state, 'month', monthKey), VD.stats.trend(state, 'month', monthKey)), '月度 Excel：Python 标准库能打开，每个 XML 都能解析，内容逐格一致');
  checkWithPython(python, path.join(work, '工作统计_' + yearKey + '年度.xlsx'), VD.stats.sheets(state, VD.stats.period(state, 'year', yearKey), VD.stats.trend(state, 'year', yearKey)), '年度 Excel：Python 标准库能打开，每个 XML 都能解析，内容逐格一致');
  checkWithPython(python, path.join(work, '难缠的内容.xlsx'), tsheets, '难缠的内容：特殊字符、换行、表情、超长文字、30 列都能正确读回');
}

try {
  main();
} catch (e) {
  console.log('检查失败：' + ((e && e.stack) || e));
  failed++;
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(failed ? '\n有 ' + failed + ' 项未通过' : '\nExcel 导出实机检查全部通过');
process.exit(failed ? 1 : 0);
