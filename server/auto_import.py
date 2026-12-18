# -*- coding: utf-8 -*-
"""目录自动导入的保守落库规则。文件扫描、快照和指纹并发检查由调用方处理。"""
import copy
import datetime as dt
import hashlib
import json
import re
import time
import unicodedata
from collections import Counter, defaultdict


class NeedsReview(ValueError):
    pass


class ImportFailure(ValueError):
    pass


STATES = ('未开始', '进行中', '卡点', '待投产', '已完成', '已搁置')
CLOSED = {'已完成', '已搁置'}
MAX_SAFE = (1 << 53) - 1
MAX_ROWS = 1000
MAX_LOGS = 5000
DATE = re.compile(r'([0-9]{4})[-/.]([0-9]{1,2})[-/.]([0-9]{1,2})'
                  r'(?:[T ]([0-9]{1,2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]+))?)?'
                  r'(?:(Z)|([+-])([0-9]{2}):?([0-9]{2}))?)?')
ITEM_ID = re.compile(r'(?:I-?)?([0-9]{1,16})', re.IGNORECASE)
FILENAME_DATE = re.compile(r'(?<!\d)(\d{4}(?:[-_.]\d{1,2}[-_.]\d{1,2}|年\d{1,2}月\d{1,2}日|\d{4}))(?!\d)')
FIELDS = {
    'createdAt': ('创建时间', '创建日期'), 'updatedAt': ('更新时间', '更新日期'),
    'doneAt': ('完成时间', '完成日期'), 'dueDate': ('截止日期', '截止时间'),
    'nextStep': ('下一步',), 'status': ('状态',), 'directionId': ('方向编号',),
    'role': ('角色',), 'category': ('类别', '分类'), 'owner': ('负责人',),
    'valueTech': ('科技价值',), 'valueBiz': ('业务增量',)
}
ITEM_KEYS = ('id', '编号', 'itemId', 'itemid', 'matchItemId', '事项编号', '事项ID')
LOG_KEYS = ('logs', 'progressLogs', '进展记录')
MISSING = object()


def _get(row, *keys, default=None):
    return next((row[k] for k in keys if k in row), default)


def _string(value, name, *, required=False, max_size=None):
    if value is None and not required:
        return ''
    if not isinstance(value, str) or (required and not value.strip()):
        raise ImportFailure(name + '须为' + ('非空' if required else '') + '文字')
    if max_size is not None and len(value) > max_size:
        raise NeedsReview(name + '过长，请手动核对')
    return value


def _date_time(value):
    try:
        if type(value) is int and abs(value) < MAX_SAFE:
            return dt.datetime.fromtimestamp(value / 1000), value
        match = DATE.fullmatch(value.strip()) if isinstance(value, str) else None
        if not match:
            return None, None
        y, m, d, hr, minute, sec, fraction, utc, sign, zh, zm = match.groups()
        if hr is None:
            return dt.date(int(y), int(m), int(d)), None
        tz = None
        if utc:
            tz = dt.timezone.utc
        if sign:
            if int(zm) >= 60 or int(zh) >= 24:
                return None, None
            offset = int(zh) * 60 + int(zm)
            tz = dt.timezone(dt.timedelta(minutes=offset if sign == '+' else -offset))
        stamp = dt.datetime(int(y), int(m), int(d), int(hr), int(minute), int(sec or 0),
                            int((fraction or '').ljust(6, '0')[:6]), tzinfo=tz)
        return stamp, int(stamp.timestamp() * 1000)
    except (ValueError, OSError, OverflowError):
        return None, None


def _day(value, name=None):
    stamp, _ = _date_time(value)
    if isinstance(stamp, dt.datetime):
        stamp = stamp.date()
    if stamp and stamp.year >= 1000:
        return stamp.isoformat()
    if name:
        raise ImportFailure(name + '日期无效')
    return ''


def _native_id(value, name):
    match = ITEM_ID.fullmatch(str(value).strip())
    if not match or not 0 < int(match[1]) < MAX_SAFE - 1:
        raise NeedsReview(name + '使用了非标准事项编号，请手动核对')
    return 'I-%04d' % int(match[1])


def _rows(value, name, maximum):
    if not isinstance(value, list) or not all(isinstance(row, dict) for row in value):
        raise ImportFailure(name + '须为对象数组')
    if len(value) > maximum:
        raise NeedsReview(name + '超过自动处理上限，请拆分文件')
    return value


def _log(raw, label):
    if not isinstance(raw, dict):
        raise ImportFailure(label + '须包含日期与内容')
    date_value = _get(raw, 'date', '日期', '时间', '记录时间')
    date = _day(date_value, label + '的')
    text = _string(_get(raw, 'text', '内容', '进展', '说明'), label + '的内容', required=True)
    kind = raw.get('kind', 'import')
    if kind not in ('manual', 'import'):
        raise ImportFailure(label + '的 kind 须为 manual 或 import')
    _, at = _date_time(raw.get('at', date_value))
    if 'at' in raw and at is None:
        raise ImportFailure(label + '的记录时间 at 无效')
    original = _get(raw, 'id', '记录编号')
    if type(original) is int and abs(original) <= MAX_SAFE:
        original = str(original)
    original = _string(original, label + '的编号', max_size=200).strip()
    return {'date': date, 'text': text, 'kind': kind, 'at': at, 'id': original}


def _count(value, label):
    if type(value) is not int or not 0 <= value <= MAX_SAFE:
        raise ImportFailure(label + '须为非负整数')
    return value


def _communication(row, day, label):
    if 'comm' in row:
        records = _rows(row['comm'], label + '的沟通记录', MAX_LOGS)
        return [(_day(r.get('date'), label + '的沟通'), _count(r.get('count'), label + '的沟通量')) for r in records]
    channels = row.get('channels', [])
    if channels:
        n = sum(_count(r.get('count'), label + '的渠道数量')
                for r in _rows(channels, label + '的渠道', 100))
    else:
        n = sum(_count(_get(row, *keys, default=0), label + '的沟通量') for keys in
                (('emailCount', 'email_count', '邮件数'), ('imCount', 'msgCount', 'messageCount', 'message_count', '消息数')))
        if not n:
            n = _count(_get(row, 'count', '数量', default=0), label + '的沟通量')
    return [(day, _count(n, label + '的沟通量'))] if n else []


def _fields(row, label):
    fields = {}
    for key, aliases in FIELDS.items():
        value = _get(row, key, *aliases, default=MISSING)
        if value is MISSING:
            continue
        if key in ('createdAt', 'updatedAt', 'doneAt', 'dueDate'):
            if key in ('doneAt', 'dueDate') and value in ('', None):
                fields[key] = None if key == 'doneAt' else ''
            else:
                fields[key] = _day(value, label + '的 ' + key + ' ')
                if key == 'createdAt' and _date_time(value)[1] is not None:
                    fields['createdAtTime'] = value
        else:
            required = key in ('status', 'directionId', 'role', 'category')
            fields[key] = _string(value, label + '的 ' + key, required=required)
    if 'createdAtTime' in row:
        day = _day(row['createdAtTime'], label + '的创建时间')
        if fields.get('createdAt', day) != day:
            raise NeedsReview(label + '的创建日期和原始创建时间不一致')
        fields.update(createdAt=day, createdAtTime=row['createdAtTime'])
    if 'origin' in row:
        origin = row['origin']
        if not isinstance(origin, dict):
            raise ImportFailure(label + '的归属信息须为对象')
        fields['origin'] = {
            'date': _day(origin.get('date'), label + '的归属'),
            'basis': _string(origin.get('basis'), label + '的归属依据', required=True),
            'sourceName': _string(origin.get('sourceName'), label + '的归属文件名')
        }
    return fields


def _input(text, task_id):
    def unique_keys(pairs):
        obj = dict(pairs)
        if len(obj) != len(pairs):
            raise ImportFailure('JSON 有重名字段，请核对文件')
        return obj

    def invalid_constant(_):
        raise ImportFailure('JSON 中存在无效数字')

    try:
        data = json.loads(text, object_pairs_hook=unique_keys, parse_constant=invalid_constant)
        # 拦住 JSON 转义引入的孤立代理项及超范围数字，避免写入阶段才报错。
        json.dumps(data, ensure_ascii=False, allow_nan=False).encode('utf-8')
    except ImportFailure:
        raise
    except (ValueError, RecursionError):
        raise ImportFailure('无法读取有效的 UTF-8 JSON')
    if not isinstance(data, dict):
        raise NeedsReview('自动导入需要包含 items 的 JSON 对象，可在导入页手动检查此文件')
    if 'settings' in data and 'items' in data:
        raise NeedsReview('这是工作台完整备份，请从设置页恢复')
    fmt = data.get('format', '')
    if fmt not in ('', 'iwork-summary') or fmt and (type(data.get('version', 1)) is not int or data.get('version', 1) != 1):
        raise NeedsReview('此 JSON 格式或版本需手动核对')
    items = _rows(data.get('items'), '事项列表 items', MAX_ROWS)
    if not items and not (task_id and fmt == 'iwork-summary'):
        raise NeedsReview('文件未提供事项；如为无事项的任务结果，请保留标准格式和任务编号')
    toplogs = defaultdict(list)
    for i, log in enumerate(_rows(_get(data, *LOG_KEYS, default=[]), '顶层进展记录', MAX_LOGS), 1):
        label = '顶层第 %d 条进展' % i
        key = _get(log, 'itemId', 'itemid', 'matchItemId', '事项编号', '事项ID')
        if key in (None, ''):
            raise ImportFailure(label + '缺少关联事项编号 itemId')
        toplogs[_native_id(key, label)].append(_log(log, label))
    rows, log_count, declared_ids = [], sum(map(len, toplogs.values())), set()
    for i, raw in enumerate(items, 1):
        label = '第 %d 条事项' % i
        title = _string(_get(raw, 'title', '标题', '事项', '事项名称', 'name', 'subject'), label + '的标题',
                        required=True, max_size=250).strip()
        identifiers = {_native_id(raw[k], label) for k in ITEM_KEYS if k in raw and raw[k] not in ('', None)}
        if len(identifiers) > 1:
            raise NeedsReview(label + '提供了多个不同的事项编号')
        key = next(iter(identifiers), '')
        fields = _fields(raw, label)
        has_nested = any(k in raw for k in LOG_KEYS)
        native_fields = fields.keys() - {'nextStep'} if fmt == 'iwork-summary' else fields.keys()
        structured = bool(native_fields or any(k in raw for k in ('id', '编号', 'comm')) or has_nested or key in toplogs)
        if 'achievement' in raw:
            raise NeedsReview(label + '包含价值档案，请通过完整备份或人工核对处理')
        if key and (key in declared_ids or structured and any(row['key'] == key for row in rows)):
            raise NeedsReview(label + '重复声明同一结构化事项，请合并进展后导入')
        if key and structured:
            declared_ids.add(key)
        logs = [_log(log, label + '的进展') for log in _rows(_get(raw, *LOG_KEYS, default=[]), label + '的进展记录', MAX_LOGS)]
        log_count += len(logs)
        if log_count > MAX_LOGS:
            raise NeedsReview('进展记录超过自动处理上限，请拆分文件')
        has_explicit_logs = has_nested or key in toplogs
        logs.extend(toplogs.pop(key, []))
        event = _get(raw, 'date', '日期', 'time', '时间', 'occurredAt', default=MISSING)
        day = (_day(event, label + '的业务') if event is not MISSING else fields.get('updatedAt') or
               max((log['date'] for log in logs), default='') or fields.get('doneAt') or fields.get('createdAt'))
        if not day:
            raise NeedsReview(label + '缺少业务日期，请在导入页核对')
        body = _string(_get(raw, 'summary', '摘要', '内容', '描述', 'detail', 'desc'), label + '的摘要').strip()
        todo = _string(_get(raw, 'todo', '待办', 'action', default=fields.get('nextStep') if not structured else None),
                       label + '的下一步').strip()
        record_type = _string(_get(raw, 'type', '类型', 'kind'), label + '的类型')
        if not has_explicit_logs and (body or not structured):
            progress = '\n'.join(filter(None, (body, '待办：' + todo if todo else ''))) or title
            logs.append({'date': day, 'text': progress, 'kind': 'import', 'at': None, 'id': ''})
        if todo and 'nextStep' not in fields:
            fields['nextStep'] = todo
        rows.append(dict(i=i, label=label, key=key, title=title, date=day, fields=fields, logs=logs,
                         comm=_communication(raw, day, label), structured=structured, body=body, type=record_type))
    if toplogs:
        raise NeedsReview('顶层进展引用了本文件没有列出的事项')
    return data, rows


def _fingerprint(text):
    # 与手工导入的提示指纹一致。实际目录去重依据 SHA-256。
    units = text.replace('\r\n', '\n').replace('\r', '\n').encode('utf-16-le')
    a, b = 2166136261, 5381
    for i in range(0, len(units), 2):
        x = units[i] | units[i + 1] << 8
        a = ((a ^ x) * 16777619) & 0xffffffff
        b = ((b * 33) ^ x) & 0xffffffff
    return '%d-%d-%d' % (len(units) // 2, a, b)


def _origin(created, source=None):
    source = source or {}
    name = source.get('name', '')
    filename_date = ''
    for match in FILENAME_DATE.finditer(name):
        key = re.sub(r'[_.年月]', '-', match[1]).rstrip('日')
        if len(key) == 8 and key.isdigit():
            key = '%s-%s-%s' % (key[:4], key[4:6], key[6:])
        filename_date = _day(key) or filename_date
    for basis, date in (('文件生成日期', _day(source.get('generatedAt'))),
                        ('文件内创建日期', _day(source.get('fileCreatedAt')) or _day(source.get('createdAt'))),
                        ('来源周期截止日期', _day(source.get('periodTo'))), ('文件名日期', filename_date),
                        ('文件最后修改日期', _day(source.get('fileModifiedAt'))), ('事项创建日期', _day(created))):
        if date:
            return dict(date=date, basis=basis, sourceName=name)
    return None


def _keep_origin(item, sources, logs):
    if item.get('origin'):
        return
    ids = item.get('sourceIds') or []
    first = ids[0] if isinstance(ids, list) and ids else None
    prior = sources.get(first) if isinstance(first, str) else None
    created = _day(item.get('createdAt'))
    prior_stats = prior.get('stats') if prior else None
    if prior and created and (not isinstance(prior_stats, dict) or prior_stats.get('created') != 0):
        index = next((i for i, log in enumerate(logs) if log.get('sourceId') == first), len(logs))
        before_source = any(not log.get('sourceId') and _day(log.get('date')) and log['date'] <= created for log in logs[:index])
        confirmed = ((index < len(logs) and _day(logs[index].get('date')) == created) or
                     (index == len(logs) and any(entry.get('sourceId') == first and _day(entry.get('date')) == created
                                                  for entry in item.get('comm') or [] if isinstance(entry, dict))))
        if before_source or not confirmed:
            prior = None
    else:
        prior = None
    origin = _origin(created, prior)
    if origin:
        item['origin'] = origin


def _normalize(text):
    return ''.join(c for c in unicodedata.normalize('NFKC', text).casefold() if c.isalnum())


def _grams(title):
    return {title[i:i + 2] for i in range(len(title) - 1)}


class _Titles:
    def __init__(self, items):
        self.exact = defaultdict(set)
        self.grams = defaultdict(set)
        self.titles = {}
        for key, item in items.items():
            self.add(key, str(item.get('title') or ''))

    def add(self, key, title):
        title = _normalize(title)
        if key in self.titles:
            previous, previous_grams = self.titles[key]
            self.exact[previous].discard(key)
            for gram in previous_grams:
                self.grams[gram].discard(key)
        grams = _grams(title)
        self.titles[key] = (title, grams)
        self.exact[title].add(key)
        for gram in grams:
            self.grams[gram].add(key)

    def similar(self, title):
        grams = _grams(title)
        overlap = Counter(key for gram in grams for key in self.grams.get(gram, ()))
        for key, shared in overlap.items():
            other, other_grams = self.titles[key]
            shorter = min(len(title), len(other))
            if (shared >= 3 and shared * 2 >= len(grams | other_grams)) or (
                    shorter >= 4 and shorter * 3 >= max(len(title), len(other)) and (title in other or other in title)):
                return True
        return False


def _target(row, items, titles):
    key, label = row['key'], row['label']
    title = _normalize(row['title'])
    exact = titles.exact.get(title, set())
    if key in items:
        if exact and key not in exact:
            raise NeedsReview(label + '的标题和编号指向不同事项，请核对 ' + key)
        return items[key]
    if key:
        if row['structured'] and not exact:
            return None
        raise NeedsReview(label + '的编号未匹配到已有事项，请核对 ' + key)
    if len(exact) == 1:
        item = items[next(iter(exact))]
        if item.get('status') not in CLOSED:
            return item
    if exact or titles.similar(title):
        raise NeedsReview(label + '可能与已有事项重复或存在相近标题，请核对 ' + row['title'])
    return None


def _labels(settings, row, item):
    fields, title, body = row['fields'], row['title'], row['body']
    directions = settings.get('directions', [])
    categories = [c if isinstance(c, dict) else {'name': c} for c in settings.get('categories', [])]
    status = fields.get('status')
    if status and status not in STATES and status not in (settings.get('statuses') or []):
        raise NeedsReview(row['label'] + '使用了未配置的状态 ' + status)
    if fields.get('doneAt') and status and status != '已完成':
        raise NeedsReview(row['label'] + '的完成日期与状态冲突')
    labels = {}
    if fields.get('doneAt') or status:
        labels['status'] = status or '已完成'
    if 'directionId' in fields:
        options = [d for d in directions if fields['directionId'] in (d['id'], d.get('name'))]
        if len(options) != 1:
            raise NeedsReview(row['label'] + '使用了未配置或不唯一的方向 ' + fields['directionId'])
        labels['directionId'] = options[0]['id']
    category_names = {c['name'] for c in categories}
    for key, available in (('role', set(settings.get('roles') or ('支撑保障', '直接产出'))), ('category', category_names)):
        if key in fields:
            if fields[key] not in available:
                raise NeedsReview(row['label'] + '使用了未配置的标签 ' + fields[key])
            labels[key] = fields[key]
    if item is not None:
        return labels

    fallback = next((d for d in directions if d.get('fallback')), None) or next(
        (d for d in directions if not d.get('strategic')), None) or (directions[-1] if directions else {'id': 'other'})
    text = title + ' ' + body
    if 'directionId' not in labels:
        def score(direction):
            return sum(len(word) for word in direction.get('keywords') or [] if word and (
                re.search(r'(?<![a-z0-9])' + re.escape(word) + r'(?![a-z0-9])', text, re.IGNORECASE)
                if re.fullmatch(r'[a-z0-9]+', word, re.IGNORECASE) else word in text))
        candidates = [d for d in directions if d.get('strategic')]
        selected = max(candidates, key=score, default=fallback)
        labels['directionId'] = selected['id'] if score(selected) else fallback['id']
    strategic = any(d['id'] == labels['directionId'] and d.get('strategic') for d in directions)
    category = next((c for c in categories if any(t and t in row['type'] for t in c.get('types') or [])), None) or next(
        (c for c in categories if any(k and k in text for k in c.get('keywords') or [])), None)
    default_key = 'defaultCategoryStrategic' if strategic else 'defaultCategoryOther'
    default_category = '团队管理' if strategic else '公共事项'
    labels.setdefault('category', category['name'] if category else settings.get(default_key) or default_category)
    support = any(c['name'] == labels['category'] and c.get('support') for c in categories)
    labels.setdefault('role', '直接产出' if strategic and not support and not re.search('培训|推广|开通|宣讲|账号|例会|值守|值班', title)
                      else '支撑保障')
    labels.setdefault('status', '未开始' if row['type'] == '待办' or not row['logs'] else '进行中')
    return labels


def _entry_id(prefix, digest, row, index, used):
    serial = 0
    while True:
        seed = '%s:%d:%d:%d' % (digest, row, index, serial)
        key = prefix + hashlib.sha256(seed.encode('ascii')).hexdigest()[:24]
        if key not in used:
            return key
        serial += 1


def apply(state, text, name, modified_ms, digest, task_id=None):
    """准备事务。调用者使用原数据指纹提交，同时提交事项及来源处理回执。"""
    for source in state.get('sources', []):
        if source.get('automationHash') == digest:
            count = source.get('rowCount') if isinstance(source.get('rowCount'), int) else 0
            return state, dict(created=0, updated=0, skipped=count, duplicate=True)
    text = text.lstrip('\ufeff').strip()
    data, rows = _input(text, task_id)
    fingerprint = _fingerprint(text)
    previous = [s for s in state.get('sources', []) if s.get('fingerprint') == fingerprint]
    if any(not isinstance(s.get('acceptedRows'), list) for s in previous):
        accepted = {row['i'] for row in rows}
    else:
        accepted = {number for s in previous for number in s['acceptedRows'] if type(number) is int}

    result = copy.deepcopy(state)
    result.setdefault('version', 1)
    result.setdefault('logs', [])
    result.setdefault('sources', [])
    result.setdefault('investments', [])
    items = {it['id']: it for it in result['items']}
    taken = set(items) | {row['key'] for row in rows if row['key'] and row['structured'] and row['i'] not in accepted}
    seq = result.get('seq', 0)
    seq = max([seq if type(seq) is int and 0 <= seq < MAX_SAFE - 1 else 0] +
              [int(key[2:]) for key in items if re.fullmatch(r'I-[0-9]{4,16}', key) and int(key[2:]) < MAX_SAFE - 1])
    titles = _Titles(items)
    period = data.get('period') or {}
    counts = data.get('source') or {}
    if not isinstance(period, dict) or not isinstance(counts, dict):
        raise ImportFailure('来源和统计周期须为对象')
    stats = dict(created=0, updated=0, skipped=0, history=0)
    source_by_id = {s['id']: s for s in result['sources'] if isinstance(s.get('id'), str)}
    source = dict(id=_entry_id('S-auto-', digest, 0, 0, source_by_id), name=name, kind='json',
                  automationHash=digest, fingerprint=fingerprint, format=data.get('format', ''), rowCount=len(rows),
                  generatedAt=data.get('generatedAt') if _day(data.get('generatedAt')) else None,
                  fileCreatedAt=_day(data.get('createdAt')), fileModifiedAt=_day(modified_ms) if modified_ms else '',
                  periodFrom=_day(period.get('from')), periodTo=_day(period.get('to')), importedAt=dt.date.today().isoformat(),
                  email=_count(counts.get('email', 0), '来源邮件数'), im=_count(counts.get('im', 0), '来源消息数'))
    if task_id:
        source['taskId'] = task_id

    logs_by_item, log_days = defaultdict(list), defaultdict(str)
    log_ids, content, summary_content, imported_keys = set(), set(), set(), set()
    for log in result['logs']:
        i, date, body = log.get('itemId'), _day(log.get('date')), str(log.get('text') or '')
        logs_by_item[i].append(log)
        log_id = log.get('id')
        if isinstance(log_id, str):
            log_ids.add(log_id)
        content.add((i, date, body))
        summary_content.add((i, date, ' '.join(body.split())))
        original = log.get('importedId') or log_id
        if isinstance(original, str):
            imported_keys.add((original, i, date, body))
        log_days[i] = max(log_days[i], date)

    # 先处理较早的记录，日期相同时保留原文件顺序。
    for row in sorted(rows, key=lambda row: (row['date'], row['i'])):
        if row['i'] in accepted:
            stats['skipped'] += 1
            continue
        item = _target(row, items, titles)
        fields = row['fields']
        changes = dict(fields)
        changes.pop('origin', None)
        changes.update(_labels(result['settings'], row, item))
        if row['structured']:
            changes['title'] = row['title']
        date = fields.get('updatedAt') or row['date']
        if item is None:
            key = row['key']
            if not key:
                while seq < MAX_SAFE - 2:
                    seq += 1
                    key = 'I-%04d' % seq
                    if key not in taken:
                        break
                else:
                    raise NeedsReview('事项编号接近上限，请手动核对台账')
            else:
                seq = max(seq, int(key[2:]))
            taken.add(key)
            created = fields.get('createdAt') or row['date']
            item = dict(id=key, title=row['title'], createdAt=created, updatedAt=date, doneAt=None,
                        dueDate='', owner='', nextStep='', valueTech='', valueBiz='', comm=[], sourceIds=[],
                        origin=fields.get('origin') or _origin(created, source))
            item.update(changes)
            if item.get('status') == '已完成' and not item.get('doneAt'):
                item['doneAt'] = date
            result['items'].append(item)
            items[key] = item
            titles.add(key, item['title'])
            stats['created'] += 1
            new = True
            historic = False
        else:
            new = False
            key = item['id']
            last = max(_day(item.get('createdAt')), _day(item.get('updatedAt')), _day(item.get('doneAt')), log_days[key])
            historic = item.get('status') in CLOSED or date < last
            if historic and row['structured']:
                # 历史资料可补进展，涉及变更现状的结构化快照交给人工确认。
                for field, val in changes.items():
                    if field == 'updatedAt' and date <= last:
                        continue
                    if val != item.get(field) and (val is not None or field in item):
                        raise NeedsReview(row['label'] + '试图修改历史或已关闭事项 ' + key + '，请人工确认')

        # 逐条保留来源、时间戳和编号。已有进展永远不替换。
        log_changes = 0
        for i, log in enumerate(row['logs']):
            original = log['id']
            content_key = (key, log['date'], log['text'])
            summary_key = (key, log['date'], ' '.join(log['text'].split()))
            if original:
                repeated = (original, *content_key) in imported_keys
            elif row['structured']:
                repeated = content_key in content
            else:
                repeated = summary_key in summary_content
            if repeated:
                continue
            payload = dict(log, itemId=key, sourceId=source['id'])
            if payload['at'] is None:
                payload['at'] = int(time.time() * 1000)
            if not original or original in log_ids:
                payload['id'] = _entry_id('L-auto-', digest, row['i'], i, log_ids)
                if original:
                    payload['importedId'] = original
            log_ids.add(payload['id'])
            content.add(content_key)
            summary_content.add(summary_key)
            imported_keys.add((original or payload['id'], *content_key))
            result['logs'].append(payload)
            log_changes += 1

        # 摘要相同则保留用户后来编辑的下一步。结构化显式字段可单独更新。
        changed = False
        if not historic and not new and (row['structured'] or log_changes):
            if row['structured'] and 'createdAt' in changes and 'createdAtTime' not in changes and item.get('createdAt') != changes['createdAt']:
                item.pop('createdAtTime', None)
            if changes.get('status') == '已完成' and not (changes.get('doneAt') or item.get('doneAt')):
                changes['doneAt'] = date
            changes['updatedAt'] = date
            changed = any(val != item.get(field) for field, val in changes.items())
            if changed:
                _keep_origin(item, source_by_id, logs_by_item[key])
                item.update(changes)
                titles.add(key, item['title'])
        comm = item.get('comm') if isinstance(item.get('comm'), list) else []
        existing = Counter((entry.get('date'), entry.get('count')) for entry in comm if isinstance(entry, dict)
                           and isinstance(entry.get('date'), str) and type(entry.get('count')) is int)
        comm_changes = 0
        for day, count in row['comm']:
            if existing[(day, count)]:
                existing[(day, count)] -= 1
            else:
                comm.append(dict(date=day, count=count, sourceId=source['id']))
                comm_changes += 1
        if new or changed or log_changes or comm_changes:
            _keep_origin(item, source_by_id, logs_by_item[key])
            ids = item.get('sourceIds') if isinstance(item.get('sourceIds'), list) else []
            if source['id'] not in ids:
                ids.append(source['id'])
            item.update(sourceIds=ids, comm=comm)
            if not new:
                stats['updated'] += 1
                stats['history'] += int(historic)
            log_days[key] = max(log_days[key], max((log['date'] for log in row['logs']), default=''))
        else:
            stats['skipped'] += 1
    result['seq'] = seq
    source['stats'] = dict(created=stats['created'], updated=stats['updated'], ignored=stats['skipped'], history=stats['history'])
    result['sources'].append(source)
    return result, stats
