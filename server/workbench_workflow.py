# -*- coding: utf-8 -*-
"""在工作台数据目录中交换任务文件和 JSON 结果。"""

import datetime
import hashlib
import heapq
import json
import os
import re
import stat
import threading
import time
import uuid

import auto_import


TASK_ID = r'T-\d{8}-\d{6}-[0-9a-f]{10}'
TASK_NAME = re.compile(r'^任务_(' + TASK_ID + r')\.json$')
RESULT_NAME = re.compile(r'^总结_(' + TASK_ID + r')\.json$', re.IGNORECASE)
MAX_JSON = 2 * 1024 * 1024
SCAN_LIMIT = 16
LIST_LIMIT = 60
REPARSE_POINT = getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 0x400)


class WorkflowError(ValueError):
    pass


class WorkflowRevisionError(WorkflowError):
    pass


class UnstableFile(Exception):
    pass


def _linked(stat_result):
    return stat.S_ISLNK(stat_result.st_mode) or getattr(stat_result, 'st_file_attributes', 0) & REPARSE_POINT


def _directory(path):
    try:
        info = os.lstat(path)
    except FileNotFoundError:
        return False
    if _linked(info) or not stat.S_ISDIR(info.st_mode):
        raise WorkflowError('任务交换目录被文件、链接或重解析点占用：' + os.path.basename(path))
    return True


def _signature(info):
    identity = info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns
    # Windows 对路径和打开的句柄可能返回不同的创建时间。
    return identity if os.name == 'nt' else identity + (info.st_ctime_ns,)


def _regular(path):
    try:
        info = os.lstat(path)
    except FileNotFoundError:
        return None
    return info if stat.S_ISREG(info.st_mode) and not _linked(info) else None


def _read(path, expected):
    flags = os.O_RDONLY | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
    with os.fdopen(os.open(path, flags), 'rb') as handle:
        actual = os.fstat(handle.fileno())
        if not stat.S_ISREG(actual.st_mode) or _signature(actual) != _signature(expected):
            raise UnstableFile()
        raw = handle.read(MAX_JSON + 1)
    current = _regular(path)
    if current is None or _signature(current) != _signature(expected) or len(raw) != min(expected.st_size, MAX_JSON + 1):
        raise UnstableFile()
    return raw


def _date(value):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        raise WorkflowError('请选择有效的起始日期和结束日期')
    try:
        return datetime.datetime.strptime(value, '%Y-%m-%d').date()
    except ValueError:
        raise WorkflowError('请选择有效的起始日期和结束日期')


def _stamp(seconds):
    return datetime.datetime.fromtimestamp(seconds).isoformat(timespec='seconds')


def _is_json(name):
    return not name.startswith('.') and name.lower().endswith('.json')


def _atomic_json(path, value):
    raw = (json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + '\n').encode('utf-8')
    if len(raw) > MAX_JSON:
        raise WorkflowError('任务文件超过 2 MB，请先缩小台账中的在办事项范围')
    temporary = os.path.join(os.path.dirname(path), '.write-' + uuid.uuid4().hex + '.tmp')
    try:
        with open(temporary, 'xb') as handle:
            handle.write(raw)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


class Workflow:
    def __init__(self, store, log, settle_seconds=2, invalid_seconds=10):
        self.store = store
        self.log = log
        self.root = os.path.realpath(store.dir)
        self.lock = threading.RLock()
        self.observed = {}
        self.settle_seconds = settle_seconds
        self.invalid_seconds = invalid_seconds
        self.folders = {
            'tasks': ('tasks', '待处理'), 'completedTasks': ('tasks', '已完成'),
            'inbox': ('inbox',), 'staging': ('inbox', '.处理中'),
            'imported': ('inbox', '已导入'), 'review': ('inbox', '待确认'), 'failed': ('inbox', '失败'),
        }

    def _path(self, folder, create=False):
        path = self.root
        for component in self.folders[folder]:
            path = os.path.join(path, component)
            if not _directory(path):
                if not create:
                    return None
                os.makedirs(path, exist_ok=True)
                _directory(path)
        return path

    def open_path(self, folder):
        if folder not in ('tasks', 'completedTasks', 'inbox', 'review', 'imported', 'failed'):
            raise WorkflowError('不能打开该目录')
        with self.lock:
            return self._path(folder, create=True)

    def _entries(self, folder, accepts, limit, newest=False):
        directory = self._path(folder)
        if not directory:
            return []

        def regular_files(entries):
            for entry in entries:
                if not accepts(entry.name):
                    continue
                info = _regular(entry.path)
                if info:
                    yield entry.name, entry.path, info

        def rank(row):
            return (-row[2].st_mtime_ns if newest else row[2].st_mtime_ns), row[0]

        with os.scandir(directory) as entries:
            return heapq.nsmallest(limit, regular_files(entries), key=rank)

    @staticmethod
    def _public_task(task, state):
        return {
            'id': task['taskId'], 'from': task['period']['from'], 'to': task['period']['to'],
            'createdAt': task['createdAt'], 'output': task['output']['path'],
            'fileName': '任务_' + task['taskId'] + '.json', 'status': state,
        }

    @staticmethod
    def _task(path, info, task_id):
        try:
            if info.st_size > MAX_JSON:
                return None
            task = json.loads(_read(path, info).decode('utf-8-sig'))
            if task['format'] != 'vd-workbench-task' or task['taskId'] != task_id:
                return None
            for value in (task['period']['from'], task['period']['to'], task['createdAt'], task['output']['path']):
                if not isinstance(value, str):
                    return None
            return task
        except (OSError, UnstableFile, KeyError, ValueError, TypeError, RecursionError):
            return None

    def create_task(self, from_date, to_date, expected_rev=None):
        start, end = _date(from_date), _date(to_date)
        if start > end:
            raise WorkflowError('起始日期须早于或等于结束日期')
        with self.lock:
            rev, state = self.store.current()
            if expected_rev is not None and expected_rev != rev:
                raise WorkflowRevisionError('台账已更新，请加载最新数据后再创建任务')
            if state is None:
                raise WorkflowError('请先打开工作台并确认可读取当前台账')
            now = datetime.datetime.now()
            task_id = 'T-' + now.strftime('%Y%m%d-%H%M%S-') + uuid.uuid4().hex[:10]
            filename = '总结_' + task_id + '.json'
            path = os.path.join(self._path('tasks', create=True), '任务_' + task_id + '.json')
            inbox = self._path('inbox', create=True)
            direction_fields = ('id', 'name', 'strategic', 'keywords')
            item_fields = ('id', 'title', 'directionId', 'status', 'owner', 'nextStep', 'dueDate')
            task = {
                'format': 'vd-workbench-task', 'version': 1, 'type': 'summarize', 'taskId': task_id,
                'createdAt': now.isoformat(timespec='seconds'), 'period': {'from': from_date, 'to': to_date},
                'directions': [{key: row[key] for key in direction_fields if key in row}
                               for row in state['settings'].get('directions', [])],
                'openItems': [{key: row[key] for key in item_fields if key in row} for row in state['items']
                              if row.get('status') not in ('已完成', '已搁置')],
                'output': {'format': 'iwork-summary', 'version': 1, 'encoding': 'utf-8',
                           'fileName': filename, 'path': os.path.join(inbox, filename)},
                'instructions': [
                    '整理指定日期范围（含首尾）的邮件和即时消息，每个事项一条记录。',
                    '输出 JSON 须包含 format、version、taskId、generatedAt、period 和 items。',
                    '已有事项请填在办清单中的 itemId。新事项填写 title，不填写 itemId。',
                    '每条记录填写 title、date、type、summary，下一步放在 todo，可附 channels 沟通量。没有记录时 items 填空数组。',
                    '先以临时名称写完文件，再改为指定的结果文件名。成功接收后，工作台负责归档任务和结果。',
                ],
            }
            _atomic_json(path, task)
            return self._public_task(task, 'pending')

    @staticmethod
    def _meta_path(path):
        name_key = hashlib.sha256(os.path.basename(path).encode('utf-8', errors='surrogatepass')).hexdigest()
        return os.path.join(os.path.dirname(path), '.status-' + name_key + '.json')

    def status(self):
        with self.lock:
            tasks, files = [], []
            for folder, state in (('tasks', 'pending'), ('completedTasks', 'completed')):
                for name, path, info in self._entries(folder, TASK_NAME.fullmatch, LIST_LIMIT, newest=True):
                    task = self._task(path, info, TASK_NAME.fullmatch(name)[1])
                    if task:
                        tasks.append(self._public_task(task, state))
            for folder in ('inbox', 'staging', 'imported', 'review', 'failed'):
                for name, path, info in self._entries(folder, _is_json, LIST_LIMIT, newest=True):
                    state = 'pending' if folder in ('inbox', 'staging') else folder
                    row = {'name': name, 'status': state, 'modifiedAt': _stamp(info.st_mtime), 'message': ''}
                    meta_path = self._meta_path(path)
                    meta_info = _regular(meta_path) if state != 'pending' else None
                    if meta_info and meta_info.st_size < 8192:
                        try:
                            meta = json.loads(_read(meta_path, meta_info).decode('utf-8'))
                            if isinstance(meta, dict):
                                for key in ('message', 'taskId', 'handledAt'):
                                    if isinstance(meta.get(key), str):
                                        row[key] = meta[key]
                        except (OSError, UnstableFile, ValueError, RecursionError):
                            pass
                    files.append(row)
            tasks.sort(key=lambda row: row['createdAt'], reverse=True)
            files.sort(key=lambda row: row.get('handledAt', row['modifiedAt']), reverse=True)
            return {
                'paths': {key: os.path.join(self.root, *parts) for key, parts in self.folders.items()
                          if key in ('tasks', 'completedTasks', 'inbox', 'review', 'imported', 'failed')},
                'tasks': tasks[:LIST_LIMIT], 'files': files[:LIST_LIMIT],
            }

    def review_file(self, name):
        if (not isinstance(name, str) or not _is_json(name) or len(name) > 255
                or any(char in name for char in '/\\:\x00') or any(ord(char) < 32 for char in name)):
            raise WorkflowError('结果文件名无效')
        with self.lock:
            directory = self._path('review')
            path = os.path.join(directory, name) if directory else None
            info = _regular(path) if path else None
            if info is None:
                raise FileNotFoundError(name)
            if info.st_size > MAX_JSON:
                raise WorkflowError('结果文件超过目录导入的大小限制')
            try:
                return {'name': name, 'text': _read(path, info).decode('utf-8-sig'), 'lastModified': info.st_mtime_ns // 1000000}
            except (UnicodeDecodeError, UnstableFile):
                raise WorkflowError('结果文件已被修改或无法读取，请重新扫描')

    def _linked_task(self, name, data):
        default_name = RESULT_NAME.fullmatch(name)
        named_id = default_name[1] if default_name else None
        body_id = data.get('taskId') if isinstance(data, dict) else None
        if body_id is not None and (not isinstance(body_id, str) or not re.fullmatch(TASK_ID, body_id)):
            raise auto_import.NeedsReview('结果中的任务编号无效，请核对生成的任务文件')
        if named_id and body_id and named_id != body_id:
            raise auto_import.NeedsReview('结果文件名和正文的任务编号不同')
        task_id = named_id or body_id
        if task_id is None:
            return None
        for folder in ('tasks', 'completedTasks'):
            directory = self._path(folder)
            path = os.path.join(directory, '任务_' + task_id + '.json') if directory else None
            info = _regular(path) if path else None
            task = self._task(path, info, task_id) if info else None
            if task:
                return task
        raise auto_import.NeedsReview('未找到对应任务，请核对任务编号')

    @staticmethod
    def _check_task_scope(task, data):
        if not task or not isinstance(data, dict):
            return
        expected = task['period']
        if 'period' in data:
            period = data['period']
            if not isinstance(period, dict) or any(period.get(key) != expected[key] for key in ('from', 'to')):
                raise auto_import.NeedsReview('结果的时间范围与对应任务不同')
        rows = data.get('items')
        if data.get('format') != 'iwork-summary' or not isinstance(rows, list):
            return
        for row in rows:
            date = row.get('date') if isinstance(row, dict) else None
            if isinstance(date, str) and re.fullmatch(r'\d{4}-\d{2}-\d{2}', date) and not expected['from'] <= date <= expected['to']:
                raise auto_import.NeedsReview('结果有事项日期超出任务的时间范围')

    def _finish_task(self, task_id):
        if not task_id:
            return
        name = '任务_' + task_id + '.json'
        pending = self._path('tasks')
        source = os.path.join(pending, name) if pending else None
        if source and _regular(source):
            target = os.path.join(self._path('completedTasks', create=True), name)
            os.replace(source, target)

    def _archive(self, path, expected, state, message, task_id=None):
        info = _regular(path)
        if info is None or _signature(info) != _signature(expected):
            raise UnstableFile()
        directory = self._path(state, create=True)
        name = os.path.basename(path)
        target = os.path.join(directory, name)
        if os.path.lexists(target):
            target = os.path.join(directory, os.path.splitext(name)[0][:100] + '-' + uuid.uuid4().hex[:12] + '.json')
        meta = {'message': message, 'handledAt': _stamp(time.time())}
        if task_id:
            meta['taskId'] = task_id
        _atomic_json(self._meta_path(target), meta)
        os.replace(path, target)

    def _process(self, path, info, stable_for):
        if info.st_size > MAX_JSON:
            self._archive(path, info, 'failed', 'JSON 文件超过 2 MB')
            return
        try:
            raw = _read(path, info)
            source = raw.decode('utf-8-sig')
            data = json.loads(source)
        except (ValueError, RecursionError):
            if stable_for >= self.invalid_seconds:
                self._archive(path, info, 'failed', '无法解析为 UTF-8 JSON，请修正后重新投递')
            return
        task_id = None
        try:
            task = self._linked_task(os.path.basename(path), data)
            task_id = task['taskId'] if task else None
            self._check_task_scope(task, data)
            digest = hashlib.sha256(raw).hexdigest()
            with self.store.lock:
                rev, state = self.store.current()
                if state is None:
                    return
                if task_id and any(row.get('taskId') == task_id and row.get('automationHash') != digest
                                   for row in state.get('sources', [])):
                    raise auto_import.NeedsReview('该任务已有已导入的结果，请核对这份新结果')
                updated, stats = auto_import.apply(state, source, os.path.basename(path), info.st_mtime_ns // 1000000, digest, task_id)
                if updated is not state:
                    save = getattr(self.store, 'save_automated', self.store.save)
                    save(updated, rev)
        except auto_import.NeedsReview as error:
            self._archive(path, info, 'review', str(error), task_id)
            return
        except auto_import.ImportFailure as error:
            self._archive(path, info, 'failed', str(error), task_id)
            return
        self._finish_task(task_id)
        message = '内容已处理，未重复写入' if stats.get('duplicate') else '新增 %d，更新 %d，跳过 %d' % (
            stats['created'], stats['updated'], stats['skipped'])
        self._archive(path, info, 'imported', message, task_id)

    def scan(self, include_status=True):
        with self.lock:
            now = time.monotonic()
            entries = self._entries('staging', _is_json, SCAN_LIMIT)
            entries += self._entries('inbox', _is_json, SCAN_LIMIT)
            if entries and self.store.current()[1] is None:
                return self.status() if include_status else None
            visiting = {}
            for name, path, info in entries:
                previous = self.observed.get(path)
                identity = _signature(info)
                started = previous[1] if previous and previous[0] == identity else now
                visiting[path] = (identity, started)
                if now - started < self.settle_seconds:
                    continue
                try:
                    if os.path.dirname(path) == os.path.join(self.root, 'inbox'):
                        target = os.path.join(self._path('staging', create=True), name)
                        if os.path.lexists(target):
                            continue
                        current = _regular(path)
                        if current is None or _signature(current) != identity:
                            continue
                        os.replace(path, target)
                        info = _regular(target)
                        if info is None:
                            continue
                        path = target
                        if _signature(info)[:4] != identity[:4]:
                            visiting[path] = (_signature(info), now)
                            continue
                        visiting[path] = (_signature(info), started)
                    self._process(path, info, now - started)
                except (FileNotFoundError, UnstableFile):
                    continue
                except OSError as error:
                    self.log.write('目录导入稍后重试 %s：%s' % (name, error))
            self.observed = visiting
            return self.status() if include_status else None
