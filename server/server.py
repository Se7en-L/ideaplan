# -*- coding: utf-8 -*-
"""数字化工作台的本地数据服务。只用 Python 标准库，不需要安装任何第三方包，兼容 Python 3.6 以上。

做三件事：
  1. 把页面 dist/workbench.html 提供给浏览器，地址是 http://127.0.0.1:<端口>/
  2. 接收页面的读写请求，把台账数据写进 data/workbench.json
  3. 每天留一份快照；数据文件损坏时把它改名留存，再用快照恢复

只监听 127.0.0.1，局域网里的其他机器访问不到。写请求只接受页面自己的（同源），别的网页写不进来。

用法：
  python server.py                                   启动，并自动打开浏览器
  python server.py --port 0 --no-browser --data-dir D:\\某目录    测试用：随机端口、不打开浏览器
"""
from __future__ import print_function

import argparse
import configparser
import datetime
import hashlib
import io
import json
import os
import re
import sys
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
from collections import deque

try:
    import ctypes
except ImportError:  # 不是 Windows
    ctypes = None

from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import ThreadingMixIn
from workbench_workflow import Workflow, WorkflowError, WorkflowRevisionError

VERSION = '2.0.0'
APP = 'vd-workbench'
HOST = '127.0.0.1'
DEFAULT_PORT = 18765
PORT_TRIES = 10
MAX_BODY = 10 * 1024 * 1024
SNAPSHOT_KEEP = 30
SNAPSHOT_NAME = re.compile(r'^workbench-(\d{8}-\d{6})(?:-(\d+))?\.json$')
ANY_REV = object()
LOG_MAX = 500 * 1024
DATA_FILE = 'workbench.json'
BACKUP_DIR = 'backup'
INBOX_SCAN_SECONDS = 3


class Fatal(Exception):
    """启动阶段的错误。信息是直接给用户看的"""


class BadRequest(Exception):
    pass


class TooLarge(Exception):
    pass


# ---------------------------------------------------------------- 通用

def now_stamp():
    return datetime.datetime.now().strftime('%Y%m%d-%H%M%S')


def token(raw):
    """文件指纹：内容哈希的前 16 位。页面每次保存都带上它，服务据此发现文件已被别处更新"""
    return hashlib.sha256(raw).hexdigest()[:16]


def file_token(path):
    with io.open(path, 'rb') as f:
        return token(f.read())


def reject_json_constant(value):
    raise ValueError('无效的数值：' + value)


def utf8_stdio():
    """Windows 控制台默认是 GBK，中文提示会乱码或报错。尽量把标准输出切到 UTF-8"""
    for name in ('stdout', 'stderr'):
        stream = getattr(sys, name, None)
        if stream is None or not hasattr(stream, 'buffer'):
            continue
        try:
            stream.reconfigure(encoding='utf-8', errors='replace')  # Python 3.7+
        except AttributeError:
            stream = io.TextIOWrapper(stream.detach(), encoding='utf-8', errors='replace', line_buffering=True)
            setattr(sys, name, stream)


def has_console():
    if ctypes is not None and sys.platform == 'win32':
        try:
            return bool(ctypes.windll.kernel32.GetConsoleWindow())
        except Exception:
            return True
    return True


def fatal(message, log=None):
    """启动失败：写日志、打印到控制台。没有控制台（exe 方式）时改成弹对话框"""
    if log is not None:
        log.write('启动失败：' + message)
    stream = sys.stderr if sys.stderr is not None else sys.stdout
    if stream is not None:
        try:
            stream.write('\n启动失败：' + message + '\n')
            stream.flush()
        except Exception:
            pass
    if not has_console() and ctypes is not None and sys.platform == 'win32':
        try:
            ctypes.windll.user32.MessageBoxW(0, message, '数字化工作台', 0x10)
        except Exception:
            pass


class Log(object):
    """运行日志：写到 data/server.log，同时打印到控制台（有的话）。超过大小就轮换成 .1"""

    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()

    def write(self, message):
        line = '%s  %s' % (datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S'), message)
        with self.lock:
            if self.path:
                try:
                    if os.path.isfile(self.path) and os.path.getsize(self.path) > LOG_MAX:
                        os.replace(self.path, self.path + '.1')
                    with io.open(self.path, 'a', encoding='utf-8') as f:
                        f.write(line + u'\n')
                except OSError:
                    pass
            stream = sys.stdout if sys.stdout is not None else sys.stderr
            if stream is not None:
                try:
                    stream.write(line + '\n')
                    stream.flush()
                except Exception:
                    pass


# ---------------------------------------------------------------- 路径与配置

def program_dir():
    """程序所在目录：脚本方式是 server/，exe 方式是 exe 所在目录"""
    if getattr(sys, 'frozen', False):
        return os.path.dirname(os.path.abspath(sys.executable))
    return os.path.dirname(os.path.abspath(__file__))


def find_root(start):
    """程序根目录（里面有 dist/workbench.html 的那一层）。从 start 往上最多找三层"""
    d = start
    for _ in range(3):
        if os.path.isfile(os.path.join(d, 'dist', 'workbench.html')):
            return d
        parent = os.path.dirname(d)
        if parent == d:
            break
        d = parent
    return None


def load_config(path):
    cfg = {'port': DEFAULT_PORT, 'data_dir': '', 'open_browser': True}
    parser = configparser.ConfigParser()
    if not os.path.isfile(path):
        return cfg
    try:
        parser.read(path, encoding='utf-8-sig')
    except (configparser.Error, UnicodeDecodeError):
        raise Fatal('config.ini 的格式有误，请检查：' + path)
    try:
        if parser.has_option('server', 'port'):
            cfg['port'] = parser.getint('server', 'port')
        if parser.has_option('server', 'open_browser'):
            cfg['open_browser'] = parser.getboolean('server', 'open_browser')
        if parser.has_option('data', 'dir'):
            cfg['data_dir'] = parser.get('data', 'dir').strip()
    except ValueError:
        raise Fatal('config.ini 里的端口或开关写的不对，请检查：' + path)
    if not 0 <= cfg['port'] <= 65535:
        raise Fatal('config.ini 里的端口必须是 0 到 65535 之间的整数：' + path)
    return cfg


# ---------------------------------------------------------------- 数据存取

class Store(object):
    """台账数据的存取。data/workbench.json 是唯一的数据来源，所有写入都经过 save()。

    以后要做结构化查询时，把"把 JSON 投影成 SQLite 索引"的函数加进 on_save 就行，请求处理不用动。
    """

    def __init__(self, data_dir, log):
        self.dir = data_dir
        self.path = os.path.join(data_dir, DATA_FILE)
        self.backup_dir = os.path.join(data_dir, BACKUP_DIR)
        self.log = log
        self.lock = threading.RLock()
        self.on_save = []
        self.notice = None  # 启动时发现的问题，给页面显示
        self.recovered_empty = False
        self.automation_parents = deque(maxlen=128)
        self.automation_tip = None

    def prepare(self):
        """建目录、检查能不能写、处理损坏的文件、留当天的第一份快照"""
        try:
            os.makedirs(self.backup_dir, exist_ok=True)
        except OSError as e:
            raise Fatal('无法创建数据目录 %s：%s' % (self.dir, e.strerror or e))
        probe = os.path.join(self.dir, '.write-test')
        try:
            with io.open(probe, 'w') as f:
                f.write('ok')
            os.remove(probe)
        except OSError as e:
            raise Fatal('数据目录不可写：%s（%s）。可以在 config.ini 里把 data_dir 改到有权限的位置' % (self.dir, e.strerror or e))
        self._recover_if_damaged()
        self._snapshot_if_changed()

    @staticmethod
    def valid(state):
        if not isinstance(state, dict) or not isinstance(state.get('settings'), dict):
            return False
        if state.get('version', 1) != 1 or state.get('version') is True:
            return False
        if not isinstance(state.get('items'), list):
            return False
        for name in ('items', 'logs', 'sources', 'investments'):
            rows = state.get(name, [])
            if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
                return False
        settings = state['settings']
        directions = settings.get('directions', [])
        if not isinstance(directions, list):
            return False
        direction_ids = set()
        for direction in directions:
            key = direction.get('id') if isinstance(direction, dict) else None
            if not isinstance(key, str) or not key or key in direction_ids:
                return False
            direction_ids.add(key)
        categories = settings.get('categories', [])
        if not isinstance(categories, list) or not (
                all(isinstance(category, str) and category for category in categories) or
                all(isinstance(category, dict) and category.get('name') for category in categories)):
            return False
        ids = set()
        for item in state['items']:
            key = item.get('id')
            if not isinstance(key, str) or not key or key in ids:
                return False
            ids.add(key)
        for log in state.get('logs', []):
            if not isinstance(log.get('itemId'), str) or log['itemId'] not in ids:
                return False
        weeks = set()
        for investment in state.get('investments', []):
            week, shares = investment.get('week'), investment.get('shares')
            if not isinstance(week, str) or not week or week in weeks or not isinstance(shares, dict):
                return False
            if not all(type(value) in (int, float) and 0 <= value <= 100 and value == int(value)
                       for value in shares.values()) or sum(shares.values()) != 100:
                return False
            weeks.add(week)
        return True

    def _decode(self, raw):
        try:
            state = json.loads(raw.decode('utf-8-sig'), parse_constant=reject_json_constant)
        except ValueError:
            return None
        return state if self.valid(state) else None

    def _read(self, path):
        with io.open(path, 'rb') as f:
            return f.read()

    def modified_at(self):
        """数据文件的最后修改时间，页面用它显示"上次保存"。没有文件时是 None"""
        if not os.path.isfile(self.path):
            return None
        try:
            return datetime.datetime.fromtimestamp(os.path.getmtime(self.path)).isoformat(timespec='seconds')
        except OSError:
            return None

    def current(self):
        """返回 (指纹, 数据)。文件不存在时两个都是 None；文件损坏时数据是 None、指纹有值"""
        with self.lock:
            try:
                raw = self._read(self.path)
            except FileNotFoundError:
                return None, None
            return token(raw), self._decode(raw)

    def save(self, state, expect_rev, automated=False):
        """写入数据。文件当前的指纹和 expect_rev 不一致时抛 Conflict，文件保持不变"""
        if not self.valid(state):
            raise ValueError('结构不对：需要是一个对象，带 settings 和 items（事项数组）')
        with self.lock:
            raw = json.dumps(state, ensure_ascii=False, indent=2, allow_nan=False).encode('utf-8')
            cur_rev, cur_state = self.current()
            if cur_rev != expect_rev:
                raise Conflict(cur_rev)
            if cur_rev is not None and cur_state is None:
                self._quarantine()  # 留存失败则停止覆盖
            self._atomic_write(raw)
            rev = token(raw)
            if not automated or self.automation_tip != cur_rev:
                self.automation_parents.clear()
            self.automation_tip = rev if automated else None
            if automated:
                self.automation_parents.append(cur_rev)
            self.log.write('已保存  rev=%s  事项 %d 条' % (rev, len(state['items'])))
            for hook in self.on_save:
                try:
                    hook(json.loads(raw.decode('utf-8')))
                except Exception as e:  # 钩子出错不能影响保存
                    self.log.write('on_save 回调出错：%r' % (e,))
            return rev, datetime.datetime.now().isoformat(timespec='seconds')

    def save_automated(self, state, expect_rev):
        return self.save(state, expect_rev, automated=True)

    def automation_update(self, prior_rev):
        """只有从页面指纹到磁盘指纹之间全是自动导入时，才允许页面无提示接收。"""
        with self.lock:
            if prior_rev not in self.automation_parents or prior_rev == self.automation_tip:
                return None
            rev, state = self.current()
            if rev != self.automation_tip or state is None:
                return None
            return {'rev': rev, 'state': state, 'modifiedAt': self.modified_at()}

    def _atomic_write(self, raw, path=None):
        """先写临时文件并刷盘，再替换正式文件。中途断电也不会留下半个文件"""
        path = path or self.path
        tmp = path + '.tmp'
        try:
            with io.open(tmp, 'wb') as f:
                f.write(raw)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, path)
        except Exception:
            try:
                os.remove(tmp)
            except OSError:
                pass
            raise

    def _quarantine(self):
        """把读不出来的数据文件改名留存，返回新路径"""
        bad = self._unused_file(self.dir, 'workbench.corrupt-' + now_stamp())
        os.replace(self.path, bad)
        self.log.write('数据文件无法解析，已改名留存：' + os.path.basename(bad))
        return bad

    @staticmethod
    def _unused_file(directory, stem):
        base = os.path.join(directory, stem)
        dst = base + '.json'
        number = 1
        while os.path.exists(dst):
            dst = '%s-%d.json' % (base, number)
            number += 1
        return dst

    def _recover_if_damaged(self):
        rev, state = self.current()
        if state is not None:
            return
        if rev is None:
            self.recovered_empty = any(name.startswith('workbench.corrupt-') for name in os.listdir(self.dir))
            if self.recovered_empty:
                self.notice = '上次损坏的数据文件仍留在数据目录。当前未找到工作台数据文件。'
            return
        try:
            kept = os.path.basename(self._quarantine())
        except OSError as e:
            self.notice = '数据文件损坏，且无法留存原文件（%s）。未替换原文件。' % (e.strerror or e)
            return
        for path in reversed(self.snapshots()):
            try:
                raw = self._read(path)
            except OSError:
                continue
            if self._decode(raw) is None:
                continue
            try:
                self._atomic_write(raw)
            except OSError as e:
                self.recovered_empty = True
                self.notice = '无法恢复快照（%s）。原文件已保留为 %s。' % (e.strerror or e, kept)
                return
            self.log.write('已用快照恢复数据文件：' + os.path.basename(path))
            self.notice = '数据文件损坏，已自动用最近一份快照恢复（%s）。损坏的文件留在数据目录里：%s' % (
                os.path.basename(path), kept)
            return
        self.recovered_empty = True
        self.notice = '数据文件损坏，而且没有快照可用，现在是从空数据开始。损坏的文件留在数据目录里：%s' % kept

    def snapshots(self):
        try:
            names = os.listdir(self.backup_dir)
        except OSError:
            return []
        entries = []
        for name in names:
            parts = SNAPSHOT_NAME.match(name)
            if parts:
                entries.append((parts.group(1), int(parts.group(2) or 0), name))
        return [os.path.join(self.backup_dir, name) for _, _, name in sorted(entries)]

    def snapshot(self, expect_rev=ANY_REV):
        """把当前的数据文件复制到 backup/。和最近一份快照内容相同时不再重复留"""
        with self.lock:
            try:
                raw = self._read(self.path)
            except FileNotFoundError:
                raw = None
            rev = token(raw) if raw is not None else None
            if expect_rev is not ANY_REV and expect_rev != rev:
                raise Conflict(rev)
            if raw is None:
                return None
            if self._decode(raw) is None:
                raise ValueError('数据文件损坏，无法留快照')
            snaps = self.snapshots()
            if snaps:
                try:
                    if file_token(snaps[-1]) == rev:
                        return snaps[-1]
                except OSError:
                    pass
            dst = self._unused_file(self.backup_dir, 'workbench-' + now_stamp())
            self._atomic_write(raw, dst)
            self.log.write('已留快照 ' + os.path.basename(dst))
            for old in self.snapshots()[:-SNAPSHOT_KEEP]:
                try:
                    os.remove(old)
                except OSError:
                    pass
            return dst

    def _snapshot_if_changed(self):
        """每天第一次启动时留一份快照（内容相对最近一份快照有变化才留）"""
        if not os.path.isfile(self.path):
            return
        today = time.strftime('%Y%m%d')
        snaps = self.snapshots()
        for path in reversed(snaps):
            if not os.path.basename(path).startswith('workbench-' + today):
                break
            try:
                if self._decode(self._read(path)) is not None:
                    return
            except OSError:
                continue
        try:
            self.snapshot()
        except (OSError, ValueError) as e:
            self.log.write('自动留快照失败：%s' % (e,))
            if not self.notice:
                self.notice = '自动留快照失败：%s' % (e,)


class Conflict(Exception):
    def __init__(self, rev):
        Exception.__init__(self, '数据文件已被别处更新')
        self.rev = rev


# ---------------------------------------------------------------- HTTP

class Ctx(object):
    def __init__(self, store, root, log):
        self.store = store
        self.root = root
        self.log = log
        self.workflow = Workflow(store, log)

    def page(self):
        """每次请求都从磁盘读页面，所以覆盖了 workbench.html 之后刷新浏览器就能生效，不用重启服务"""
        with io.open(os.path.join(self.root, 'dist', 'workbench.html'), 'rb') as f:
            return f.read()


class Server(ThreadingMixIn, HTTPServer):
    daemon_threads = True
    # Windows 上如果开了 SO_REUSEADDR，两个进程能绑同一个端口，就发现不了"已经在运行"
    allow_reuse_address = False

    def handle_error(self, request, client_address):
        """对方提前断开（关页面、刷新）会报连接错误，这不是服务的毛病，不打印堆栈"""
        if isinstance(sys.exc_info()[1], ConnectionError):
            return
        HTTPServer.handle_error(self, request, client_address)


class Handler(BaseHTTPRequestHandler):
    server_version = 'VDWorkbench/' + VERSION
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        pass  # 不记访问日志，关键事件由各处理函数自己记

    # ---------- 基础 ----------

    @property
    def port(self):
        return self.server.server_address[1]

    @property
    def ctx(self):
        return self.server.ctx

    def send_json(self, status, obj, extra=None):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def host_ok(self):
        # 防 DNS 重绑定：只认直接输入的本机地址
        host = (self.headers.get('Host') or '').lower()
        return host in ('127.0.0.1:%d' % self.port, 'localhost:%d' % self.port)

    def drain(self):
        """把请求体读完丢掉再回响应。不读就回响应并断开的话，Windows 会直接重置连接，客户端可能收不到响应"""
        if self.headers.get('Transfer-Encoding'):
            self.close_connection = True  # 分块传输的长度没法预知，回完就断开
            return
        try:
            length = int(self.headers.get('Content-Length') or '0')
        except ValueError:
            self.close_connection = True
            return
        if length > MAX_BODY:
            self.close_connection = True  # 太大就不读了
            return
        remaining = length
        while remaining > 0:
            chunk = self.rfile.read(min(remaining, 65536))
            if not chunk:
                self.close_connection = True
                return
            remaining -= len(chunk)

    def reject(self, status, obj):
        self.drain()
        self.send_json(status, obj)

    def write_ok(self):
        """写请求只接受页面自己的：带 Origin 时必须是本服务的地址。file:// 页面和别的网站的请求都会被拒"""
        if not self.host_ok():
            self.reject(403, {'error': 'forbidden'})
            return False
        origin = self.headers.get('Origin')
        if origin and origin not in ('http://127.0.0.1:%d' % self.port, 'http://localhost:%d' % self.port):
            self.log.write('拒绝了一个来自其他来源的写请求：%s' % origin)
            self.reject(403, {'error': 'forbidden'})
            return False
        return True

    @property
    def log(self):
        return self.ctx.log

    def read_json(self):
        if self.headers.get('Transfer-Encoding'):
            self.close_connection = True
            raise BadRequest('不支持分块传输的请求体')
        try:
            length = int(self.headers.get('Content-Length') or '0')
        except ValueError:
            self.close_connection = True
            raise BadRequest('Content-Length 不对')
        if length > MAX_BODY:
            self.close_connection = True
            raise TooLarge()
        raw = self.rfile.read(length) if length > 0 else b''
        if not raw:
            return None  # 没有请求体（例如"留一份快照"这种不带内容的请求）
        try:
            return json.loads(raw.decode('utf-8'), parse_constant=reject_json_constant)
        except (ValueError, UnicodeDecodeError):
            raise BadRequest('不是有效的 JSON')

    def health(self):
        rev, state = self.ctx.store.current()
        return {
            'app': APP, 'version': VERSION, 'port': self.port,
            'dataFile': self.ctx.store.path, 'backupDir': self.ctx.store.backup_dir,
            'rev': rev, 'exists': rev is not None, 'damaged': rev is not None and state is None,
            'modifiedAt': self.ctx.store.modified_at(), 'notice': self.ctx.store.notice,
            'recoveredEmpty': self.ctx.store.recovered_empty, 'workflow': True,
        }

    # ---------- 路由 ----------

    def do_GET(self):
        path = self.path.split('?')[0]
        if not self.host_ok():
            return self.reject(403, {'error': 'forbidden'})
        if path in ('/', '/index.html', '/workbench.html'):
            return self.send_page()
        if path == '/api/health':
            extra = {}
            if self.headers.get('Origin') == 'null':
                # 双击打开的单文件版（file://）用这个只读接口探测"数据服务是否在运行"。只放行它，别的接口不开放跨域
                extra = {'Access-Control-Allow-Origin': 'null', 'Vary': 'Origin'}
            return self.send_json(200, self.health(), extra)
        if path == '/api/state':
            rev, state = self.ctx.store.current()
            return self.send_json(200, {'rev': rev, 'state': state, 'exists': rev is not None,
                                        'damaged': rev is not None and state is None,
                                        'modifiedAt': self.ctx.store.modified_at()})
        if path in ('/api/workflow', '/api/workflow/updates', '/api/workflow/file'):
            return self.workflow_get(path)
        return self.reject(404, {'error': 'not found'})

    def workflow_get(self, path):
        args = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        try:
            if path == '/api/workflow/updates':
                rev = args.get('rev', [''])[0]
                result = self.ctx.store.automation_update(rev) if re.fullmatch(r'[0-9a-f]{16}', rev) else None
                return self.send_json(200, result or {'changed': False})
            if path == '/api/workflow/file':
                return self.send_json(200, self.ctx.workflow.review_file(args.get('name', [''])[0]))
            return self.send_json(200, self.ctx.workflow.status())
        except FileNotFoundError:
            return self.send_json(404, {'error': '这个待确认文件已被移走或删除'})
        except WorkflowError as e:
            return self.send_json(400, {'error': str(e)})
        except OSError as e:
            self.log.write('读取任务与导入目录失败：%s' % (e,))
            return self.send_json(500, {'error': '无法读取任务或导入目录，请检查目录权限'})

    def send_page(self):
        try:
            body = self.ctx.page()
        except OSError:
            return self.send_json(500, {'error': '找不到页面文件 dist/workbench.html，请确认程序目录完整'})
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        # 不提供跨域，预检一律拒绝
        self.reject(403, {'error': 'forbidden'})

    def do_PUT(self):
        self.write_state()

    def do_POST(self):
        path = self.path.split('?')[0]
        if path == '/api/state':
            return self.write_state()
        if not self.write_ok():
            return
        try:
            body = self.read_json()
        except TooLarge:
            return self.send_json(413, {'error': '请求体太大'})
        except BadRequest as e:
            return self.send_json(400, {'error': str(e)})
        if path == '/api/snapshot':
            expect_rev = body.get('rev', ANY_REV) if isinstance(body, dict) else ANY_REV
            try:
                file = self.ctx.store.snapshot(expect_rev)
            except Conflict as e:
                return self.send_json(409, {'error': str(e), 'rev': e.rev})
            except (ValueError, OSError) as e:
                self.ctx.log.write('留快照失败：%s' % (e,))
                return self.send_json(500, {'error': '留快照失败：%s' % (e,)})
            result = {'file': file}
            if expect_rev is not ANY_REV:
                result['rev'] = expect_rev
            return self.send_json(200, result)
        if path == '/api/open-folder':
            return self.open_folder()
        if path in ('/api/workflow/tasks', '/api/workflow/scan', '/api/workflow/open'):
            return self.workflow_post(path, body)
        self.send_json(404, {'error': 'not found'})   # 不用 reject：请求体上面已经读过了，再读会一直等

    def workflow_post(self, path, body):
        workflow = self.ctx.workflow
        if not isinstance(body, dict):
            return self.send_json(400, {'error': '需要 JSON 对象'})
        try:
            if path == '/api/workflow/tasks':
                result = workflow.create_task(body.get('from'), body.get('to'), body.get('rev'))
                return self.send_json(201, result)
            if path == '/api/workflow/open':
                return self.open_folder(workflow.open_path(body.get('folder')))
            return self.send_json(200, workflow.scan())
        except WorkflowRevisionError as e:
            return self.send_json(409, {'error': str(e)})
        except Conflict:
            return self.send_json(409, {'error': '扫描期间台账已有更新，结果文件已保留，将自动重试'})
        except WorkflowError as e:
            return self.send_json(400, {'error': str(e)})
        except OSError as e:
            self.log.write('处理任务与导入目录失败：%s' % (e,))
            return self.send_json(500, {'error': '无法写入任务或导入目录，请检查目录权限'})

    def write_state(self):
        path = self.path.split('?')[0]
        if path != '/api/state':
            return self.reject(404, {'error': 'not found'})
        if not self.write_ok():
            return
        try:
            body = self.read_json()
        except TooLarge:
            return self.send_json(413, {'error': '请求体太大'})
        except BadRequest as e:
            return self.send_json(400, {'error': str(e)})
        if not isinstance(body, dict) or 'state' not in body:
            return self.send_json(400, {'error': '结构不对：需要 {"rev": 文件指纹, "state": 全部数据}'})
        try:
            rev, saved_at = self.ctx.store.save(body['state'], body.get('rev'))
        except Conflict as e:
            result = {'error': 'conflict', 'rev': e.rev}
            if self.ctx.store.automation_update(body.get('rev')):
                result['automation'] = True
            return self.send_json(409, result)
        except ValueError as e:
            return self.send_json(400, {'error': str(e)})
        except OSError as e:
            self.log.write('写数据文件失败：%s' % (e,))
            return self.send_json(500, {'error': '写数据文件失败：%s' % (e.strerror or e)})
        self.send_json(200, {'rev': rev, 'savedAt': saved_at})

    def open_folder(self, target=None):
        target = target or self.ctx.store.dir
        try:
            if sys.platform == 'win32':
                os.startfile(target)
            else:
                webbrowser.open('file://' + target)
        except OSError as e:
            return self.send_json(500, {'error': '打不开数据目录：%s' % (e.strerror or e)})
        self.send_json(200, {'ok': True})


def make_server(store, root, log, port):
    srv = Server((HOST, port), Handler)
    srv.ctx = Ctx(store, root, log)
    return srv


def start_workflow_monitor(ctx, interval=INBOX_SCAN_SECONDS):
    stop = threading.Event()

    def run():
        last_error = None
        while not stop.is_set():
            try:
                ctx.workflow.scan(include_status=False)
            except Exception as e:
                error = str(e)
                if error != last_error:
                    ctx.log.write('自动导入扫描出错：%s' % (error,))
                last_error = error
            else:
                last_error = None
            stop.wait(interval)

    worker = threading.Thread(target=run, name='workbench-inbox', daemon=True)
    worker.start()
    return stop, worker


def probe(port):
    """这个端口上是不是有一个工作台服务在跑。是就返回它的 health 内容，否则返回 None"""
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # 不走系统代理
        with opener.open('http://127.0.0.1:%d/api/health' % port, timeout=1.5) as r:
            data = json.loads(r.read().decode('utf-8'))
        return data if data.get('app') == APP else None
    except Exception:
        return None


def same_file(a, b):
    return os.path.normcase(os.path.abspath(a)) == os.path.normcase(os.path.abspath(b))


def listen(store, root, log, port):
    """开始监听。返回 (服务, None)；如果同一个数据文件的服务已经在运行，返回 (None, 它的 health)"""
    last = None
    for candidate in range(port, port + PORT_TRIES):
        try:
            return make_server(store, root, log, candidate), None
        except OSError as e:
            last = e
            running = probe(candidate)
            if running and same_file(running.get('dataFile', ''), store.path):
                return None, running
            if port != 0:
                log.write('端口 %d 已被占用（别的程序，或用了另一个数据目录的工作台），换下一个试试' % candidate)
    raise Fatal('找不到可用的端口（%d 到 %d）：%s' % (port, port + PORT_TRIES - 1, last))


# ---------------------------------------------------------------- 启动

def parse_args(argv):
    p = argparse.ArgumentParser(description='数字化工作台的本地数据服务')
    p.add_argument('--port', type=int, default=None, help='监听端口，默认 %d；填 0 表示随机选一个' % DEFAULT_PORT)
    p.add_argument('--data-dir', default=None, help='数据目录，默认是程序目录下的 data')
    p.add_argument('--root', default=None, help='程序根目录（里面有 dist/workbench.html），一般不用填')
    p.add_argument('--no-browser', action='store_true', help='启动后不自动打开浏览器')
    return p.parse_args(argv)


def main(argv=None):
    utf8_stdio()
    args = parse_args(argv)
    log = Log(None)

    root = args.root or find_root(program_dir())
    if not root:
        fatal('找不到 dist/workbench.html。请把 server.py 放回 ideaplan/server/ 目录下，或者用 --root 指定程序根目录。', log)
        return 2
    cfg = load_config(os.path.join(root, 'server', 'config.ini'))   # 脚本方式和 exe 方式共用同一份配置

    data_dir = args.data_dir or cfg['data_dir'] or os.path.join(root, 'data')
    data_dir = os.path.expandvars(os.path.expanduser(data_dir))
    if not os.path.isabs(data_dir):
        data_dir = os.path.join(root, data_dir)
    data_dir = os.path.normpath(data_dir)

    try:
        os.makedirs(data_dir, exist_ok=True)
    except OSError as e:
        fatal('无法创建数据目录 %s：%s' % (data_dir, e.strerror or e), log)
        return 2
    log = Log(os.path.join(data_dir, 'server.log'))
    store = Store(data_dir, log)
    try:
        store.prepare()
    except Fatal as e:
        fatal(str(e), log)
        return 2

    port = cfg['port'] if args.port is None else args.port
    try:
        srv, running = listen(store, root, log, port)
    except Fatal as e:
        fatal(str(e), log)
        return 2

    if running is not None:
        # 已经在运行了：只把浏览器打开到它那里
        url = 'http://127.0.0.1:%d/' % running.get('port', port)
        log.write('工作台服务已经在运行，直接打开浏览器：%s' % url)
        if not args.no_browser and cfg['open_browser']:
            webbrowser.open(url, new=2)
        return 0

    url = 'http://127.0.0.1:%d/' % srv.server_address[1]
    log.write('数字化工作台的本地数据服务已启动  版本 %s' % VERSION)
    log.write('页面地址：%s' % url)
    log.write('数据文件：%s' % store.path)
    log.write('请不要关闭这个窗口，关闭它就停止服务了；用完直接关浏览器里的页面。停止服务请按 Ctrl+C。')
    log.write('PORT=%d' % srv.server_address[1])
    if store.notice:
        log.write('注意：' + store.notice)

    if not args.no_browser and cfg['open_browser']:
        def open_later():
            time.sleep(0.6)  # 等服务真正开始接受请求
            try:
                if not webbrowser.open(url, new=2):
                    log.write('没能自动打开浏览器，请把上面的页面地址复制到浏览器里')
            except Exception:
                log.write('没能自动打开浏览器，请把上面的页面地址复制到浏览器里')
        threading.Thread(target=open_later).start()

    stop_workflow, workflow_worker = start_workflow_monitor(srv.ctx)
    try:
        srv.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        log.write('已停止')
    finally:
        stop_workflow.set()
        workflow_worker.join(timeout=5)
        srv.server_close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
