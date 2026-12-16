/* 多个页面共用的小块渲染 */
(function (global) {
  'use strict';
  var VD = global.VD;
  var util = VD.util;
  var model = VD.model;
  var ui = (VD.ui = {});

  ui.statusKey = function (s) {
    return model.STATUS_KEYS[s] || 'todo';
  };

  ui.badges = function (item) {
    return '<span class="badge st-' + ui.statusKey(item.status) + '">' + util.esc(item.status) + '</span>'
      + '<span class="badge ' + (item.role === model.DIRECT_ROLE ? 'role-direct' : 'role-support') + '">' + util.esc(item.role) + '</span>';
  };

  ui.dueHTML = function (item) {
    if (!item.dueDate || !model.isOpen(item)) return '';
    var diff = util.dayDiff(util.nowKey(), item.dueDate);
    if (diff < 0) return '<span class="due over">逾期 ' + (-diff) + ' 天</span>';
    if (diff <= 3) return '<span class="due">还有 ' + diff + ' 天</span>';
    return '<span class="due">' + util.esc(item.dueDate.slice(5)) + ' 到期</span>';
  };

  /* color 是所属方向的颜色：进行中的事项左边线用方向色，其余状态用状态色 */
  ui.itemCard = function (item, color) {
    var style = color && ui.statusKey(item.status) === 'doing' ? ' style="border-left-color:' + color + '"' : '';
    return '<li class="item st-' + ui.statusKey(item.status) + '" data-id="' + item.id + '"' + style + '>'
      + '<div class="item-title">' + util.esc(item.title) + '</div>'
      + '<div class="item-tags">' + ui.badges(item) + ui.dueHTML(item) + '</div>'
      + (item.nextStep ? '<div class="item-next">下一步：' + util.esc(item.nextStep) + '</div>' : '')
      + '</li>';
  };

  ui.stackHTML = function (segs, cls) {
    return '<div class="stack ' + (cls || '') + '">' + segs.map(function (s) {
      return s.value > 0
        ? '<div class="seg" style="width:' + s.value + '%;background:' + s.color + '" title="' + util.esc(s.label) + ' ' + s.value + '%"></div>'
        : '';
    }).join('') + '</div>';
  };

  /* 战略方向从零点向上堆叠。战略色块的顶边和目标线可直接比较 */
  ui.stackOrder = function (state) {
    return state.settings.directions.filter(function (d) { return d.strategic; })
      .concat(state.settings.directions.filter(function (d) { return !d.strategic; }));
  };

  ui.options = function (list, cur) {
    return list.map(function (x) {
      return '<option value="' + util.esc(x) + '"' + (x === cur ? ' selected' : '') + '>' + util.esc(x) + '</option>';
    }).join('');
  };

  ui.dirOptions = function (state, cur) {
    return state.settings.directions.map(function (d) {
      return '<option value="' + d.id + '"' + (d.id === cur ? ' selected' : '') + '>' + util.esc(d.name) + '</option>';
    }).join('');
  };

  /* 类别下拉。事项上出现了列表里没有的类别名时，也把它列出来，保证能看见、能改 */
  ui.categoryOptions = function (state, cur) {
    var names = model.categoryNames(state.settings);
    if (cur && names.indexOf(cur) < 0) names.push(cur);
    return ui.options(names, cur);
  };
})(typeof window !== 'undefined' ? window : globalThis);
