/* 构建：把 src/ 里的 CSS 和 JS 内联，产出一个不依赖任何外部文件的单页 dist/workbench.html。
   用法：node build.js    不需要安装任何依赖。要改功能请改 src/，再重新构建。 */
var fs = require('fs');
var path = require('path');

var root = __dirname;
var src = path.join(root, 'src');
var html = fs.readFileSync(path.join(src, 'index.html'), 'utf8');

function read(rel) {
  return fs.readFileSync(path.join(src, rel), 'utf8');
}

var out = html
  .replace(/<link\s+rel="stylesheet"\s+href="([^"]+)">/g, function (m, href) {
    return '<style>\n' + read(href) + '\n</style>';
  })
  .replace(/<script\s+src="([^"]+)"><\/script>/g, function (m, file) {
    var code = read(file);
    if (code.indexOf('</script') >= 0) throw new Error(file + ' 里出现了 </script，内联后会提前结束脚本');
    return '<script>\n' + code + '\n</script>';
  });

var banner = '<!-- 数字化工作台 · 单文件版。由 build.js 从 src/ 生成，请勿直接修改；要改就改 src/ 再重新构建。 -->\n';
var dist = path.join(root, 'dist');
fs.mkdirSync(dist, { recursive: true });
var target = path.join(dist, 'workbench.html');
fs.writeFileSync(target, banner + out, 'utf8');
console.log('已生成 ' + path.relative(root, target) + '（' + Math.round(Buffer.byteLength(out, 'utf8') / 1024) + ' KB）');
