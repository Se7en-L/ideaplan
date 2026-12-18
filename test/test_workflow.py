# -*- coding: utf-8 -*-
"""验证文件交接、保留待确认文件以及落盘后归档失败的重试。"""

import hashlib
import json
import os
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(__file__)), 'server'))

from server import Log, Store
from workbench_workflow import Workflow, WorkflowError, WorkflowRevisionError


def summary(task_id=None):
    data = {
        'format': 'iwork-summary', 'version': 1,
        'generatedAt': '2026-12-15 18:00', 'period': {'from': '2026-12-14', 'to': '2026-12-15'},
        'items': [{'title': '移动端联调', 'date': '2026-12-15', 'type': '进展', 'itemId': 'I-0001',
                   'summary': '完成联调并记录结果', 'todo': '准备验收'}],
    }
    if task_id:
        data['taskId'] = task_id
    return data


class WorkflowTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.log = Log(os.path.join(self.tmp.name, 'server.log'))
        self.store = Store(self.tmp.name, self.log)
        self.store.prepare()
        self.workflow = self.make_workflow()

    def make_workflow(self):
        return Workflow(self.store, self.log, settle_seconds=0, invalid_seconds=0)

    def seed(self):
        state = {
            'version': 1, 'seq': 2,
            'settings': {'directions': [{'id': 'other', 'name': '非战略', 'fallback': True, 'strategic': False}]},
            'items': [
                {'id': 'I-0001', 'title': '移动端联调', 'directionId': 'other', 'status': '进行中',
                 'createdAt': '2026-12-01', 'updatedAt': '2026-12-12', 'nextStep': '完成联调'},
                {'id': 'I-0002', 'title': '历史事项', 'directionId': 'other', 'status': '已完成',
                 'createdAt': '2026-12-01', 'doneAt': '2026-12-12'},
            ],
            'logs': [], 'sources': [], 'investments': [],
        }
        return self.store.save(state, None)[0]

    def write_result(self, name, obj):
        path = os.path.join(self.workflow.open_path('inbox'), name)
        raw = json.dumps(obj, ensure_ascii=False).encode('utf-8') if not isinstance(obj, bytes) else obj
        with open(path, 'wb') as handle:
            handle.write(raw)
        return path, raw

    def test_scan_is_lazy_and_waits_for_initial_state(self):
        self.assertEqual(self.workflow.scan()['files'], [])
        self.assertFalse(os.path.exists(os.path.join(self.tmp.name, 'inbox')))
        self.assertFalse(os.path.exists(os.path.join(self.tmp.name, 'tasks')))
        path, _ = self.write_result('01.json', summary())
        self.assertEqual(self.workflow.scan()['files'][0]['status'], 'pending')
        self.assertTrue(os.path.exists(path))
        self.assertEqual(self.store.current(), (None, None))
        self.seed()
        self.assertEqual(self.workflow.scan()['files'][0]['status'], 'imported')

    def test_task_output_and_revision(self):
        revision = self.seed()
        with self.assertRaises(WorkflowRevisionError):
            self.workflow.create_task('2026-12-14', '2026-12-15', 'stale')
        with self.assertRaises(WorkflowError):
            self.workflow.create_task('2026-02-30', '2026-12-15', revision)
        task = self.workflow.create_task('2026-12-14', '2026-12-15', revision)
        path = os.path.join(self.workflow.open_path('tasks'), task['fileName'])
        with open(path, encoding='utf-8') as handle:
            document = json.load(handle)
        self.assertEqual(document['taskId'], task['id'])
        self.assertEqual(document['output']['path'], task['output'])
        self.assertEqual([item['id'] for item in document['openItems']], ['I-0001'])
        self.assertEqual(self.workflow.status()['tasks'], [task])

    def test_restart_and_duplicate_after_archive_failure(self):
        self.seed()
        task = self.workflow.create_task('2026-12-14', '2026-12-15')
        name = os.path.basename(task['output'])
        _, raw = self.write_result(name, summary(task['id']))
        with patch.object(self.workflow, '_archive', side_effect=OSError('结果归档位置暂不可写')):
            status = self.workflow.scan()
        self.assertEqual(status['files'][0]['status'], 'pending')
        rev, saved = self.store.current()
        self.assertEqual(len(saved['logs']), 1)
        self.assertEqual(saved['sources'][-1]['automationHash'], hashlib.sha256(raw).hexdigest())
        self.assertEqual(saved['sources'][-1]['taskId'], task['id'])
        self.workflow = self.make_workflow()
        self.assertEqual(self.workflow.scan()['tasks'][0]['status'], 'completed')
        self.assertEqual(self.workflow.status()['files'][0]['status'], 'imported')
        self.write_result(name, raw)
        files = self.workflow.scan()['files']
        self.assertEqual(len({file['name'] for file in files}), 2)
        self.assertTrue(all(file['status'] == 'imported' for file in files))
        self.assertEqual(self.store.current()[0], rev)

    def test_review_download_failed_json_and_temporary_files(self):
        rev = self.seed()
        task = self.workflow.create_task('2026-12-14', '2026-12-15')
        result = summary(task['id'])
        result['period']['to'] = '2026-12-16'
        self.write_result('时间需核对.json', result)
        self.write_result('格式错误.json', b'{"items":')
        temp, _ = self.write_result('写入中.json.tmp', b'{')
        files = {row['name']: row for row in self.workflow.scan()['files']}
        self.assertEqual(files['时间需核对.json']['status'], 'review')
        self.assertIn('时间范围', files['时间需核对.json']['message'])
        self.assertEqual(files['格式错误.json']['status'], 'failed')
        self.assertTrue(os.path.isfile(temp))
        self.assertEqual(json.loads(self.workflow.review_file('时间需核对.json')['text']), result)
        with self.assertRaises(WorkflowError):
            self.workflow.review_file('../workbench.json')
        with self.assertRaises(FileNotFoundError):
            self.workflow.review_file('格式错误.json')
        self.assertEqual(self.store.current()[0], rev)
        self.assertEqual(self.workflow.status()['tasks'][0]['status'], 'pending')

    def test_waits_for_unchanged_file(self):
        self.seed()
        self.workflow = Workflow(self.store, self.log, settle_seconds=2)
        self.write_result('慢速.json', b'{')
        with patch('workbench_workflow.time.monotonic', return_value=1):
            self.assertEqual(self.workflow.scan()['files'][0]['status'], 'pending')
        self.write_result('慢速.json', summary())
        with patch('workbench_workflow.time.monotonic', return_value=3):
            self.assertEqual(self.workflow.scan()['files'][0]['status'], 'pending')
        with patch('workbench_workflow.time.monotonic', return_value=5):
            self.assertEqual(self.workflow.scan()['files'][0]['status'], 'imported')

    def test_scope_and_distinct_second_result_are_held_for_review(self):
        revision = self.seed()
        task = self.workflow.create_task('2026-12-14', '2026-12-15')
        result = summary(task['id'])
        result['items'][0]['date'] = '2026-12-16'
        self.write_result('范围以外.json', result)
        self.assertEqual(self.workflow.scan()['files'][0]['status'], 'review')
        self.assertEqual(self.store.current()[0], revision)
        result['items'][0]['date'] = '2026-12-15'
        self.write_result('正确版本.json', result)
        self.assertEqual(self.workflow.scan()['tasks'][0]['status'], 'completed')
        revision = self.store.current()[0]
        result['items'][0]['summary'] = '同一任务的第二个独立结果'
        self.write_result('第二份结果.json', result)
        files = {row['name']: row['status'] for row in self.workflow.scan()['files']}
        self.assertEqual(files['第二份结果.json'], 'review')
        self.assertEqual(self.store.current()[0], revision)


if __name__ == '__main__':
    unittest.main(verbosity=2)
