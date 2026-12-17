/* 生成文档用的截图（开发用）：node test/screenshots.js → docs/images/*.png
   用本机的 Chrome 或 Edge 以单文件版（file://）打开各个页面并截图。每个页面用全新的浏览器配置，保证都是初始的演示数据。 */
var fs = require('fs');
var os = require('os');
var path = require('path');
var childProcess = require('child_process');

var root = path.join(__dirname, '..');
var source = path.join(root, 'dist', 'workbench.html');
var outDir = path.join(root, 'docs', 'images');
var PAGES = [
  { name: 'dashboard', hash: '#dashboard', size: '1440,1660' },
  { name: 'stats', hash: '#stats', size: '1440,2900' },
  { name: 'ledger', hash: '#ledger', size: '1440,1100', after: 'var overview = document.getElementById("ld-origin"); if (overview) overview.open = true;' },
  { name: 'review', hash: '#review', size: '1440,900' },
  { name: 'settings', hash: '#settings', size: '1440,1830' },
  { name: 'import', hash: '#importer', size: '1440,1000', after: 'document.querySelector(\'[data-act="load-sample"]\').click();' }
];

function findBrowser() {
  var candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean);
  for (var i = 0; i < candidates.length; i++) {
    if (fs.existsSync(candidates[i])) return candidates[i];
  }
  return null;
}

function main() {
  if (!fs.existsSync(source)) {
    console.log('找不到 dist/workbench.html，请先执行：node build.js');
    process.exit(1);
  }
  var browser = findBrowser();
  if (!browser) {
    console.log('没有找到 Chrome 或 Edge。可以用环境变量 CHROME_PATH 指定浏览器路径。');
    process.exit(2);
  }
  fs.mkdirSync(outDir, { recursive: true });
  var html = fs.readFileSync(source, 'utf8');
  PAGES.forEach(function (p) {
    var work = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-shot-'));
    var inject = p.after ? '<script>setTimeout(function () { ' + p.after + ' }, 100);</script>' : '';
    var file = path.join(work, p.name + '.html');
    fs.writeFileSync(file, html.replace('</body>', inject + '\n</body>'), 'utf8');
    var shot = path.join(outDir, p.name + '.png');
    var out = childProcess.spawnSync(browser, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
      '--user-data-dir=' + path.join(work, 'profile'),
      '--window-size=' + p.size, '--virtual-time-budget=5000',
      '--screenshot=' + shot,
      'file:///' + file.replace(/\\/g, '/') + p.hash
    ], { encoding: 'utf8', timeout: 60000 });
    fs.rmSync(work, { recursive: true, force: true });
    console.log((out.status === 0 && fs.existsSync(shot) ? '已生成 ' : '失败   ') + path.relative(root, shot));
  });
}

main();
