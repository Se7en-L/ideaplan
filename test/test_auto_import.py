# -*- coding: utf-8 -*-
"""目录自动导入回归检查。运行 python test/test_auto_import.py。"""
import hashlib
import json
import os
import sys
import unittest


ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'server'))
from auto_import import ImportFailure, NeedsReview, apply


def blank():
    return {
        'version': 1, 'seq': 0, 'settings': {
            'directions': [{'id': 'direct', 'name': '直客融资', 'strategic': True, 'keywords': ['直客']},
                           {'id': 'other', 'fallback': True}],
            'roles': ['直接产出', '支撑保障'], 'categories': [{'name': '团队管理'}, {'name': '公共事项', 'support': True}]
        }, 'items': [], 'logs': [], 'sources': [], 'investments': []
    }


def data(state, payload, task_id=None, name='总结_2026-12-16.json'):
    text = json.dumps(payload, ensure_ascii=False)
    return apply(state, text, name, 1797408000000, hashlib.sha256(text.encode('utf-8')).hexdigest(), task_id)


def summary(*rows):
    return {'format': 'iwork-summary', 'version': 1, 'items': list(rows)}


def event(title, date='2026-12-16', **extra):
    return dict(dict(title=title, date=date, summary='已同步最新进展'), **extra)


class ImportTest(unittest.TestCase):
    def test_preserves_structured_sample_when_its_result_is_imported(self):
        with open(os.path.join(ROOT, 'samples', '结构化事项导入示例.json'), encoding='utf-8') as handle:
            fixture = json.load(handle)
        fixture['items'][0]['logs'] = [{'date': '2026-12-12', 'text': '已通知业务负责人。', 'id': 'L-example-3',
                                       'at': '2026-12-12T09:00:00+08:00', 'kind': 'manual'}]
        state, stats = data(blank(), fixture, 'T-20261216-a')
        item = state['items'][0]
        self.assertEqual(stats['created'], 1)
        self.assertEqual(item['id'], 'I-0900')
        self.assertEqual(item['createdAt'], '2026-11-26')
        self.assertEqual(item['createdAtTime'], '2026-11-26T09:20:00+08:00')
        self.assertEqual(item['updatedAt'], '2026-12-11')
        self.assertEqual(item['nextStep'], fixture['items'][0]['nextStep'])
        self.assertEqual(item['origin']['date'], '2026-12-14')
        self.assertEqual({log['id'] for log in state['logs']}, {'L-example-1', 'L-example-2', 'L-example-3'})
        self.assertEqual(state['logs'][0]['at'], 1797037200000)
        self.assertEqual(state['logs'][0]['kind'], 'manual')
        self.assertEqual(state['sources'][0]['taskId'], 'T-20261216-a')
        self.assertEqual(len(state['sources'][0]['automationHash']), 64)

    def test_summary_matching_and_receipts(self):
        payload = summary(event('直客接口排期确认', todo='协调联调'), event('资料校对', channels=[{'type': 'im', 'count': 3}]))
        state, stats = data(blank(), payload)
        self.assertEqual((stats['created'], stats['updated']), (2, 0))
        direct = state['items'][0]
        self.assertEqual(direct['directionId'], 'direct')
        self.assertEqual(direct['nextStep'], '协调联调')
        self.assertEqual(state['items'][1]['comm'][0]['count'], 3)
        result, duplicate = data(state, payload, name='另一份同内容的总结.json')
        self.assertIs(result, state)
        self.assertTrue(duplicate['duplicate'])
        target = summary(event('直客接口完成验收', itemId=direct['id'], nextStep='安排上线'))
        modified, stats = data(state, target)
        self.assertEqual(stats['updated'], 1)
        self.assertEqual(modified['items'][0]['title'], direct['title'])
        self.assertEqual(modified['items'][0]['nextStep'], '安排上线')
        self.assertEqual(modified['items'][0]['origin'], direct['origin'])
        self.assertIn('安排上线', modified['logs'][-1]['text'])
        self.assertEqual(direct['nextStep'], '协调联调')
        edited_text = summary(event('直客接口完成验收', itemId=direct['id'], nextStep='安排上线', summary='已同步最新进展\n'))
        repeated, stats = data(modified, edited_text)
        self.assertEqual(len(repeated['logs']), len(modified['logs']))
        self.assertEqual(stats['skipped'], 1)

    def test_history_changes_require_review_but_summary_can_append(self):
        state, _ = data(blank(), {'items': [{'id': 'I-0001', 'title': '渠道验收', 'createdAt': '2026-12-01',
                                             'doneAt': '2026-12-16', 'nextStep': '保持事项现状'}]})
        key = state['items'][0]['id']
        with self.assertRaises(NeedsReview):
            data(state, {'items': [{'id': key, 'title': '渠道验收', 'updatedAt': '2026-12-15', 'nextStep': '改写原步骤'}]})
        updated, stats = data(state, summary(event('安排验收补录', '2026-12-12', itemId=key, todo='补签')))
        self.assertEqual(stats['history'], 1)
        self.assertEqual(updated['items'][0]['status'], '已完成')
        self.assertEqual(updated['items'][0]['nextStep'], '保持事项现状')
        self.assertEqual(updated['logs'][-1]['date'], '2026-12-12')

        state, _ = data(blank(), {'items': [{'id': 'I-0001', 'title': '渠道验收', 'createdAt': '2026-12-01',
                                             'nextStep': '有下一步', 'owner': '验收负责人'}]})
        changed, _ = data(state, {'items': [{'id': 'I-0001', 'title': '渠道验收', 'updatedAt': '2026-12-16', 'nextStep': ''}]})
        self.assertEqual(changed['items'][0]['nextStep'], '')
        self.assertEqual(changed['items'][0]['owner'], '验收负责人')

    def test_similar_titles_or_unknown_ids_never_partially_save(self):
        state, _ = data(blank(), summary(event('汽车核心接口联调安排')))
        before = json.dumps(state)
        with self.assertRaises(NeedsReview):
            data(state, summary(event('清理报告'), event('汽车核心接口联调安排尚未确定')))
        with self.assertRaises(NeedsReview):
            data(state, summary(event('项目甲', itemId='I-6666')))
        self.assertEqual(json.dumps(state), before)
        with self.assertRaises(NeedsReview):
            data(state, state)
        with self.assertRaises(ImportFailure):
            data(state, summary(event('日期不合法', '2026-02-30')))

    def test_manual_retry_fingerprint_and_empty_results(self):
        payload = summary(event('需求评审😀'))
        first, _ = data(blank(), payload)
        source = first['sources'][0]
        del source['automationHash']
        source['acceptedRows'] = [1]
        second, stats = data(first, payload)
        self.assertEqual(stats['skipped'], 1)
        self.assertEqual(len(second['logs']), 1)
        self.assertEqual(len(second['sources']), 2)
        third, _ = data(second, summary(), task_id='T-empty')
        self.assertEqual(third['sources'][-1]['taskId'], 'T-empty')
        self.assertEqual(third['sources'][-1]['rowCount'], 0)
        with self.assertRaises(NeedsReview):
            data(blank(), summary())


if __name__ == '__main__':
    unittest.main()
