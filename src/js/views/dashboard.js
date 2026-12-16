/* 视图：方向看板 */
(function (global) {
  'use strict';
  var VD = global.VD;
  var util = VD.util, model = VD.model, store = VD.store, ui = VD.ui;
  var v = (VD.views = VD.views || {}).dashboard = {};

  v.render = function (el) {
    var state = store.state;
    var d = model.dashboard(state, VD.app.week);
    el.innerHTML = '<div class="view">' + html(state, d) + '</div>';
    el.firstChild.addEventListener('click', function (e) {
      var t = e.target;
      while (t && t !== el) {
        if (t.getAttribute) {
          if (t.getAttribute('data-act') === 'attention') {
            var section = el.querySelector('#attention');
            section.focus();
            section.scrollIntoView({ block: 'start' });
            return;
          }
          var id = t.getAttribute('data-id');
          if (id) { VD.app.openItem(id); return; }
          var go = t.getAttribute('data-go');
          if (go) {
            e.preventDefault();
            var dir = t.getAttribute('data-dir');
            var focus = t.getAttribute('data-filter');
            VD.app.navigate(go, dir ? { directionId: dir } : focus ? { focus: focus } : null);
            return;
          }
        }
        t = t.parentNode;
      }
    });
  };

  function html(state, d) {
    return '<div class="grid grid-kpis">' + kpiHTML(d) + '</div>'
      + '<div class="grid grid-2">' + investHTML(state, d) + trendHTML(state, d) + '</div>'
      + '<div class="grid grid-dirs" style="--cols:' + Math.min(d.columns.length, 6) + '">' + d.columns.map(function (c) { return colHTML(c, d); }).join('') + '</div>'
      + attentionHTML(d);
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
    h += '<div class="card"><div class="kpi-label">战略方向在推</div>'
      + '<div class="kpi-value">' + t.openStrategic + '<span class="unit">件</span></div>'
      + '<div class="kpi-sub">卡点 ' + t.blockedStrategic + ' · 直接产出 ' + t.directOpen + '</div></div>';
    h += '<div class="card"><div class="kpi-label">' + w + '完成</div>'
      + '<div class="kpi-value">' + t.done + '<span class="unit">件</span></div>'
      + '<div class="kpi-sub">其中战略方向 ' + t.doneStrategic + ' · ' + w + '新增 ' + t.added + '</div></div>';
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
        if (wk === d.week) {
          parts.push('<rect class="cur" x="' + (x - 2).toFixed(1) + '" y="' + (padT - 3) + '" width="' + (barW + 4) + '" height="' + (ih + 5) + '" rx="4" fill="none"/>');
        }
      }
      parts.push('<text x="' + (x + barW / 2).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + util.weekShort(wk) + '</text>');
    });
    var ty = (padT + ih * (1 - d.target / 100)).toFixed(1);
    parts.push('<line class="target" x1="' + padL + '" x2="' + (W - padR) + '" y1="' + ty + '" y2="' + ty + '"/>');
    parts.push('<text class="target-label" x="' + (W - padR + 6) + '" y="' + (+ty + 4).toFixed(1) + '">目标 ' + d.target + '%</text>');
    return '<div class="card"><div class="card-head"><h3>近 8 周趋势</h3><span class="sub">战略方向从底部累加，虚线标出目标</span></div>'
      + '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="近 8 周投入趋势">' + parts.join('') + '</svg></div>';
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
        h += '<div class="more" data-go="ledger" data-dir="' + dir.id + '">还有 ' + (col.items.length - 6) + ' 件，点这里去台账看</div>';
      }
    }
    return h + '</div>';
  }

  function attentionHTML(d) {
    var list = d.attention.slice(0, 10);
    var h = '<div class="card" id="attention" tabindex="-1"><div class="card-head"><h3>需要关注</h3><span class="sub">卡点、逾期、缺下一步的事项，战略方向优先</span></div>';
    if (!list.length) {
      h += '<div class="empty">没有需要特别关注的事项</div>';
    } else {
      h += '<ul class="attn">' + list.map(function (a) {
        var it = a.item;
        return '<li><button type="button" class="attention-item" data-id="' + util.esc(it.id) + '">'
          + '<span class="attention-detail"><span class="id">' + util.esc(it.id) + '</span><span class="t">' + util.esc(it.title) + '</span>'
          + '<span class="muted small">负责人 ' + util.esc(it.owner || '待指定') + ' · ' + util.esc(it.nextStep || '下一步待明确') + '</span></span>'
          + '<span class="attention-reasons">' + a.reasons.map(function (r) { return '<span class="tag warn">' + util.esc(r) + '</span>'; }).join('')
          + '</span></button></li>';
      }).join('') + '</ul>';
      if (d.attention.length > list.length) {
        h += '<button type="button" class="text-button" data-go="ledger" data-filter="attention">查看全部 ' + d.attention.length + ' 件</button>';
      }
    }
    return h + '</div>';
  }
})(typeof window !== 'undefined' ? window : globalThis);
