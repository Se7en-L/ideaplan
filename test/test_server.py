# -*- coding: utf-8 -*-
"""本地数据服务的单元测试。只用标准库，不需要安装任何东西。

用法：py test/test_server.py        （或 python test/test_server.py）
每个用例都在临时目录里起一个真实的服务，然后用 urllib 走接口。"""
import json
import os
import shutil
import socket
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, 'server'))
import server  # noqa: E402

PAGE = '<!doctype html><html><body>工作台页面</body></html>'.encode('utf-8')


class FakeLog(object):
    def __init__(self):
        self.lines = []

    def write(self, message):
        self.lines.append(message)


def state_with(titles):
    """一份最小可用的台账数据"""
    items = [{'id': 'I-%04d' % (i + 1), 'title': t, 'category': '团队管理'} for i, t in enumerate(titles)]
    return {'version': 1, 'seq': len(items), 'demo': False, 'settings': {'targetShare': 70},
            'items': items, 'logs': [], 'investments': [], 'sources': []}


def read(path):
    with open(path, 'rb') as f:
        return f.read()


def write(path, data):
    with open(path, 'wb') as f:
        f.write(data)


class ServerCase(unittest.TestCase):
    """起一个真实的服务：临时数据目录 + 随机端口"""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='vd-srv-test-')
        self.data_dir = os.path.join(self.tmp, 'data')
        self.root = os.path.join(self.tmp, 'ideaplan')
        os.makedirs(os.path.join(self.root, 'dist'))
        write(os.path.join(self.root, 'dist', 'workbench.html'), PAGE)
        self.log = FakeLog()
        self.store = server.Store(self.data_dir, self.log)
        self.store.prepare()
        self.srv = server.make_server(self.store, self.root, self.log, 0)
        self.port = self.srv.server_address[1]
        self.thread = threading.Thread(target=self.srv.serve_forever, kwargs={'poll_interval': 0.1})
        self.thread.daemon = True
        self.thread.start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def call(self, method, path, body=None, headers=None, raw=None):
        """返回 (状态码, 响应头, 解析后的 JSON 或 None, 原始响应体)"""
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        if raw is not None:
            data = raw
        elif body is not None:
            data = json.dumps(body, ensure_ascii=False).encode('utf-8')
        else:
            data = None
        req = urllib.request.Request('http://127.0.0.1:%d%s' % (self.port, path), data=data, method=method)
        if data is not None:
            req.add_header('Content-Type', 'application/json; charset=utf-8')
        for key, value in (headers or {}).items():
            req.add_header(key, value)
        try:
            with opener.open(req, timeout=5) as r:
                status, hdrs, payload = r.status, dict(r.headers), r.read()
        except urllib.error.HTTPError as e:
            status, hdrs, payload = e.code, dict(e.headers), e.read()
        try:
            parsed = json.loads(payload.decode('utf-8'))
        except ValueError:
            parsed = None
        return status, hdrs, parsed, payload

    def put(self, state, rev, **kw):
        return self.call('PUT', '/api/state', body={'rev': rev, 'state': state}, **kw)

    def listdir(self, path):
        return sorted(os.listdir(path))


class FirstRunTest(ServerCase):
    def test_first_run_has_no_data_file(self):
        """首次运行：还没有数据文件"""
        status, _, body, _ = self.call('GET', '/api/state')
        self.assertEqual(status, 200)
        self.assertEqual(body, {'rev': None, 'state': None, 'exists': False, 'damaged': False, 'modifiedAt': None})
        status, _, h, _ = self.call('GET', '/api/health')
        self.assertEqual(status, 200)
        self.assertEqual(h['app'], server.APP)
        self.assertEqual(h['version'], server.VERSION)
        self.assertEqual((h['exists'], h['damaged'], h['notice']), (False, False, None))
        self.assertTrue(h['dataFile'].endswith('workbench.json'))
        self.assertFalse(os.path.exists(self.store.path))

    def test_creates_data_dir_on_demand(self):
        """数据目录不存在时自动创建，快照目录也一起建好"""
        other = server.Store(os.path.join(self.tmp, 'new', 'nested'), self.log)
        other.prepare()
        self.assertTrue(os.path.isdir(other.backup_dir))


class PageTest(ServerCase):
    def test_serves_the_page(self):
        """页面由服务提供，每次都从磁盘读"""
        status, h, _, payload = self.call('GET', '/')
        self.assertEqual(status, 200)
        self.assertEqual(payload, PAGE)
        self.assertTrue(h['Content-Type'].startswith('text/html'))
        self.assertEqual(h['Cache-Control'], 'no-store')
        self.assertEqual(self.call('GET', '/index.html')[3], PAGE)
        write(os.path.join(self.root, 'dist', 'workbench.html'), b'new page')
        self.assertEqual(self.call('GET', '/?x=1#dashboard')[3], b'new page')

    def test_only_whitelisted_paths(self):
        """只开放列出来的路径，不能借它读别的文件"""
        write(self.store.path, b'secret')
        for path in ('/api/nope', '/data/workbench.json', '/../server/server.py', '/dist/workbench.html', '/favicon.ico'):
            self.assertEqual(self.call('GET', path)[0], 404, path)
        self.assertEqual(self.call('PUT', '/api/other', body={})[0], 404)
        self.assertEqual(self.call('POST', '/api/other', body={})[0], 404)


class WorkflowRoutesTest(ServerCase):
    def test_task_routes_use_current_saved_items_and_validate_revision(self):
        state = state_with(['在办事项', '已完成事项'])
        state['items'][1]['status'] = '已完成'
        _, _, saved, _ = self.put(state, None)
        period = {'from': '2026-12-08', 'to': '2026-12-12'}
        task_url = '/api/workflow/tasks'
        self.assertEqual(self.call('POST', task_url, body=dict(period, rev='old'))[0], 409)
        self.assertEqual(self.call('POST', task_url, body={'from': '2026-02-30', 'to': '2026-12-12'})[0], 400)
        self.assertEqual(self.call('POST', task_url, body=period, headers={'Origin': 'http://outside.example'})[0], 403)
        status, _, task, _ = self.call('POST', task_url, body=dict(period, rev=saved['rev']))
        self.assertEqual(status, 201)
        self.assertEqual(task['status'], 'pending')
        report = self.call('GET', '/api/workflow')[2]
        task_path = os.path.join(report['paths']['tasks'], task['fileName'])
        task_payload = json.loads(read(task_path).decode('utf-8'))
        self.assertEqual(task_payload['period'], period)
        self.assertEqual(task_payload['taskId'], task['id'])
        self.assertEqual([item['title'] for item in task_payload['openItems']], ['在办事项'])
        self.assertEqual(task_payload['output']['path'], task['output'])
        self.assertEqual(self.call('POST', '/api/workflow/open', body={'folder': 'backup'})[0], 400)
        self.assertEqual(self.call('GET', '/api/workflow/file?name=missing.json')[0], 404)

    def test_automation_refresh_does_not_accept_other_writers_or_overwrite_a_dirty_page(self):
        rev, _ = self.store.save(state_with(['初始']), None)
        next_rev, _ = self.store.save_automated(state_with(['初始', '后台导入']), rev)
        newest, _ = self.store.save_automated(state_with(['初始', '后台导入', '又一次导入']), next_rev)
        url = '/api/workflow/updates?rev=' + rev
        status, _, data, _ = self.call('GET', url)
        self.assertEqual((status, data['rev']), (200, newest))
        self.assertEqual(len(data['state']['items']), 3)
        status, _, data, _ = self.put(state_with(['页面正在编辑']), rev)
        self.assertEqual((status, data['automation']), (409, True))
        self.assertEqual(self.store.current()[0], newest)
        actual, _ = self.store.save(state_with(['其他窗口已保存']), newest)
        self.store.save_automated(state_with(['其他窗口已保存', '后台新导入']), actual)
        self.assertEqual(self.call('GET', url)[2], {'changed': False})


class StateTest(ServerCase):
    def test_save_then_read(self):
        """保存后文件内容正确，读回来一致"""
        seen = []
        self.store.on_save.append(seen.append)
        st = state_with(['直客融资预审上线', '挽损看板'])
        status, _, body, _ = self.put(st, None)
        self.assertEqual(status, 200, body)
        self.assertEqual(body['rev'], server.file_token(self.store.path))
        self.assertTrue(body['savedAt'])
        text = read(self.store.path).decode('utf-8')
        self.assertIn('直客融资预审上线', text)
        self.assertNotIn('\\u', text)
        self.assertEqual(json.loads(text), st)
        self.assertEqual(self.listdir(self.data_dir), ['backup', 'workbench.json'])  # 没留下临时文件
        status, _, body, _ = self.call('GET', '/api/state')
        self.assertEqual((status, body['rev'], body['state'], body['exists'], body['damaged']), (200, server.file_token(self.store.path), st, True, False))
        self.assertEqual(seen, [st])
        h = self.call('GET', '/api/health')[2]
        self.assertEqual((h['exists'], h['damaged']), (True, False))
        self.assertTrue(h['modifiedAt'])

    def test_stale_token_is_rejected(self):
        """带着过期的文件指纹来保存会被拒绝，文件保持不变"""
        rev1 = self.put(state_with(['a']), None)[2]['rev']
        status, _, body, _ = self.put(state_with(['b']), None)
        self.assertEqual(status, 409)
        self.assertEqual(body, {'error': 'conflict', 'rev': rev1})
        self.assertEqual(server.file_token(self.store.path), rev1)
        rev2 = self.put(state_with(['b']), rev1)[2]['rev']
        self.assertNotEqual(rev2, rev1)
        self.assertEqual(len(rev1), 16)

    def test_invalid_payload_leaves_file_untouched(self):
        """内容不合法时返回 400，不碰文件"""
        rev = self.put(state_with(['a']), None)[2]['rev']
        bad = [
            ({'rev': rev}, None),
            ({'rev': rev, 'state': {'settings': {}}}, None),
            ({'rev': rev, 'state': {'settings': {}, 'items': 'x'}}, None),
            ({'rev': rev, 'state': [1, 2]}, None),
            (None, b'{bad json'),
            (None, b'\xff\xfe\x00'),
        ]
        for body, raw in bad:
            if raw is None:
                status, _, out, _ = self.call('PUT', '/api/state', body=body)
            else:
                status, _, out, _ = self.call('PUT', '/api/state', raw=raw)
            self.assertEqual(status, 400, (body, raw))
            self.assertTrue(out['error'])
        self.assertEqual(server.file_token(self.store.path), rev)

    def test_hand_edit_is_detected(self):
        """手工改过文件（包括带 BOM 保存）：读得到新内容，旧页面的保存会被拦下"""
        rev1 = self.put(state_with(['a']), None)[2]['rev']
        edited = state_with(['a'])
        edited['note'] = '手工加的'
        write(self.store.path, b'\xef\xbb\xbf' + json.dumps(edited, indent=4).encode('utf-8'))
        _, _, body, _ = self.call('GET', '/api/state')
        rev2 = body['rev']
        self.assertNotEqual(rev2, rev1)
        self.assertEqual((body['state']['note'], body['damaged']), ('手工加的', False))
        self.assertEqual(self.put(state_with(['b']), rev1)[0], 409)
        self.assertEqual(self.put(state_with(['b']), rev2)[0], 200)

    def test_damaged_file_is_kept(self):
        """运行中文件被改坏：读的时候明确告知；要覆盖它时先改名留存"""
        self.put(state_with(['a']), None)
        write(self.store.path, b'{broken')
        _, _, body, _ = self.call('GET', '/api/state')
        self.assertEqual((body['damaged'], body['state'], body['exists']), (True, None, True))
        self.assertTrue(self.call('GET', '/api/health')[2]['damaged'])
        self.assertEqual(self.put(state_with(['c']), None)[0], 409)  # 指纹不对，不会误覆盖
        kept = [n for n in self.listdir(self.data_dir) if n.startswith('workbench.corrupt-')]
        self.assertEqual(kept, [])
        self.assertEqual(self.put(state_with(['c']), body['rev'])[0], 200)
        kept = [n for n in self.listdir(self.data_dir) if n.startswith('workbench.corrupt-')]
        self.assertEqual(len(kept), 1)
        self.assertEqual(read(os.path.join(self.data_dir, kept[0])), b'{broken')


class SecurityTest(ServerCase):
    def test_host_header(self):
        """Host 不是本机地址的请求一律拒绝（防 DNS 重绑定）"""
        self.assertEqual(self.call('GET', '/api/health', headers={'Host': 'evil.example.com:80'})[0], 403)
        self.assertEqual(self.call('GET', '/', headers={'Host': 'evil.example.com:80'})[0], 403)
        self.assertEqual(self.call('GET', '/api/health', headers={'Host': 'localhost:%d' % self.port})[0], 200)
        self.assertEqual(self.call('GET', '/api/health')[0], 200)

    def test_write_origin(self):
        """写请求只接受页面自己的来源；file:// 页面和别的网站都不行"""
        st = state_with(['a'])
        self.assertEqual(self.put(st, None, headers={'Origin': 'http://evil.example'})[0], 403)
        self.assertEqual(self.put(st, None, headers={'Origin': 'null'})[0], 403)
        self.assertEqual(self.put(st, None, headers={'Origin': 'http://127.0.0.1:%d' % (self.port + 1)})[0], 403)
        self.assertEqual(self.call('POST', '/api/snapshot', headers={'Origin': 'null'})[0], 403)
        self.assertFalse(os.path.exists(self.store.path))
        self.assertEqual(self.put(st, None, headers={'Origin': 'http://127.0.0.1:%d' % self.port})[0], 200)
        rev = server.file_token(self.store.path)
        self.put(state_with(['b']), rev, headers={'Origin': 'http://localhost:%d' % self.port})
        self.assertNotEqual(server.file_token(self.store.path), rev)
        self.assertTrue(any('其他来源' in line for line in self.log.lines))

    def test_no_cors_except_health(self):
        """只给 health 开放跨域（供老方式页面探测），并且不返回数据"""
        status, h, body, _ = self.call('GET', '/api/health', headers={'Origin': 'null'})
        self.assertEqual((status, h.get('Access-Control-Allow-Origin'), body['app']), (200, 'null', server.APP))
        _, h, _, _ = self.call('GET', '/api/state', headers={'Origin': 'null'})
        self.assertNotIn('Access-Control-Allow-Origin', h)
        _, h, _, _ = self.call('GET', '/', headers={'Origin': 'http://evil.example'})
        self.assertNotIn('Access-Control-Allow-Origin', h)
        status, h, _, _ = self.call('OPTIONS', '/api/state', headers={'Origin': 'http://evil.example'})
        self.assertEqual((status, h.get('Access-Control-Allow-Origin')), (403, None))

    def test_body_limit(self):
        """请求体声明超过上限时直接拒绝"""
        s = socket.create_connection(('127.0.0.1', self.port), timeout=5)
        try:
            s.sendall(('PUT /api/state HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nContent-Length: %d\r\n\r\n'
                       % (self.port, server.MAX_BODY + 1)).encode('ascii'))
            response = b''
            while b'\r\n\r\n' not in response:   # 把响应头读完再关，否则服务端会报连接错误
                response += s.recv(200)
            self.assertTrue(response.startswith(b'HTTP/1.1 413'))
        finally:
            s.close()
        self.assertFalse(os.path.exists(self.store.path))

    def test_rejection_is_delivered_cleanly(self):
        """被拒绝的写请求也要把响应完整送达，不能变成连接被中止"""
        big = {'x': 'y' * 200000}
        for headers in ({'Origin': 'null'}, {'Origin': 'http://evil.example'}):
            status, _, body, _ = self.put(big, None, headers=headers)
            self.assertEqual((status, body['error']), (403, 'forbidden'))
        status, _, body, _ = self.call('POST', '/api/nope', body=big)
        self.assertEqual((status, body['error']), (404, 'not found'))
        self.assertFalse(os.path.exists(self.store.path))


class SnapshotTest(ServerCase):
    def snapshots(self):
        return [n for n in self.listdir(self.store.backup_dir)]

    def test_snapshot(self):
        """没有文件时不留；内容和最近一份相同不重复留；变了才留"""
        self.assertEqual(self.call('POST', '/api/snapshot')[2], {'file': None})
        self.put(state_with(['a']), None)
        first = self.call('POST', '/api/snapshot')[2]['file']
        self.assertTrue(first and os.path.isfile(first))
        self.assertEqual(read(first), read(self.store.path))
        self.assertEqual(self.call('POST', '/api/snapshot')[2]['file'], first)
        self.assertEqual(len(self.snapshots()), 1)
        self.put(state_with(['b']), server.file_token(self.store.path))
        second = self.call('POST', '/api/snapshot')[2]['file']
        self.assertNotEqual(second, first)
        self.assertEqual(len(self.snapshots()), 2)

    def test_keeps_latest_30(self):
        """只保留最近 30 份"""
        for i in range(35):
            write(os.path.join(self.store.backup_dir, 'workbench-20200101-%06d.json' % i), b'{"old": %d}' % i)
        self.put(state_with(['a']), None)
        names = self.call('POST', '/api/snapshot')[2]['file']
        self.assertIn(names, [os.path.join(self.store.backup_dir, n) for n in self.snapshots()])
        snaps = self.snapshots()
        self.assertEqual(len(snaps), server.SNAPSHOT_KEEP)
        self.assertEqual(snaps[-1], os.path.basename(names))
        self.assertEqual(snaps[0], 'workbench-20200101-000006.json')  # 36 份去掉最旧的 6 份

    def test_snapshot_checks_revision_before_copying(self):
        rev = self.put(state_with(['新内容']), None)[2]['rev']
        status, _, body, _ = self.call('POST', '/api/snapshot', body={'rev': 'stale'})
        self.assertEqual((status, body['rev'], self.snapshots()), (409, rev, []))
        status, _, body, _ = self.call('POST', '/api/snapshot', body={'rev': rev})
        self.assertEqual((status, body['rev']), (200, rev))
        self.assertEqual(read(body['file']), read(self.store.path))

    def test_snapshot_failure_keeps_original(self):
        rev = self.put(state_with(['原内容']), None)[2]['rev']
        original = read(self.store.path)

        def fail(*args):
            raise OSError('无法写入快照')

        self.store._atomic_write = fail
        status, _, body, _ = self.call('POST', '/api/snapshot', body={'rev': rev})
        self.assertEqual(status, 500)
        self.assertIn('留快照失败', body['error'])
        self.assertEqual((read(self.store.path), self.snapshots()), (original, []))


class StartupTest(unittest.TestCase):
    """不起服务，只测启动时的目录准备、损坏恢复、每日快照"""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='vd-srv-start-')
        self.log = FakeLog()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def make(self, name='data'):
        return server.Store(os.path.join(self.tmp, name), self.log)

    def test_daily_snapshot(self):
        """每天第一次启动留一份；内容没变不重复留"""
        st = self.make()
        os.makedirs(st.backup_dir)
        write(st.path, b'{"settings": {}, "items": []}')
        old = os.path.join(st.backup_dir, 'workbench-20200101-000000.json')
        write(old, b'{"settings": {}, "items": []}')
        st.prepare()
        self.assertEqual(st.snapshots(), [old])  # 和最近一份快照相同，不留
        write(st.path, b'{"settings": {}, "items": [{"id": "I-0001"}]}')
        st.prepare()
        self.assertEqual(len(st.snapshots()), 2)
        write(st.path, b'{"settings": {}, "items": [{"id": "I-0001"}, {"id": "I-0002"}]}')
        st.prepare()  # 今天已经留过了
        self.assertEqual(len(st.snapshots()), 2)

    def test_recovers_from_snapshot(self):
        """数据文件损坏：改名留存，用最近一份快照恢复，并给出提示"""
        st = self.make()
        os.makedirs(st.backup_dir)
        good = b'{"settings": {"targetShare": 70}, "items": [{"id": "I-0001"}]}'
        write(os.path.join(st.backup_dir, 'workbench-20260101-090000.json'), b'{"settings": {}, "items": []}')
        write(os.path.join(st.backup_dir, 'workbench-20260102-090000.json'), good)
        write(st.path, b'{"settings": {}, "items": [broken')
        st.prepare()
        self.assertEqual(read(st.path), good)
        self.assertIn('已自动用最近一份快照恢复（workbench-20260102-090000.json）', st.notice)
        kept = [n for n in os.listdir(st.dir) if n.startswith('workbench.corrupt-')]
        self.assertEqual(len(kept), 1)
        self.assertEqual(read(os.path.join(st.dir, kept[0])), b'{"settings": {}, "items": [broken')
        self.assertEqual(st.save({'settings': {}, 'items': []}, server.file_token(st.path))[0], server.file_token(st.path))

    def test_recovers_without_snapshot(self):
        """损坏且没有快照：从空数据开始，同样留住坏文件"""
        st = self.make()
        os.makedirs(st.backup_dir)
        write(st.path, b'not json at all')
        st.prepare()
        self.assertFalse(os.path.exists(st.path))
        self.assertIn('没有快照可用', st.notice)
        self.assertTrue(st.recovered_empty)
        self.assertEqual(len([n for n in os.listdir(st.dir) if n.startswith('workbench.corrupt-')]), 1)

    def test_recovery_skips_broken_backups_and_sorts_suffixes_numerically(self):
        st = self.make()
        os.makedirs(st.backup_dir)
        prefix = os.path.join(st.backup_dir, 'workbench-20260102-090000')
        older = b'{"settings": {}, "items": []}'
        good = b'{"settings": {}, "items": [{"id": "I-0001"}]}'
        write(prefix + '.json', older)
        write(prefix + '-2.json', older)
        write(prefix + '-10.json', good)
        write(prefix + '-11.json', b'{"settings": {}, "items": [null]}')
        write(prefix + '-12.json', b'broken snapshot')
        write(st.path, b'{"settings": {}, "items": null}')
        st.prepare()
        self.assertEqual(read(st.path), good)
        self.assertIn('workbench-20260102-090000-10.json', st.notice)

    def test_healthy_file_is_left_alone(self):
        st = self.make()
        os.makedirs(os.path.dirname(st.path))
        write(st.path, b'{"settings": {}, "items": []}')
        st.prepare()
        self.assertEqual((st.notice, read(st.path)), (None, b'{"settings": {}, "items": []}'))
        self.assertEqual(len(st.snapshots()), 1)  # 当天第一次启动，留了一份数据快照
        self.assertEqual(read(st.snapshots()[0]), b'{"settings": {}, "items": []}')

    def test_unusable_data_dir(self):
        """数据目录建不出来时给出明确的失败原因"""
        blocked = os.path.join(self.tmp, 'blocked')
        write(blocked, b'I am a file, not a directory')
        st = server.Store(os.path.join(blocked, 'data'), self.log)
        with self.assertRaises(server.Fatal) as ctx:
            st.prepare()
        self.assertIn('无法创建数据目录', str(ctx.exception))

    def test_config(self):
        """config.ini：能读、带 BOM 也能读、端口不合法时报错"""
        path = os.path.join(self.tmp, 'config.ini')
        self.assertEqual(server.load_config(path), {'port': server.DEFAULT_PORT, 'data_dir': '', 'open_browser': True})
        with open(path, 'wb') as f:
            f.write(('; 注释\n[server]\nport = 19000\nopen_browser = false\n[data]\ndir = H:\\工作台\n').encode('utf-8-sig'))
        self.assertEqual(server.load_config(path), {'port': 19000, 'data_dir': 'H:\\工作台', 'open_browser': False})
        write(path, b'[server]\nport = 99999\n')
        with self.assertRaises(server.Fatal):
            server.load_config(path)
        write(path, b'[server\nport = 1\n')
        with self.assertRaises(server.Fatal):
            server.load_config(path)


class SingleInstanceTest(ServerCase):
    def test_second_launch_joins_the_first(self):
        """重复启动：同一个数据文件时复用已在运行的服务；端口被别的程序或别的数据目录占用时往后找"""
        s = socket.socket()
        s.bind(('127.0.0.1', 0))
        port = s.getsockname()[1]
        s.close()
        root = self.root
        second = server.Store(os.path.join(self.tmp, 'second'), self.log)
        second.prepare()
        third = server.Store(os.path.join(self.tmp, 'third'), self.log)
        third.prepare()
        srv2, running = server.listen(second, root, self.log, port)
        self.assertIsNone(running)
        thread = threading.Thread(target=srv2.serve_forever, kwargs={'poll_interval': 0.1})
        thread.daemon = True
        thread.start()
        try:
            srv_none, running = server.listen(server.Store(second.dir, self.log), root, self.log, port)
            self.assertIsNone(srv_none)
            self.assertEqual((running['app'], running['port'], running['dataFile']), (server.APP, port, second.path))
            srv3, running3 = server.listen(third, root, self.log, port)
            self.assertIsNone(running3)
            self.assertEqual(srv3.server_address[1], port + 1)
            srv3.server_close()
            self.assertTrue(any('被占用' in line for line in self.log.lines))
        finally:
            srv2.shutdown()
            srv2.server_close()

    @unittest.skipUnless(sys.platform == 'win32', '只在 Windows 上打开资源管理器')
    def test_open_folder(self):
        """页面上的"打开数据目录"调起资源管理器"""
        opened = []
        original = os.startfile
        os.startfile = opened.append
        try:
            status, _, body, _ = self.call('POST', '/api/open-folder')
        finally:
            os.startfile = original
        self.assertEqual((status, body, opened), (200, {'ok': True}, [self.data_dir]))


if __name__ == '__main__':
    unittest.main(verbosity=2)
