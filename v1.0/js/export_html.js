/**
 * export_html.js —— 自包含离线单文件 HTML 存档导出
 */
(function (global) {
  'use strict';

  function init(ctx) {
    var T = ctx.T;
    var C = ctx.C;
    var state = ctx.state;
    var captureFileSession = ctx.captureFileSession;
    var fileNameBase = ctx.fileNameBase;

  /** 第二十八批：导出 HTML（自包含单文件，双击即看）
   *  收集当前数据+格式+状态，注入当前文档下载；下次打开检测到 window.__SAVED__ 直接渲染。
   *  dev 多文件版点导出无效（file:// 同目录 fetch 被 CORS 拦，outerHTML 含 src 引用无法自包含）→ 提示用打包版。 */
  function exportHtml() {
    try {
      // 0. dev 版检测：存在 <script src> 或 <link href> 说明未打包，导出产物打不开
      if (document.querySelector('script[src]') || document.querySelector('link[href]')) {
        T.showToast('当前为开发版页面，导出的 HTML 可能无法离线打开——请使用发布版单文件后再导出');
        return;
      }
      // 1. 收集状态
      captureFileSession();
      var saved = {
        version: 2,
        currentIndex: state.currentIndex,
        conditionOrder: state.conditionOrder,
        analysisSettings: {
          equiv: global.JVEquiv ? global.JVEquiv.getSettings() : null,
          corr: global.JVCorrUI ? global.JVCorrUI.getSettings() : null
        },
        files: state.files,          // 已解析数据（conditions/devices 纯数据，可 JSON 序列化）
        prefs: state.prefs,          // 勾选/改名/Base/__order
        chartStyle: C.chartStyle,    // 图像格式调整器结果
        options: state.options,      // 均值标记/原始点
        axisTitlePos: state.axisTitlePos,
        view: state.view,
        jvOverlay: state.jvOverlay,  // P5：JV 叠加方向 + 二次筛选
        detailSel: state.detailSel,  // P5：详情 JV 选中器件
        lang: (typeof I18N !== 'undefined') ? I18N.getLang() : 'zh' // i-5：携带导出时语言（旧产物无此字段 → 回读 undefined 跳过，向后兼容）
      };
      var payload = JSON.stringify(saved).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
      // 只编辑待下载的副本。旧 v1 状态脚本也移除，二次/三次保存始终只有一份状态。
      var doc = document.documentElement.cloneNode(true);
      var oldScripts = doc.querySelectorAll('script');
      for (var si = 0; si < oldScripts.length; si++) {
        var oldScript = oldScripts[si];
        if (oldScript.id === 'jv-saved-state' || /^\s*window\.__SAVED__\s*=/.test(oldScript.textContent || '')) {
          oldScript.parentNode.removeChild(oldScript);
        }
      }
      var tag = document.createElement('script');
      tag.id = 'jv-saved-state';
      // 必须按 JSON 解码；JS 对象字面量会把 __proto__ 键解释成原型而丢掉用户数据。
      tag.textContent = 'window.__SAVED__=JSON.parse(' + JSON.stringify(payload) + ');';
      var head = doc.querySelector('head');
      head.insertBefore(tag, head.firstChild);
      var html = '<!DOCTYPE html>\n' + doc.outerHTML;
      // 4. 下载
      var blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = (fileNameBase() || 'JV分析') + '_已保存.html';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    } catch (e) {
      console.error('EXPORT_HTML_ERR:', e && e.stack ? e.stack : e);
      T.showToast('导出 HTML 失败：' + e.message);
    }
  }

    return {
      exportHtml: exportHtml
    };
  }

  global.JVExportHtml = { init: init };
})(typeof window !== 'undefined' ? window : globalThis);
