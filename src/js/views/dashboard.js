/* 视图：方向看板 */
(function (global) {
  'use strict';
  var VD = global.VD;
  var util = VD.util, model = VD.model, store = VD.store, ui = VD.ui;
  var v = (VD.views = VD.views || {}).dashboard = {};
  var queue = 'attention';

  v.reset = function () { queue = 'attention'; };

  function queryFor(mode, week) {
    if (mode === 'strategic' || mode === 'attention' || mode === 'stale') return { focus: mode };
    var range = util.weekRange(week);
    return {
      focus: mode === 'due' ? 'open' : mode,
      dateField: mode === 'due' ? 'dueDate' : mode === 'completed' ? 'doneAt' : 'createdAt',
      from: util.toDateKey(range.start),
      to: util.toDateKey(range.end)
    };
  }

  v.render = function (el) {
    var state = store.state;
    var d = model.dashboard(state, VD.app.week);
    el.innerHTML = '<div class="view">' + html(state, d) + '</div>';
    el.firstChild.addEventListener('keydown', function (e) {
      var week = e.target.getAttribute('data-select-week');
      if (week && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        selectWeek(week);
      }
    });

    function changeQueue(section, focusHeading) {
      queue = section;
      var panel = el.querySelector('#attention');
      panel.innerHTML = queueContents(d);
      if (focusHeading) {
        panel.focus();
        panel.scrollIntoView({ block: 'start' });
      } else {
        panel.querySelector('[aria-pressed="true"]').focus();
      }
    }

    function selectWeek(week) {
      VD.app.setWeek(week);
      var bar = el.querySelector('.trend-week[aria-pressed="true"]');
      if (bar) bar.focus();
    }

    el.firstChild.addEventListener('click', function (e) {
      var t = e.target;
      while (t && t !== el) {
        if (t.getAttribute) {
          if (t.getAttribute('data-act') === 'attention') {
            changeQueue('attention', true);
            return;
          }
          var tab = t.getAttribute('data-queue');
          if (tab) { changeQueue(tab, false); return; }
          var week = t.getAttribute('data-select-week');
          if (week) { selectWeek(week); return; }
          var query = t.getAttribute('data-query');
          if (query) { VD.app.navigate('ledger', queryFor(query, d.week)); return; }
          var id = t.getAttribute('data-id') || t.getAttribute('data-advice-item');
          if (id) { VD.app.openItem(id); return; }
          var go = t.getAttribute('data-go');
          if (go) {
            e.preventDefault();
            var dir = t.getAttribute('data-dir');
            VD.app.navigate(go, dir ? { directionId: dir, focus: 'open' } : null);
            return;
          }
        }
        t = t.parentNode;
      }
    });
  };

  function html(state, d) {
    return '<div class="grid grid-kpis">' + kpiHTML(d) + '</div>'
      + '<section class="card dashboard-queue" id="attention" tabindex="-1" aria-labelledby="queue-title">' + queueContents(d) + '</section>'
      + adviceHTML(state, d)
      + '<div class="grid grid-2">' + investHTML(state, d) + trendHTML(state, d) + '</div>'
      + '<div class="grid grid-dirs" style="--cols:' + Math.min(d.columns.length, 6) + '">' + d.columns.map(function (c) { return colHTML(c, d); }).join('') + '</div>';
  }

  function adviceHTML(state, d) {
    var suggestions = VD.advice.forWeek(state, d.week);
    var groups = '';
    if (suggestions.missingNext.length) {
      groups += adviceGroup('advice-next', '为 ' + suggestions.missingNext.length + ' 件战略事项明确下一步',
        suggestions.missingNext.map(function (item) { return adviceItem(item, item.status + ' · 台账中未填写下一步'); }));
    }
    if (suggestions.staleProgress.length) {
      groups += adviceGroup('advice-progress', '核对 ' + suggestions.staleProgress.length + ' 件 ' + suggestions.progressDays + ' 天以上未见新进展记录的战略事项',
        suggestions.staleProgress.map(function (entry) {
          var date = entry.lastProgress && entry.lastProgress >= entry.created
            ? '最近进展 ' + entry.lastProgress + ' · 距今 ' + entry.days + ' 天'
            : '创建 ' + entry.created + ' · 创建后 ' + entry.days + ' 天未见进展记录';
          return adviceItem(entry.item, date);
        }));
    }
    var investment = suggestions.investment;
    if (investment) {
      groups += '<li class="advice-review"><div><strong>评估可委派、合并或简化的非战略工作</strong>'
        + '<p class="muted small">已保存的周复盘中，按当前方向分类，非战略投入为 ' + investment.other + '%，高于按当前战略目标折算的 '
        + investment.limit + '%。</p></div>'
        + '<button type="button" class="text-button" data-advice-review data-go="review">查看周复盘</button></li>';
    }
    var empty = d.isCurrent ? '本周暂无管理建议。' : '所选周暂无投入调整建议。';
    return '<section class="card" id="management-advice" aria-labelledby="advice-title">'
      + '<div class="card-head mid"><h3 id="advice-title">管理建议</h3><span class="sub">'
      + (d.isCurrent ? '依据台账和周复盘' : '所选周的投入建议 · 事项建议在本周查看') + '</span></div>'
      + (groups ? '<ul class="attn advice-list">' + groups + '</ul>' : '<p class="muted small">' + empty + '</p>') + '</section>';
  }

  function adviceGroup(id, title, rows) {
    return '<li><details class="advice-details" id="' + id + '"><summary>' + title + '</summary>'
      + '<ul class="attn">' + rows.join('') + '</ul></details></li>';
  }

  function adviceItem(item, reason) {
    return '<li><button type="button" class="attention-item" data-advice-item="' + util.esc(item.id) + '">'
      + '<span class="attention-detail"><span class="id">' + util.esc(item.id) + '</span><span class="t">' + util.esc(item.title) + '</span>'
      + '<span class="muted small">' + util.esc(reason) + ' · 负责人 ' + util.esc(item.owner || '待指定') + '</span></span></button></li>';
  }

  function deltaText(delta) {
    if (delta === null) return '<span class="muted">上周未复盘</span>';
    if (!delta) return '较上周持平';
    return '<span class="' + (delta > 0 ? 'good' : 'bad') + '">' + (delta > 0 ? '▲ ' : '▼ ') + Math.abs(delta) + 'pt</span> 较上周';
  }

  function kpiHTML(d) {
    var t = d.totals, w = d.isCurrent ? '本周' : '该周', h = '';
    h += '<div class="card"><div class="kpi-label">高价值占比 · ' + w + '</div>';
    if (d.reviewed) {
      h += '<div class="kpi-value">' + d.strategic + '<span class="unit">%</span></div>'
        + '<div class="kpi-sub">' + deltaText(d.delta) + ' · 目标 ' + d.target + '%</div>'
        + '<div class="kpi-bar"><i style="width:' + d.strategic + '%"></i><b style="left:' + d.target + '%"></b></div>';
    } else {
      h += '<div class="kpi-value muted">未复盘</div><div class="kpi-sub"><a href="#" data-go="review">去复盘，约 2 分钟</a></div>';
    }
    h += '</div>';
    h += '<div class="card"><div class="kpi-label">当前战略方向在推</div>'
      + '<div class="kpi-value">' + t.openStrategic + '<span class="unit">件</span></div>'
      + '<div class="kpi-sub">卡点 ' + t.blockedStrategic + ' · 直接产出 ' + t.directOpen
      + ' · <button type="button" class="text-button" data-query="strategic">查看在推</button></div></div>';
    h += '<div class="card"><div class="kpi-label">' + w + '完成</div>'
      + '<div class="kpi-value">' + t.done + '<span class="unit">件</span></div>'
      + '<div class="kpi-sub"><button type="button" class="text-button" data-query="completed">查看完成（战略 ' + t.doneStrategic + '）</button> · '
      + '<button type="button" class="text-button" data-query="new">' + w + '新增 ' + t.added + ' 件</button></div></div>';
    h += '<div class="card"><div class="kpi-label">当前需要协调</div>'
      + '<div class="kpi-value">' + d.attention.length + '<span class="unit">件</span></div>'
      + '<div class="kpi-sub">' + (d.attention.length
        ? '<button type="button" class="text-button" data-act="attention">查看负责人和下一步</button>'
        : '暂无卡点、逾期或缺下一步事项') + '</div>';
    h += '</div>';
    return h;
  }

  function investHTML(state, d) {
    var dirs = state.settings.directions;
    var shares = d.reviewed ? d.shares : d.draft;
    var w = d.isCurrent ? '本周' : '该周';
    var h = '<div class="card"><div class="card-head"><h3>' + w + '投入分布</h3><span class="sub">'
      + (d.reviewed ? '非战略 ' + d.other + '% · <a href="#" data-go="review">调整</a>' : '预填值，按' + w + '活跃事项数估算 · <a href="#" data-go="review">去复盘确认</a>')
      + '</span></div>';
    h += ui.stackHTML(dirs.map(function (x) {
      return { value: shares[x.id] || 0, color: x.color, label: x.name };
    }), d.reviewed ? '' : 'is-draft');
    h += '<ol class="legend">' + dirs.map(function (x) {
      var c = d.counts[x.id] || { active: 0 };
      return '<li><i class="dot" style="background:' + x.color + '"></i>'
        + '<span class="name">' + util.esc(x.name) + (x.strategic ? '' : ' <span class="tag">做减法</span>') + '</span>'
        + '<span class="note">' + w + '活跃 ' + c.active + ' 件</span><span class="val">' + (shares[x.id] || 0) + '%</span></li>';
    }).join('') + '</ol>';
    h += '<div class="section-title">沟通热度（参考）</div>';
    if (d.heat.shares) {
      h += ui.stackHTML(dirs.map(function (x) {
        return { value: d.heat.shares[x.id] || 0, color: x.color, label: x.name };
      }), 'slim');
      h += '<div class="heat-line">' + w + '邮件和消息 ' + d.heat.total + ' 条：' + dirs.map(function (x) {
        return '<i class="dot" style="background:' + x.color + '"></i>' + util.esc(x.name) + ' ' + (d.heat.shares[x.id] || 0) + '%';
      }).join(' &nbsp; ') + '</div>';
    } else {
      h += '<div class="heat-line">' + w + '还没有导入总结文件，暂无数据</div>';
    }
    h += '</div>';
    return h;
  }

  function trendHTML(state, d) {
    var W = 640, H = 236, padL = 36, padR = 52, padT = 18, padB = 26;
    var iw = W - padL - padR, ih = H - padT - padB;
    var n = d.weeks.length, step = iw / n, barW = Math.min(40, Math.round(step * 0.58));
    var stack = ui.stackOrder(state);
    var parts = [];
    [0, 25, 50, 75, 100].forEach(function (p) {
      var y = (padT + ih * (1 - p / 100)).toFixed(1);
      parts.push('<line class="grid-line" x1="' + padL + '" x2="' + (W - padR) + '" y1="' + y + '" y2="' + y + '"/>');
      parts.push('<text x="' + (padL - 6) + '" y="' + (+y + 4).toFixed(1) + '" text-anchor="end">' + p + '%</text>');
    });
    d.weeks.forEach(function (wk, i) {
      var x = padL + step * i + (step - barW) / 2;
      var t = d.trend[i];
      var wkLabel = util.weekLabel(wk) + '，' + (t.shares ? '高价值占比 ' + t.strategic + '%' : '未复盘');
      parts.push('<g class="trend-week" data-select-week="' + wk + '" tabindex="0" role="button" aria-pressed="'
        + (wk === d.week) + '" aria-label="' + util.esc(wkLabel) + '"><title>' + util.esc(wkLabel) + '</title>');
      if (!t.shares) {
        parts.push('<rect class="nodata" x="' + x.toFixed(1) + '" y="' + padT + '" width="' + barW + '" height="' + ih + '" rx="3"/>');
      } else {
        var y = padT + ih;
        stack.forEach(function (dir) {
          var val = t.shares[dir.id] || 0;
          if (!val) return;
          var h = ih * val / 100;
          y -= h;
          parts.push('<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barW + '" height="' + Math.max(h - 1, 1).toFixed(1)
            + '" rx="2" fill="' + dir.color + '"><title>' + util.weekLabel(wk) + ' ' + util.esc(dir.name) + ' ' + val + '%</title></rect>');
        });
      }
      parts.push('<rect class="trend-hit" x="' + (x - 2).toFixed(1) + '" y="' + (padT - 3) + '" width="' + (barW + 4) + '" height="' + (ih + 5) + '" rx="4"/>');
      parts.push('<text x="' + (x + barW / 2).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + util.weekShort(wk) + '</text>');
      parts.push('</g>');
    });
    var ty = (padT + ih * (1 - d.target / 100)).toFixed(1);
    parts.push('<line class="target" x1="' + padL + '" x2="' + (W - padR) + '" y1="' + ty + '" y2="' + ty + '"/>');
    parts.push('<text class="target-label" x="' + (W - padR + 6) + '" y="' + (+ty + 4).toFixed(1) + '">目标 ' + d.target + '%</text>');
    return '<div class="card"><div class="card-head"><h3>近 8 周趋势</h3><span class="sub">点柱切换周，虚线标出目标</span></div>'
      + '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="group" aria-label="近 8 周投入趋势">' + parts.join('') + '</svg></div>';
  }

  function colHTML(col, d) {
    var dir = col.dir, c = col.counts;
    var share = (d.reviewed ? d.shares : d.draft)[dir.id] || 0;
    var h = '<div class="card dir-col" style="border-top-color:' + dir.color + '">'
      + '<div class="dir-head"><i class="dot" style="background:' + dir.color + '"></i><h3>' + util.esc(dir.name) + '</h3>'
      + '<span class="dir-share" title="' + (d.reviewed ? '' : '预填的') + (d.isCurrent ? '本周' : '该周') + '投入占比">' + (d.reviewed ? '' : '约 ') + share + '%</span></div>';
    if (dir.strategic) {
      h += '<div class="dir-meta">在推 ' + c.open + ' · 卡点 ' + c.blocked + ' · ' + (d.isCurrent ? '本周' : '该周') + '完成 ' + c.done + '</div>'
        + '<div class="dir-meta" style="margin-top:-6px">直接产出 ' + c.direct + ' · 支撑保障 ' + c.support + '</div>';
    } else {
      h += '<div class="dir-hint">做减法的对象：能推就推、能简就简。目前 ' + c.open + ' 件在推。</div>';
    }
    if (!col.items.length) {
      h += '<div class="muted small" style="padding:8px 0 14px">没有在推的事项</div>';
    } else {
      h += '<ul class="items">' + col.items.slice(0, 6).map(function (it) { return ui.itemCard(it, dir.color); }).join('') + '</ul>';
      if (col.items.length > 6) {
        h += '<button type="button" class="more" data-go="ledger" data-dir="' + dir.id + '">查看全部 ' + col.items.length + ' 件在推事项</button>';
      }
    }
    return h + '</div>';
  }

  function queueContents(d) {
    var dueLabel = d.isCurrent ? '本周到期' : '所选周到期';
    var groups = [
      { id: 'attention', name: '需要协调', rows: d.attention, empty: '当前没有需要协调的事项' },
      { id: 'due', name: dueLabel, rows: d.due, empty: '所选周没有到期的在办事项' },
      { id: 'stale', name: '超过两周未更新', rows: d.stale, empty: '在办事项均有近期更新' }
    ];
    var current = groups.filter(function (g) { return g.id === queue; })[0];
    var h = '<div class="card-head mid"><h3 id="queue-title">优先处理</h3>'
      + (current.rows.length ? '<button type="button" class="text-button" data-query="' + queue + '">在台账查看 ' + current.rows.length + ' 件</button>' : '')
      + '</div><div class="queue-tabs" role="group" aria-label="待处理事项筛选">' + groups.map(function (g) {
        return '<button type="button" class="btn btn-sm" data-queue="' + g.id + '" aria-pressed="' + (g.id === queue) + '">'
          + g.name + ' <span>' + g.rows.length + '</span></button>';
      }).join('') + '</div>';
    if (!current.rows.length) return h + '<div class="empty">' + current.empty + '</div>';
    return h + '<ul class="attn" aria-label="' + current.name + '">' + current.rows.slice(0, 5).map(queueItemHTML).join('') + '</ul>';
  }

  function queueItemHTML(entry) {
    var it = entry.item || entry;
    var reasons = entry.reasons || [queue === 'due' ? '截止 ' + it.dueDate : '更新于 ' + it.updatedAt];
    return '<li><button type="button" class="attention-item" data-id="' + util.esc(it.id) + '">'
      + '<span class="attention-detail"><span class="id">' + util.esc(it.id) + '</span><span class="t">' + util.esc(it.title) + '</span>'
      + '<span class="muted small">负责人 ' + util.esc(it.owner || '待指定') + ' · ' + util.esc(it.nextStep || '下一步待明确') + '</span></span>'
      + '<span class="attention-reasons">' + reasons.map(function (r) {
        return '<span class="tag' + (entry.reasons ? ' warn' : '') + '">' + util.esc(r) + '</span>';
      }).join('') + '</span></button></li>';
  }
})(typeof window !== 'undefined' ? window : globalThis);
