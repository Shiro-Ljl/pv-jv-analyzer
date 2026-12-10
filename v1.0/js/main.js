/**
 * main.js —— 入口：事件绑定、状态管理、联动调度（实施规格书第 7 章）
 *
 *   状态：files[]（每个文件一份 fileData）、currentIndex、prefs（条件勾选/改名/首个条件记忆）
 *   调度：解析 → 警告条 → 条件面板 → S2 汇总/箱线图 → S3 详情 → S4 JV
 *   联动：详情表 Efficiency 编辑 → 重算最高器件 → 汇总表/箱线图刷新（5.8）
 */
(function (global) {
  'use strict';

  var P = global.JVParser;
  var T = global.JVTable;
  var C = global.JVChart;
  var UI = global.JVUI;

  /* ---------- 主题色 ----------
   * 表格用 9.4 柔和色板，图表用 8.3 饱和色板；按「显示顺序」索引分配（与 Origin 一致） */
  var THEME = {
    soft: ['#C6E0B4', '#BDD7EE', '#FFE699', '#F4B084', '#D9D2E9', '#B4E5DE', '#F8CBAD', '#D6DCE5', '#FFC7CE', '#E2EFDA'],
    chart: ['#8A8F98', '#E2574C', '#3B82F6', '#22A06B', '#E8912D', '#7C6BD9', '#2AA7B8', '#8D6E63', '#D4568F', '#7A9E42'] // 第八批：微调色板（保持灰/红/蓝/绿前四顺序）
  };
  function softColor(i) { return THEME.soft[i % THEME.soft.length]; }
  // 第二十四批：chartColor 读 chartStyle 调色板（PALETTES.origin = THEME.chart 微调色板，零回归）
  // 第二十五批：condName 命中 condColors 时返回该条件指定色（面板色块/banner 与图一致）
  function chartColor(i, condName) {
    if (condName && C.chartStyle.condColors && Object.prototype.hasOwnProperty.call(C.chartStyle.condColors, condName) && typeof C.chartStyle.condColors[condName] === 'string') {
      return C.chartStyle.condColors[condName];
    }
    var p = C.PALETTES[C.chartStyle.palette] || C.PALETTES.origin;
    return p[i % p.length];
  }

  var state = {
    files: [],            // [{ name, data }]
    currentIndex: -1,
    prefs: Object.create(null), // 用户名称作键，不继承 Object 原型属性
    conditionOrder: [],   // 排序元数据与用户条件名隔离（合法条件名可以是 __order）
    options: { meanMark: true, rawPoints: true },
    axisTitlePos: 'left', // 第十六批：固定纵轴左侧（删除切换 UI 与 localStorage）
    // 第十六批：JV 图固定聚焦第四象限（删除切换按钮与 jvFoci）
    view: 'combined',     // 'single' | 'combined' | 'jv'（箱线图/JV 叠加视图；默认合并，第十八批；P5 三态）
    jvOverlay: { direction: 'rev', selNames: null }, // P5：叠加图方向 + 二次筛选（null=全部已勾选）
    detailSel: Object.create(null), // P5：详情 JV 图选中器件（用户条件名 → devIdx）
    chartInstances: [],   // 当前页所有 ECharts 实例（统一 resize/销毁）
    // t116：会话级「应用」撤销栈——每次分组面板「应用」前压入一份分组态快照（上限 20），供逐步回退；
    //   载入新文件（addFile）与「恢复原始分组」时清空
    groupUndoStack: []
  };

  var groupingApi = null, pdfApi = null, htmlApi = null, styleApi = null;
  function $(id) { return document.getElementById(id); }

  /* ================================================================
   * 条件偏好（按条件名记忆，跨文件保持同名条件状态，7.2）
   * ================================================================ */
  function getPref(cond) {
    var key = String(cond.name || cond.displayName || '').toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(state.prefs, key)) state.prefs[key] = { checked: true, displayName: cond.name, first: false };
    return state.prefs[key];
  }

  /** 显示顺序：首个条件排最前，其余按原始顺序（7.3） */
  function orderedConditions(data) {
    // 第十八批：与 ui.js orderConditions 同逻辑——prefs.__order 拖拽顺序 + Base 置顶（五处渲染顺序一致）
    var saved = state.conditionOrder || [];
    var all = data.conditions.slice();
    all.sort(function (a, b) {
      var ia = saved.indexOf(a.name.toLowerCase());
      var ib = saved.indexOf(b.name.toLowerCase());
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return 0;
    });
    var first = [], rest = [];
    all.forEach(function (c) {
      if (getPref(c).first) first.push(c);
      else rest.push(c);
    });
    return first.concat(rest);
  }

  function checkedConditions(data) {
    return orderedConditions(data).filter(function (c) { return getPref(c).checked; });
  }

  function currentData() {
    var f = state.files[state.currentIndex];
    return f ? f.data : null;
  }

  function copyState(value) {
    return value == null ? null : JSON.parse(JSON.stringify(value));
  }

  function parserRules() {
    return { names: P.getNameRules(), guided: P.getGuidedRule(), manual: P.getNameManualMap(), plain: P.getPlainGroupMap() };
  }

  function useParserRules(rules) {
    rules = rules || {};
    P.setNameRules(rules.names || null);
    P.setGuidedRule(rules.guided || null);
    P.setNameManualMap(rules.manual || null);
    P.setPlainGroupMap(rules.plain || null);
  }

  // 每个文件保存自己的分组上下文；持久命名规则仍由 parser 的 storage API 拥有。
  function captureFileSession() {
    var f = state.files[state.currentIndex];
    if (!f) return;
    f.grouping = copyState({ rules: parserRules(), applied: !!state.groupApplied,
      snapshot: state.groupRulesSnapshot, series: state.groupSeriesSnap, undo: state.groupUndoStack });
  }

  function activateFileSession(f) {
    var g = f && f.grouping;
    if (g && g.rules) useParserRules(g.rules);
    else useParserRules({ plain: f && f.data ? f.data.plainMap || null : null });
    // v1 存档保留原数据；首次再编辑时，现有记录→条件反查负责重建映射。
    state.groupApplied = g ? !!g.applied : !!(f && f.data && f.data.rawText);
    state.groupRulesSnapshot = g ? copyState(g.snapshot) : null;
    state.groupSeriesSnap = g ? copyState(g.series) : null;
    state.groupUndoStack = g && g.undo ? copyState(g.undo) : [];
    refreshGroupUndoBtn();
  }

  function recordKeys(device) {
    if (device.recordIds && device.recordIds.length) return device.recordIds;
    var keys = [];
    if (device.fwdPos >= 0) keys.push('raw-record:' + device.fwdPos);
    if (device.revPos >= 0) keys.push('raw-record:' + device.revPos);
    return keys;
  }

  function recordExclusions(data) {
    var excluded = Object.create(null);
    if (data && Array.isArray(data.excludedRecordIds)) {
      data.excludedRecordIds.forEach(function (key) { excluded[key] = true; });
    } else {
      // v1 数据第一次编辑时迁移一次；之后器件 excluded 只是记录级决定的派生展示。
      ((data && data.conditions) || []).forEach(function (c) {
        (c.devices || []).forEach(function (d) {
          if (d.excluded) recordKeys(d).forEach(function (key) { excluded[key] = true; });
        });
      });
    }
    return excluded;
  }

  // 分组重建只改变归属，不抹掉原记录上的清洗决定；配对改变时仍排除含被排除记录的器件。
  function replaceFileData(file, next) {
    var excluded = recordExclusions(file.data), edited = Object.create(null);
    ((file.data && file.data.conditions) || []).forEach(function (c) {
      (c.devices || []).forEach(function (d) {
        var keys = recordKeys(d);
        if (keys.length && d.userEff != null) edited[keys.slice().sort().join('|')] = d.userEff;
      });
    });
    next.excludedRecordIds = Object.keys(excluded).sort();
    (next.conditions || []).forEach(function (c) {
      (c.devices || []).forEach(function (d) {
        var keys = recordKeys(d), k = keys.slice().sort().join('|');
        d.excluded = keys.some(function (key) { return !!excluded[key]; });
        if (Object.prototype.hasOwnProperty.call(edited, k)) d.userEff = edited[k];
      });
      recomputeMax(c);
    });
    file.data = next;
  }

  /* ================================================================
   * 初始化与事件绑定
   * ================================================================ */
  function init() {
    if (global.JVExportPdf) {
      pdfApi = global.JVExportPdf.init({
        $: $, P: P, T: T, C: C, DESIGN: DESIGN, state: state, chartColor: chartColor,
        getPref: getPref, checkedConditions: checkedConditions, currentData: currentData,
        fileNameBase: fileNameBase
      });
    }
    if (global.JVExportHtml) {
      htmlApi = global.JVExportHtml.init({
        T: T, C: C, state: state, captureFileSession: captureFileSession, fileNameBase: fileNameBase
      });
    }
    if (global.JVStyleEditor) {
      styleApi = global.JVStyleEditor.init({
        $: $, T: T, C: C, state: state, chartColor: chartColor,
        checkedConditions: checkedConditions, currentData: currentData,
        renderAll: renderAll, paramTitle: paramTitle, exportSizeFor: exportSizeFor
      });
    }
    if (P && P.loadNameRulesFromStorage) P.loadNameRulesFromStorage();
    if (P && P.loadNameManualMapFromStorage) P.loadNameManualMapFromStorage();
    if (P && P.loadGuidedRuleFromStorage) P.loadGuidedRuleFromStorage();
    // 第二十八批：自包含 HTML 打开时直接恢复状态（跳过导入引导）
    if (window.__SAVED__ && window.__SAVED__.files && window.__SAVED__.files.length) {
      try {
        state.files = window.__SAVED__.files;
        var savedIndex = window.__SAVED__.currentIndex;
        state.currentIndex = typeof savedIndex === 'number' && savedIndex % 1 === 0 && savedIndex >= 0 && savedIndex < state.files.length ? savedIndex : 0;
        state.prefs = Object.create(null);
        var savedPrefs = window.__SAVED__.prefs || {};
        state.conditionOrder = Array.isArray(window.__SAVED__.conditionOrder) ? window.__SAVED__.conditionOrder.slice() : (Array.isArray(savedPrefs.__order) ? savedPrefs.__order.slice() : []);
        Object.keys(savedPrefs).forEach(function (key) {
          if (key !== '__order' || !Array.isArray(savedPrefs[key])) state.prefs[key] = savedPrefs[key];
        });
        if (window.__SAVED__.chartStyle) C.applyChartStyle(window.__SAVED__.chartStyle);
        if (window.__SAVED__.options) state.options = window.__SAVED__.options;
        if (window.__SAVED__.axisTitlePos) state.axisTitlePos = window.__SAVED__.axisTitlePos;
        if (window.__SAVED__.view) state.view = window.__SAVED__.view;
        if (window.__SAVED__.jvOverlay) state.jvOverlay = window.__SAVED__.jvOverlay; // P5
        state.detailSel = Object.create(null);
        Object.keys(window.__SAVED__.detailSel || {}).forEach(function (key) { state.detailSel[key] = window.__SAVED__.detailSel[key]; });
        var settings = window.__SAVED__.analysisSettings;
        if (global.JVEquiv) {
          global.JVEquiv.applySettings(global.JVEquiv.getDefaultSettings());
          if (settings && settings.equiv) global.JVEquiv.applySettings(settings.equiv);
        }
        if (global.JVCorrUI) {
          global.JVCorrUI.applySettings(global.JVCorrUI.getDefaultSettings());
          if (settings && settings.corr) global.JVCorrUI.applySettings(settings.corr);
        }
        activateFileSession(state.files[state.currentIndex]);
        renderAll();
        if (!settings) T.showToast((typeof I18N !== 'undefined' && I18N.getLang() === 'en')
          ? 'This older archive has no analysis settings. Default temperature, correction and analysis options are used.'
          : '旧存档未保存分析设置，已使用默认温度、Rs 修正及分析选项。');
      } catch (e) {
        console.error('LOAD_SAVED_ERR:', e && e.stack ? e.stack : e);
      }
    }
    // 空状态初始：导航占位（第三批）
    if (!currentData()) UI.renderPageNav(null, { colorOf: chartColor });
    // v1.1-I2：恢复名称规则（localStorage jv_name_rules，优先于自动推断）
    // 已在恢复存档之前加载；不能在此覆盖文件自己的分组上下文。
    // v1.1-I3：恢复预览「应用并记住」映射（jv_name_rule_manual，最高优先）
    // v1.2-I2：恢复 guided 块规则（jv_name_rule_guided）

    var btnOpen = $('btn-open');
    var fileInput = $('file-input');
    if (btnOpen) btnOpen.addEventListener('click', function () { fileInput.click(); });
    if (fileInput) fileInput.addEventListener('change', function (e) {
      if (e.target.files && e.target.files.length) handleFiles(e.target.files);
      fileInput.value = '';
    });

    // i18n：语言切换器（分段 中/EN，点选即切；激活态由 syncLangSwitch 保持）
    function syncLangSwitch() {
      var cur = (typeof I18N !== 'undefined') ? I18N.getLang() : 'zh';
      var z = $('btn-lang-zh'), e = $('btn-lang-en');
      if (z) z.classList.toggle('active', cur === 'zh');
      if (e) e.classList.toggle('active', cur === 'en');
    }
    var btnLangZh = $('btn-lang-zh'), btnLangEn = $('btn-lang-en');
    if (btnLangZh) btnLangZh.addEventListener('click', function () {
      if (typeof I18N !== 'undefined') I18N.setLang('zh'); // N4：i18n:changed 监听器统一 renderAll+syncLangSwitch（单入口防双重渲染）
    });
    if (btnLangEn) btnLangEn.addEventListener('click', function () {
      if (typeof I18N !== 'undefined') I18N.setLang('en'); // N4：同上
    });
    syncLangSwitch();
    // i18n:changed 广播（脚本触发 setLang 时也重绘动态区 + 同步分段激活）
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('i18n:changed', function () { renderAll(); refreshGroupUndoBtn(); syncLangSwitch(); var mm = $('merge-modal'); if (mm && !mm.hidden) paintMergeMsg(); var gm = $('group-modal'); if (gm && !gm.hidden && pendingGroupData) showGroupModal(pendingGroupData, pendingGroupCands); if (groupingApi && groupingApi.onLangChanged) groupingApi.onLangChanged(); }); // i18n: 导入弹窗正文随语言重绘；i-7：group 弹窗行内按钮随语言重绘；v1.2-I3：name-guide 向导随语言重绘；t32：块编辑器随语言重绘（消除英文态中文残留）；t116：撤销应用按钮文案随语言刷新
    }

    // 整页拖放（7.1：dragover/drop + 全页遮罩）
    // 第十九批：仅文件拖放（types 含 'Files'）触发遮罩——条件把手内部拖拽不显示「松开以载入文件」、
    // 不劫持 drop（此前遮罩盖住条件列表导致把手拖拽放下无反应）
    function isFileDrag(e) {
      var t = e.dataTransfer && e.dataTransfer.types;
      if (!t) return false;
      return Array.prototype.indexOf.call(t, 'Files') >= 0;
    }
    var mask = $('drop-mask');
    var dragDepth = 0;
    document.addEventListener('dragenter', function (e) {
      if (!isFileDrag(e)) return;
      e.preventDefault(); dragDepth++; mask.hidden = false;
    });
    document.addEventListener('dragover', function (e) {
      if (!isFileDrag(e)) return;
      e.preventDefault();
    });
    document.addEventListener('dragleave', function (e) {
      if (!isFileDrag(e)) return;
      e.preventDefault(); if (--dragDepth <= 0) { dragDepth = 0; mask.hidden = true; }
    });
    document.addEventListener('drop', function (e) {
      if (!isFileDrag(e)) return; // 内部拖拽的 drop 交给条件 row 处理
      e.preventDefault();
      dragDepth = 0;
      mask.hidden = true;
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
    });

    // 警告条关闭
    var warnClose = $('warn-close');
    if (warnClose) warnClose.addEventListener('click', function () { UI.hideWarnBar(); });

    // 导入方式弹窗按钮（第二个文件起）
    var btnSplit = $('merge-btn-split');
    var btnCombine = $('merge-btn-combine');
    var btnCancel = $('merge-btn-cancel');
    if (btnSplit) btnSplit.addEventListener('click', function () {
      hideMergeModal();
      if (pendingFile) { addFile(pendingFile.name, pendingFile.data); pendingFile = null; }
      processQueue();
    });

    var helpNG = $('help-namegroups');
    if (helpNG && global.JVEquiv && global.JVEquiv.openHelp) helpNG.addEventListener('click', function () { global.JVEquiv.openHelp('namegroups'); });
    if (btnCombine) btnCombine.addEventListener('click', function () {
      hideMergeModal();
      if (pendingFile) { mergeWithCurrent(pendingFile); pendingFile = null; }
      processQueue();
    });
    if (btnCancel) btnCancel.addEventListener('click', function () {
      hideMergeModal();
      pendingFile = null;
      processQueue();
    });

    /* ---------- 第十三批：导出 PDF（window.print 方案） ---------- */
    var btnPdf = $('btn-export-pdf');
    var pdfModal = $('pdf-modal');
    var btnExportMenu = $('btn-export-menu');
    var exportMenu = $('export-menu');
    function closeExportMenu() {
      if (exportMenu) exportMenu.hidden = true;
      if (btnExportMenu) btnExportMenu.setAttribute('aria-expanded', 'false');
    }
    if (btnExportMenu && exportMenu) {
      btnExportMenu.addEventListener('click', function (e) {
        e.stopPropagation();
        var nextHidden = !exportMenu.hidden;
        exportMenu.hidden = nextHidden;
        btnExportMenu.setAttribute('aria-expanded', nextHidden ? 'false' : 'true');
      });
      document.addEventListener('click', function (e) {
        if (!exportMenu.hidden && !exportMenu.contains(e.target) && e.target !== btnExportMenu) closeExportMenu();
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && !exportMenu.hidden) closeExportMenu();
      });
    }
    if (btnPdf) btnPdf.addEventListener('click', function () {
      closeExportMenu();
      if (!currentData() || !checkedConditions(currentData()).length) {
        T.showToast('请先加载数据并勾选条件');
        return;
      }
      $('pdf-title').value = '';
      $('pdf-note').value = '';
      if (pdfModal) pdfModal.hidden = false;
    });
    /* ---------- 第二十八批：导出 HTML（自包含单文件，双击即看） ---------- */
    var btnHtml = $('btn-export-html');
    if (btnHtml) btnHtml.addEventListener('click', function () {
      closeExportMenu();
      if (!currentData() || !checkedConditions(currentData()).length) {
        T.showToast('请先加载数据并勾选条件');
        return;
      }
      exportHtml();
    });
    var pdfOk = $('pdf-btn-ok');
    var pdfCancel = $('pdf-btn-cancel');
    if (pdfOk) pdfOk.addEventListener('click', function () {
      var title = $('pdf-title').value.trim();
      if (!title) { T.showToast('请填写标题'); return; }
      var note = $('pdf-note').value;
      if (pdfModal) pdfModal.hidden = true;
      exportPdf(title, note);
    });
    if (pdfCancel) pdfCancel.addEventListener('click', function () { if (pdfModal) pdfModal.hidden = true; });

    /* ---------- 第三十七批：条件系列合并建议弹窗 ---------- */
    var grpCancel = $('group-btn-cancel');
    var grpSplitAll = $('group-btn-split-all');
    var grpMergeAll = $('group-btn-merge-all');
    var grpApply = $('group-btn-apply');
    var grpModal = $('group-modal');
    if (grpCancel) grpCancel.addEventListener('click', cancelGrouping);
    if (grpSplitAll) grpSplitAll.addEventListener('click', function () { setAllGroupRows(false); });
    if (grpMergeAll) grpMergeAll.addEventListener('click', function () { setAllGroupRows(true); });
    if (grpApply) grpApply.addEventListener('click', confirmGrouping);
    if (grpModal) grpModal.addEventListener('click', function (e) { if (e.target === grpModal) cancelGrouping(); });

    if (global.JVGroupingUI) {
      groupingApi = global.JVGroupingUI.init({
        $: $, P: P, T: T, C: C, state: state, currentData: currentData,
        replaceFileData: replaceFileData, renderAll: renderAll, JVMain: JVMain,
        showGroupModal: showGroupModal, saveManualMapFor: saveManualMapFor,
        pushGroupUndo: pushGroupUndo, clearGroupUndo: clearGroupUndo,
        refreshGroupUndoBtn: refreshGroupUndoBtn, undoLastApply: undoLastApply,
        plainSplitPlan: plainSplitPlan, rebuildFromRaw: rebuildFromRaw
      });
    }

    /* ---------- t116：左栏「整理模式」合并入口已删除 ----------
     *  条件合并统一由条件分组面板（🧩 分组 → 手动画板：框选/Ctrl 多选 →「归为一组」→「应用」）承担。
     *  左栏仅保留「⤢ 拆分」（已合并条件 / 宽表容器条件），见 splitCondition。
     *  P.mergeConditions / cond.merged / cond.mergedFrom 语义保留（历史数据与旧会话合并产物仍可拆）。 */
    if (pdfModal) pdfModal.addEventListener('click', function (e) { if (e.target === pdfModal) pdfModal.hidden = true; });

    // 第三十二批：均值标记/原始数据点复选框已删除（⚙ 调整格式器内已有对应开关，避免重复入口）
    // 第十六批：轴标题位置固定 'left'，控件已删除

    // 图表点击放大（Lightbox）关闭：✕ / 暗区点击 / Esc
    var lightboxClose = $('lightbox-close');
    if (lightboxClose) lightboxClose.addEventListener('click', closeLightbox);
    var lightboxMask = $('chart-lightbox');
    if (lightboxMask) lightboxMask.addEventListener('click', function (e) { if (e.target === lightboxMask) closeLightbox(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && lightboxMask && !lightboxMask.hidden) closeLightbox();
    });
    var lbCopy = $('lightbox-copy');
    var lbSvg = $('lightbox-svg');
    // 根修：lightbox 导出也走离屏（exportMode 白边收窄 + 关动画），不再直接导页面 grid 的实例
    if (lbCopy) lbCopy.addEventListener('click', function () {
      if (lightboxChart && lightboxRender) C.exportChartOffscreen(lightboxRender, exportSizeFor(lightboxKind), lightboxBase);
    });
    if (lbSvg) lbSvg.addEventListener('click', function () {
      if (lightboxChart && lightboxRender) C.exportChartOffscreen(lightboxRender, exportSizeFor(lightboxKind), lightboxBase, true);
    });
    initLightboxInteractions(); // 滚轮缩放 / 拖拽平移 / ➕➖重置（改动 4）

    // 图表视图分段按钮（P5-2：单张箱线 / 合并箱线 / JV 叠加 直接跳转，不再循环点击）
    var viewTabs = [
      ['btn-view-single', 'single'],
      ['btn-view-combined', 'combined'],
      ['btn-view-jv', 'jv']
    ];
    viewTabs.forEach(function (pair) {
      var b = $(pair[0]);
      if (b) b.addEventListener('click', function () {
        if (state.view === pair[1]) return;
        state.view = pair[1];
        renderAll();
      });
    });

    // 面板收起/展开
    var btnCollapse = $('btn-collapse');
    if (btnCollapse) btnCollapse.addEventListener('click', function () {
      var panel = $('cond-panel');
      panel.classList.toggle('collapsed');
      btnCollapse.textContent = panel.classList.contains('collapsed') ? '»' : '«';
      renderAll();
    });
  }

  /* ================================================================
   * 文件读取与解析（4.1：编码自动识别 UTF-8 / GBK）
   * 第二个文件起弹窗询问：分开两页 / 合并绘制 / 取消（7.2 扩展）
   * ================================================================ */
  var fileQueue = [];   // 待处理文件队列（一次拖入多个时串行）
  var pendingFile = null; // 正在等待弹窗决策的文件
  var fileReading = false; // 读取与待决策共同拥有队列，重入只能追加，不能再次出队

  function handleFiles(fileList) {
    var files = Array.prototype.slice.call(fileList);
    fileQueue = fileQueue.concat(files);
    processQueue();
  }

  /** 串行处理队列：第一个文件直接导入；其后弹窗询问导入方式 */
  function processQueue() {
    if (fileReading || pendingFile || fileQueue.length === 0) return;
    var file = fileQueue.shift();
    fileReading = true;
    readFile(file).then(function (data) {
      fileReading = false;
      if (!data) {
        T.showToast('无法解析「' + file.name + '」：不是支持的仪器原始格式或处理后格式');
        processQueue();
        return;
      }
      // 同名文件提示并跳过（7.1）
      var dup = state.files.some(function (f) { return f.name === file.name; });
      if (dup) {
        T.showToast('已存在同名文件「' + file.name + '」，已跳过');
        processQueue();
        return;
      }
      if (state.files.length === 0) {
        addFile(file.name, data);
        processQueue();
      } else {
        pendingFile = { name: file.name, data: data };
        showMergeModal(file.name);
      }
    }).catch(function (err) {
      fileReading = false;
      T.showToast('读取文件失败：' + err.message);
      processQueue();
    });
  }

  function addFile(name, data) {
    captureFileSession();
    var rules = data._parseRules || parserRules();
    rules.plain = data.plainMap || null;
    var file = { name: name, data: data, grouping: { rules: copyState(rules), applied: false, snapshot: null, series: null, undo: [] } };
    delete data._parseRules;
    // 第十九批：初始无显式 Base 时，自动把第一个条件设为 Base（画 ⚑、参与对比，一切与手动点选相同；
    // 用户点「设为Base」取消后 first=false，不再自动重设——与隐式对比（第十八批）的差别就在可取消）
    var anyFirst = false;
    data.conditions.forEach(function (c) { if (getPref(c).first) anyFirst = true; });
    if (!anyFirst && data.conditions.length) getPref(data.conditions[0]).first = true;
    state.files.push(file);
    state.currentIndex = state.files.length - 1;
    activateFileSession(file);
    renderAll();
    // 第三十七批：检测条件系列命名歧义 → 未决候选弹窗让用户决定合并/分开
    maybeSuggestGrouping(data);
    // v1.1-I3：低置信/多模板 → 名称解析预览（交互兜底；记忆映射已覆盖则不弹）
    if (JVMain._maybeShowNameGuideOrPreview) JVMain._maybeShowNameGuideOrPreview(data); // v1.2-I3：名字理解向导优先（skip 后回退块编辑器/预览）
  }

  /* ---------- 导入方式弹窗 ---------- */
  var mergeNewName = null; // 当前待决策的新文件名（切语言重绘用）
  function paintMergeMsg() {
    var cur = state.files[state.currentIndex];
    var en = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
    $('merge-msg').textContent = en
      ? ('Already imported "' + (cur ? cur.name : '') + '", how to open "' + mergeNewName + '"?\n' +
         '· Open Separately: the two files are opened in separate top tabs;\n' +
         '· Merge & Plot: conditions of both files are listed side by side in one chart (same-name conditions are NOT merged; a file-name prefix is added).')
      : ('已导入「' + (cur ? cur.name : '') + '」，如何处理「' + mergeNewName + '」？\n' +
         '· 分开两页：两个文件在顶部标签独立查看；\n' +
         '· 合并绘制：两个文件的条件并列到同一张图对比（同名条件不合并，条件名前加文件前缀）。');
  }
  function showMergeModal(newName) {
    mergeNewName = newName;
    paintMergeMsg();
    $('merge-modal').hidden = false;
  }

  function hideMergeModal() { $('merge-modal').hidden = true; }

  /* ================================================================
   * 第三十七批：条件系列合并建议弹窗
   *   检测到同主体多后缀命名（PVK-1/2/3/4、QX1/QX2）→ 用户决定合并/分开；
   *   勾选"记住"写入 localStorage（jv_cond_group_decisions），下次同主体自动应用。
   * ================================================================ */
  var pendingGroupData = null;   // 正在决策的数据对象
  var pendingGroupCands = null;  // 候选组缓存（i-7：弹窗开态切语言重绘用）
  var groupRows = [];            // [{ core, merge, bMerge, bSplit }]

  function maybeSuggestGrouping(data) {
    if (!data || !data.conditions || !data.conditions.length) return;
    var candidates = P.detectGroupCandidates(data.conditions);
    if (!candidates.length) return;
    // 六项修复 5：不再应用历史记忆，每次导入检测到候选组都弹窗询问
    showGroupModal(data, candidates);
  }

  function showGroupModal(data, candidates) {
    pendingGroupData = data;
    pendingGroupCands = candidates;
    groupRows = [];
    var list = $('group-list');
    if (!list) return;
    list.innerHTML = '';
    candidates.forEach(function (g) {
      var row = document.createElement('div');
      row.className = 'group-row';
      var info = document.createElement('span');
      info.className = 'group-row-info';
      if (typeof I18N !== 'undefined' && I18N.getLang() === 'en') {
        info.textContent = g.names.join(', ') + ' (' + g.devices + ' devices) → merge as "' + g.core + '"';
      } else {
        info.textContent = g.names.join('、') + '（共 ' + g.devices + ' 器件）→ 合并为 "' + g.core + '"';
      }
      var btns = document.createElement('span');
      btns.className = 'group-row-btns';
      function mkBtn(label, isMerge) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn group-btn' + (isMerge ? '' : ' group-btn-active');
        b.textContent = label;
        b.addEventListener('click', function () {
          var r = groupRows.filter(function (x) { return x.core === g.core; })[0];
          if (!r) return;
          r.merge = isMerge;
          r.bMerge.className = 'btn group-btn' + (isMerge ? ' group-btn-active' : '');
          r.bSplit.className = 'btn group-btn' + (!isMerge ? ' group-btn-active' : '');
        });
        return b;
      }
      var bMerge = mkBtn((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Merge' : '合并', true); // i-7：行内按钮双语（与 modal.keepAll/mergeAll 批量按钮词条区分）
      var bSplit = mkBtn((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Keep separate' : '保持分开', false);
      btns.appendChild(bMerge);
      btns.appendChild(bSplit);
      row.appendChild(info);
      row.appendChild(btns);
      list.appendChild(row);
      groupRows.push({ core: g.core, merge: false, bMerge: bMerge, bSplit: bSplit });
    });
    $('group-modal').hidden = false;
  }

  function setAllGroupRows(merge) {
    groupRows.forEach(function (r) {
      r.merge = merge;
      r.bMerge.className = 'btn group-btn' + (merge ? ' group-btn-active' : '');
      r.bSplit.className = 'btn group-btn' + (!merge ? ' group-btn-active' : '');
    });
  }

  function confirmGrouping() {
    var data = pendingGroupData;
    if (!data) return;
    var decisions = Object.create(null);
    groupRows.forEach(function (r) { if (r.merge) decisions[r.core] = 'merge'; });
    if (Object.keys(decisions).length) {
      // t105：系列合并决策快照（成员名+设备数——预览/拆分数据源；拆分=单组决策删除+重算语义）
      var seriesSnap = Object.create(null);
      Object.keys(decisions).forEach(function (core) {
        var mems = data.conditions.filter(function (c) {
          return P.seriesTailCore(c.name) === core && c.name !== core;
        }).map(function (c) { return { name: c.name, devN: c.devices.length }; });
        if (mems.length) seriesSnap[core] = mems;
      });
      state.groupSeriesSnap = seriesSnap;
      // t107：series 态置 GROUP_APPLIED + 快照转 chain（记录名→合并后条件名——apply 重算的 manual 激活与键域对齐；前提 namePreview 尚未置 null）
      var prevMap = Object.create(null);
      (data.namePreview || []).forEach(function (p) {
        var baseName = String(p.name).replace(/\.CH_Ref\(\d+\)|\.Device\(\d+\)\s*$/g, '').trim();
        var target = baseName;
        Object.keys(seriesSnap).forEach(function (core) {
          if (baseName === core || seriesSnap[core].some(function (m) { return m.name === baseName; })) target = core;
        });
        prevMap[p.name] = target;
      });
      state.groupApplied = true;
      state.groupRulesSnapshot = { guided: null, manual: prevMap };
      migratePrefsForMerge(data, decisions);
      data.conditions = P.applyGroupDecisions(data.conditions, decisions);
      data.stats.conditionCount = data.conditions.length;
      data.namePreview = null; // t97：系列合并落地后预览失效——分组面板打开按当前 conditions 重建（事实源——不复显示原始条件集）
      // t101：分组面板开着时（↺ 合并建议 → 确认）——失效重建为合并态（事实源）；showNamePreview 的 !hidden 守卫需先隐藏
      // （previewData/showNamePreview 在 init 作用域不可达——用顶层 JVMain.showNamePreview 重建）
      var pvModalOpen = $('name-preview-modal');
      if (pvModalOpen && !pvModalOpen.hidden) {
        pvModalOpen.hidden = true;
        if (JVMain.showNamePreview) JVMain.showNamePreview(data);
      }
    }
    $('group-modal').hidden = true;
    pendingGroupData = null;
    groupRows = [];
    renderAll();
  }

  function cancelGrouping() {
    $('group-modal').hidden = true;
    pendingGroupData = null;
    groupRows = [];
  }

  /** 合并后 prefs 迁移：成员（PVK-1…）的 checked/first/displayName/__order 归并到主体（PVK） */
  function migratePrefsForMerge(data, decisions) {
    Object.keys(decisions).forEach(function (core) {
      var ck = core.toLowerCase();
      var names = [];
      data.conditions.forEach(function (c) {
        if (P.seriesCore(c.name) === core && String(c.name).toLowerCase() !== ck) names.push(c.name);
      });
      if (!names.length) return;
      migratePrefsMerge(core, names);
    });
  }

  /** 合并后 prefs 迁移（第三十七批方案B 通用版）：成员 checked/first/displayName/__order 归并到目标条件 */
  function migratePrefsMerge(targetName, memberNames) {
    var ck = String(targetName).toLowerCase();
    var names = memberNames.filter(function (n) { return String(n).toLowerCase() !== ck; });
    var merged = { checked: true, displayName: targetName, first: false };
    names.forEach(function (n) {
      var p = state.prefs[String(n).toLowerCase()];
      if (p) {
        if (!p.checked) merged.checked = false;
        if (p.first) merged.first = true;
        if (p.displayName && p.displayName !== n) merged.displayName = p.displayName;
      }
      delete state.prefs[String(n).toLowerCase()];
    });
    if (state.prefs[ck]) {
      if (!state.prefs[ck].checked) merged.checked = false;
      if (state.prefs[ck].first) merged.first = true;
      if (state.prefs[ck].displayName && state.prefs[ck].displayName !== targetName) merged.displayName = state.prefs[ck].displayName;
    }
    state.prefs[ck] = merged;
    var order = state.conditionOrder || [];
    var newOrder = [], inserted = false;
    order.forEach(function (o) {
      var isMember = names.some(function (n) { return String(n).toLowerCase() === o; });
      if (isMember) {
        if (!inserted) { newOrder.push(ck); inserted = true; }
      } else newOrder.push(o);
    });
    state.conditionOrder = newOrder;
  }

  /* ================================================================
   * t116：分组「应用」撤销栈（④）——应用也能逐步回退
   *   每次分组面板「应用」（applyPreview）落地前压入一份分组态快照（上限 20）；
   *   「↶ 撤销上一次应用」弹栈 → 按快照恢复三类规则 → 当前文件重算 → renderAll。
   *   快照字段：manual（条件名级映射）/ plainMap（宽表位置级映射，位于 data.plainMap）/
   *             guided（块规则）/ applied（GROUP_APPLIED 状态位）/ snap（groupRulesSnapshot）
   * ================================================================ */
  var GROUP_UNDO_MAX = 20;
  function groupUndoCount() { return (state.groupUndoStack && state.groupUndoStack.length) || 0; }
  /** R10-5：名称规则落盘判定——只有「存储里本来就有规则」（persist=ON 的用户）才回写存储，
   *  否则仅改内存。此前逐步退出/撤销一律 saveNameManualMapToStorage，会把整张会话级映射
   *  （含未退出的合并项与恒等项）提升为持久化，重启后同名文件自动复活该规则。 */
  function saveManualMapFor(m) {
    var had = false;
    try { had = !!(typeof localStorage !== 'undefined' && localStorage.getItem('jv_name_rule_manual')); } catch (e) { had = false; }
    if (had && P.saveNameManualMapToStorage) P.saveNameManualMapToStorage(m);
    else if (P.setNameManualMap) P.setNameManualMap(m);
  }
  /** 当前分组态快照（深拷贝——快照后原对象会被应用流程改写） */
  function groupSnapshot() {
    var cur = currentData();
    var snap = state.groupRulesSnapshot;
    return {
      manual: (P.getNameManualMap ? P.getNameManualMap() : null),
      plainMap: (cur && cur.plainMap) ? JSON.parse(JSON.stringify(cur.plainMap)) : null,
      mergeChain: (cur && cur.mergeChain) ? JSON.parse(JSON.stringify(cur.mergeChain)) : null, // t117：合并链一并快照（撤销应用后链不错位）
      guided: (P.getGuidedRule ? P.getGuidedRule() : null),
      applied: state.groupApplied,
      snap: snap ? { guided: snap.guided || null, manual: snap.manual ? JSON.parse(JSON.stringify(snap.manual)) : null } : null
    };
  }
  function pushGroupUndo() {
    if (!state.groupUndoStack) state.groupUndoStack = [];
    state.groupUndoStack.push(groupSnapshot());
    if (state.groupUndoStack.length > GROUP_UNDO_MAX) state.groupUndoStack.shift();
    refreshGroupUndoBtn();
  }
  function clearGroupUndo() {
    state.groupUndoStack = [];
    refreshGroupUndoBtn();
  }
  /** 撤销按钮 + 「恢复原始分组」文案（栈非空时补「将撤销 N 次应用」提示） */
  function refreshGroupUndoBtn() {
    var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
    var n = groupUndoCount();
    var btn = $('name-preview-undo-apply');
    if (btn) {
      btn.textContent = isEn ? ('↶ Undo last apply (' + n + ' left)') : ('↶ 撤销上一次应用（剩 ' + n + ' 次）');
      btn.disabled = n === 0;
    }
    var clr = $('name-preview-clear');
    if (clr) {
      var base = (typeof I18N !== 'undefined') ? I18N.t('namePreview.clear') : '恢复原始分组';
      if (!base || base === 'namePreview.clear') base = '恢复原始分组'; // 词典缺键兜底（t() 缺键返回键名）
      clr.textContent = base + (n > 0 ? (isEn ? (' (undoes ' + n + ' applied step(s))') : ('（将撤销 ' + n + ' 次应用）')) : '');
    }
  }
  /** 弹栈 → 恢复规则 → 当前文件重算（与应用同源：buildGroupModel→groupsToConditions） */
  function undoLastApply() {
    if (!groupUndoCount()) return;
    var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
    var snap = state.groupUndoStack.pop();
    // ① 三类规则按快照恢复（存储 + 内存同写——与应用路径同一套 API，保证刷新后语义一致）
    //   R10-5：名称规则走「会话级 vs 持久化」判定（persist=OFF 的用户不该被一次撤销写成持久规则）
    saveManualMapFor(snap.manual || null);
    P.setPlainGroupMap(snap.plainMap || null);
    if (P.saveGuidedRuleToStorage) P.saveGuidedRuleToStorage(snap.guided || null);
    else if (P.setGuidedRule) P.setGuidedRule(snap.guided || null);
    // ② 当前文件按原文重算（含宽表位置级决策——否则拆分态残留）
    var cur = currentData();
    var rebuilt = false;
    if (cur && cur.rawText) {
      try {
        var nd = P.buildGroupModel(cur.rawText, cur.fileName || '');
        if (nd) nd = P.groupsToConditions(nd);
        if (nd) {
          nd.conditions = nd.conditions.filter(function (c) { return c.devices.length > 0; });
          nd.stats.conditionCount = nd.conditions.length;
          nd.rawText = cur.rawText;
          nd.plainMap = snap.plainMap || null;
          nd.mergeChain = snap.mergeChain ? JSON.parse(JSON.stringify(snap.mergeChain)) : null; // t117：链按快照恢复
          var f = state.files[state.currentIndex];
          if (f) replaceFileData(f, nd);
          rebuilt = true;
        }
      } catch (e) { /* 重算失败 → 规则已回退，下方提示重新加载 */ }
    }
    // ③ 状态位 + 规则快照回到应用前
    state.groupApplied = !!snap.applied;
    state.groupRulesSnapshot = snap.snap;
    refreshGroupUndoBtn();
    renderAll();
    T.showToast(isEn
      ? (rebuilt ? 'Undid the last apply.' : 'Rules rolled back — re-load the file to see it.')
      : (rebuilt ? '已撤销上一次应用' : '规则已回退——重新加载文件后生效'));
  }
  /* 注：R10-2 后 bindGroupUndoBtn 已删除——撤销按钮的绑定收归 init（需在撤销成功后关面板并置空
   * previewData，而 previewData 是 init 闭包变量，模块层函数够不到）。*/

  /* ================================================================
   * t116：条件合并（原「整理模式」refreshMergeBtn/toggleMergeMode/doMergeSelected/confirmManualMerge）
   *   已整体删除——合并入口统一到条件分组面板的手动画板。
   *   注：migratePrefsMerge（上方）保留——它仍被系列合并路径 migratePrefsForMerge 使用。
   * ================================================================ */
  /** R10：宽表容器「按块拆分」命名方案——跨条件唯一化（撞名追加 (2)/(3)…，与解析器重名约定一致）。
   *  条件装配层按「同名 = 同条件」并组，重名会把不同原始条件的块静默混进同一个条件 → 这里统一把关。
   *  左栏 ⤢ 与画板卡内 ⛓ 拆分摊同一套命名，避免两处口径不一致。 */
  function plainSplitPlan(data, condName, blocks) {
    var taken = Object.create(null);
    ((data && data.conditions) ? data.conditions : []).forEach(function (c) { if (c.name !== condName) taken[c.name] = true; });
    var plan = [];
    (blocks || []).forEach(function (b) {
      var base = b.name || ('Block-' + (b.pos + 1));
      var label = base, n = 1;
      while (taken[label] && n < 1000) { n++; label = base + '(' + n + ')'; }
      taken[label] = true;
      plan.push({ pos: b.pos, label: label });
    });
    return plan;
  }
  /** R10：按原文重算当前文件（走分组模型管线；宽表位置级决策随数据对象携带——拆分可逆、可与画板合并叠加） */
  function rebuildFromRaw(data) {
    if (!data || !data.rawText) return null;
    try {
      P.setPlainGroupMap(data.plainMap || null);
      var nd = P.buildGroupModel(data.rawText, data.fileName || '');
      if (nd) nd = P.groupsToConditions(nd);
      if (!nd) return null;
      nd.rawText = data.rawText;
      nd.plainMap = data.plainMap || null;
      nd.mergeChain = data.mergeChain ? JSON.parse(JSON.stringify(data.mergeChain)) : null; // t117：合并链随数据对象携带（逐步拆分/跨应用累积）
      // t75：空壳清理——0 器件条件不留（防 processed 列空块/归并残留）
      nd.conditions = nd.conditions.filter(function (c) { return c.devices.length > 0; });
      nd.stats.conditionCount = nd.conditions.length;
      return nd;
    } catch (e) { return null; }
  }
  function splitCondition(name) {
    var data = currentData();
    if (!data) return;
    var cond = data.conditions.filter(function (c) { return c.name === name; })[0];
    if (!cond) return;
    var tEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en'); // N1：拆分确认框双语化
    /* R10：宽表容器（顺序切组/合并产物）→ 按块拆成独立条件（位置级决策；「恢复原始分组」整体可逆） */
    if (!cond.merged && cond.plainBlocks && cond.plainBlocks.length > 1 && !cond.plainMerged) {
      /* 拆出的块名必须「跨条件唯一」（见 plainSplitPlan：条件装配层按「同名 = 同条件」并组）。
       *  目标条件自身名让给标签相同的块（同一份数据不换名）。 */
      var plan = plainSplitPlan(data, name, cond.plainBlocks);
      var labelList = plan.map(function (p) { return p.label; }).join(tEn ? ', ' : '、');
      if (!window.confirm(tEn
        ? ('Split "' + name + '" into ' + plan.length + ' separate conditions?\n' + labelList)
        : ('确定把「' + name + '」拆成 ' + plan.length + ' 个独立条件吗？\n' + labelList))) return;
      var pm = P.getPlainGroupMap() || {};
      plan.forEach(function (p) { pm[p.pos] = p.label; });
      data.plainMap = pm;
      var nd = rebuildFromRaw(data);
      if (!nd) { T.showToast(tEn ? 'Split failed — re-load the file.' : '拆分失败——请重新加载文件。'); return; }
      var f = state.files[state.currentIndex];
      if (f) replaceFileData(f, nd);
      renderAll();
      T.showToast(tEn ? ('Split into ' + plan.length + ' conditions') : ('已拆分为 ' + plan.length + ' 个条件'));
      return;
    }
    if (!cond.merged) return;
    var memberNames = (cond.mergedFrom || []).length ? (cond.mergedFrom || []).join(tEn ? ', ' : '、') : (tEn ? 'member conditions' : '成员条件');
    if (!window.confirm(tEn ? ('Split "' + name + '"? Will restore to: ' + memberNames) : ('确定拆分「' + name + '」吗？将还原为：' + memberNames))) return;
    data.conditions = P.splitConditions(data.conditions, name);
    data.stats.conditionCount = data.conditions.length;
    // prefs：目标键移除（拆出的成员条件按默认状态重建）
    delete state.prefs[name.toLowerCase()];
    var order = state.conditionOrder || [];
    var idx = order.indexOf(name.toLowerCase());
    if (idx >= 0) order.splice(idx, 1);
    state.conditionOrder = order;
    renderAll();
    T.showToast('已拆分「' + name + '」');
  }

  /** 合并绘制：条件并列（B 文件每个条件名加文件名前缀），器件数据各自保留 */
  function mergeData(dataA, fileNameB, dataB) {
    var prefixB = stripExt(fileNameB);
    var prefixA = stripExt(dataA.fileName || '');
    // 第十八批：只对重名条件加文件前缀（统计两侧全部条件名出现次数）
    var nameCount = Object.create(null);
    [dataA, dataB].forEach(function (d) {
      d.conditions.forEach(function (c) {
        var k = (c.displayName || c.name).toLowerCase();
        nameCount[k] = (nameCount[k] || 0) + 1;
      });
    });
    function copyCond(c, filePrefix, selfName) {
      var dup = nameCount[(c.displayName || c.name).toLowerCase()] >= 2;
      var pfx = dup ? filePrefix + ':' : ''; // 重名才加「文件名:」
      return {
        name: pfx + c.name,
        displayName: pfx + (c.displayName || c.name),
        devices: c.devices.map(function (d) { return Object.assign({}, d); }),
        maxDeviceIndex: c.maxDeviceIndex,
        maxEff: c.maxEff,
        titleFwdEff: c.titleFwdEff,
        titleRevEff: c.titleRevEff
      };
    }
    var condsA = dataA.conditions.map(function (c) { return copyCond(c, prefixA, c); });
    var condsB = dataB.conditions.map(function (c) { return copyCond(c, prefixB, c); });
    return {
      fileName: (dataA.fileName || '') + ' + ' + prefixB,
      sourceFormat: 'merged',
      conditions: condsA.concat(condsB),
      stats: {
        conditionCount: condsA.length + condsB.length,
        validDeviceCount: (dataA.stats.validDeviceCount || 0) + (dataB.stats.validDeviceCount || 0),
        paramRecordCount: (dataA.stats.paramRecordCount || 0) + (dataB.stats.paramRecordCount || 0),
        channelCount: (dataA.stats.channelCount || 0) + (dataB.stats.channelCount || 0),
        unmatched: 0, anomaly: 0, areaFallback: 0, noRawData: 0
      }
    };
  }

  function mergeWithCurrent(newFile) {
    var cur = state.files[state.currentIndex];
    if (!cur) { addFile(newFile.name, newFile.data); return; }
    var merged = mergeData(cur.data, newFile.name, newFile.data);
    addFile(cur.name + ' + ' + stripExt(newFile.name), merged);
  }

  function stripExt(name) { return name.replace(/\.[^.]+$/, ''); }

  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var text = decodeText(reader.result);
          var previousRules = parserRules(), data;
          try {
            // 新输入只读持久规则；当前文件的会话级手动/位置映射不能串到新文件。
            P.loadNameRulesFromStorage();
            P.loadNameManualMapFromStorage();
            P.loadGuidedRuleFromStorage();
            P.setPlainGroupMap(null);
            var inputRules = parserRules();
            data = P.parseFile(text, file.name, { plainGroupMap: null });
            if (data) { data.rawText = text; data._parseRules = inputRules; }
          } finally { useParserRules(previousRules); }
          resolve(data);
        } catch (e) { reject(e); }
      };
      reader.onerror = function () { reject(new Error('FileReader 错误')); };
      reader.readAsArrayBuffer(file);
    });
  }

  /** 编码检测委托给 parser（先 UTF-8，出现替换字符则试 GBK） */
  function decodeText(buf) {
    return P.decodeBufferText(buf);
  }

  /* ================================================================
   * 渲染调度
   * ================================================================ */
  function renderAll() {
    var data = currentData();
    if (!data) {
      UI.renderPageNav(null, { colorOf: chartColor }); // 空状态导航占位（第三批）
      return;
    }

    // 重渲染前释放旧图表实例（避免反复勾选/切换累积内存）
    disposeCharts();

    UI.renderParseSummary(data.stats);
    UI.renderWarnBar(data.stats, data.fileName);
    UI.renderFileTabs(state.files, state.currentIndex, switchFile, closeFile);
    UI.renderConditionPanel(data, state.prefs, {
      order: state.conditionOrder,
      onOrderChange: function (order) { state.conditionOrder = order; },
      colorOf: function (i) { return chartColor(i); },
      onChange: renderAll,
      // t116：左栏合并选择回调（merging/selected/onToggleSelect）已删除——合并入口统一到分组面板
      onSplit: splitCondition
    });

    // 视图分段按钮 active 态
    ['single', 'combined', 'jv', 'jvOverlay'].forEach(function (k) {
      var b = $('btn-view-' + k);
      if (b) b.classList.toggle('active', state.view === k);
    });

    $('empty-state').hidden = true;
    renderSummaryAndCharts();
    renderDetailTables(); // 含 JV 曲线与原始数据折叠（第五批，S4 已并入）
    $('sec-summary').hidden = false;
    $('sec-detail').hidden = false;

    // 页面导航 + 当前区块高亮（第三批）
    renderPageNav();
    setupScrollSpy();
  }

  function switchFile(index) {
    if (index < 0 || index >= state.files.length || index % 1 !== 0) return;
    if (index !== state.currentIndex) {
      captureFileSession();
      state.currentIndex = index;
      activateFileSession(state.files[index]);
    }
    var mmS = $('name-preview-modal');
    if (mmS && !mmS.hidden) mmS.hidden = true;
    renderAll();
  }

  /** 关闭并移除指定页签的文件；若关闭最后一页则干净回到空状态 */
  function closeFile(index) {
    if (index < 0 || index >= state.files.length || index % 1 !== 0) return;
    if (index !== state.currentIndex) captureFileSession();
    state.files.splice(index, 1);
    var mmS = $('name-preview-modal');
    if (mmS && !mmS.hidden) mmS.hidden = true;
    if (!state.files.length) {
      state.currentIndex = -1;
      state.prefs = Object.create(null);
      state.conditionOrder = [];
      state.detailSel = Object.create(null);
      disposeCharts();
      UI.renderFileTabs([], -1, switchFile, closeFile);
      UI.renderPageNav(null, { colorOf: chartColor });
      UI.hideWarnBar();
      if ($('cond-list')) $('cond-list').innerHTML = '';
      if ($('cond-count')) $('cond-count').textContent = '';
      if ($('parse-summary')) $('parse-summary').textContent = '';
      if ($('summary-table-wrap')) $('summary-table-wrap').innerHTML = '';
      if ($('boxplot-cards')) $('boxplot-cards').innerHTML = '';
      if ($('detail-cards')) $('detail-cards').innerHTML = '';
      if ($('sec-summary')) $('sec-summary').hidden = true;
      if ($('sec-detail')) $('sec-detail').hidden = true;
      if ($('empty-state')) $('empty-state').hidden = false;
      closeLightbox();
      closeStyleEditor();
      return;
    }
    if (index < state.currentIndex) state.currentIndex--;
    else if (state.currentIndex >= state.files.length) state.currentIndex = state.files.length - 1;
    activateFileSession(state.files[state.currentIndex]);
    renderAll();
  }

  /* ================================================================
   * 页面导航（第三批）：左侧面板底部区块锚点 + 条件快速跳转
   * ================================================================ */
  function renderPageNav() {
    var data = currentData();
    if (!data) {
      UI.renderPageNav(null, { colorOf: chartColor });
      return;
    }
    var checked = checkedConditions(data);
    var navConds = checked.map(function (c) {
      var pref = getPref(c);
      return { displayName: pref.displayName || c.name };
    });
    UI.renderPageNav(navConds, { colorOf: chartColor });
  }

  /* ================================================================
   * 当前区块高亮（轻量 scroll-spy）：IntersectionObserver 为主 + scroll 兜底；
   * 重渲染时重建 observer/监听，避免泄漏
   * ================================================================ */
  var spyObserver = null;
  var spyScrollHandler = null;
  var spyTicking = false;

  function updateSpy() {
    var sections = ['sec-summary', 'sec-detail']
      .map(function (id) { return document.getElementById(id); })
      .filter(function (el) { return el && !el.hidden; });
    var topId = null, top = Infinity;
    sections.forEach(function (s) {
      var r = s.getBoundingClientRect();
      // 粗略在视口内（顶部进入视口且未完全滚出）
      if (r.top < window.innerHeight * 0.55 && r.bottom > window.innerHeight * 0.15) {
        if (r.top < top) { top = r.top; topId = s.id; }
      }
    });
    var nav = document.getElementById('page-nav');
    if (!nav) return;
    var links = nav.querySelectorAll('.nav-section');
    for (var i = 0; i < links.length; i++) {
      var on = links[i].dataset.section === topId;
      if (on) links[i].classList.add('active');
      else links[i].classList.remove('active');
    }
  }

  function setupScrollSpy() {
    if (spyObserver) { spyObserver.disconnect(); spyObserver = null; }
    if (spyScrollHandler) { window.removeEventListener('scroll', spyScrollHandler); spyScrollHandler = null; }
    if (!('IntersectionObserver' in window)) return;
    var sections = ['sec-summary', 'sec-detail']
      .map(function (id) { return document.getElementById(id); })
      .filter(function (el) { return el && !el.hidden; });
    if (!sections.length) return;
    spyObserver = new IntersectionObserver(updateSpy);
    sections.forEach(function (s) { spyObserver.observe(s); });
    // scroll 兜底（headless/低配环境下 IO 触发不可靠时保持高亮同步）
    spyScrollHandler = function () {
      if (spyTicking) return;
      spyTicking = true;
      requestAnimationFrame(function () { spyTicking = false; updateSpy(); });
    };
    window.addEventListener('scroll', spyScrollHandler, { passive: true });
  }

  /* ---------- S2：汇总表 + 箱线图 ---------- */
  function renderSummaryAndCharts() {
    var data = currentData();
    var wrap = $('summary-table-wrap');
    var checked = checkedConditions(data);
    wrap.innerHTML = '';
    if (checked.length === 0) {
      wrap.appendChild(emptyCard((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Check at least one condition' : '请至少勾选一个条件'));
      return;
    }
    // 汇总表：所有勾选条件共用一张表
    var table = T.buildTable(['Condition', 'Type', 'Voc (V)', 'Jsc (mA/cm^2)', 'Fill Factor (%)', 'Efficiency (%)', 'HI (%)']); // 第七批：HI 百分比
    table.classList.add('dense-table'); // 紧凑可读样式（改动 3）
    // 第十二批 + 第十八批：找 Base 条件（pref.first）；无显式 Base 时隐式取排序后第一个勾选条件
    // （isImplicitBase：参与对比但 ⚑Base 标记不画、pref.first 不写回——排序变化后默认基准跟着变）
    var allAvg = {};
    checked.forEach(function (c, i) { allAvg[i] = T.condAverages(c); });
    var baseIdx = -1;
    checked.forEach(function (c, i) { if (getPref(c).first) baseIdx = i; });
    checked.forEach(function (cond, i) {
      var info = null;
      if (baseIdx >= 0) {
        if (i === baseIdx) {
          info = { base: true }; // Base 行 ⚑ 标记
        } else {
          var b = checked[baseIdx];
          var bMax = b.maxDeviceIndex >= 0 ? T.effOf(b.devices[b.maxDeviceIndex]) : null;
          info = { avg: allAvg[baseIdx], maxPce: bMax, allAvg: allAvg, index: i, baseIdx: baseIdx, baseName: getPref(b).displayName || b.name };
        }
      }
      T.appendSummaryRows(table, cond, softColor(i), info);
    });
    var tblWrap = document.createElement('div');
    tblWrap.className = 'table-scroll';
    tblWrap.appendChild(table);
    var card = document.createElement('div');
    card.className = 'card';
    var head = document.createElement('div');
    head.className = 'card-head-row';
    var title = document.createElement('span');
    title.className = 'card-title';
    title.textContent = (typeof I18N !== 'undefined') ? I18N.t('summary.tableTitle') : '各条件最高值与平均值汇总'; // i18n：动态标题
    head.appendChild(title);
    var headActions = document.createElement('div');
    headActions.className = 'card-head-actions';
    var btnBrief = makeBtn((typeof I18N !== 'undefined') ? I18N.t('summary.copyBrief') : '⧉ 复制简表');
    btnBrief.id = 'btn-copy-brief';
    btnBrief.title = (typeof I18N !== 'undefined') ? I18N.t('summary.copyBriefTitle') : '';
    btnBrief.addEventListener('click', function () {
      var getName = function (c) { return getPref(c).displayName || c.name; };
      var tsv = T.buildBriefTSV(checked, getName);
      var html = T.buildBriefHTML(checked, getName);
      T.copyRichTable(tsv, html, '简表已复制（条件 / 最高效率 / 平均效率），可直接粘贴到 PPT 表格');
    });
    headActions.appendChild(btnBrief);
    var btnCopy = makeCopyButton(function () { T.copyTableAsTSV(table); });
    headActions.appendChild(btnCopy);
    head.appendChild(headActions);
    card.appendChild(head);
    card.appendChild(tblWrap);
    wrap.appendChild(card);

    // 箱线图（M3 实现）
    renderBoxplotCards(checked);
  }

  function emptyCard(text) {
    var card = document.createElement('div');
    card.className = 'card';
    card.style.color = 'var(--text-2)';
    card.textContent = text;
    return card;
  }

  function makeCopyButton(action) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-sm';
    btn.textContent = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? '⧉ Copy Table' : '⧉ 复制表格'; // i18n：动态按钮
    btn.addEventListener('click', action);
    return btn;
  }

  /* ---------- S3：详情表（含最高器件 JV 曲线与原始数据折叠，第五批） ---------- */
  function renderDetailTables() {
    var data = currentData();
    var wrap = $('detail-cards');
    wrap.innerHTML = '';
    var checked = checkedConditions(data);
    if (checked.length === 0) {
      wrap.appendChild(emptyCard((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Check at least one condition' : '请至少勾选一个条件'));
      return;
    }
    checked.forEach(function (cond, i) {
      var pref = getPref(cond);
      var jvFocus = true; // 第十六批：固定聚焦第四象限
      var condNm = pref.displayName || cond.name;
      var card = document.createElement('div');
      card.className = 'detail-card';
      card.id = 'detail-card-' + i; // 导航锚点（显示顺序索引）
      // P5：详情 JV 图当前选中器件（默认最高器件；行点击切换，状态随导出保存）
      var selIdx = state.detailSel && state.detailSel[condNm] != null ? state.detailSel[condNm] : cond.maxDeviceIndex;

      // 详情表
      var table = T.renderDetailTable(cond, softColor(i), function (devIdx, val) {
        onEditEff(cond, devIdx, val);
      }, function (devIdx) {
        onToggleExclude(cond, devIdx);
      }, { onSelectDev: function (devIdx) { onSelectDetailDev(cond, i, condNm, devIdx); } });

      // 横幅：条件名 + JV 按钮 + 复制表格
      var head = document.createElement('div');
      head.className = 'detail-card-head';
      head.style.background = T.shade(softColor(i), 0.82); // 第八批：极浅 tint 替代粉彩实底
      head.style.borderLeft = '4px solid ' + softColor(i); // 左侧粗色条保留条件辨识
      var title = document.createElement('span');
      title.className = 'detail-card-title';
      title.textContent = pref.displayName || cond.name;
      head.appendChild(title);
      var actions = document.createElement('div');
      actions.className = 'chart-card-actions';
      var jvLock = makeAxisLockPill('jv');
      if (jvLock) actions.appendChild(jvLock);
      var jvBtns = makeChartBtns();
      actions.appendChild(jvBtns[0]); // ⚙ 调整格式
      actions.appendChild(jvBtns[1]); // 复制图片
      actions.appendChild(jvBtns[2]); // 下载矢量图
      actions.appendChild(makeCopyButton(function () { T.copyTableAsTSV(table); }));
      head.appendChild(actions);
      card.appendChild(head);

      // body：左详情表 + 右 JV 曲线
      var body = document.createElement('div');
      body.className = 'detail-card-body';
      var leftCol = document.createElement('div');
      leftCol.className = 'detail-table-col';
      leftCol.appendChild(table);
      body.appendChild(leftCol);
      var rightCol = document.createElement('div');
      rightCol.className = 'detail-jv-col';
      // P5：选中器件（默认最高）；selIdx 可能因排除变化越界，防御回退
      var curIdx = selIdx;
      if (curIdx < 0 || !cond.devices[curIdx] || cond.devices[curIdx].excluded) {
        curIdx = cond.maxDeviceIndex;
        if (state.detailSel) state.detailSel[condNm] = curIdx;
      }
      if (cond.maxDeviceIndex < 0) {
        // 全部排除降级（改动 1）
        var emptyNote = document.createElement('div');
        emptyNote.className = 'jv-empty-note';
        emptyNote.textContent = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'All devices of this condition are excluded; no best device' : '该条件的器件已全部排除，无最高器件';
        rightCol.appendChild(emptyNote);
      } else {
        var jvBox = document.createElement('div');
        jvBox.className = 'chart-box jv';
        rightCol.appendChild(jvBox);
        var areaNote = document.createElement('div');
        areaNote.className = 'jv-area-note';
        var curDev = cond.devices[curIdx];
        var enArea = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
        areaNote.textContent = (enArea ? 'Fwd Area (cm^2): ' : '正扫 Area (cm^2): ') +
          (curDev && curDev.fwd && P.isNum(curDev.fwd.area) ? curDev.fwd.area : '—') +
          (enArea ? ' ｜ Rev Area (cm^2): ' : ' ｜ 反扫 Area (cm^2): ') +
          (curDev && curDev.rev && P.isNum(curDev.rev.area) ? curDev.rev.area : '—');
        rightCol.appendChild(areaNote);
      }
      body.appendChild(rightCol);
      card.appendChild(body);

      // 原始数据折叠（details 懒渲染，第五批；P5-6：展开后按序号选择器件，默认当前 JV 器件）
      var details = document.createElement('details');
      details.className = 'raw-details';
      var summary = document.createElement('summary');
      summary.textContent = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? ('Device #' + (curIdx + 1) + ' raw data (click to expand; switch by index)') : ('器件 #' + (curIdx + 1) + ' 原始数据（点击展开，可按序号切换）');
      details.appendChild(summary);
      function renderRawFor(idx) {
        // 清掉旧内容（选择器保留）
        var olds = details.querySelectorAll('.raw-content');
        Array.prototype.forEach.call(olds, function (el) { el.parentNode.removeChild(el); });
        // 序号选择器（首次构建）
        var selWrap = details.querySelector('.raw-selector');
        if (!selWrap) {
          selWrap = document.createElement('div');
          selWrap.className = 'raw-selector';
          var selLabel = document.createElement('span');
          selLabel.className = 'raw-selector-label';
          selLabel.textContent = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Device' : '器件';
          selWrap.appendChild(selLabel);
          cond.devices.forEach(function (dd, di) {
            if (dd.excluded) return;
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'raw-sel-btn' + (di === idx ? ' active' : '');
            b.textContent = String(di + 1);
            b.title = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? ('View raw data of device #' + (di + 1)) : ('查看器件 #' + (di + 1) + ' 的原始数据');
            b.addEventListener('click', function () {
              renderRawFor(di);
            });
            selWrap.appendChild(b);
          });
          details.insertBefore(selWrap, summary.nextSibling);
        } else {
          var btns = selWrap.querySelectorAll('.raw-sel-btn');
          Array.prototype.forEach.call(btns, function (b) { b.classList.toggle('active', parseInt(b.textContent, 10) === idx + 1); });
        }
        // 该器件原始数据
        var raw = T.renderRawDataTable(cond, C.condEff(cond, 'fwd', idx), C.condEff(cond, 'rev', idx), { devIndex: idx });
        var btnCopyRaw = makeBtn((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? '⧉ Copy Table (raw)' : '⧉ 复制表格（原始数据）');
        btnCopyRaw.className += ' raw-content';
        btnCopyRaw.addEventListener('click', function () { T.copyTableAsTSV(raw.fwdTable); T.copyTableAsTSV(raw.revTable); });
        details.insertBefore(btnCopyRaw, summary.nextSibling);
        raw.wrap.className += ' raw-content';
        details.appendChild(raw.wrap);
      }
      details.addEventListener('toggle', function () {
        if (!details.open) return;
        // 折叠默认跟随 JV 图当前器件（state.detailSel）；无则最高
        var dIdx = state.detailSel && state.detailSel[condNm] != null ? state.detailSel[condNm] : cond.maxDeviceIndex;
        renderRawFor(dIdx);
      });
      card.appendChild(details);

      wrap.appendChild(card);

      // JV 图初始化（P5：devIndex 指定选中器件；lightbox kind='jv'）
      if (cond.maxDeviceIndex >= 0) {
        initDetailJV(card, jvBox, cond, i, condNm, curIdx, areaNote, summary, details, function () { return rawRendered; }, function (v) { rawRendered = v; });
        // 初始行高亮（当前选中器件）
        markActiveRow(table, condNm, curIdx, softColor(i));
      }
    });
  }

  /** P5：详情 JV 图初始化（选中器件 devIndex 渲染；行切换时重建） */
  function initDetailJV(card, jvBox, cond, ci, condNm, devIdx, areaNote, summary, details, getRaw, setRaw) {
    var base = fileNameBase() + '_' + condNm + '_JV';
    var jvOpts = { chartColor: chartColor, condIndex: ci, axisTitlePos: state.axisTitlePos, jvFocus: true, devIndex: devIdx };
    initChartIn(card, jvBox, function (dom, ex) { return C.renderJVChart(dom, cond, Object.assign({}, jvOpts, ex || {})); }, base, {
      exportSize: exportSizeOf('jv', 800),
      lightbox: {
        title: (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? (condNm + ' · Device #' + (devIdx + 1) + ' · JV curve') : (condNm + ' · 器件 #' + (devIdx + 1) + ' · JV 曲线'),
        kind: 'jv',
        render: function (dom, ex) { return C.renderJVChart(dom, cond, Object.assign({}, jvOpts, ex || {})); }
      }
    });
  }

  /** P5：详情表行点击 → 切换该条件 JV 图 + 行高亮 + Area/折叠同步 */
  function onSelectDetailDev(cond, ci, condNm, devIdx) {
    var d = cond.devices[devIdx];
    if (!d || d.excluded) return;
    if (!state.detailSel) state.detailSel = Object.create(null);
    state.detailSel[condNm] = devIdx;
    // 该条件的卡：更新 JV 图（重建）、Area 注记、折叠标题、行高亮
    var card = $('detail-card-' + ci);
    if (!card) return;
    var jvBox = card.querySelector('.chart-box.jv');
    var areaNote = card.querySelector('.jv-area-note');
    var summary = card.querySelector('.raw-details summary');
    var details = card.querySelector('.raw-details');
    var table = card.querySelector('.dense-table');
    if (jvBox) {
      // 释放旧实例 → 清空 → 重建（initChartIn 内部 requestAnimationFrame）
      disposeChartIn(jvBox);
      jvBox.innerHTML = '';
      initDetailJV(card, jvBox, cond, ci, condNm, devIdx, areaNote, summary, details, null, null);
    }
    if (areaNote) {
      var enArea2 = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
      areaNote.textContent = (enArea2 ? 'Fwd Area (cm^2): ' : '正扫 Area (cm^2): ') +
        (d.fwd && P.isNum(d.fwd.area) ? d.fwd.area : '—') +
        (enArea2 ? ' ｜ Rev Area (cm^2): ' : ' ｜ 反扫 Area (cm^2): ') +
        (d.rev && P.isNum(d.rev.area) ? d.rev.area : '—');
    }
    if (summary) summary.textContent = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? ('Device #' + (devIdx + 1) + ' raw data (click to expand; switch by index)') : ('器件 #' + (devIdx + 1) + ' 原始数据（点击展开，可按序号切换）');
    if (details) details.open = false; // 折叠收起，下次展开跟随新选中器件（懒渲染）
    if (table) markActiveRow(table, condNm, devIdx, softColor(ci));
  }

  /** P5：表格行高亮（当前 JV 显示中的器件）+ 清掉其他行 */
  function markActiveRow(table, condNm, devIdx, themeColor) {
    if (!table) return;
    var rows = table.querySelectorAll('tr[data-dev-idx]');
    Array.prototype.forEach.call(rows, function (tr) {
      if (tr.getAttribute('data-dev-idx') === String(devIdx)) {
        tr.className = 'row-active';
        tr.style.background = T.shade(themeColor, -0.06);
      } else if (tr.className === 'row-active') {
        tr.className = ''; // 恢复（row-max 等由 tables 处理，这里只清 row-active）
        tr.style.background = '';
      }
    });
  }

  /** P5：释放指定容器内的 ECharts 实例（state.chartInstances 中匹配 dom） */
  function disposeChartIn(box) {
    var list = state.chartInstances || [];
    for (var i = list.length - 1; i >= 0; i--) {
      try {
        if (list[i].getDom && list[i].getDom() === box) { list[i].dispose(); list.splice(i, 1); }
      } catch (e) { /* 忽略 */ }
    }
  }

  /** 带 data-chart-action 标记的复制/下载按钮（initChartIn 按属性查找，兼容任意按钮顺序） */
  function makeChartBtns() {
    var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en'); // i18n：图表卡按钮
    var styleBtn = makeBtn(isEn ? '🎨 Style' : '⚙ 调整格式'); // 第二十四批：排最前
    styleBtn.dataset.chartAction = 'style';
    var copyBtn = makeBtn(isEn ? '⧉ Copy Image' : '⧉ 复制图片');
    copyBtn.dataset.chartAction = 'copy';
    var svgBtn = makeBtn(isEn ? '⤓ Download SVG' : '⤓ 下载矢量图'); // t4-8：文案统一「下载矢量图」
    svgBtn.dataset.chartAction = 'svg';
    return [styleBtn, copyBtn, svgBtn];
  }

  /* ================================================================
   * 5.8 联动编辑：详情表 Efficiency 修改 → 参与最高判定 → 全部刷新
   * ================================================================ */
  function onEditEff(cond, devIdx, value) {
    var dev = cond.devices[devIdx];
    if (!dev) return;
    // value 为 null 表示恢复原始值（双击）
    dev.userEff = value === null ? null : value;
    recomputeMax(cond);
    renderAll();
  }

  /** 重算最高器件：未舍入原值比较；用户手改的显示值优先参与（5.8）；跳过已排除器件（改动 1） */
  function recomputeMax(cond) {
    var maxIdx = -1, maxEff = -Infinity;
    cond.devices.forEach(function (d, i) {
      if (d.excluded) return; // 排除器件不参与
      var eff = T.effOf(d);
      if (P.isNum(eff) && eff > maxEff) { maxEff = eff; maxIdx = i; }
    });
    cond.maxDeviceIndex = maxIdx;
    cond.maxEff = maxEff;
  }

  /* ================================================================
   * 改动 1：排除/恢复器件（非破坏性标记，灰显 + 不参与统计绘图）
   * ================================================================ */
  function onToggleExclude(cond, devIdx) {
    var dev = cond.devices[devIdx];
    if (!dev) return;
    var data = currentData(), excluded = recordExclusions(data), nextExcluded = !dev.excluded;
    recordKeys(dev).forEach(function (key) {
      if (nextExcluded) excluded[key] = true;
      else delete excluded[key];
    });
    if (data) data.excludedRecordIds = Object.keys(excluded).sort();
    dev.excluded = nextExcluded;
    recomputeMax(cond);
    renderAll();
  }

  /* ---------- S4 已移除（第五批：JV 图与原始数据并入 S3 详情卡） ---------- */

  /* ---------- 箱线图（8.3 单图 / 8.4 合并图） ---------- */
  var PARAM_TITLES = {
    pce: { zh: 'PCE 箱线图', en: 'PCE boxplot' },
    voc: { zh: 'Voc 箱线图', en: 'Voc boxplot' },
    jsc: { zh: 'Jsc 箱线图', en: 'Jsc boxplot' },
    ff: { zh: 'FF 箱线图', en: 'FF boxplot' }
  };
  /** i18n：单图卡标题按当前语言取（zh 态中文 / EN 态英文） */
  function paramTitle(key) {
    var et = PARAM_TITLES[key];
    if (!et) return key;
    return (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? (et.en || et.zh) : (et.zh || et.en);
  }
  var Y_TITLE_SHORT = { pce: 'PCE (%)', voc: 'Voc (V)', jsc: 'Jsc (mA/cm²)', ff: 'FF (%)' };

  function hasRangeBounds(r) {
    return !!(r && (r.min != null || r.max != null || r.interval != null));
  }
  function lockedAxisLabel(kind, paramKey) {
    var st = C.chartStyle && C.chartStyle[kind];
    if (!st) return null;
    if (kind === 'single') {
      var r = st.yRanges && st.yRanges[paramKey];
      if (hasRangeBounds(r) || st.yMin != null || st.yMax != null || st.yInterval != null) {
        return (typeof I18N !== 'undefined') ? I18N.t('axis.lockedY') : 'Y 轴已锁定';
      }
      return null;
    }
    if (kind === 'combined') {
      var NAMES = { pce: 'PCE', voc: 'Voc', jsc: 'Jsc', ff: 'FF' };
      var locked = ['pce', 'voc', 'jsc', 'ff'].filter(function (kk) { return st.yRanges && hasRangeBounds(st.yRanges[kk]); });
      if (locked.length) {
        var baseLbl = (typeof I18N !== 'undefined') ? I18N.t('axis.lockedY') : 'Y 轴已锁定';
        return baseLbl + ' (' + locked.map(function (kk) { return NAMES[kk]; }).join('/') + ')';
      }
      if (st.yMin != null || st.yMax != null || st.yInterval != null) {
        return (typeof I18N !== 'undefined') ? I18N.t('axis.lockedY') : 'Y 轴已锁定';
      }
      return null;
    }
    if (st.yMin != null || st.yMax != null || st.yInterval != null || st.xMin != null || st.xMax != null || st.xInterval != null) {
      return (typeof I18N !== 'undefined') ? I18N.t('axis.locked') : '坐标轴已锁定';
    }
    return null;
  }
  function clearLockedAxis(kind, paramKey) {
    var st = C.chartStyle && C.chartStyle[kind];
    if (!st) return;
    if (kind === 'single') {
      if (st.yRanges && paramKey) st.yRanges[paramKey] = { min: null, max: null, interval: null };
      st.yMin = null; st.yMax = null; st.yInterval = null;
    } else if (kind === 'combined') {
      if (st.yRanges) {
        ['pce', 'voc', 'jsc', 'ff'].forEach(function (kk) {
          if (st.yRanges[kk]) st.yRanges[kk] = { min: null, max: null, interval: null };
        });
      }
      st.yMin = null; st.yMax = null; st.yInterval = null;
    } else {
      st.yMin = null; st.yMax = null; st.yInterval = null;
      st.xMin = null; st.xMax = null; st.xInterval = null;
    }
    C.saveChartStyle();
    renderAll();
  }
  function makeAxisLockPill(kind, paramKey) {
    var label = lockedAxisLabel(kind, paramKey);
    if (!label) return null;
    var pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'axis-lock-pill';
    pill.textContent = label + ' ×';
    pill.title = (typeof I18N !== 'undefined') ? I18N.t('axis.unlockTitle') : '点击解除手动范围锁定，恢复自动坐标范围';
    pill.addEventListener('click', function (e) {
      e.stopPropagation();
      clearLockedAxis(kind, paramKey);
    });
    return pill;
  }

  /** 点击箱线图散点 → 滚动到对应条件详情行并高亮闪烁（不切换 JV 图） */
  function highlightDetailDevice(condIdx, devIdx) {
    if (condIdx == null || devIdx == null) return;
    var cardEl = $('detail-card-' + condIdx);
    if (!cardEl) return;
    var row = cardEl.querySelector('tr[data-dev-idx="' + devIdx + '"]');
    if (!row) return;
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    row.classList.remove('row-locate-flash');
    void row.offsetWidth;
    row.classList.add('row-locate-flash');
    if (row._flashTimer) clearTimeout(row._flashTimer);
    row._flashTimer = setTimeout(function () { row.classList.remove('row-locate-flash'); }, 2200);
  }

  function renderBoxplotCards(checked) {
    var wrap = $('boxplot-cards');
    wrap.innerHTML = '';
    if (!checked.length) return;

    if (state.view === 'jv') { renderJVOverlayCard(wrap, checked); return; } // P5：JV 叠加视图

    var useCombined = state.view === 'combined';
    var chartOpts = {
      whisker: 'iqr', // 须线固定 1.5×IQR（同 Origin）
      meanMark: state.options.meanMark,
      rawPoints: state.options.rawPoints,
      axisTitlePos: state.axisTitlePos,
      chartColor: chartColor
    };

    if (useCombined) {
      var combExport = exportSizeFor('combined'); // 卡片导出、样式预览与灯箱统一走同一尺寸比例体系
      var combTitle = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Combined boxplots (PCE · Voc · Jsc · FF · 2×2)' : '合并箱线图（PCE · Voc · Jsc · FF · 2×2）'; // i18n：卡片标题
      var card = buildChartCard(combTitle, 'combined', function (dom, ex) {
        return C.renderCombinedBoxplot(dom, checked, Object.assign({}, chartOpts, ex || {}));
      }, {
        lockKind: 'combined',
        onScatterClick: highlightDetailDevice,
        exportSize: combExport,
        lightbox: {
          title: combTitle,
          kind: 'combined',
          render: function (dom, ex) { return C.renderCombinedBoxplot(dom, checked, Object.assign({}, chartOpts, ex || {})); }
        }
      });
      card.classList.add('combined-card'); // 第八批：独占整行
      card.querySelector('.chart-box').classList.add('combined');
      wrap.appendChild(card);
    } else {
      ['pce', 'voc', 'jsc', 'ff'].forEach(function (key) {
        wrap.appendChild(buildChartCard(paramTitle(key), key, (function (k) {
          return function (dom, ex) { return C.renderBoxplot(dom, k, checked, Object.assign({}, chartOpts, ex || {})); };
        })(key), {
          styleParam: key,
          lockKind: 'single',
          onScatterClick: highlightDetailDevice,
          exportSize: exportSizeOf('single', 1080), // 第十七批：与 DESIGN 同比例 + scale
          lightbox: {
            title: paramTitle(key),
            kind: 'single',
            render: function (dom, ex) { return C.renderBoxplot(dom, key, checked, Object.assign({}, chartOpts, ex || {})); }
          }
        }));
      });
    }
  }

  /** P5：多条件 JV 叠加卡（三态方向 + 条件二次筛选；复用 buildChartCard 的复制/下载/灯箱/格式能力） */
  var OVERLAY_DIR = { rev: '反扫', fwd: '正扫', both: '双方向' };
  function renderJVOverlayCard(wrap, checked) {
    var sel = state.jvOverlay.selNames;
    var filtered = sel && sel.length
      ? checked.filter(function (c) { return sel.indexOf(c.displayName || c.name) >= 0; })
      : checked.slice();
    if (!filtered.length) filtered = checked.slice(); // 至少保留全部
    var dir = state.jvOverlay.direction || 'rev';
    var ovEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en'); // i18n：JV 叠加卡标题
    var dirLabel = ovEn ? (({ rev: 'Reverse', fwd: 'Forward', both: 'Both' })[dir] || 'Reverse') : (OVERLAY_DIR[dir] || '反扫');
    var overlayOpts = { direction: dir, chartColor: chartColor, axisTitlePos: state.axisTitlePos };
    var card = buildChartCard((ovEn ? 'Multi-condition JV overlay · ' : '多条件 JV 叠加 · ') + dirLabel, 'jv-overlay', function (dom, ex) {
      return C.renderJVOverlay(dom, filtered, Object.assign({}, overlayOpts, ex || {}));
    }, {
      lockKind: 'jvOverlay',
      exportSize: { width: 1400, height: 700, scale: 2 }, // P5-5：与合并箱线同等级；scale=2 与灯箱/预览一致（字号 22px）
      lightbox: {
        title: (ovEn ? ('Multi-condition JV overlay (' + dirLabel + ')') : ('多条件 JV 叠加（' + dirLabel + '）')),
        kind: 'jvOverlay', // P5-4：独立格式命名空间
        render: function (dom, ex) { return C.renderJVOverlay(dom, filtered, Object.assign({}, overlayOpts, ex || {})); }
      }
    });
    card.classList.add('jv-overlay-card'); // P5-5：独占整行 + 大图
    var box = card.querySelector('.chart-box');
    if (box) box.classList.add('jv-overlay');
    // 控制条：方向三键 + 条件二次筛选胶囊
    var bar = document.createElement('div');
    bar.className = 'jv-overlay-bar';
    var dirGroup = document.createElement('div');
    dirGroup.className = 'jv-overlay-dirs';
    ['rev', 'fwd', 'both'].forEach(function (k) {
      var b = makeBtn(k === 'rev' ? 'Reverse' : (k === 'fwd' ? 'Forward' : 'Both')); // i-1：方向三键统一英文（zh 态亦英文，与图例 Forward/Reverse 术语一致，适用 AGENTS.md 方向词规则；OVERLAY_DIR 保留供 L1198 标题 zh 分支）
      b.className = 'btn btn-sm' + (k === dir ? ' active' : '');
      b.title = (typeof I18N !== 'undefined' && I18N.getLang() === 'en')
        ? (k === 'rev' ? 'Reverse scan (efficiency basis, default)' : (k === 'fwd' ? 'Forward scan' : 'Forward + reverse overlaid (same hue, forward dashed)'))
        : (k === 'rev' ? '反扫（效率口径，默认）' : (k === 'fwd' ? '正扫' : '正扫+反扫同图（同色深浅，正扫虚线）'));
      b.addEventListener('click', function () {
        state.jvOverlay.direction = k;
        renderSummaryAndCharts(); // 仅重渲染图表区
      });
      dirGroup.appendChild(b);
    });
    bar.appendChild(dirGroup);
    var condGroup = document.createElement('div');
    condGroup.className = 'jv-overlay-conds';
    checked.forEach(function (c) {
      var nm = c.displayName || c.name;
      var on = sel ? sel.indexOf(nm) >= 0 : true;
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'jv-overlay-chip' + (on ? ' on' : '');
      chip.textContent = nm;
      chip.title = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Show / hide this condition in the overlay' : '叠加图中显示/隐藏该条件';
      chip.addEventListener('click', function () {
        var s = state.jvOverlay.selNames ? state.jvOverlay.selNames.slice() : checked.map(function (x) { return x.displayName || x.name; });
        var k = s.indexOf(nm);
        if (k >= 0) s.splice(k, 1); else s.push(nm);
        if (!s.length) s = checked.map(function (x) { return x.displayName || x.name; }); // 至少一个
        state.jvOverlay.selNames = s;
        renderSummaryAndCharts();
      });
      condGroup.appendChild(chip);
    });
    bar.appendChild(condGroup);
    var box = card.querySelector('.chart-box');
    card.insertBefore(bar, box);
    wrap.appendChild(card);
  }

  /** 构建图表卡片：标题 + 「点击放大」提示 + 复制/下载按钮 + 图表容器（改动 4） */
  function buildChartCard(title, id, renderFn, extra) {
    extra = extra || {};
    var card = document.createElement('div');
    card.className = 'chart-card';
    var head = document.createElement('div');
    head.className = 'chart-card-head';
    var t = document.createElement('span');
    t.className = 'chart-card-title';
    t.textContent = title;
    head.appendChild(t);
    var hint = document.createElement('span');
    hint.className = 'chart-zoom-hint';
    hint.textContent = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Click to zoom' : '点击放大'; // i18n：动态提示
    head.appendChild(hint);
    var actions = document.createElement('div');
    actions.className = 'chart-card-actions';
    if (extra.lockKind) {
      var lockPill = makeAxisLockPill(extra.lockKind, extra.styleParam);
      if (lockPill) actions.appendChild(lockPill);
    }
    var cbtns = makeChartBtns();
    actions.appendChild(cbtns[0]); // ⚙ 调整格式
    actions.appendChild(cbtns[1]);
    actions.appendChild(cbtns[2]);
    head.appendChild(actions);
    card.appendChild(head);
    var box = document.createElement('div');
    box.className = 'chart-box';
    card.appendChild(box);
    initChartIn(card, box, renderFn, fileNameBase() + '_' + title, extra);
    return card;
  }

  function makeBtn(text) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-sm';
    btn.textContent = text;
    return btn;
  }




  /** 图表初始化（等容器有尺寸）+ 复制/下载按钮绑定 + resize 监听 + 点击放大（改动 4） */
  function initChartIn(card, box, renderFn, base, extra) {
    extra = extra || {};
    requestAnimationFrame(function () {
      var chart;
      try {
        chart = renderFn(box);
      } catch (e) {
        T.showToast('图表渲染失败：' + e.message);
        return;
      }
      state.chartInstances.push(chart);
      var styleBtn = card.querySelector('[data-chart-action="style"]'); // 第二十四批
      var copyBtn = card.querySelector('[data-chart-action="copy"]');
      var svgBtn = card.querySelector('[data-chart-action="svg"]');
      // 第二十四批：⚙ 调整格式 → 打开样式编辑器（renderFn 由 makePreviewRender 自建）
      // 详情器件切换复用卡片节点；替换旧回调，避免导出/放大仍引用上一台器件。
      if (styleBtn) styleBtn.onclick = function () {
        var kind = extra.lightbox ? extra.lightbox.kind : 'single';
        openStyleEditor(kind, renderFn, extra.lightbox && extra.lightbox.title, extra.exportSize, extra.styleParam);
      };
      // 第十五批：统一走离屏导出（exportChartOffscreen：opacity:0 容器 + 导出尺寸 + exportMode，与 PDF 同路径）
      if (copyBtn) copyBtn.onclick = function () { C.exportChartOffscreen(renderFn, extra.exportSize, base); };
      if (svgBtn) svgBtn.onclick = function () { C.exportChartOffscreen(renderFn, extra.exportSize, base, true); };
      var lastScatterClickAt = 0;
      function bindScatterClick(inst) {
        if (!extra.onScatterClick || !inst || !inst.on) return;
        inst.off('click');
        inst.on('click', function (params) {
          if (params && params.seriesType === 'scatter' && params.data && params.data._devIdx != null) {
            lastScatterClickAt = Date.now();
            extra.onScatterClick(params.data._condIdx, params.data._devIdx);
          }
        });
      }
      bindScatterClick(chart);
      if (window.ResizeObserver) {
        var roRaf = null;
        var observer = new ResizeObserver(function () {
          if (chart.isDisposed()) { observer.disconnect(); return; }
          if (roRaf) return;
          roRaf = requestAnimationFrame(function () {
            roRaf = null;
            if (chart.isDisposed()) return;
            if (Math.abs(chart.getWidth() - box.clientWidth) > 1 || Math.abs(chart.getHeight() - box.clientHeight) > 1) {
              chart = renderFn(box);
              bindScatterClick(chart);
            }
          });
        });
        observer.observe(box);
      }
      // 点击图表 → 放大浮层（不影响卡片上的导出按钮；刚点中原始数据点时不打开灯箱）
      if (extra.lightbox) {
        box.onclick = function () {
          if (Date.now() - lastScatterClickAt < 250) return;
          openLightbox(extra.lightbox.title, extra.lightbox.kind, extra.lightbox.render);
        };
      }
    });
  }

  function fileNameBase() {
    var f = state.files[state.currentIndex];
    var name = f ? f.name.replace(/\.[^.]+$/, '') : 'chart';
    return name;
  }

  /** 释放全部图表实例（renderAll 重渲染前调用） */
  function disposeCharts() {
    state.chartInstances.forEach(function (c) {
      try { c.dispose(); } catch (e) {}
    });
    state.chartInstances = [];
  }

  /* ================================================================
   * 图表点击放大（Lightbox，改动 4/5）：新建临时实例渲染 + 滚轮缩放 + 拖拽平移
   * ================================================================ */
  var lightboxChart = null;   // 放大态临时实例
  var lightboxRender = null;  // 放大态渲染闭包（导出离屏用）
  var lightboxBase = '';
  var lightboxKind = 'single';
  var lightboxZoom = 1, lightboxTx = 0, lightboxTy = 0, lightboxOx = 50, lightboxOy = 50;

  /** Lightbox 尺寸：先按宽（min(94vw,1400px)）算，超高则限高 78vh 回推宽（第八批，两份逻辑合一份） */
  function lightboxSize(kind) {
    var ratio = kind === 'combined' ? 32 / 45 : (kind === 'jv' ? 2 / 3 : (kind === 'jvOverlay' ? 1 / 2 : 3 / 4)); // P5-收尾：叠加图 2:1
    var w = Math.min(window.innerWidth * 0.94, 1400);
    var h = Math.round(w * ratio);
    if (h > window.innerHeight * 0.78) {
      h = Math.round(window.innerHeight * 0.78);
      w = Math.round(h / ratio);
    }
    return { width: w, height: h };
  }

  function applyLightboxZoom() {
    var zl = $('lightbox-zoom');
    if (!zl) return;
    zl.style.transformOrigin = lightboxOx + '% ' + lightboxOy + '%';
    zl.style.transform = 'translate(' + lightboxTx + 'px,' + lightboxTy + 'px) scale(' + lightboxZoom + ')';
  }

  function setLightboxZoom(z, ox, oy) {
    lightboxZoom = Math.max(0.5, Math.min(4, z)); // 缩放范围 0.5x ~ 4x
    if (lightboxZoom === 1) { lightboxTx = 0; lightboxTy = 0; lightboxOx = 50; lightboxOy = 50; }
    else { lightboxOx = ox !== undefined ? ox : 50; lightboxOy = oy !== undefined ? oy : 50; }
    applyLightboxZoom();
  }

  /** 设计基准尺寸（第十七批）：页面上网页观感最好时各图的实际像素尺寸（1366 窗口实测）。
   *  所有导出/灯箱/PDF 的 scale = 目标宽 ÷ 对应 DESIGN 宽；改动布局后需重测。 */
  var DESIGN = {
    single:   { w: 467, h: 300 },
    combined: { w: 960, h: 683 },
    jv:       { w: 368, h: 300 },
    jvOverlay: { w: 700, h: 350 } // P5-5：叠加图 2:1；w 用于字号比例（导出 1400 时 scale=2，字放大清晰）
  };

  /** 导出尺寸（与 DESIGN 同宽高比）+ scale：scale = targetW ÷ DESIGN 宽（网页观感金标准） */
  function exportSizeOf(kind, targetW) {
    var d = DESIGN[kind];
    return {
      width: targetW,
      height: Math.round(targetW * d.h / d.w),
      scale: targetW / d.w
    };
  }

  /** 导出尺寸映射（lightbox 复制/下载；第十七批：与 DESIGN 同比例 + scale） */
  function exportSizeFor(kind) {
    if (kind === 'combined') return { width: 1400, height: 980, scale: 1400 / DESIGN.combined.w }; // 合并图容器固定 1400×980（像素 grid 按此调校，同 DESIGN 比例会致中缝爆炸）
    if (kind === 'jvOverlay') return { width: 1400, height: 700, scale: 1400 / DESIGN.jvOverlay.w }; // P5-5：叠加图同合并等级
    if (kind === 'jv') return exportSizeOf('jv', 800);
    return exportSizeOf('single', 1080);
  }

  function openLightbox(title, kind, renderFn) {
    lightboxRender = renderFn; // 供 lightbox 导出走离屏（exportMode）
    var mask = $('chart-lightbox');
    var chartBox = $('lightbox-chart');
    if (!mask || !chartBox) return;
    $('lightbox-title').textContent = title;
    chartBox.innerHTML = '';
    // 缩放层（视口内）：ECharts 实例初始化在缩放层上，transform 缩放/平移
    var zoomLayer = document.createElement('div');
    zoomLayer.className = 'lightbox-zoom';
    zoomLayer.id = 'lightbox-zoom';
    chartBox.appendChild(zoomLayer);
    // 尺寸：lightboxSize(kind) 统一计算（宽 min(94vw,1400px)，超高限 78vh）
    lightboxKind = kind;
    lightboxZoom = 1; lightboxTx = 0; lightboxTy = 0; lightboxOx = 50; lightboxOy = 50; // 每次打开重置
    var size = lightboxSize(kind);
    chartBox.style.width = size.width + 'px';
    chartBox.style.height = size.height + 'px';
    zoomLayer.style.width = size.width + 'px';
    zoomLayer.style.height = size.height + 'px';
    try {
      // 第十七批：灯箱按容器宽缩放（网页观感金标准）；合并图上限 1.6（避免过大）
      // 第十九批：灯箱统一 exportMode + 内容盒模型（与导出/PDF 同布局体系，观感一致）
      // V3 修正：灯箱 grid 按容器实际宽（填满），scale = 灯箱宽/导出标准宽（字号观感与导出一致）
      var lbScale = size.width / exportSizeFor(lightboxKind).width;
      if (lightboxKind === 'combined') lbScale = Math.min(lbScale, 1.6);
      lightboxChart = renderFn(zoomLayer, { scale: lbScale, exportMode: true, fixedCanvas: true, exportW: size.width, exportH: size.height });
      lightboxChart.resize();
    } catch (e) {
      T.showToast('放大渲染失败：' + e.message);
      lightboxChart = null;
    }
    lightboxBase = fileNameBase() + '_' + title;
    mask.hidden = false;
  }

  function closeLightbox() {
    var mask = $('chart-lightbox');
    if (!mask) return;
    mask.hidden = true;
    lightboxRender = null;
    if (lightboxChart) {
      try { lightboxChart.dispose(); } catch (e) {}
      lightboxChart = null;
    }
    var chartBox = $('lightbox-chart');
    if (chartBox) chartBox.innerHTML = '';
  }

  // 浮层打开期间窗口 resize 重排（同一份尺寸逻辑，第五批调大）
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('resize', function () {
      var mask = $('chart-lightbox');
      if (mask && !mask.hidden && lightboxChart) {
        var chartBox = $('lightbox-chart');
        var size = lightboxSize(lightboxKind);
        chartBox.style.width = size.width + 'px';
        chartBox.style.height = size.height + 'px';
        var zl = $('lightbox-zoom');
        if (zl) { zl.style.width = size.width + 'px'; zl.style.height = size.height + 'px'; }
        lightboxChart.resize();
      }
    });
  }

  /* Lightbox 交互（缩放/平移）——init 里绑定一次；缩放状态重置在 openLightbox */
  function initLightboxInteractions() {
    var chartBox = $('lightbox-chart');
    if (!chartBox) return;
    // 滚轮缩放：以光标位置为中心（0.5x ~ 4x，每格 ×1.2 / ÷1.2）
    chartBox.addEventListener('wheel', function (e) {
      if (!lightboxChart) return;
      e.preventDefault();
      var rect = chartBox.getBoundingClientRect();
      var px = (e.clientX - rect.left) / rect.width * 100;
      var py = (e.clientY - rect.top) / rect.height * 100;
      var factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
      setLightboxZoom(lightboxZoom * factor, px, py);
    }, { passive: false });
    // 拖拽平移（zoom > 1 时）
    var dragging = false, startX = 0, startY = 0, startTx = 0, startTy = 0;
    chartBox.addEventListener('mousedown', function (e) {
      if (!lightboxChart || lightboxZoom <= 1) return;
      e.preventDefault();
      dragging = true;
      startX = e.clientX; startY = e.clientY;
      startTx = lightboxTx; startTy = lightboxTy;
      var zl = $('lightbox-zoom');
      if (zl) zl.classList.add('dragging');
    });
    window.addEventListener('mousemove', function (e) {
      if (!dragging) return;
      lightboxTx = startTx + (e.clientX - startX);
      lightboxTy = startTy + (e.clientY - startY);
      applyLightboxZoom();
    });
    window.addEventListener('mouseup', function () {
      if (!dragging) return;
      dragging = false;
      var zl = $('lightbox-zoom');
      if (zl) zl.classList.remove('dragging');
    });
    // ➕ / ➖ / 重置
    var zIn = $('lightbox-zoom-in');
    var zOut = $('lightbox-zoom-out');
    var zReset = $('lightbox-zoom-reset');
    if (zIn) zIn.addEventListener('click', function () { if (lightboxChart) setLightboxZoom(lightboxZoom * 1.2, 50, 50); });
    if (zOut) zOut.addEventListener('click', function () { if (lightboxChart) setLightboxZoom(lightboxZoom / 1.2, 50, 50); });
    if (zReset) zReset.addEventListener('click', function () { if (lightboxChart) setLightboxZoom(1); });
  }

  function openStyleEditor(kind, renderFn, title, size, paramKey) {
    if (styleApi && styleApi.open) styleApi.open(kind, renderFn, title, size, paramKey);
  }
  function closeStyleEditor() {
    if (styleApi && styleApi.close) styleApi.close();
  }
  function exportPdf(title, note) {
    if (pdfApi && pdfApi.exportPdf) pdfApi.exportPdf(title, note);
  }
  function exportHtml() {
    if (htmlApi && htmlApi.exportHtml) htmlApi.exportHtml();
  }

  global.JVMain = {
    init: init,
    state: state,
    THEME: THEME,
    softColor: softColor,
    chartColor: chartColor,
    getPref: getPref,
    orderedConditions: orderedConditions,
    checkedConditions: checkedConditions,
    currentData: currentData,
    renderAll: renderAll,
    recomputeMax: recomputeMax,
    updateSpy: updateSpy,
    handleFiles: handleFiles,
    addFile: addFile,
    closeFile: closeFile,
    mergeData: mergeData,
    mergeWithCurrent: mergeWithCurrent,
    exportPdf: exportPdf
  };

  // 页面加载完成后启动
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }
})(typeof window !== 'undefined' ? window : globalThis);
