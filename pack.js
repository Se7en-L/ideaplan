/* 打包：先重新构建，再把项目打成一个压缩包，供带进内网使用。
   用法：node pack.js            只带脚本方式（需要办公电脑有 Python）
        node pack.js --exe       连同 exe 方式一起打包（先执行 py server/build_exe.py）
   输出：release/ideaplan-v<版本>-<日期>.zip，以及同名的 .sha256 校验文件。
   不需要安装任何依赖。 */
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');
var crypto = require('crypto');

var VERSION = '1.3.1';
var root = __dirname;
/* 只打包这些内容。release/ 是输出目录，不在列表里，所以不会把自己打进去；
   data/ 是运行时生成的台账数据，也不打进去 */
var INCLUDE = ['dist', 'src', 'docs', 'samples', 'server', 'test', 'build.js', 'pack.js', 'README.md', '启动工作台.bat'];
/* node pack.js --exe 时，把打包好的 exe 目录一并打进去 */
var EXE_DIR = '数字化工作台';
/* 开发过程中产生的临时文件，不打进去 */
var EXCLUDE = ['server/__pycache__', 'test/__pycache__'];
/* 解压后的顶层目录名 */
var TOP = 'ideaplan';

function collect() {
  var files = [];
  function walk(rel) {
    if (EXCLUDE.indexOf(rel) >= 0) return;
    var abs = path.join(root, rel);
    if (fs.statSync(abs).isDirectory()) {
      fs.readdirSync(abs).sort().forEach(function (name) { walk(rel + '/' + name); });
    } else {
      files.push(rel);
    }
  }
  INCLUDE.forEach(function (rel) {
    if (!fs.existsSync(path.join(root, rel))) throw new Error('找不到 ' + rel);
    walk(rel);
  });
  return files;
}

/* ---------- 最简 zip 写出：只用 zip 格式里最基础的特性，各家解压工具都支持 ---------- */
var CRC_TABLE = (function () {
  var table = new Int32Array(256), n, k, c;
  for (n = 0; n < 256; n++) {
    c = n;
    for (k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function crc32(buf) {
  var c = 0xffffffff;
  for (var i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosDateTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  };
}

function zip(files) {
  var chunks = [], offset = 0, central = [];
  function push(buf) { chunks.push(buf); offset += buf.length; }

  files.forEach(function (f) {
    var nameBuf = Buffer.from(f.name, 'utf8');
    /* 文件名里有非 ASCII 字符时，置 UTF-8 标志位，解压工具才不会把中文名弄乱 */
    var flags = /[^\x00-\x7f]/.test(f.name) ? 0x0800 : 0;
    var raw = f.data, packed = zlib.deflateRawSync(raw, { level: 9 });
    var method = 8;
    if (packed.length >= raw.length) { packed = raw; method = 0; }
    var crc = crc32(raw);
    var dt = dosDateTime(f.mtime);
    var headerOffset = offset;

    var local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dt.time, 10);
    local.writeUInt16LE(dt.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    push(local);
    push(nameBuf);
    push(packed);

    var entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(flags, 8);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt16LE(dt.time, 12);
    entry.writeUInt16LE(dt.date, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nameBuf.length, 28);
    entry.writeUInt16LE(0, 30);
    entry.writeUInt16LE(0, 32);
    entry.writeUInt16LE(0, 34);
    entry.writeUInt16LE(0, 36);
    entry.writeUInt32LE(0, 38);
    entry.writeUInt32LE(headerOffset, 42);
    central.push(entry);
    central.push(nameBuf);
  });

  var cdStart = offset;
  central.forEach(push);
  var eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(offset - cdStart, 12);
  eocd.writeUInt32LE(cdStart, 16);
  eocd.writeUInt16LE(0, 20);
  push(eocd);
  return Buffer.concat(chunks);
}

function pad(n) { return (n < 10 ? '0' : '') + n; }

function main() {
  var withExe = process.argv.indexOf('--exe') >= 0;
  if (withExe) {
    if (!fs.existsSync(path.join(root, EXE_DIR, EXE_DIR + '.exe'))) {
      console.log('找不到 ' + EXE_DIR + '/' + EXE_DIR + '.exe，请先执行：py server/build_exe.py');
      process.exit(1);
    }
    INCLUDE.push(EXE_DIR);
  }
  require('./build.js');   /* 保证 dist/workbench.html 是最新的 */
  var files = collect().map(function (rel) {
    return {
      name: TOP + '/' + rel,
      data: fs.readFileSync(path.join(root, rel)),
      mtime: fs.statSync(path.join(root, rel)).mtime
    };
  });
  var buf = zip(files);
  var now = new Date();
  var base = 'ideaplan-v' + VERSION + (withExe ? '-exe-' : '-') + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate());
  var outDir = path.join(root, 'release');
  fs.mkdirSync(outDir, { recursive: true });
  var target = path.join(outDir, base + '.zip');
  fs.writeFileSync(target, buf);
  var hash = crypto.createHash('sha256').update(buf).digest('hex');
  fs.writeFileSync(path.join(outDir, base + '.zip.sha256'), hash + ' *' + base + '.zip\n', 'utf8');

  var rawSize = files.reduce(function (n, f) { return n + f.data.length; }, 0);
  console.log('已生成 ' + path.relative(root, target));
  console.log('  文件数：' + files.length + '，解压后 ' + Math.round(rawSize / 1024) + ' KB，压缩后 ' + Math.round(buf.length / 1024) + ' KB');
  console.log('  SHA-256：' + hash);
  console.log('  校验文件：' + path.relative(root, path.join(outDir, base + '.zip.sha256')));
}

main();
