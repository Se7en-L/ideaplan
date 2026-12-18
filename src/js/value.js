/* 价值档案复用事项、进展记录和来源文件，单独记录个人贡献与成果。 */
(function (global) {
  'use strict';
  var VD = global.VD;
  var util = VD.util, model = VD.model;
  var value = (VD.value = {});

  value.USES = ['月报', '述职', '年度考核', '晋升'];
  value.FIELDS = [['problem', '业务问题'], ['contribution', '个人贡献'], ['outcome', '成果与影响']];

  function cleanText(input) {
    return typeof input === 'string' ? input.trim() : '';
  }

  function ids(input) {
    if (!Array.isArray(input)) return [];
    return Array.from(new Set(input.filter(function (id) { return typeof id === 'string' && id.trim(); })));
  }

  function normalize(input) {
    var row = input || {};
    var date = util.parseDate(row.updatedAt);
    return {
      problem: cleanText(row.problem),
      contribution: cleanText(row.contribution),
      outcome: cleanText(row.outcome),
      logIds: ids(row.logIds),
      sourceIds: ids(row.sourceIds),
      uses: value.USES.filter(function (label) { return Array.isArray(row.uses) && row.uses.indexOf(label) >= 0; }),
      updatedAt: date ? util.toDateKey(date) : ''
    };
  }

  function hasContent(record) {
    return !!(record.problem || record.contribution || record.outcome || record.logIds.length || record.sourceIds.length);
  }

  value.get = function (item) {
    if (!item.achievement) return null;
    var record = normalize(item.achievement);
    return hasContent(record) ? record : null;
  };

  value.isCandidate = function (item) {
    return item.status === '已完成' || !!(cleanText(item.valueTech) || cleanText(item.valueBiz));
  };

  value.index = function (state) {
    return { logsByItem: model.indexLogs(state), sourcesById: model.indexSources(state) };
  };

  function byLogDate(a, b) {
    return String(b.date || '').localeCompare(String(a.date || '')) || (Number(b.at) || 0) - (Number(a.at) || 0);
  }

  value.options = function (state, item, index) {
    index = index || value.index(state);
    var logs = (index.logsByItem[item.id] || []).filter(function (log) { return typeof log.id === 'string' && log.id.trim(); });
    var sourceIds = ids((item.sourceIds || []).concat(logs.map(function (log) { return log.sourceId; })));
    var sources = sourceIds.map(function (id) { return index.sourcesById[id]; }).filter(Boolean);
    return { logs: logs.sort(byLogDate), sources: sources };
  };

  function selectedEvidence(record, options) {
    var selectedLogs = new Set(record.logIds), selectedSources = new Set(record.sourceIds);
    var logs = options.logs.filter(function (log) { return selectedLogs.delete(log.id); });
    var sources = options.sources.filter(function (source) { return selectedSources.delete(source.id); });
    return { logs: logs, sources: sources, missingLogIds: Array.from(selectedLogs), missingSourceIds: Array.from(selectedSources) };
  }

  value.evidence = function (state, item, index) {
    var record = value.get(item);
    return record ? selectedEvidence(record, value.options(state, item, index))
      : { logs: [], sources: [], missingLogIds: [], missingSourceIds: [] };
  };

  value.save = function (state, item, input) {
    var record = normalize(input), previous = value.get(item), options = value.options(state, item);
    var logIds = new Set(previous ? previous.logIds : []), sourceIds = new Set(previous ? previous.sourceIds : []);
    options.logs.forEach(function (log) { logIds.add(log.id); });
    options.sources.forEach(function (source) { sourceIds.add(source.id); });
    record.logIds = record.logIds.filter(function (id) { return logIds.has(id); });
    record.sourceIds = record.sourceIds.filter(function (id) { return sourceIds.has(id); });
    if (!hasContent(record)) return false;
    record.updatedAt = util.nowKey();
    item.achievement = record;
    return true;
  };

  value.merge = function (from, to) {
    var extra = value.get(from);
    if (!extra) return;
    var record = value.get(to);
    if (!record) {
      to.achievement = extra;
      return;
    }
    value.FIELDS.forEach(function (field) {
      var key = field[0];
      if (extra[key] && extra[key] !== record[key]) {
        record[key] = [record[key], extra[key]].filter(Boolean).join('\n\n');
      }
    });
    record.logIds = ids(record.logIds.concat(extra.logIds));
    record.sourceIds = ids(record.sourceIds.concat(extra.sourceIds));
    record.uses = value.USES.filter(function (label) { return record.uses.indexOf(label) >= 0 || extra.uses.indexOf(label) >= 0; });
    record.updatedAt = record.updatedAt > extra.updatedAt ? record.updatedAt : extra.updatedAt;
    to.achievement = record;
  };

  value.text = function (state, item, index) {
    var record = value.get(item);
    if (!record) return '';
    index = index || value.index(state);
    var evidence = value.evidence(state, item, index);
    var origin = model.itemOrigin(state, item, index.sourcesById, index.logsByItem);
    var lines = [item.id + ' ' + item.title, '方向 ' + model.dir(state, item.directionId).name];
    if (origin.date) lines.push('归属 ' + origin.week + ' · ' + origin.month);
    if (item.doneAt) lines.push('完成日期 ' + item.doneAt);
    if (record.uses.length) lines.push('材料用途 ' + record.uses.join('、'));
    value.FIELDS.forEach(function (field) {
      if (record[field[0]]) lines.push('', '【' + field[1] + '】', record[field[0]]);
    });
    if (evidence.logs.length) {
      lines.push('', '【证据 · 进展记录】');
      evidence.logs.forEach(function (log) {
        var source = index.sourcesById[log.sourceId];
        lines.push('• ' + log.date + (source ? ' · ' + (source.name || source.id) : '') + ' ' + cleanText(log.text));
      });
    }
    if (evidence.sources.length) {
      lines.push('', '【证据 · 来源文件】');
      evidence.sources.forEach(function (source) { lines.push('• ' + (source.name || source.id)); });
    }
    return lines.join('\n');
  };
})(typeof window !== 'undefined' ? window : globalThis);
