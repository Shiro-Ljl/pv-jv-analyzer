/**
 * export_pdf.js —— 离线 PDF 报告构建与矢量打印输出
 */
(function (global) {
  'use strict';

  function init(ctx) {
    var $ = ctx.$;
    var P = ctx.P;
    var T = ctx.T;
    var C = ctx.C;
    var DESIGN = ctx.DESIGN;
    var state = ctx.state;
    var chartColor = ctx.chartColor;
    var getPref = ctx.getPref;
    var checkedConditions = ctx.checkedConditions;
    var currentData = ctx.currentData;
    var fileNameBase = ctx.fileNameBase;

  /** 离屏渲染并取回 SVG 字符串（exportMode：内容盒 + 关动画 + 网页观感缩放；第十四批真根修：
   *  opacity:0 可见区透明容器——getClientRects 始终非空，SVG 渲染器同步取数据完整） */
  function renderOffscreenSVG(renderFn, size) {
    return new Promise(function (resolve) {
      var div = document.createElement('div');
      div.style.cssText = 'position:fixed;right:0;bottom:0;width:' + size.width + 'px;height:' + size.height + 'px;' +
        'opacity:0;pointer-events:none;z-index:-1;';
      document.body.appendChild(div);
      var done = false;
      var finish = function () {
        if (done) return;
        done = true;
        var svg = '';
        try { svg = C.sanitizeSVG(chart.renderToSVGString()); } catch (e) {}
        try { chart.dispose(); } catch (e) {}
        if (div.parentNode) div.parentNode.removeChild(div);
        resolve(svg || null);
      };
      // exportMode 已关动画；finished 事件确保渲染完成后再取 SVG（防动画首帧=无数据），setTimeout 兜底
      var chart = null;
 // 问题4：PDF 窄渲染（360/310px 宽）下长条件名 X 标签粘连——导出场景强制 45° 旋转增大标签间隔
      var ex = { exportMode: true, fixedCanvas: true, scale: size.scale || 1, exportW: size.width, exportH: size.height };
      if (size.pdfLabelRotate) ex.pdfLabelRotate = size.pdfLabelRotate;
      if (size.pdfLabelTruncate) ex.pdfLabelTruncate = size.pdfLabelTruncate; // 问题4：PDF 截断覆盖
      try { chart = renderFn(div, ex); } catch (e) { done = true; if (div.parentNode) div.parentNode.removeChild(div); resolve(null); return; }
      if (chart.on && typeof chart.on === 'function') chart.on('finished', finish);
      setTimeout(finish, 60);
    });
  }

  /** SVG → PNG dataURL（复制图片等位图场景） */
  function chartToDataURL(renderFn, size) {
    return renderOffscreenSVG(renderFn, size).then(function (svg) {
      if (!svg) return null;
      return new Promise(function (resolve) {
        var img = new Image();
        img.onload = function () {
          var canvas = document.createElement('canvas');
          canvas.width = size.width; canvas.height = size.height;
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, size.width, size.height);
          ctx.drawImage(img, 0, 0, size.width, size.height);
          resolve(canvas.toDataURL('image/png'));
        };
        img.onerror = function () { resolve(null); };
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      });
    });
  }

  /** SVG 矢量 data URL（第二十批：PDF/打印用——打印到 A4 时位图会放大变糊，矢量无限清晰） */
  function chartToSVGURL(renderFn, size) {
    return renderOffscreenSVG(renderFn, size).then(function (svg) {
      return svg ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) : null;
    });
  }

  /** 第十四批：构建打印区域（标题 + 备注 + 汇总表 + 合并图容器 + 各条件详情表[跳过已排除行] + JV 图占位）。
   *  version: 'archive'（留档黑白）| 'report'（汇报彩色）；返回 { cBox, jvRenders } */
  function buildPrintArea(title, note, checked, includeEquiv) {
    var pa = $('print-area');
    pa.className = 'print-area pdf-report'; // 卡片杂志风
    pa.innerHTML = '';
    var now = new Date();
    function pad2(n) { return n < 10 ? '0' + n : String(n); }
    var dateStr = now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate()) + ' ' + pad2(now.getHours()) + ':' + pad2(now.getMinutes());
    var fileName = fileNameBase();
    var totalDev = 0;
    checked.forEach(function (c) { totalDev += c.devices.filter(function (d) { return !d.excluded; }).length; });
    // 最佳 PCE = 各条件最高器件效率的最大值
    var bestPce = null;
    checked.forEach(function (c) {
      if (c.maxDeviceIndex >= 0) {
        var e = T.effOf(c.devices[c.maxDeviceIndex]);
        if (e !== null && e !== undefined && (bestPce === null || e > bestPce)) bestPce = e;
      }
    });

    // 页眉（第二十一批：普通流，每个 section 顶部；fixed 会遮挡拆页内容）
    function makeHeader() {
      var header = document.createElement('div');
      header.className = 'pdf-header';
      var hL = document.createElement('span'); hL.className = 'pdf-header-l'; hL.textContent = title;
      // 第二十七批：页眉右侧不再显示导入文件名（fileName 变量保留，别处仍用）
      header.appendChild(hL);
      return header;
    }

    // ===== 第 1 页：封面（第二十七批：标题→蓝线→备注→meta→合并箱线图 2×2→标签云，无统计卡）=====
    var cover = document.createElement('section');
    cover.className = 'pdf-page cover';
    var cTitle = document.createElement('h1');
    cTitle.className = 'cover-title';
    cTitle.textContent = title || ((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'JV Data Analysis Report' : 'JV 数据分析报告');
    cover.appendChild(cTitle);
    var cRule = document.createElement('div');
    cRule.className = 'cover-rule';
    cover.appendChild(cRule);
    // 第二十七批：备注紧跟标题下方（原在标签云后）
    if (note && note.trim()) {
      var cNote = document.createElement('p');
      cNote.className = 'cover-note';
      cNote.textContent = note;
      cover.appendChild(cNote);
    }
    // 第二十六批：meta 行（条件数 · 器件数 · 最佳 PCE），替代原文件名/日期 sub
    var cMeta = document.createElement('p');
    cMeta.className = 'cover-meta';
    var metaEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en'); // i18n：PDF 封面 meta
    cMeta.textContent = metaEn
      ? ('Conditions ×' + checked.length + ' · Devices ×' + totalDev + ' · Best PCE ' + (bestPce !== null ? P.roundSigText(bestPce) + '%' : '—'))
      : ('条件数 ×' + checked.length + ' · 器件数 ×' + totalDev + ' · 最佳 PCE ' + (bestPce !== null ? P.roundSigText(bestPce) + '%' : '—'));
    cover.appendChild(cMeta);
    // 第二十六批：封面中部合并箱线图 2×2（主视觉，与汇总页同构）
    var coverBoxGrid = document.createElement('div');
    coverBoxGrid.className = 'cover-boxgrid';
    var coverBoxCells = [], coverBoxRenders = [];
    ['pce', 'voc', 'jsc', 'ff'].forEach(function (k) {
      var cell = document.createElement('div');
      cell.className = 'cover-boxcell';
      coverBoxGrid.appendChild(cell);
      coverBoxCells.push(cell);
      coverBoxRenders.push((function (key) {
        return function (dom, ex) {
          return C.renderBoxplot(dom, key, checked, Object.assign({
            chartColor: chartColor, meanMark: state.options.meanMark, rawPoints: state.options.rawPoints, axisTitlePos: state.axisTitlePos
          }, ex || {}));
        };
      })(k));
    });
    cover.appendChild(coverBoxGrid);
    // 条件标签云（条件色 12% 透明底 + 实色字）
    var tags = document.createElement('div');
    tags.className = 'cover-tags';
    checked.forEach(function (c, i) {
      var t = document.createElement('span');
      t.className = 'cover-tag';
      t.textContent = c.displayName || c.name;
      t.style.color = chartColor(i);
      t.style.backgroundColor = hexToRgba(chartColor(i), 0.12);
      tags.appendChild(t);
    });
    cover.appendChild(tags);
    // 第二十七批：统计卡整段删除（meta 行已含条件数/器件数/最佳 PCE）
    pa.appendChild(cover);

    // ===== 第 2 页：汇总跨页（上表下图——A4 版心放不下「左表右 2×2 可读图」，2×2 每格需 ≥290px 字号才可读） =====
    var sumPage = document.createElement('section');
    sumPage.className = 'pdf-page summary-page';
    sumPage.appendChild(makeHeader());
    var sHead = document.createElement('h2');
    sHead.className = 'pdf-h2';
    sHead.textContent = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Summary Overview' : '汇总 Overview';
    sumPage.appendChild(sHead);
    var sumTable = document.querySelector('#summary-table-wrap .data-table');
    if (sumTable) {
      var sumClone = sumTable.cloneNode(true);
      sumClone.classList.add('summary-table');
      sumClone.querySelectorAll('tr.row-excluded').forEach(function (tr) { if (tr.parentNode) tr.parentNode.removeChild(tr); });
      sumPage.appendChild(sumClone);
    }
    var boxGrid = document.createElement('div');
    boxGrid.className = 'boxgrid';
    var boxRenders = [];
    var boxCells = [];
    ['pce', 'voc', 'jsc', 'ff'].forEach(function (k) {
      var cell = document.createElement('div');
      cell.className = 'boxgrid-cell';
      boxGrid.appendChild(cell);
      boxCells.push(cell);
      boxRenders.push((function (key) {
        return function (dom, ex) {
          return C.renderBoxplot(dom, key, checked, Object.assign({
            chartColor: chartColor, meanMark: state.options.meanMark, rawPoints: state.options.rawPoints, axisTitlePos: state.axisTitlePos
          }, ex || {}));
        };
      })(k));
    });
    sumPage.appendChild(boxGrid);
    pa.appendChild(sumPage);

    // ===== P5-8：多条件 JV 叠加页（箱线图之后；方向按用户当前页面选择 state.jvOverlay.direction） =====
    var overlayRender = null;
    var overlayDir = (state.jvOverlay && state.jvOverlay.direction) || 'rev';
    if (checked.length > 1) {
      var jvPage = document.createElement('section');
      jvPage.className = 'pdf-page jv-page';
      jvPage.appendChild(makeHeader());
      var jvH2 = document.createElement('h2');
      jvH2.className = 'pdf-h2';
      var dirNm = ({ rev: '反扫', fwd: '正扫', both: '双方向' })[overlayDir];
      if (typeof I18N !== 'undefined' && I18N.getLang() === 'en') dirNm = ({ rev: 'Reverse', fwd: 'Forward', both: 'Both' })[overlayDir];
      jvH2.textContent = (typeof I18N !== 'undefined' && I18N.getLang() === 'en')
        ? ('JV overlay (' + dirNm + ')')
        : ('多条件 JV 叠加（' + dirNm + '）');
      jvPage.appendChild(jvH2);
      var jvOvBox = document.createElement('div');
      jvOvBox.className = 'pdf-jv-overlay';
      jvPage.appendChild(jvOvBox);
      pa.appendChild(jvPage);
      overlayRender = function (dom, ex) {
        return C.renderJVOverlay(dom, checked, Object.assign({ direction: overlayDir, chartColor: chartColor, axisTitlePos: state.axisTitlePos }, ex || {}));
      };
      jvOvBox.__overlayDir = overlayDir;
    }

    // ===== （六项修复 4）等效电路分析页：汇总之后、详情页之前（勾选「包含等效电路分析数据」时） =====
    var equivCells = [], equivRenders = [];
    if (includeEquiv && global.JVEquiv && global.JVEquiv.pdfRenderers) {
      var eqPage = document.createElement('section');
      eqPage.className = 'pdf-page eq-page';
      eqPage.appendChild(makeHeader());
      var eqH2 = document.createElement('h2');
      eqH2.className = 'pdf-h2';
      eqH2.textContent = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Apparent parameter diagnostics' : '表观参数与迟滞诊断';
      eqPage.appendChild(eqH2);
      // t4-6：删除「（参考性解读；对勾选条件）」副标题（排版清爽）
      var eqTitles = {
        rs: { zh: 'Rs 分布', en: 'Rs distribution' },
        rsh: { zh: 'Rsh 分布（log）', en: 'Rsh distribution (log)' },
        n: { zh: '理想因子 n 分布', en: 'Ideality factor n distribution' },
        j0: { zh: 'log₁₀(J₀) 分布', en: 'log₁₀(J₀) distribution' }
      };
      var eqGrid = document.createElement('div');
      eqGrid.className = 'eq-pdf-grid';
      global.JVEquiv.pdfRenderers(checked).forEach(function (er) {
        var cell = document.createElement('div');
        cell.className = 'eq-pdf-cell';
        var cap = document.createElement('div');
        cap.className = 'eq-pdf-cap';
        var eqFallback = eqTitles[er.kind];
        cap.textContent = er.title || ((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? (eqFallback && eqFallback.en) : (eqFallback && eqFallback.zh)) || er.kind;
        cell.appendChild(cap);
        var box = document.createElement('div');
        box.className = 'eq-pdf-chart';
        cell.appendChild(box);
        eqGrid.appendChild(cell);
        equivCells.push(box);
        equivRenders.push(er.render);
      });
      eqPage.appendChild(eqGrid);
      var sumWrap = document.createElement('div');
      sumWrap.className = 'eq-pdf-summary';
      var tbl = global.JVEquiv.buildSummaryTable(checked);
      if (tbl) sumWrap.appendChild(tbl);
      eqPage.appendChild(sumWrap);
      pa.appendChild(eqPage);
    }

    // ===== 第 3 页起：每条件一页（第二十一批重构：条件名 → 表格 → JV → base 对比箱线图一行） =====
    var jvRenders = [];
    var cmpCells = [], cmpRenders = []; // base 对比箱线图（4 参数 × 每条件）
    // base = 首个条件（pref.first）；无显式时隐式取排序后第一个勾选条件（与页面一致，第十八批）
    var baseCond = checked[0];
    checked.forEach(function (c) { if (getPref(c).first) baseCond = c; });
    var baseName = baseCond.displayName || baseCond.name;
    var baseColor = chartColor(checked.indexOf(baseCond), baseName); // 第二十五批：条件色覆盖
    checked.forEach(function (cond, idx) {
      var page = document.createElement('section');
      page.className = 'pdf-page cond-page';
      page.appendChild(makeHeader());
      // banner：条件色实色 + 白字（第二十五批：条件色覆盖）
      var banner = document.createElement('div');
      banner.className = 'cond-banner';
      banner.style.backgroundColor = chartColor(idx, cond.displayName || cond.name);
      banner.textContent = cond.displayName || cond.name;
      page.appendChild(banner);
      // 表格（全宽，不再与 JV 并排 → 列头不被截断）
      var pt = T.renderDetailTable(cond, chartColor(idx, cond.displayName || cond.name), null, null, { reindex: true });
      page.appendChild(pt);
      // 统计条（第二十二批：紧跟表格，用户要求不放页面最底）
      var footbar = document.createElement('div');
      footbar.className = 'cond-footbar';
      var avg = T.condAverages(cond);
      var maxE = cond.maxDeviceIndex >= 0 ? T.effOf(cond.devices[cond.maxDeviceIndex]) : null;
      var parts = [];
      if (maxE !== null) parts.push('Max PCE ' + P.roundSigText(maxE) + '%');
      if (avg && avg.pce !== null && avg.pce !== undefined) parts.push('Avg PCE ' + P.roundSigText(avg.pce) + '%');
      if (avg && avg.hi !== null && avg.hi !== undefined) parts.push('HI ' + (avg.hi * 100).toFixed(1) + '%');
      footbar.textContent = parts.join(' · ');
      page.appendChild(footbar);
      // 第二十七批：base 对比箱线图放 JV 之前（任务数组顺序不变，仅 DOM 顺序）
      var cmpBlock = null;
      if (baseCond && baseCond !== cond) {
        cmpBlock = document.createElement('div');
        cmpBlock.className = 'cond-cmp-block'; // 与统计条一起换页（avoid 拆开）
        var cmpHead = document.createElement('div');
        cmpHead.className = 'cond-cmp-head';
        cmpHead.textContent = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? ('vs ' + baseName) : ('与 ' + baseName + ' 对比');
        cmpBlock.appendChild(cmpHead);
        var cmpGrid = document.createElement('div');
        cmpGrid.className = 'cond-cmp-grid';
        ['pce', 'voc', 'jsc', 'ff'].forEach(function (key) {
          var cell = document.createElement('div');
          cell.className = 'cond-cmp-cell';
          // 第二十三批：不再画格子上方 PCE/Voc/Jsc/FF 标题——每格 y 轴已有标题（PCE (%) 等），去掉省纵向空间
          var chartBox = document.createElement('div');
          chartBox.className = 'cond-cmp-chart';
          cell.appendChild(chartBox);
          // 第二十二批：不画 HTML 图例——图内 X 轴已有两个条件名（base 在前），避免重复
          cmpGrid.appendChild(cell);
          cmpCells.push(chartBox);
          cmpRenders.push((function (k, baseC, curC, ci) {
            return function (dom, ex) {
              return C.renderBoxplot(dom, k, [baseC, curC], Object.assign({
                chartColor: function (i) { return i === 0 ? baseColor : chartColor(ci); },
                meanMark: state.options.meanMark, rawPoints: state.options.rawPoints
              }, ex || {}));
            };
          })(key, baseCond, cond, idx));
        });
        cmpBlock.appendChild(cmpGrid);
        page.appendChild(cmpBlock);
      }
      // JV 图（第二十七批：放 base 对比之后；全宽矮胖 720×260）
      var jvBox = document.createElement('div');
      jvBox.className = 'cond-jv';
      page.appendChild(jvBox);
      pa.appendChild(page);
      // JV 渲染任务（720×400 矮胖，第二十一批）
      if (cond.maxDeviceIndex >= 0) {
        jvRenders.push({
          box: jvBox,
          render: (function (c, i) {
            return function (dom, ex) {
              return C.renderJVChart(dom, c, Object.assign({ chartColor: chartColor, condIndex: i, axisTitlePos: state.axisTitlePos }, ex || {}));
            };
          })(cond, idx)
        });
      } else {
        jvRenders.push({ box: jvBox, render: null });
      }
    });
    // 第三十五批：页码页脚（Page 当前页，居中）——pa 内每个 .pdf-page 底部注入
    var pdfPages = pa.querySelectorAll('.pdf-page');
    pdfPages.forEach(function (p, pi) {
      var pf = document.createElement('div');
      pf.className = 'pdf-footer';
      pf.textContent = 'Page ' + (pi + 1); // P-2：不再显示总页数——.pdf-page 为逻辑分区，浏览器按内容高度物理分页（120 器件详情页溢出：13 逻辑页 ≠ 17 物理页），承诺总数必然失准；分区序号仍可作报告引用锚点
      p.appendChild(pf);
    });
    return { boxCells: boxCells, boxRenders: boxRenders, jvRenders: jvRenders, cmpCells: cmpCells, cmpRenders: cmpRenders, coverBoxCells: coverBoxCells, coverBoxRenders: coverBoxRenders, equivCells: equivCells, equivRenders: equivRenders, overlayRender: overlayRender };
  }

  /** 条件色 → rgba（封面标签云 12% 透明底） */
  function hexToRgba(hex, a) {
    var m = /^#([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return 'rgba(127,127,127,' + a + ')';
    var n = parseInt(m[1], 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  /** 第十四批：导出 PDF（window.print 方案）。标题+备注+汇总表+合并图+详情表+JV 图全部转 PNG 后打印；
   *  临时改 document.title 让打印对话框默认文件名带标题；@page margin:0 去页眉页脚（打印 CSS） */
  function exportPdf(title, note) {
    try {
    var checked = checkedConditions(currentData());
    // 六项修复 4：是否把等效电路分析数据并入导出（汇总之后、详情之前）
    var includeEquiv = $('pdf-equiv') ? $('pdf-equiv').checked : false;
    var built;
    try {
      built = buildPrintArea(title, note, checked, includeEquiv);
    } catch (e2) {
      throw e2;
    }
    var pa = $('print-area');
    // 汇总页 4 单图（每格 310×198px，scale=310/467≈0.66 → 坐标轴字 ≈8.6px 打印可读；A4 版心放不下「左表右 2×2 大图」）
    // 第二十批：改用 SVG 矢量（PDF 打印不放大变糊；位图 310px 打到 A4 会被放大 3 倍以上）
    var tasks = built.boxRenders.map(function (r) {
      return chartToSVGURL(r, { width: 310, height: 198, scale: 310 / DESIGN.single.w, pdfLabelRotate: 45, pdfLabelTruncate: 13 }); // 问题4：PDF 窄渲染 X 标签 45°+截断 防粘连；t13：阈值 10→13（样例 Condition 1~5 最长 11 字符，10 阈值把 'Condition …' 截得互不可辨识，13 留余量且与 45° 防粘连兼容）
    });
    built.jvRenders.forEach(function (jr) {
      // 第二十八批：JV 渲染高度回 340（可读不压扁：plot 区 = 340-2×110 ≈ 120px）；img 限宽 56% 保证不跨页
      tasks.push(jr.render ? chartToSVGURL(jr.render, { width: 720, height: 340, scale: 720 / DESIGN.jv.w }) : Promise.resolve(null));
    });
    // base 对比箱线图（4 参数 × 每条件，2×2；第二十二批：带 Y 刻度，格子 ~83mm≈314px 渲染，刻度可读）
    built.cmpRenders.forEach(function (r) {
      tasks.push(chartToSVGURL(r, { width: 310, height: 160, scale: 310 / DESIGN.single.w, pdfLabelRotate: 45, pdfLabelTruncate: 13 })); // 问题4：PDF 窄渲染 X 标签 45°+截断 防粘连；t13：阈值 10→13 同封面（Condition 1~5 完整显示）
    });
    // 第二十六批：封面合并图（与汇总页同比例，稍大更清晰）
    built.coverBoxRenders.forEach(function (r) {
      tasks.push(chartToSVGURL(r, { width: 360, height: 231, scale: 360 / DESIGN.single.w, pdfLabelRotate: 45, pdfLabelTruncate: 13 })); // 问题4：封面 X 标签 45°+截断 防粘连；t13：阈值 10→13（样例 Condition 1~5 最长 11 字符，10 阈值截成 'Condition …' 互不可辨识）
    });
    // （六项修复 4）等效电路分析 4 图（2×2，与模态同一 equivStyle）
    built.equivRenders.forEach(function (r) {
      tasks.push(chartToSVGURL(r, { width: 310, height: 190, scale: 1 }));
    });
    // P5-8：多条件 JV 叠加（PDF 全宽，方向随页面选择）
    if (built.overlayRender) {
      tasks.push(chartToSVGURL(built.overlayRender, { width: 1240, height: 620, scale: 1240 / DESIGN.jvOverlay.w }));
    }
    Promise.all(tasks).then(function (results) {
      var pending = []; // 待加载的 img（第二十一批：打印前必须全部解码完成，否则部分图空白）
      built.boxCells.forEach(function (cell, i) {
        var data = results[i];
        if (data) {
          var img = document.createElement('img');
          img.className = 'print-box-img';
          img.src = data;
          cell.appendChild(img);
          pending.push(img);
        }
      });
      built.jvRenders.forEach(function (jr, i) {
        var data = results[built.boxCells.length + i];
        if (data) {
          var img = document.createElement('img');
          img.className = 'print-jv-img';
          img.src = data;
          jr.box.appendChild(img);
          pending.push(img);
        }
      });
      // 第二十一批：对比迷你图
      built.cmpCells.forEach(function (cell, i) {
        var data = results[built.boxCells.length + built.jvRenders.length + i];
        if (data) {
          var img = document.createElement('img');
          img.className = 'print-cmp-img';
          img.src = data;
          cell.appendChild(img);
          pending.push(img);
        }
      });
      // 第二十六批：封面合并图（results 顺序：boxRenders + jvRenders + cmpRenders + coverBoxRenders）
      built.coverBoxCells.forEach(function (cell, i) {
        var data = results[built.boxCells.length + built.jvRenders.length + built.cmpCells.length + i];
        if (data) {
          var img = document.createElement('img');
          img.className = 'print-box-img';
          img.src = data;
          cell.appendChild(img);
          pending.push(img);
        }
      });
      // （六项修复 4）等效电路分析 4 图（results 末尾：box+jv+cmp+cover+equiv+overlay）
      var eqBase = built.boxCells.length + built.jvRenders.length + built.cmpCells.length + built.coverBoxCells.length;
      built.equivCells.forEach(function (cell, i) {
        var data = results[eqBase + i];
        if (data) {
          var img = document.createElement('img');
          img.className = 'print-box-img';
          img.src = data;
          cell.appendChild(img);
          pending.push(img);
        }
      });
      // P5-8：多条件 JV 叠加（results 最后一个）
      if (built.overlayRender) {
        var ovData = results[eqBase + built.equivCells.length];
        if (ovData) {
          var ovImg = document.createElement('img');
          ovImg.className = 'print-jv-img';
          ovImg.src = ovData;
          var ovBox = document.querySelector('.pdf-page.jv-page .pdf-jv-overlay');
          if (ovBox) { ovBox.appendChild(ovImg); pending.push(ovImg); }
        }
      }
      var oldTitle = document.title;
      document.title = title; // 打印对话框默认文件名带标题
      var cleanup = function () {
        document.title = oldTitle;
        window.removeEventListener('afterprint', cleanup);
        if (pa) pa.innerHTML = '';
      };
      window.addEventListener('afterprint', cleanup);
      // 等全部 img 解码完成再打印（img.decode 优先，onload 兜底）
      Promise.all(pending.map(function (im) {
        return new Promise(function (res) {
          if (im.complete && im.naturalWidth) { res(); return; }
          im.onload = res;
          im.onerror = res;
          if (typeof im.decode === 'function') { im.decode().then(res, res); }
        });
      })).then(function () {
        setTimeout(function () { window.print(); }, 60); // 再等一帧布局
      });
    });
    } catch (e) { console.error('PDF_ERR:', e && e.stack ? e.stack : e); }
  }

    return {
      renderOffscreenSVG: renderOffscreenSVG,
      chartToDataURL: chartToDataURL,
      chartToSVGURL: chartToSVGURL,
      exportPdf: exportPdf
    };
  }

  global.JVExportPdf = { init: init };
})(typeof window !== 'undefined' ? window : globalThis);
