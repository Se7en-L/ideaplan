/* 视图：月度统计。选一个月或一整年，看这个时期的投入和产出，导出 Excel、生成汇报用的文字稿 */
(function (global) {
  'use strict';
  var VD = global.VD;
  var util = VD.util, model = VD.model, store = VD.store, stats = VD.stats, xlsx = VD.xlsx, ui = VD.ui;
  var v = (VD.views = VD.views || {}).stats = {};

  var DIMS = [
    { id: 'direction', name: '方向', list: 'byDir' },
    { id: 'category', name: '类别', list: 'byCat' },
    { id: 'status', name: '状态', list: 'byStatus' },
    { id: 'role', name: '角色', list: 'byRole' },
    { id: 'owner', name: '负责人', list: 'byOwner' }
  ];
  var TREND_MODES = {
    share: '每根柱子是一个月的投入分布，灰色是非战略；柱子上方的数字是高价值占比',
    active: '每个月有创建、完成或进展记录的事项数，按方向分色',
    done: '每个月完成的事项数，按方向分色'
  };
  var DRAFTS = {
    summary: {
      name: '短摘要', prefix: '工作摘要_',
      make: function (state, b) { return stats.summary(state, b, view.plans[b.key]); }
    },
    project: { name: '项目管理版', prefix: '项目管理汇报_', make: stats.project },
    draft: { name: '完整素材稿', prefix: '工作总结素材_', make: stats.draft }
  };

  /* 用户改过的内容按时期和稿件类型暂存在当前页，切换台账时一并清掉。 */
  var view, root;
  v.reset = function () {
    view = { type: 'month', key: '', dim: 'direction', trendMode: 'share', open: {}, draft: '', edits: {}, plans: {} };
    root = null;
  };
  v.reset();

  v.render = function (el) {
    root = el;
    if (!view.key) view.key = util.periodKeyNow(view.type);
    draw();
  };

  function draw() {
    var state = store.state;
    var b = stats.period(state, view.type, view.key);
    if (!b) {   // 时期不合法（比如一直往前翻过了头）就回到本期
      view.key = util.periodKeyNow(view.type);
      b = stats.period(state, view.type, view.key);
    }
    var trend = stats.trend(state, view.type, view.key);
    root.innerHTML = '<div class="view">' + html(state, b, trend) + '</div>';
    if (view.draft) {
      var key = draftKey();
      root.querySelector('#draft-text').value = key in view.edits ? view.edits[key] : DRAFTS[view.draft].make(state, b, trend);
    }
    root.firstChild.addEventListener('click', onClick);
    root.firstChild.addEventListener('input', function (e) {
      if (e.target.id === 'draft-text') view.edits[draftKey()] = e.target.value;
    });
    root.firstChild.addEventListener('change', function (e) {
      if (!e.target.hasAttribute('data-plan')) return;
      var checks = root.querySelectorAll('[data-plan]:checked'), ids = [];
      for (var i = 0; i < checks.length; i++) ids.push(checks[i].getAttribute('data-plan'));
      view.plans[b.key] = ids;
      if (draftKey() in view.edits) {
        util.toast('勾选已更新。保留手改内容，点“重新生成”可按勾选重写摘要');
      } else {
        document.getElementById('draft-text').value = stats.summary(state, b, ids);
      }
    });
  }

  function draftKey() { return view.key + ':' + view.draft; }
  function readDraft() {
    var ta = document.getElementById('draft-text');
    return ta ? ta.value : '';
  }

  function on(flag) { return flag ? ' class="on"' : ''; }
  function segs(dirs, shares) {
    return dirs.map(function (d) { return { value: shares[d.id] || 0, color: d.color, label: d.name }; });
  }
  function brief(s, n) {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n) + '…' : s;
  }
  function fileKey(b) { return b.type === 'year' ? b.key + '年度' : b.key; }
  /* 这个时期在文案里怎么称呼：当期叫"本月""本年"，别的时期叫"该月""该年" */
  function periodWord(b) {
    if (b.type === 'year') return b.isCurrent ? '本年' : '该年';
    return b.isCurrent ? '本月' : '该月';
  }

  /* ---------- 页面各块 ---------- */

  function html(state, b, trend) {
    return barHTML(b)
      + '<div class="grid grid-kpis">' + kpiHTML(b) + '</div>'
      + '<div class="grid grid-2">' + trendHTML(state, b, trend) + investHTML(state, b) + '</div>'
      + dimHTML(b)
      + '<div class="grid grid-2">' + resultsHTML(state, b) + focusHTML(state, b) + '</div>'
      + '<div class="grid grid-2">' + riskHTML(b) + nextHTML(state, b) + '</div>'
      + notesHTML()
      + (view.draft ? draftHTML(b) : '');
  }

  /* 口径和限制：默认收起，点开才看 */
  function notesHTML() {
    return '<details class="stat-notes"><summary>统计口径和限制</summary><ul>'
      + '<li><b>活跃</b>本期内有创建、完成、业务更新日期，或任何一条进展记录的事项。导入按业务日期统计，活动和沟通量均算到统计截止日。</li>'
      + '<li><b>完成、新建</b>完成日期、创建日期在本期内的事项。</li>'
      + '<li><b>卡点、逾期</b>活跃事项里，现在是卡点、已经过了截止日期的。</li>'
      + '<li><b>高价值投入占比</b>周复盘的结果按落在本期内的天数加权平均，没复盘的周不计入。跨月的周按天数拆开，当期只算到今天。</li>'
      + '<li><b>较上期</b>和上一个同期（上月或上年）比较。</li>'
      + '<li><b>分组用的都是现在的值</b>方向、类别、状态、角色、负责人都取事项现在的值。系统不保存历史快照，所以历史月份看到的是现在的分组，不是当时的。</li>'
      + '<li><b>历史月份靠进展记录还原</b>只改过状态、没记进展的事项，在之前的月份里看不到。平时在事项里记一条进展，或者每周导入爱工作的总结，月底才有完整的素材。</li>'
      + '</ul></details>';
  }

  function barHTML(b) {
    var unit = view.type === 'year' ? '年' : '月', isNow = view.key === util.periodKeyNow(view.type);
    return '<div class="card stats-bar">'
      + '<div class="period-nav"><button class="wn-btn" data-p="-1" title="上一' + unit + '">‹</button>'
      + '<span class="period-label">' + util.esc(b.label) + (isNow ? ' · 本' + unit : '') + '</span>'
      + '<button class="wn-btn" data-p="1" title="下一' + unit + '">›</button>'
      + (isNow ? '' : '<button class="wn-today" data-p="now">回到本' + unit + '</button>') + '</div>'
      + '<div class="seg-toggle"><button data-type="month"' + on(view.type === 'month') + '>按月</button>'
      + '<button data-type="year"' + on(view.type === 'year') + '>按年</button></div>'
      + '<span class="spacer"></span>'
      + '<span class="stats-asof">数据截至 ' + b.asOf + '</span>'
      + '<button class="btn btn-primary" data-act="xlsx">导出 Excel</button>'
      + draftButtons(false)
      + '</div>';
  }

  function deltaHTML(n, word, goodWhenUp, unit) {
    if (n === null || n === undefined) return '';
    var cls = n === 0 ? 'muted' : goodWhenUp === null ? '' : (n > 0) === goodWhenUp ? 'good' : 'bad';
    var text = n > 0 ? '▲ ' + n : n < 0 ? '▼ ' + (-n) : '持平';
    return '<span class="' + cls + '">' + text + (n ? unit : '') + '</span> ' + word;
  }

  function kpiHTML(b) {
    var t = b.totals, inv = b.inv, d = b.delta || {};
    var w = periodWord(b), word = b.type === 'year' ? '较上年' : '较上月';
    var future = view.key > util.periodKeyNow(view.type);
    var h = '<div class="card"><div class="kpi-label">高价值投入占比 · ' + w + '</div>';
    if (inv.strategic !== null) {
      var line = [], dl = deltaHTML(d.strategic, word, true, 'pt');
      if (dl) line.push(dl);
      line.push('目标 ' + b.target + '%');
      h += '<div class="kpi-value">' + inv.strategic + '<span class="unit">%</span></div>'
        + '<div class="kpi-sub">' + line.join(' · ') + '</div>'
        + '<div class="kpi-bar"><i style="width:' + inv.strategic + '%"></i><b style="left:' + b.target + '%"></b></div>';
    } else {
      h += '<div class="kpi-value muted">' + (future ? '还没到' : '未复盘') + '</div>'
        + '<div class="kpi-sub">' + (future ? '这个时期还没开始' : '本期 ' + inv.weeks + ' 周都还没复盘，<a href="#" data-go="review">去复盘</a>') + '</div>';
    }
    h += '</div>';
    h += '<div class="card"><div class="kpi-label">活跃事项 · ' + w + '</div>'
      + '<div class="kpi-value">' + t.active + '<span class="unit">件</span></div>'
      + '<div class="kpi-sub">' + deltaHTML(d.active, word, null, ' 件') + '</div>'
      + '<div class="kpi-sub">战略方向 ' + t.activeStrategic + ' 件 · 卡点 ' + t.blocked + ' · 逾期 ' + t.overdue + '</div></div>';
    h += '<div class="card"><div class="kpi-label">' + w + '完成</div>'
      + '<div class="kpi-value">' + t.done + '<span class="unit">件</span></div>'
      + '<div class="kpi-sub">' + deltaHTML(d.done, word, true, ' 件') + '</div>'
      + '<div class="kpi-sub">战略方向 ' + t.doneStrategic + ' 件' + (b.valueMissing.length ? ' · <a href="#" data-id="' + b.valueMissing[0].id + '">' + b.valueMissing.length + ' 件没填价值</a>' : '') + '</div></div>';
    h += '<div class="card"><div class="kpi-label">' + w + '新建</div>'
      + '<div class="kpi-value">' + t.created + '<span class="unit">件</span></div>'
      + '<div class="kpi-sub">' + deltaHTML(d.created, word, null, ' 件') + '</div>'
      + '<div class="kpi-sub">战略方向 ' + t.createdStrategic + ' 件 · 进展记录 ' + t.logs + ' 条</div></div>';
    return h;
  }

  /* 近 12 个月的柱状图。画法和方向看板的周趋势一样，另起一份，不动原来的 */
  function trendHTML(state, b, trend) {
    var mode = view.trendMode, isShare = mode === 'share';
    var W = 640, H = 236, padL = 36, padR = isShare ? 52 : 16, padT = 24, padB = 26;
    var iw = W - padL - padR, ih = H - padT - padB;
    var n = trend.length, step = iw / n, barW = Math.min(40, Math.round(step * 0.58));
    var stack = ui.stackOrder(state), parts = [], top = isShare ? 100 : 4, i;   // 数量的刻度：取一个不小于最大值、又是 4 的倍数的上限
    if (!isShare) {
      trend.forEach(function (m) { top = Math.max(top, m[mode]); });
      top = Math.ceil(top / 4) * 4;
    }
    for (i = 0; i <= 4; i++) {
      var y = (padT + ih * (1 - i / 4)).toFixed(1);
      parts.push('<line class="grid-line" x1="' + padL + '" x2="' + (W - padR) + '" y1="' + y + '" y2="' + y + '"/>');
      parts.push('<text x="' + (padL - 6) + '" y="' + (+y + 4).toFixed(1) + '" text-anchor="end">' + (top / 4 * i) + (isShare ? '%' : '') + '</text>');
    }
    trend.forEach(function (m, idx) {
      var x = padL + step * idx + (step - barW) / 2, cx = x + barW / 2;
      var month = +m.key.slice(5);
      var has = isShare ? !!m.shares : !m.future && m[mode] > 0;
      if (has) {
        var by = mode === 'active' ? m.activeBy : m.doneBy, yy = padT + ih;
        stack.forEach(function (dir) {
          var val = isShare ? m.shares[dir.id] || 0 : by[dir.id] || 0;
          if (!val) return;
          var h = ih * val / top;
          yy -= h;
          parts.push('<rect x="' + x.toFixed(1) + '" y="' + yy.toFixed(1) + '" width="' + barW + '" height="' + Math.max(h - 1, 1).toFixed(1)
            + '" rx="2" fill="' + dir.color + '"><title>' + m.label + ' ' + util.esc(dir.name) + ' ' + val + (isShare ? '%' : ' 件') + '</title></rect>');
        });
        /* 柱子上方标数字：投入占比标高价值占比，数量标合计 */
        var peak = isShare ? m.strategic : m[mode];
        parts.push('<text class="chart-val" x="' + cx.toFixed(1) + '" y="' + (padT + ih * (1 - (isShare ? 100 : m[mode]) / top) - 6).toFixed(1) + '" text-anchor="middle">' + peak + (isShare ? '%' : '') + '</text>');
        if (view.type === 'month' && m.key === view.key) {
          parts.push('<rect class="cur" x="' + (x - 2).toFixed(1) + '" y="' + (padT - 3) + '" width="' + (barW + 4) + '" height="' + (ih + 5) + '" rx="4" fill="none"/>');
        }
      } else if (isShare ? !m.shares : m.future) {
        parts.push('<rect class="nodata" x="' + x.toFixed(1) + '" y="' + padT + '" width="' + barW + '" height="' + ih + '" rx="3"/>');
      }
      parts.push('<text x="' + cx.toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + (month === 1 ? m.key.slice(0, 4) + '年1月' : month + '月') + '</text>');
    });
    if (isShare) {
      var ty = (padT + ih * (1 - b.target / top)).toFixed(1);
      parts.push('<line class="target" x1="' + padL + '" x2="' + (W - padR) + '" y1="' + ty + '" y2="' + ty + '"/>');
      parts.push('<text class="target-label" x="' + (W - padR + 6) + '" y="' + (+ty + 4).toFixed(1) + '">目标 ' + b.target + '%</text>');
    }
    var title = view.type === 'year' ? b.key + '年各月趋势' : '近 12 个月趋势';
    if (!trend.some(function (m) { return isShare ? !!m.shares : !m.future && m[mode] > 0; })) {
      parts.push('<text class="chart-empty" x="' + (padL + iw / 2) + '" y="' + (padT + ih / 2) + '" text-anchor="middle">这个范围还没有数据</text>');
    }
    return '<div class="card"><div class="card-head mid"><h3>' + title + '</h3>'
      + '<div class="seg-toggle small">'
      + '<button data-tm="share"' + on(isShare) + '>投入占比</button>'
      + '<button data-tm="active"' + on(mode === 'active') + '>活跃数</button>'
      + '<button data-tm="done"' + on(mode === 'done') + '>完成数</button></div></div>'
      + '<div class="muted small chart-sub">' + TREND_MODES[mode] + '</div>'
      + '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + title + '">' + parts.join('') + '</svg></div>';
  }

  function investHTML(state, b) {
    var dirs = state.settings.directions, inv = b.inv, w = periodWord(b);
    var h = '<div class="card"><div class="card-head"><h3>' + w + '投入分布</h3><span class="sub">'
      + (inv.shares ? inv.reviewed + ' / ' + inv.weeks + ' 周已复盘' : '') + '</span></div>';
    if (inv.shares) {
      h += ui.stackHTML(segs(dirs, inv.shares));
      h += '<ol class="legend">' + dirs.map(function (d) {
        var row = null;
        b.byDir.forEach(function (r) { if (r.key === d.id) row = r; });
        return '<li><i class="dot" style="background:' + d.color + '"></i>'
          + '<span class="name">' + util.esc(d.name) + (d.strategic ? '' : ' <span class="tag">做减法</span>') + '</span>'
          + '<span class="note">活跃 ' + (row ? row.active : 0) + ' · 完成 ' + (row ? row.done : 0) + '</span><span class="val">' + (inv.shares[d.id] || 0) + '%</span></li>';
      }).join('') + '</ol>';
      if (inv.reviewed < inv.weeks) {
        h += '<div class="hint-line">' + w + '有 ' + (inv.weeks - inv.reviewed) + ' 周还没复盘，暂时没算进去。<a href="#" data-go="review">去复盘</a></div>';
      }
    } else {
      h += '<div class="empty">' + w + '还没有周复盘数据，投入占比算不出来。<a href="#" data-go="review">去复盘</a></div>';
    }
    h += '<div class="section-title">沟通热度（参考）</div>';
    if (b.heat.total) {
      h += ui.stackHTML(segs(dirs, b.heat.shares), 'slim');
      h += '<div class="heat-line">' + w + '邮件和消息 ' + b.heat.total + ' 条：' + dirs.map(function (x) {
        return '<i class="dot" style="background:' + x.color + '"></i>' + util.esc(x.name) + ' ' + (b.heat.shares[x.id] || 0) + '%';
      }).join(' &nbsp; ') + '</div>';
    } else {
      h += '<div class="heat-line">' + w + '还没有导入总结文件，暂无数据</div>';
    }
    return h + '</div>';
  }

  function dimHTML(b) {
    var dim = null, rows;
    DIMS.forEach(function (d) { if (d.id === view.dim) dim = d; });
    rows = b[dim.list];
    var isDir = view.dim === 'direction', max = 1, cols = isDir ? 7 : 6;
    rows.forEach(function (r) { max = Math.max(max, r.active); });
    var h = '<div class="card"><div class="card-head"><h3>多维度统计</h3><span class="sub">都按事项现在的值分组。点一行，展开这个分组里的事项</span></div>'
      + '<div class="dim-tabs">' + DIMS.map(function (d) {
        return '<button data-dim="' + d.id + '"' + on(d.id === view.dim) + '>' + d.name + '</button>';
      }).join('') + '</div>'
      + '<div class="table-wrap"><table class="table stats-table"><thead><tr><th>' + dim.name + '</th>'
      + (isDir ? '<th class="num">投入占比</th>' : '')
      + '<th class="num">活跃</th><th class="num">完成</th><th class="num">新建</th><th class="num">卡点</th><th class="num">在办</th></tr></thead><tbody>';
    if (!rows.length) h += '<tr><td colspan="' + cols + '"><div class="empty">这个时期没有事项</div></td></tr>';
    rows.forEach(function (r) {
      var open = !!view.open[view.dim + ':' + r.key];
      h += '<tr class="row-main' + (open ? ' open' : '') + '" data-row="' + util.esc(r.key) + '">'
        + '<td class="t-name">' + (r.color ? '<i class="dot" style="background:' + r.color + '"></i>' : '') + util.esc(r.name)
        + '<div class="name-bar"><i style="width:' + Math.round(100 * r.active / max) + '%' + (r.color ? ';background:' + r.color : '') + '"></i></div></td>'
        + (isDir ? '<td class="num">' + (r.share === null ? '<span class="muted">—</span>' : r.share + '%') + '</td>' : '')
        + '<td class="num">' + r.active + '</td><td class="num">' + r.done + '</td><td class="num">' + r.created + '</td>'
        + '<td class="num">' + (r.blocked ? '<span class="bad">' + r.blocked + '</span>' : 0) + '</td><td class="num">' + r.open + '</td></tr>';
      if (open) {
        h += '<tr class="row-items"><td colspan="' + cols + '">';
        h += r.items.length
          ? '<ul class="items">' + r.items.slice(0, 30).map(function (it) { return ui.itemCard(it, r.color); }).join('') + '</ul>'
            + (r.items.length > 30 ? '<div class="muted small">还有 ' + (r.items.length - 30) + ' 件，<a href="#" data-go="ledger">去台账看</a></div>' : '')
          : '<div class="muted small">没有事项</div>';
        h += '</td></tr>';
      }
    });
    return h + '</tbody></table></div></div>';
  }

  function valueHTML(label, text) {
    return '<div class="result-value"><b>' + label + '</b>' + util.esc(text) + '</div>';
  }

  function resultsHTML(state, b) {
    var t = b.totals, w = periodWord(b), miss = b.valueMissing;
    var h = '<div class="card"><div class="card-head"><h3>成果清单</h3><span class="sub">' + w + '完成 ' + t.done + ' 件 · 战略方向 ' + t.doneStrategic + ' 件</span></div>';
    if (!b.done.length) return h + '<div class="empty">' + w + '还没有完成的事项</div></div>';
    if (miss.length) {
      h += '<div class="hint-line">有 ' + miss.length + ' 件没填科技价值或业务增量，成果清单和文字稿里会是空的。<a href="#" data-id="' + miss[0].id + '">去补「' + util.esc(miss[0].title) + '」</a></div>';
    }
    return h + b.done.map(function (it) {
      var d = model.dir(state, it.directionId), ev = b.evidence[it.id];
      var vals = (it.valueTech ? valueHTML('科技价值', it.valueTech) : '') + (it.valueBiz ? valueHTML('业务增量', it.valueBiz) : '');
      return '<div class="result-item" data-id="' + it.id + '"><div class="result-title">' + util.esc(it.title) + '</div>'
        + '<div class="result-meta">' + util.esc(it.id) + ' · <i class="dot" style="background:' + d.color + '"></i>' + util.esc(d.name) + ' · ' + util.esc(it.role)
        + ' · ' + util.esc(it.owner || '未指定负责人') + ' · ' + util.esc(it.doneAt) + ' 完成</div>'
        + (vals || '<div class="result-value muted">还没填科技价值和业务增量</div>')
        + (ev.progress ? valueHTML('最近进展', brief(ev.progress, 100)) : '')
        + '<div class="small muted">' + util.esc(ev.source || '台账记录') + ' · 点击查看事项</div></div>';
    }).join('') + '</div>';
  }

  function tagsHTML(state, it) {
    var d = model.dir(state, it.directionId);
    return '<div class="item-tags"><i class="dot" style="background:' + d.color + '"></i><span class="dir-name">' + util.esc(d.name) + '</span>'
      + ui.badges(it) + ui.dueHTML(it) + '</div>';
  }

  function focusHTML(state, b) {
    var list = b.lists.focus, w = periodWord(b);
    var h = '<div class="card"><div class="card-head"><h3>重点推进</h3><span class="sub">战略方向、' + w + '有进展记录的在办事项</span></div>';
    if (!list.length) return h + '<div class="empty">' + w + '战略方向的事项还没有进展记录</div></div>';
    h += list.slice(0, 8).map(function (f) {
      var it = f.item;
      return '<div class="progress-item" data-id="' + it.id + '"><div class="item-title">' + util.esc(it.title) + '</div>' + tagsHTML(state, it)
        + (f.last ? '<div class="progress-log"><span class="date">' + util.esc(f.last.date) + '</span>' + util.esc(brief(f.last.text, 180)) + '</div>' : '')
        + (it.nextStep ? '<div class="item-next">下一步：' + util.esc(it.nextStep) + '</div>' : '') + '</div>';
    }).join('');
    if (list.length > 8) h += '<div class="more" data-go="ledger">还有 ' + (list.length - 8) + ' 件，去台账看</div>';
    return h + '</div>';
  }

  function riskHTML(b) {
    var list = b.lists.risk, t = b.totals;
    var h = '<div class="card"><div class="card-head"><h3>卡点与逾期</h3><span class="sub">按现在的状态，' + t.blocked + ' 件卡点 · ' + t.overdue + ' 件逾期</span></div>';
    if (!list.length) return h + '<div class="empty">没有卡点或逾期的事项</div></div>';
    h += '<ul class="attn">' + list.slice(0, 12).map(function (a) {
      return '<li data-id="' + a.item.id + '"><span class="id">' + a.item.id + '</span><span class="t">' + util.esc(a.item.title) + '</span>'
        + a.reasons.filter(function (r) { return r === '卡点' || r.indexOf('逾期') === 0; })
          .map(function (r) { return '<span class="tag warn">' + util.esc(r) + '</span>'; }).join('') + '</li>';
    }).join('') + '</ul>';
    if (list.length > 12) h += '<div class="muted small" style="margin-top:8px">还有 ' + (list.length - 12) + ' 件，见台账</div>';
    return h + '</div>';
  }

  function nextHTML(state, b) {
    var list = b.lists.nextUp, ahead = b.isCurrent || view.key > util.periodKeyNow(view.type);
    var h = '<div class="card"><div class="card-head"><h3>' + (ahead ? (b.type === 'year' ? '下一步重点' : '下月重点') : '在办事项') + '</h3><span class="sub">在办事项的下一步，战略方向排前面</span></div>';
    if (!list.length) return h + '<div class="empty">没有在办的事项</div></div>';
    h += list.slice(0, 8).map(function (it) {
      return '<div class="progress-item" data-id="' + it.id + '"><div class="item-title">' + util.esc(it.title) + '</div>' + tagsHTML(state, it)
        + (it.nextStep ? '<div class="item-next">下一步：' + util.esc(it.nextStep) + '</div>' : '<div class="item-next">还没定下一步</div>') + '</div>';
    }).join('');
    if (list.length > 8) h += '<div class="more" data-go="ledger">还有 ' + (list.length - 8) + ' 件，去台账看</div>';
    return h + '</div>';
  }

  function plansHTML(b) {
    if (!b.lists.nextUp.length) return '';
    var ids = view.plans[b.key] || b.lists.plans.map(function (it) { return it.id; });
    return '<details class="stat-notes"><summary>选择下期承诺 · 默认优先选下期到期且有下一步的事项，最多预选 3 件</summary>'
      + b.lists.nextUp.map(function (it) {
        return '<div><label><input type="checkbox" data-plan="' + util.esc(it.id) + '"' + (ids.indexOf(it.id) >= 0 ? ' checked' : '') + '> '
          + util.esc(it.id + ' ' + it.title + (it.dueDate ? ' · 截止 ' + it.dueDate : '') + ' · ' + (it.nextStep || '待定')) + '</label></div>';
      }).join('') + '</details>';
  }

  function draftButtons(inPanel) {
    return Object.keys(DRAFTS).filter(function (id) { return !inPanel || id !== view.draft; }).map(function (id) {
      return '<button class="btn' + (inPanel ? ' btn-sm' : '') + '" data-act="' + id + '"'
        + (inPanel ? '' : ' aria-pressed="' + (id === view.draft) + '"') + '>' + DRAFTS[id].name + '</button>';
    }).join('');
  }

  function draftHTML(b) {
    var name = DRAFTS[view.draft].name;
    return '<div class="card" id="draft-panel"><div class="card-head mid"><h3>' + name + '</h3><div class="btn-row draft-actions">'
      + draftButtons(true)
      + '<button class="btn btn-sm btn-primary" data-act="copy-draft">复制全文</button>'
      + '<button class="btn btn-sm" data-act="save-draft">保存为 .md</button>'
      + '<button class="btn btn-sm" data-act="regenerate">重新生成</button>'
      + '<button class="btn btn-sm" data-act="close-draft">收起</button></div></div>'
      + (view.draft === 'summary' ? plansHTML(b) : '')
      + '<p class="muted small draft-note">各版本和时期独立保留编辑内容。刷新或关闭网页前请保存。需要按最新台账重写时，可重新生成。</p>'
      + '<textarea class="input code draft-text" id="draft-text" aria-label="' + name + '正文" spellcheck="false"></textarea></div>';
  }

  /* ---------- 操作 ---------- */

  function onClick(e) {
    var t = e.target;
    while (t && t !== root) {
      if (t.getAttribute) {
        var act = t.getAttribute('data-act');
        if (act) { e.preventDefault(); doAct(act); return; }
        var p = t.getAttribute('data-p');
        if (p) { shift(p); return; }
        var type = t.getAttribute('data-type');
        if (type) { switchType(type); return; }
        var tm = t.getAttribute('data-tm');
        if (tm) { view.trendMode = tm; draw(); return; }
        var dim = t.getAttribute('data-dim');
        if (dim) { view.dim = dim; draw(); return; }
        var row = t.getAttribute('data-row');
        if (row) {
          var k = view.dim + ':' + row;
          view.open[k] = !view.open[k];
          draw();
          return;
        }
        var id = t.getAttribute('data-id');
        if (id) { VD.app.openItem(id); return; }
        var go = t.getAttribute('data-go');
        if (go) { e.preventDefault(); VD.app.navigate(go); return; }
      }
      t = t.parentNode;
    }
  }

  function shift(p) {
    var key = p === 'now' ? util.periodKeyNow(view.type) : util.shiftPeriod(view.type, view.key, +p);
    if (key === view.key || !util.period(view.type, key)) return;
    view.key = key;
    view.open = {};
    draw();
  }

  function switchType(type) {
    if (type === view.type) return;
    view.open = {};
    if (type === 'year') {
      view.key = view.key.slice(0, 4);
    } else {
      /* 从整年回到按月：这一年是今年就回到本月，否则挑最忙的那个月 */
      var busy = null;
      stats.trend(store.state, 'year', view.key).forEach(function (m) {
        if (!m.future && (!busy || m.active > busy.active)) busy = m;
      });
      var thisYear = util.yearKey();
      view.key = view.key === thisYear ? util.monthKey() : busy && busy.active ? busy.key : view.key + '-01';
    }
    view.type = type;
    draw();
  }

  function doAct(act) {
    var state = store.state;
    if (act === 'xlsx') {
      var b = stats.period(state, view.type, view.key);
      var trend = stats.trend(state, view.type, view.key);
      var name = '工作统计_' + fileKey(b) + '.xlsx';
      util.downloadBytes(name, xlsx.build(stats.sheets(state, b, trend)),
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      util.toast('已导出 ' + name);
    } else if (act === 'regenerate' || Object.prototype.hasOwnProperty.call(DRAFTS, act)) {
      if (act === 'regenerate') {
        if (draftKey() in view.edits && !global.confirm('重新生成会覆盖这份手改稿，继续吗？')) return;
        delete view.edits[draftKey()];
      } else view.draft = act;
      draw();
      var panel = document.getElementById('draft-panel');
      if (panel && panel.scrollIntoView) panel.scrollIntoView();
      util.toast(draftKey() in view.edits ? '已打开手改稿' : '已生成，请核对后再用');
    } else if (act === 'copy-draft') {
      util.copyText(readDraft(), function (ok) { util.toast(ok ? '已复制' : '复制失败，请在文本框里手动全选复制'); });
    } else if (act === 'save-draft') {
      var file = DRAFTS[view.draft].prefix + fileKey(view) + '.md';
      util.download(file, readDraft(), 'text/markdown');
      util.toast('已保存 ' + file);
    } else if (act === 'close-draft') {
      view.draft = '';
      draw();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
