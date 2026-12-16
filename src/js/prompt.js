/* 给爱工作用的提示词：在设置页可以一键复制 */
(function (global) {
  'use strict';
  var VD = (global.VD = global.VD || {});
  var util = VD.util;
  var model = VD.model;
  VD.prompt = {};

  /* 在办事项清单：发给爱工作，让它把总结里的记录对上已有事项的编号 */
  VD.prompt.openItemsList = function (state) {
    var lines = [];
    state.settings.directions.forEach(function (d) {
      var items = state.items.filter(function (it) {
        return it.directionId === d.id && model.isOpen(it);
      });
      if (!items.length) return;
      lines.push('【' + d.name + '】');
      items.forEach(function (it) { lines.push(it.id + ' ' + it.title); });
    });
    return lines.join('\n');
  };

  VD.prompt.summaryTemplate = function (state, period) {
    var s = state.settings;
    var dirs = s.directions.filter(function (d) { return d.strategic; }).map(function (d) {
      return '- ' + d.name + '：' + (d.keywords || []).join('、');
    }).join('\n');
    return [
      '你是我的工作助理。请读取【时间范围见第四节】内与我相关的邮件和即时消息，整理成"工作事项总结"，并严格按下面的格式保存为文件。',
      '',
      '一、整理规则',
      '1. 一件事一条记录。同一件事出现在多封邮件、多条消息里，合并成一条，数量累计到 channels.count。',
      '2. 只记工作事项，类型限定为：进展、待办、风险、会议、临时协调。寒暄、群发通知、与我无关的不记。',
      '3. title 用一句话写清"什么事 + 现在什么状态"，不超过 30 个字。',
      '4. summary 用一两句话说明关键信息；todo 写下一步要做什么，没有就写空字符串。',
      '5. 我在最后附了"在办事项清单"。如果某条记录是清单里某件事的进展，就把那件事的编号填进 itemId；是新的事就不填。',
      '6. 不要编造。信息不足的字段留空，宁缺勿错。',
      '',
      '二、输出文件',
      '文件名：总结_{起始日期}_{结束日期}.json（日期格式 YYYY-MM-DD）',
      '内容：',
      '{',
      '  "format": "iwork-summary",',
      '  "version": 1,',
      '  "generatedAt": "生成时间，YYYY-MM-DD HH:mm",',
      '  "period": { "from": "起始日期", "to": "结束日期" },',
      '  "source": { "email": 读到的邮件数, "im": 读到的消息数 },',
      '  "items": [',
      '    {',
      '      "title": "事项标题",',
      '      "date": "YYYY-MM-DD",',
      '      "type": "进展",',
      '      "summary": "关键信息",',
      '      "todo": "下一步",',
      '      "people": ["涉及的人"],',
      '      "channels": [ { "type": "email", "count": 3 }, { "type": "im", "count": 12 } ],',
      '      "itemId": "属于在办事项时填编号，如 I-0012；否则为空字符串"',
      '    }',
      '  ]',
      '}',
      '',
      '三、方向参考（帮你理解事项归属，不需要输出）',
      dirs,
      '不属于以上方向的事项（考核、汇报、行政、临时协调等）照常记录，工作台会归到"非战略"。',
      '',
      '四、时间范围',
      period ? period.from + ' 至 ' + period.to : '【在这里填写，例如：2026-12-08 至 2026-12-12】',
      '',
      '五、在办事项清单',
      period ? VD.prompt.openItemsList(state) || '（当前没有在办事项）' : '【粘贴工作台"设置"页复制出来的清单】'
    ].join('\n');
  };
})(typeof window !== 'undefined' ? window : globalThis);
