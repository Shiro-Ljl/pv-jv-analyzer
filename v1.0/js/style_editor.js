/**
 * style_editor.js —— 图像格式调整器弹窗与实时预览
 */
(function (global) {
  'use strict';

  function init(ctx) {
    var $ = ctx.$;
    var T = ctx.T;
    var C = ctx.C;
    var state = ctx.state;
    var chartColor = ctx.chartColor;
    var checkedConditions = ctx.checkedConditions;
    var currentData = ctx.currentData;
    var renderAll = ctx.renderAll;
    var paramTitle = ctx.paramTitle;
    var exportSizeFor = ctx.exportSizeFor;

  /* ================================================================
   * 第二十四批：图像格式调整器（⚙ 调整格式）
   * 可视化控制台编辑 chartStyle → 实时预览 → 页面/灯箱/复制/PDF 全同步 + localStorage 持久化
   * ================================================================ */
  var styleEditorChart = null, styleEditorKind = 'single';
  var styleEditorSource = null; // 当前入口图的实际参数、条件、器件与方向由同一个 renderFn 保留。
  var stylePreviewBox = null; // V2 收尾：预览盒复用（防闪烁）
  /** V3：重置样式预览（实例 dispose + 旧盒移除——切换图型时避免多盒累积空白遮挡） */
  function resetStylePreview() {
    if (_previewRaf) { clearTimeout(_previewRaf); _previewRaf = null; }
    if (styleEditorChart) { try { styleEditorChart.dispose(); } catch (e) {} styleEditorChart = null; }
    if (stylePreviewBox && stylePreviewBox.parentNode) { try { stylePreviewBox.parentNode.removeChild(stylePreviewBox); } catch (e) {} }
    stylePreviewBox = null;
  }

  /** 当前勾选+排序后的条件（编辑器预览数据源） */
  function orderedCheckedConditions() {
    var data = currentData();
    if (!data) return [];
    return checkedConditions(data);
  }

  /** 按图型自建预览 renderFn（不再依赖卡片传入的 renderFn） */
  function makePreviewRender(kind) {
    if (styleEditorSource && styleEditorSource.kind === kind) return styleEditorSource.render;
    var conds = orderedCheckedConditions();
    if (!conds || !conds.length) return null;
    var opts = { chartColor: chartColor, meanMark: true, rawPoints: true, axisTitlePos: state.axisTitlePos };
    if (kind === 'combined') {
      return function (dom, ex) { return C.renderCombinedBoxplot(dom, conds, Object.assign({}, opts, ex || {})); };
    }
    if (kind === 'jv') {
      var nm = conds[0].displayName || conds[0].name;
      var idx = state.detailSel && state.detailSel[nm];
      return function (dom, ex) { return C.renderJVChart(dom, conds[0], Object.assign({}, opts, { condIndex: 0, jvFocus: true, devIndex: idx }, ex || {})); };
    }
    if (kind === 'jvOverlay') {
      var names = state.jvOverlay.selNames;
      var filtered = names && names.length ? conds.filter(function (c) { return names.indexOf(c.displayName || c.name) >= 0; }) : conds;
      if (!filtered.length) filtered = conds;
      return function (dom, ex) { return C.renderJVOverlay(dom, filtered, Object.assign({}, opts, { direction: state.jvOverlay.direction || 'rev' }, ex || {})); };
    }
    return function (dom, ex) { return C.renderBoxplot(dom, 'pce', conds, Object.assign({}, opts, ex || {})); };
  }

  function styleExportSize() {
    return styleEditorSource && styleEditorSource.kind === styleEditorKind && styleEditorSource.size
      ? styleEditorSource.size : exportSizeFor(styleEditorKind);
  }

  function openStyleEditor(kind, renderFn, title, size, paramKey) {
    styleEditorKind = kind || 'single';
    styleEditorSource = renderFn ? { kind: styleEditorKind, render: renderFn, title: title, size: size, param: paramKey } : null;
    resetStylePreview(); // V3：重置实例并移除旧盒（防多盒累积空白遮挡）
    ['single', 'combined', 'jv', 'jvOverlay'].forEach(function (k) {
      var btn = $('style-kind-' + k);
      if (btn) btn.classList.toggle('active', k === styleEditorKind);
    });
    document.body.style.overflow = 'hidden'; // 第二十五批：锁背景滚动，编辑器内滚动不穿透
    // V3 修复：先显示 mask 再 build/render——隐藏态（display:none）下 offsetWidth=0，
    // fitPreviewBox 会算出 k=1（不缩放）→ 首帧预览以原始大尺寸溢出预览区（改数值/切换后才正常）
    $('style-editor').hidden = false;
    buildStyleConsole();
    renderStylePreview();
  }

  function switchStyleKind(kind) {
    styleEditorKind = kind;
    resetStylePreview(); // V3：重置实例并移除旧盒
    ['single', 'combined', 'jv', 'jvOverlay'].forEach(function (k) {
      var btn = $('style-kind-' + k);
      if (btn) btn.classList.toggle('active', k === styleEditorKind);
    });
    buildStyleConsole();
    renderStylePreview();
  }

  function renderStylePreview() {
    var preview = $('style-preview');
    if (!preview || $('style-editor').hidden) return;
    // 预览与导出使用同一入口 renderFn、同一尺寸和缩放，只将整张 SVG 缩放到面板中。
    if (!stylePreviewBox) {
      stylePreviewBox = document.createElement('div');
      stylePreviewBox.className = 'style-preview-box';
      preview.appendChild(stylePreviewBox);
    }
    var box = stylePreviewBox;
    var size = styleExportSize();
    var heading = $('style-editor').querySelector('.style-editor-title');
    var sourceTitle = styleEditorSource && styleEditorSource.kind === styleEditorKind ? styleEditorSource.title : '';
    if (heading) {
      heading.textContent = (typeof I18N !== 'undefined' && I18N.getLang() === 'en' ? 'Chart format' : '调整图像格式') + (sourceTitle ? ' · ' + sourceTitle : '');
      heading.title = heading.textContent;
    }
    box.style.width = size.width + 'px';
    box.style.height = size.height + 'px';
    var renderFn = makePreviewRender(styleEditorKind);
    if (!renderFn) return;
    try {
      styleEditorChart = renderFn(box, { exportMode: true, scale: size.scale || 1, exportW: size.width, exportH: size.height });
      fitPreviewBox(box);
    } catch (e) { T.showToast((typeof I18N !== 'undefined' && I18N.getLang() === 'en' ? 'Preview failed: ' : '预览失败：') + e.message); }
  }

  var PREVIEW_REF = {
    combined: { w: 1700, h: 1260 },
    single: { w: 1360, h: 960 },
    jv: { w: 1020, h: 840 },
    jvOverlay: { w: 1720, h: 900 }
  };

  /** V3 收尾：预览盒 fit（固定基准缩放，避免调边距/中缝时子图视觉大小来回跳动；临时隐藏滚动条防首帧 17px 抖动） */
  function fitPreviewBox(box) {
    if (!box) return;
    var pv = $('style-preview');
    var prevOverflow = pv ? pv.style.overflow : '';
    if (pv) pv.style.overflow = 'hidden';
    var maxW = pv ? Math.max(200, pv.clientWidth - 48) : 700;
    var maxH = pv ? Math.max(200, pv.clientHeight - 48) : 500;
    if (pv) pv.style.overflow = prevOverflow;
    var bw = box.offsetWidth || 0;
    var bh = box.offsetHeight || 0;
    var ref = PREVIEW_REF[styleEditorKind] || { w: bw, h: bh };
    var k = Math.min(1, maxW / Math.max(bw, ref.w), maxH / Math.max(bh, ref.h));
    if (k < 1) {
      box.style.transformOrigin = '0 0';
      box.style.transform = 'scale(' + k + ')';
      box.style.marginRight = '-' + Math.floor(bw * (1 - k)) + 'px';
      box.style.marginBottom = '-' + Math.floor(bh * (1 - k)) + 'px';
    } else {
      box.style.transform = '';
      box.style.marginRight = '';
      box.style.marginBottom = '';
    }
    var metaEl = $('style-preview-meta');
    if (metaEl && bw > 0 && bh > 0) {
      var en = typeof I18N !== 'undefined' && I18N.getLang() === 'en';
      metaEl.textContent = en
        ? ('Canvas ' + bw + ' × ' + bh + ' px · 4× PNG ' + (bw * 4) + ' × ' + (bh * 4) + ' px')
        : ('当前画布 ' + bw + ' × ' + bh + ' px · 复制 4×PNG: ' + (bw * 4) + ' × ' + (bh * 4) + ' px');
    }
  }

  function closeStyleEditor() {
    var el = $('style-editor');
    if (!el) return;
    el.hidden = true;
    if (_previewRaf) { clearTimeout(_previewRaf); _previewRaf = null; }
    document.body.style.overflow = ''; // 第二十五批：恢复背景滚动
    if (styleEditorChart) { try { styleEditorChart.dispose(); } catch (e) {} styleEditorChart = null; }
    C.saveChartStyle();
    styleEditorSource = null;
    renderAll(); // 同步页面
  }

  var _previewRaf = null;
  function schedulePreview() {
    if (_previewRaf) return;
    _previewRaf = setTimeout(function () { _previewRaf = null; renderStylePreview(); }, 16);
  }

  /* ---------- 控件工厂（支持嵌套 key，如 layout.combined.gutterPct） ---------- */
  function getNested(obj, path) {
    return path.split('.').reduce(function (o, k) { return o ? o[k] : undefined; }, obj);
  }
  function setNested(obj, path, val) {
    var parts = path.split('.');
    var o = obj;
    for (var i = 0; i < parts.length - 1; i++) o = o[parts[i]];
    o[parts[parts.length - 1]] = val;
  }

  function sliderItem(label, key, min, max, step) {
    var wrap = document.createElement('div'); wrap.className = 'sc-item';
    var lab = document.createElement('span'); lab.className = 'sc-label'; lab.textContent = label;
    var en = typeof I18N !== 'undefined' && I18N.getLang() === 'en';
    var isRot = /\.xLabelRotate$/.test(key);
    var isAutoZero = /\.(xTitleGap|yTitleGap)$/.test(key);
    if (isRot) {
      lab.title = en ? 'Rotation (-90° to +90°). 0° = horizontal; click Auto to follow condition count.' : '标签旋转角度（-90°~+90°）；0° 为水平显示；点「自动」按条件数自适应。';
    } else if (isAutoZero) {
      lab.title = en ? '0 = auto (computed from tick label width)' : '0 = 自动（按刻度标签宽度自动计算）';
    } else if (/\.(xLabelGap|yLabelGap)$/.test(key)) {
      lab.title = en ? 'Distance between axis line and tick labels (px)' : '坐标轴线与刻度标签间距（px）';
    } else if (/\.boxFillAlpha$/.test(key)) lab.title = en ? '0 = transparent; 1 = opaque' : '0 = 全透明；1 = 不透明';
    else if (/\.(boxBorderDarken|meanBorderDarken)$/.test(key)) lab.title = en ? '0 = original color' : '0 = 原色，不加深';
    else if (/Offset[XY]?$/.test(key)) lab.title = en ? '0 = no offset' : '0 = 不偏移';
    else if (/\.layout\.(pad|gutter|vgap)/.test(key)) {
      lab.title = en ? 'Direct pixel spacing (px), independent of text/label settings' : '独立控制该方向像素间距（px），不随文字/标签参数自动联动';
    } else lab.title = label;

    var cur = getNested(C.chartStyle, key);
    var condCount = (orderedCheckedConditions() || []).length;
    var autoRot = condCount > 6 ? -30 : (condCount > 3 ? -20 : 0);
    var initVal = cur == null ? (isRot ? autoRot : Number(min)) : cur;
    var val = document.createElement('span'); val.className = 'sc-value';
    function fmtVal(rawVal) {
      if (isRot) return rawVal == null ? (en ? 'Auto ' + autoRot + '°' : '自动 ' + autoRot + '°') : (rawVal + '°');
      if (isAutoZero && Number(rawVal) === 0) return en ? 'Auto' : '自动';
      return String(rawVal);
    }
    val.textContent = fmtVal(cur);
    var inp = document.createElement('input'); inp.type = 'range'; inp.min = min; inp.max = max; inp.step = step; inp.value = initVal;
    inp.setAttribute('data-style-key', key); inp.setAttribute('aria-label', label);
    var autoBtn = null;
    if (isRot) {
      inp.style.width = '84px';
      autoBtn = document.createElement('button');
      autoBtn.type = 'button';
      autoBtn.className = 'sc-mini-btn' + (cur == null ? ' active' : '');
      autoBtn.textContent = en ? 'Auto' : '自动';
      autoBtn.title = en ? 'Reset rotation to automatic' : '恢复按条件数自动旋转';
      autoBtn.addEventListener('click', function () {
        setNested(C.chartStyle, key, null);
        inp.value = autoRot;
        val.textContent = fmtVal(null);
        autoBtn.classList.add('active');
        schedulePreview();
      });
    }
    inp.addEventListener('input', function () {
      var v = parseFloat(inp.value);
      setNested(C.chartStyle, key, v);
      val.textContent = fmtVal(v);
      if (autoBtn) autoBtn.classList.remove('active');
      schedulePreview();
    });
    wrap.appendChild(lab); wrap.appendChild(inp); wrap.appendChild(val);
    if (autoBtn) wrap.appendChild(autoBtn);
    return wrap;
  }

  function checkItem(label, key) {
    var wrap = document.createElement('div'); wrap.className = 'sc-item';
    var lab = document.createElement('span'); lab.className = 'sc-label'; lab.textContent = label;
    var inp = document.createElement('input'); inp.type = 'checkbox'; inp.checked = !!getNested(C.chartStyle, key);
    inp.setAttribute('data-style-key', key); inp.setAttribute('aria-label', label);
    inp.addEventListener('change', function () {
      setNested(C.chartStyle, key, inp.checked);
      C.saveChartStyle();
      schedulePreview();
    });
    wrap.appendChild(lab); wrap.appendChild(inp);
    return wrap;
  }

  function colorItem(label, key) {
    var wrap = document.createElement('div'); wrap.className = 'sc-item';
    var lab = document.createElement('span'); lab.className = 'sc-label'; lab.textContent = label;
    var val = document.createElement('span'); val.className = 'sc-value'; val.textContent = getNested(C.chartStyle, key);
    var inp = document.createElement('input'); inp.type = 'color'; inp.value = getNested(C.chartStyle, key);
    inp.setAttribute('data-style-key', key); inp.setAttribute('aria-label', label);
    inp.addEventListener('input', function () {
      setNested(C.chartStyle, key, inp.value);
      val.textContent = inp.value;
      schedulePreview();
    });
    wrap.appendChild(lab); wrap.appendChild(inp); wrap.appendChild(val);
    return wrap;
  }

  /** 第三十七批（第三）：数字输入控件（轴范围/增量手动输入；留空=自动，null 语义） */
  function numberItem(label, key) {
    var wrap = document.createElement('div'); wrap.className = 'sc-item';
    var lab = document.createElement('span'); lab.className = 'sc-label'; lab.textContent = label;
    lab.title = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Leave empty = auto' : '留空 = 自动';
    var inp = document.createElement('input'); inp.type = 'number'; inp.step = 'any'; inp.className = 'sc-num';
    inp.setAttribute('data-style-key', key); inp.setAttribute('aria-label', label);
    inp.placeholder = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'auto' : '自动';
    inp.value = getNested(C.chartStyle, key) == null ? '' : getNested(C.chartStyle, key);
    inp.addEventListener('input', function () {
      var raw = inp.value.trim();
      var v = raw === '' ? null : parseFloat(raw);
      if (v !== null && !isFinite(v)) v = null;
      setNested(C.chartStyle, key, v);
      schedulePreview();
    });
    wrap.appendChild(lab); wrap.appendChild(inp);
    return wrap;
  }

  function selectItem(label, key, options) {
    var wrap = document.createElement('div'); wrap.className = 'sc-item';
    var lab = document.createElement('span'); lab.className = 'sc-label'; lab.textContent = label;
    var sel = document.createElement('select');
    sel.setAttribute('data-style-key', key); sel.setAttribute('aria-label', label);
    options.forEach(function (o) {
      var op = document.createElement('option');
      op.value = o; op.textContent = o;
      sel.appendChild(op);
    });
    sel.value = getNested(C.chartStyle, key);
    sel.addEventListener('change', function () {
      setNested(C.chartStyle, key, sel.value);
      schedulePreview();
    });
    wrap.appendChild(lab); wrap.appendChild(sel);
    return wrap;
  }

  var groupOpenState = {
    general: true,
    box: false,
    jv: true,
    condColors: false,
    axis: true,
    yRange: false,
    jvX: false,
    layout: true,
    palette: false
  };

  function makeScGroup(title, groupId) {
    var open = groupId && Object.prototype.hasOwnProperty.call(groupOpenState, groupId) ? !!groupOpenState[groupId] : true;
    var g = document.createElement('div');
    g.className = 'sc-group' + (open ? '' : ' collapsed');
    if (groupId) g.setAttribute('data-group-id', groupId);
    var t = document.createElement('button');
    t.type = 'button';
    t.className = 'sc-group-title';
    t.setAttribute('aria-expanded', open ? 'true' : 'false');
    var lbl = document.createElement('span'); lbl.textContent = title;
    var chv = document.createElement('span'); chv.className = 'sc-chevron'; chv.textContent = '▾';
    t.appendChild(lbl); t.appendChild(chv);
    var body = document.createElement('div');
    body.className = 'sc-group-body';
    t.addEventListener('click', function () {
      var next = g.classList.contains('collapsed');
      g.classList.toggle('collapsed', !next);
      t.setAttribute('aria-expanded', next ? 'true' : 'false');
      if (groupId) groupOpenState[groupId] = next;
    });
    g.appendChild(t);
    g.appendChild(body);
    return { root: g, body: body };
  }

  function addGroup(consoleEl, title, items, groupId) {
    var grp = makeScGroup(title, groupId);
    items.forEach(function (it) { grp.body.appendChild(it); });
    consoleEl.appendChild(grp.root);
  }

  function addPaletteGroup(consoleEl) {
    var grp = makeScGroup((typeof I18N !== 'undefined' ? I18N.t('st.palette') : '调色板'), 'palette');
    var grid = document.createElement('div'); grid.className = 'sc-palette-grid';
    Object.keys(C.PALETTES).forEach(function (name) {
      var item = document.createElement('div');
      item.className = 'sc-palette-item' + (C.chartStyle.palette === name ? ' active' : '');
      var sw = document.createElement('div'); sw.className = 'sc-palette-swatches';
      C.PALETTES[name].forEach(function (c) {
        var s = document.createElement('span'); s.style.background = c; sw.appendChild(s);
      });
      var nm = document.createElement('div'); nm.className = 'sc-palette-name'; nm.textContent = name;
      item.appendChild(sw); item.appendChild(nm);
      item.addEventListener('click', function () {
        C.chartStyle.palette = name;
        C.saveChartStyle();
        grid.querySelectorAll('.sc-palette-item').forEach(function (x) { x.classList.remove('active'); });
        item.classList.add('active');
        schedulePreview();
      });
      grid.appendChild(item);
    });
    grp.body.appendChild(grid);
    consoleEl.appendChild(grp.root);
  }

  /** 条件颜色组（第二十五批）：JV tab 显示，每个条件一个取色器，写 chartStyle.condColors[name] */
  function addCondColorGroup(consoleEl) {
    var grp = makeScGroup((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Condition colors (per-condition for JV/boxplots)' : '条件颜色（JV/箱线图按条件分别指定）', 'condColors');
    // 「按调色板重置」按钮：清空 condColors，恢复按序号取色
    var reset = document.createElement('button'); reset.type = 'button'; reset.className = 'btn btn-sm';
    reset.textContent = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? '↺ Reset to palette' : '↺ 按调色板重置'; reset.style.margin = '6px 12px';
    reset.addEventListener('click', function () {
      var scrollTop = consoleEl.scrollTop;
      C.chartStyle.condColors = Object.create(null); C.saveChartStyle(); buildStyleConsole(); consoleEl.scrollTop = scrollTop; schedulePreview(); renderAll();
    });
    grp.body.appendChild(reset);
    var conds = orderedCheckedConditions();
    conds.forEach(function (c, i) {
      var name = c.displayName || c.name;
      var cur = Object.prototype.hasOwnProperty.call(C.chartStyle.condColors, name) && typeof C.chartStyle.condColors[name] === 'string' ? C.chartStyle.condColors[name] : chartColor(i, name);
      var row = document.createElement('div'); row.className = 'sc-item';
      var lab = document.createElement('span'); lab.className = 'sc-label'; lab.textContent = name; lab.title = name;
      var inp = document.createElement('input'); inp.type = 'color'; inp.value = cur;
      inp.setAttribute('data-style-condition', name); inp.setAttribute('aria-label', name);
      inp.addEventListener('input', function () {
        C.chartStyle.condColors[name] = inp.value; C.saveChartStyle(); schedulePreview();
      });
      row.appendChild(lab); row.appendChild(inp); grp.body.appendChild(row);
    });
    consoleEl.appendChild(grp.root);
  }

  /** V2 收尾：箱体宽度联动控件（min/max 同步偏移 13%，防 min>max 反转失效） */
  function boxWidthItem(k) {
    var wrap = document.createElement('div'); wrap.className = 'sc-item';
    var lab = document.createElement('span'); lab.className = 'sc-label';
    lab.textContent = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Box width' : '箱体宽度';
    lab.title = (typeof I18N !== 'undefined' && I18N.getLang() === 'en')
      ? 'Box width (%): min/max linked; widening the box keeps both in sync'
      : '箱体宽度（百分比）：min/max 联动，拉大箱体同步变宽';
    var cur = getNested(C.chartStyle, k + '.boxWidthMin');
    var val = document.createElement('span'); val.className = 'sc-value'; val.textContent = cur;
    var inp = document.createElement('input'); inp.type = 'range';
    inp.min = 15; inp.max = 80; inp.step = 1; inp.value = cur;
    inp.setAttribute('data-style-key', k + '.boxWidthMin'); inp.setAttribute('aria-label', lab.textContent);
    inp.addEventListener('input', function () {
      var v = parseFloat(inp.value);
      setNested(C.chartStyle, k + '.boxWidthMin', v);
      setNested(C.chartStyle, k + '.boxWidthMax', Math.min(93, v + 13));
      val.textContent = v;
      schedulePreview();
    });
    wrap.appendChild(lab); wrap.appendChild(inp); wrap.appendChild(val);
    return wrap;
  }

  /** Y 轴按参数保存：合并图可切参数，单图固定为入口图的参数，避免把 Voc 范围套给 PCE。 */
  function buildYRangeItems(kind, initialKey) {
    var wrap = document.createElement('div');
    wrap.className = 'sc-item sc-item-row';
    var lab = document.createElement('span');
    lab.className = 'sc-label';
    lab.textContent = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Parameter' : '参数';
    lab.title = (typeof I18N !== 'undefined' && I18N.getLang() === 'en')
      ? 'Set an independent Y range for each parameter; leave fields empty for automatic bounds.'
      : '各参数分别设置 Y 范围，留空使用自动范围。';
    var sel = document.createElement('select');
    var NAMES = { pce: 'PCE', voc: 'Voc', jsc: 'Jsc', ff: 'FF' };
    ['pce', 'voc', 'jsc', 'ff'].forEach(function (kk) {
      var op = document.createElement('option');
      op.value = kk; op.textContent = NAMES[kk];
      sel.appendChild(op);
    });
    sel.value = initialKey || 'pce';
    if (kind === 'single') {
      lab.textContent = paramTitle(sel.value);
      lab.title = (typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Y range for this parameter only' : '只调整当前参数的 Y 轴范围';
    }
    var FIELDS = ['min', 'max', 'interval'];
    var PH = { min: '起始', max: '结束', interval: '增量' };
    var PH_EN = { min: 'Start', max: 'End', interval: 'Step' };
    var phEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en'); // i18n：合并图 Y-range 占位
    var inputs = FIELDS.map(function (f) {
      var inp = document.createElement('input');
      inp.type = 'number'; inp.step = 'any'; inp.className = 'sc-num';
      inp.placeholder = phEn ? PH_EN[f] : PH[f]; inp.style.width = '58px';
      inp.title = phEn ? 'Leave empty = auto' : '留空 = 自动';
      inp.addEventListener('input', function () {
        var key = sel.value;
        var ns = C.chartStyle[kind];
        if (!ns.yRanges) ns.yRanges = {};
        if (!ns.yRanges[key]) ns.yRanges[key] = { min: ns.yMin, max: ns.yMax, interval: ns.yInterval };
        var raw = inp.value.trim();
        var v = raw === '' ? null : parseFloat(raw);
        if (v !== null && !isFinite(v)) v = null;
        ns.yRanges[key][f] = v;
        C.saveChartStyle();
        schedulePreview();
      });
      return inp;
    });
    function syncRangeInputs() {
      var ns = C.chartStyle[kind];
      var kr = ns.yRanges && ns.yRanges[sel.value];
      inputs.forEach(function (inp, i) {
        var v = kr ? kr[FIELDS[i]] : ns[({ min: 'yMin', max: 'yMax', interval: 'yInterval' })[FIELDS[i]]];
        inp.value = v == null ? '' : v;
        inp.setAttribute('data-style-key', kind + '.yRanges.' + sel.value + '.' + FIELDS[i]);
        inp.setAttribute('aria-label', NAMES[sel.value] + ' ' + (phEn ? PH_EN[FIELDS[i]] : PH[FIELDS[i]]));
      });
    }
    sel.addEventListener('change', syncRangeInputs);
    syncRangeInputs();
    wrap.appendChild(lab);
    if (kind !== 'single') wrap.appendChild(sel);
    inputs.forEach(function (i2) { wrap.appendChild(i2); });
    return [wrap];
  }

  /** 控制台按图型分区（第二十五批）：styleEditorKind 决定组；所有参数 key = 图型命名空间点路径 */
  function buildStyleConsole() {
    var consoleEl = $('style-console');
    if (!consoleEl) return;
    consoleEl.innerHTML = '';
    var k = styleEditorKind; // 'single' | 'combined' | 'jv' | 'jvOverlay'
    var scEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en'); // i18n：格式面板组标题
    var kName = scEn
      ? ({ single: 'Single', combined: 'Combined', jv: 'JV', jvOverlay: 'JV Overlay' })[k]
      : ({ single: '单图', combined: '合并图', jv: 'JV', jvOverlay: 'JV 叠加' })[k];
    var isJvKind = k === 'jv' || k === 'jvOverlay'; // P5-4：两类 JV 共用 JV 控件组（各自命名空间）
    // 通用（当前图型命名空间）
    addGroup(consoleEl, (scEn ? 'General · ' : '通用 · ') + kName, [
      sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.xTick') : 'X 刻度字号'), k + '.xTickFontSize', 8, 28, 1),
      sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.yTick') : 'Y 刻度字号'), k + '.yTickFontSize', 8, 28, 1),
      sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.titleFs') : '标题字号'), k + '.titleFontSize', 10, 32, 1),
      checkItem((typeof I18N !== 'undefined' ? I18N.t('st.titleBold') : '标题加粗'), k + '.titleBold'),
      sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.axisW') : '边框线宽'), k + '.axisLineWidth', 0.5, 4, 0.25),
      colorItem((typeof I18N !== 'undefined' ? I18N.t('st.axisColor') : '边框颜色'), k + '.axisLineColor'),
      colorItem((typeof I18N !== 'undefined' ? I18N.t('st.tickColor') : '刻度线颜色'), k + '.tickColor'),
      colorItem((typeof I18N !== 'undefined' ? I18N.t('st.labelColor') : '标签颜色'), k + '.labelColor')
    ], 'general');
    // 箱线图（仅单图/合并图 tab）
    if (!isJvKind) {
      addGroup(consoleEl, (typeof I18N !== 'undefined' ? I18N.t('st.groupBox') : '箱线图'), [
        boxWidthItem(k), // V2 收尾：min/max 联动（原 min 单滑块 > max 固定 68 时反转失效）
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.boxFill') : '填充透明度'), k + '.boxFillAlpha', 0, 1, 0.05),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.boxW') : '描边宽度'), k + '.boxBorderWidth', 0.5, 4, 0.25),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.boxDark') : '描边加深'), k + '.boxBorderDarken', 0, 0.85, 0.05),
        checkItem((typeof I18N !== 'undefined' ? I18N.t('st.rawPts') : '原始数据点'), k + '.showRawPoints'),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.rawSize') : '数据点大小'), k + '.rawPointSize', 1, 12, 0.5),
        checkItem((typeof I18N !== 'undefined' ? I18N.t('st.meanMark') : '均值标记'), k + '.showMean'),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.meanSize') : '均值大小'), k + '.meanSize', 4, 18, 1),
        colorItem((typeof I18N !== 'undefined' ? I18N.t('st.meanColor') : '均值颜色'), k + '.meanColor'),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.meanDark') : '均值描边加深'), k + '.meanBorderDarken', 0, 0.85, 0.05)
      ], 'box');
    }
    // JV 专属（仅 jv tab）
    if (isJvKind) {
      var legXMin = k === 'jvOverlay' ? -200 : -150;
      var legXMax = k === 'jvOverlay' ? 600 : 320;
      var legXStep = k === 'jvOverlay' ? 5 : 2;
      addGroup(consoleEl, (typeof I18N !== 'undefined' ? I18N.t('st.jvGroup') : 'JV 曲线'), [
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.jvRevW') : '反扫线宽'), k + '.jvRevLineWidth', 0.5, 5, 0.25),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.jvFwdW') : '正扫线宽'), k + '.jvFwdLineWidth', 0.5, 5, 0.25),
        selectItem((typeof I18N !== 'undefined' ? I18N.t('st.jvFwdDash') : '正扫线型'), k + '.jvFwdDash', ['dashed', 'dotted', 'solid']),
        checkItem((typeof I18N !== 'undefined' ? I18N.t('st.jvRefLine') : '参考线'), k + '.jvShowRefLine'),
        checkItem((typeof I18N !== 'undefined' ? I18N.t('st.jvLegend') : '图例'), k + '.jvShowLegend'),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.jvLegendFs') : '图例字号'), k + '.jvLegendFontSize', 8, 24, 1),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.jvLegendX') : '图例水平偏移'), k + '.jvLegendOffsetX', legXMin, legXMax, legXStep),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.jvLegendY') : '图例垂直偏移'), k + '.jvLegendOffsetY', -180, 180, 2)
      ], 'jv');
      // 条件颜色：每个条件一个取色器，写 chartStyle.condColors[name]
      addCondColorGroup(consoleEl);
    }
    // 坐标轴（所有图型）
    var axisItems = [
      selectItem((typeof I18N !== 'undefined' ? I18N.t('st.axisYPos') : 'Y 标题位置'), k + '.yTitlePos', ['left', 'right'])
    ];
    if (isJvKind) {
      axisItems.unshift(
        numberItem((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Y start' : 'Y 轴起始', k + '.yMin'),
        numberItem((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Y end' : 'Y 轴结束', k + '.yMax'),
        numberItem((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Y step' : 'Y 轴增量', k + '.yInterval')
      );
    }
    if (isJvKind) {
      axisItems.push(
        selectItem((typeof I18N !== 'undefined' ? I18N.t('st.axisXPos') : 'X 标题位置'), k + '.xTitlePos', ['bottom', 'top'])
      );
    } else {
      axisItems.push(
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.xRot') : 'X 标签旋转'), k + '.xLabelRotate', -90, 90, 1)
      );
    }
    axisItems.push(
      sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.xGap') : 'X 标签间距'), k + '.xLabelGap', 0, 30, 1),
      sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.xOffset') : 'X 标签偏移'), k + '.xLabelOffset', -60, 60, 1),
      sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.yGap') : 'Y 标签间距'), k + '.yLabelGap', 0, 30, 1),
      sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.titleGapY') : 'Y 标题间距'), k + '.yTitleGap', 0, 100, 1)
    );
    if (isJvKind) {
      axisItems.push(sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.titleGapX') : 'X 标题间距'), k + '.xTitleGap', 0, 80, 1));
    }
    addGroup(consoleEl, (typeof I18N !== 'undefined' ? I18N.t('st.axisCommon') : '坐标轴') + ' · ' + kName, axisItems, 'axis');
    // V2 收尾：合并图 Y 轴按参数单独设置（4 参数范围相差大，分开调）
    if (k === 'combined') {
      addGroup(consoleEl, (typeof I18N !== 'undefined' ? I18N.t('st.axisPerKey') : '坐标轴 · 合并图按参数（单独设 Y 范围）'), buildYRangeItems(k), 'yRange');
    } else if (k === 'single') {
      addGroup(consoleEl, scEn ? 'Axes · Y range for this parameter' : '坐标轴 · 当前参数 Y 范围', buildYRangeItems(k, styleEditorSource && styleEditorSource.param), 'yRange');
    }
    // JV 额外横轴范围
    if (isJvKind) {
      addGroup(consoleEl, (typeof I18N !== 'undefined' ? I18N.t('st.axisJvX') : '坐标轴 · JV 横轴'), [
        numberItem((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'X start' : 'X 轴起始', k + '.xMin'),
        numberItem((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'X end' : 'X 轴结束', k + '.xMax'),
        numberItem((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'X step' : 'X 轴增量', k + '.xInterval')
      ], 'jvX');
    }
    function autoFitLayoutBtn(kind) {
      var wrap = document.createElement('div'); wrap.className = 'sc-item';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm sc-autofit-btn';
      btn.setAttribute('data-style-action', 'autofit-layout');
      btn.textContent = (typeof I18N !== 'undefined') ? I18N.t('st.autoFitLayout') : '✨ 自动适配边距';
      btn.title = (typeof I18N !== 'undefined') ? I18N.t('st.autoFitLayoutTitle') : '按当前字号、标签旋转和偏移一次性计算安全留白（之后保持独立不联动）';
      btn.addEventListener('click', function () {
        if (!C.computeAutoLayout) return;
        var nextLayout = C.computeAutoLayout(kind, orderedCheckedConditions(), { paramKey: styleEditorSource && styleEditorSource.param });
        if (!nextLayout) return;
        C.chartStyle[kind].layout = Object.assign({}, C.chartStyle[kind].layout || {}, nextLayout);
        C.saveChartStyle();
        var scrollTop = consoleEl.scrollTop;
        buildStyleConsole();
        consoleEl.scrollTop = scrollTop;
        schedulePreview();
      });
      wrap.appendChild(btn);
      return wrap;
    }
    // 布局（当前图型命名空间，完全解耦直接像素控制）
    if (k === 'single') {
      addGroup(consoleEl, (typeof I18N !== 'undefined' ? I18N.t('st.layoutSingle') : '布局 · 单图'), [
        autoFitLayoutBtn(k),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.padLeft') : '左留白'), k + '.layout.padLeft', 10, 200, 2),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.padRight') : '右留白'), k + '.layout.padRight', 8, 200, 2),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.padTop2') : '上留白'), k + '.layout.padTop', 4, 120, 2),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.padBottom2') : '下留白'), k + '.layout.padBottom', 12, 220, 2)
      ], 'layout');
    } else if (k === 'combined') {
      addGroup(consoleEl, (typeof I18N !== 'undefined' ? I18N.t('st.layoutComb') : '布局 · 合并图'), [
        autoFitLayoutBtn(k),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.gutter') : '中缝间距'), k + '.layout.gutter', 20, 260, 2),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.vgap') : '行距'), k + '.layout.vgap', 16, 220, 2),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.padLeft') : '左留白'), k + '.layout.padLeft', 10, 220, 2),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.padRight') : '右留白'), k + '.layout.padRight', 8, 220, 2),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.padTop') : '上留白'), k + '.layout.padTop', 4, 120, 2),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.padBottom2') : '下留白'), k + '.layout.padBottom', 12, 240, 2)
      ], 'layout');
    } else {
      addGroup(consoleEl, (typeof I18N !== 'undefined' ? I18N.t(k === 'jvOverlay' ? 'st.layoutJvOverlay' : 'st.layoutJv') : (k === 'jvOverlay' ? '布局 · JV 叠加' : '布局 · JV')), [
        autoFitLayoutBtn(k),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.padLeft') : '左留白'), k + '.layout.padLeft', 10, 180, 2),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.padRight') : '右留白'), k + '.layout.padRight', 8, 180, 2),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.padTop2') : '上留白'), k + '.layout.padTop', 8, 140, 2),
        sliderItem((typeof I18N !== 'undefined' ? I18N.t('st.padBottom2') : '下留白'), k + '.layout.padBottom', 12, 160, 2)
      ], 'layout');
    }
    // 调色板（全局，所有 tab 都显示）
    addPaletteGroup(consoleEl);
  }

    function bindEvents() {
      var styleClose = $('style-editor-close');
      if (styleClose) styleClose.addEventListener('click', closeStyleEditor);
      var styleMask = $('style-editor');
      if (styleMask) styleMask.addEventListener('click', function (e) { if (e.target === styleMask) closeStyleEditor(); });
      ['single', 'combined', 'jv', 'jvOverlay'].forEach(function (k) {
        var btn = $('style-kind-' + k);
        if (btn) btn.addEventListener('click', function () { switchStyleKind(k); });
      });
      var scCopy = $('style-copy'), scSvg = $('style-svg'), scReset = $('style-reset');
      if (scCopy) scCopy.addEventListener('click', function () {
        C.exportChartOffscreen(makePreviewRender(styleEditorKind), styleExportSize(), 'chart');
      });
      if (scSvg) scSvg.addEventListener('click', function () {
        C.exportChartOffscreen(makePreviewRender(styleEditorKind), styleExportSize(), 'chart', true);
      });
      if (scReset) scReset.addEventListener('click', function () {
        if (!confirm((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Reset all chart styles to defaults?' : '恢复所有图像格式到默认值？')) return;
        C.resetChartStyle();
        buildStyleConsole();
        renderStylePreview();
        renderAll();
      });
      if (typeof document !== 'undefined') {
        document.addEventListener('keydown', function (e) {
          if (e.key === 'Escape' && $('style-editor') && !$('style-editor').hidden) closeStyleEditor();
        });
      }
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('resize', function () {
          var editor = $('style-editor');
          if (editor && !editor.hidden && stylePreviewBox) fitPreviewBox(stylePreviewBox);
        });
      }
    }

    bindEvents();

    return {
      open: openStyleEditor,
      close: closeStyleEditor
    };
  }

  global.JVStyleEditor = { init: init };
})(typeof window !== 'undefined' ? window : globalThis);
