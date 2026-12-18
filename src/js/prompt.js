/* 给爱工作用的提示词：在设置页可以一键复制 */
(function (global) {
  'use strict';
  var VD = (global.VD = global.VD || {});
  var model = VD.model;
  VD.prompt = {};

  function inline(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  /* 在办事项清单：发给爱工作，让它把总结里的记录对上已有事项的编号 */
  VD.prompt.openItemsList = function (state) {
    var lines = [], byDirection = Object.create(null);
    state.items.forEach(function (it) {
      if (!model.isOpen(it)) return;
      var id = it.directionId;
      (byDirection[id] || (byDirection[id] = [])).push(inline(it.id) + ' ' + inline(it.title));
    });
    state.settings.directions.forEach(function (d) {
      var items = byDirection[d.id];
      if (!items) return;
      lines.push('【' + inline(d.name) + '】');
      lines = lines.concat(items);
    });
    return lines.join('\n');
  };

  VD.prompt.summaryTemplate = function (state, period) {
    var s = state.settings, fallback = model.fallbackDir(s);
    var from = period ? period.from : '起始日期', to = period ? period.to : '结束日期';
    var range = period && period.fromTime && period.toTime
      ? from + ' ' + period.fromTime + ' 至 ' + to + ' ' + period.toTime + '（按本地时间，含起止分钟）'
      : from + ' 至 ' + to + '（含首尾）';
    var dirs = s.directions.map(function (d) {
      var kind = d.id === fallback.id ? '兜底方向' : d.strategic ? '战略方向' : '非战略方向';
      var keywords = d.keywords.map(inline).filter(Boolean);
      return '- ' + inline(d.name) + '（' + kind + '）' + (keywords.length ? ' · 关键词 ' + keywords.join('、') : '');
    });
    var cats = s.categories.map(function (cat) {
      var bits = [inline(cat.name)];
      var types = cat.types.map(inline).filter(Boolean), keywords = cat.keywords.map(inline).filter(Boolean);
      if (types.length) bits.push('对应类型 ' + types.join('、'));
      if (keywords.length) bits.push('关键词 ' + keywords.join('、'));
      if (cat.support) bits.push('默认算支撑保障');
      return '- ' + bits.join(' · ');
    });
    var example = {
      format: 'iwork-summary', version: 1, generatedAt: 'YYYY-MM-DD HH:mm', period: { from: from, to: to },
      source: { email: 0, im: 0 },
      items: [{ title: '事项标题', date: 'YYYY-MM-DD', type: '进展', summary: '关键信息', todo: '下一步',
        people: [], channels: [{ type: 'email', count: 1 }], itemId: '' }]
    };
    return [
      '请读取 ' + range + '与我相关的邮件和即时消息，整理成工作事项总结。',
      '',
      '一、整理规则',
      '1. 每件事合并成一条，按 email 和 im 分别累计相关邮件、消息的数量，填到 channels。',
      '2. 只记录与我相关的工作事项。type 从进展、待办、风险、会议、临时协调中选一项。',
      '3. title 写清事项及当前状态，控制在 30 字内。date 使用范围内实际发生的业务日期，格式为 YYYY-MM-DD。',
      '4. summary 提炼可核实的进展、结论或风险。todo 写已明确的下一步，未明确时填空字符串。',
      '5. 对照末尾的在办事项清单。能确认属于哪件事项时填原 itemId，新事项或无法确认时填空字符串。',
      '',
      '二、输出文件',
      '保存为 UTF-8 JSON 文件「总结_' + from + '_' + to + '.json」。请按下例填写真实生成时间、读取总数和事项内容，保留所选 period。没有事项时将 items 设为空数组。文件正文只包含 JSON。',
      JSON.stringify(example, null, 2),
      '',
      '三、当前项目配置（供理解和匹配，输出仍使用第二节字段）',
      '工作台按战略方向关键词预填方向，未命中时归到「' + inline(fallback.name) + '」。这些工作事项也照常记录。',
      dirs.join('\n'),
      '',
      '业务类别用于理解事项。工作台依次按记录类型、关键词预填，未命中时采用默认类别。',
      cats.join('\n'),
      '默认类别 · 战略方向用「' + inline(s.defaultCategoryStrategic) + '」，非战略方向用「' + inline(s.defaultCategoryOther) + '」。',
      '',
      '四、当前在办事项清单',
      VD.prompt.openItemsList(state) || '（当前没有在办事项）'
    ].join('\n');
  };
})(typeof window !== 'undefined' ? window : globalThis);
