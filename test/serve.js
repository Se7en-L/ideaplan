/* 本地预览服务（仅开发用）：node test/serve.js [端口]，默认 8765。
   把整个项目目录发布到 http://127.0.0.1:端口/ ，响应带 no-store，浏览器不会缓存旧文件。 */
var http = require('http');
var fs = require('fs');
var path = require('path');
var url = require('url');

var root = path.join(__dirname, '..');
var port = +(process.argv[2] || 8765);
var MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
};

http.createServer(function (req, res) {
  var p = decodeURIComponent(url.parse(req.url).pathname);
  if (p === '/') p = '/src/index.html';
  var file = path.normalize(path.join(root, p));
  if (file.indexOf(root) !== 0) {
    res.writeHead(403);
    res.end();
    return;
  }
  fs.readFile(file, function (err, buf) {
    if (err) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(buf);
  });
}).listen(port, '127.0.0.1', function () {
  console.log('预览服务已启动：http://127.0.0.1:' + port + '/');
});
