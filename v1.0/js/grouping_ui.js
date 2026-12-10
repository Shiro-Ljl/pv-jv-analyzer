/**
 * grouping_ui.js —— 名字分组块编辑器、手动画板与名字理解向导
 */
(function (global) {
  'use strict';

  function init(ctx) {
    var $ = ctx.$;
    var P = ctx.P;
    var T = ctx.T;
    var C = ctx.C;
    var state = ctx.state;
    var currentData = ctx.currentData;
    var replaceFileData = ctx.replaceFileData;
    var renderAll = ctx.renderAll;
    var JVMain = ctx.JVMain;
    var showGroupModal = ctx.showGroupModal;
    var saveManualMapFor = ctx.saveManualMapFor;
    var pushGroupUndo = ctx.pushGroupUndo;
    var clearGroupUndo = ctx.clearGroupUndo;
    var refreshGroupUndoBtn = ctx.refreshGroupUndoBtn;
    var undoLastApply = ctx.undoLastApply;
    var plainSplitPlan = ctx.plainSplitPlan;
    var rebuildFromRaw = ctx.rebuildFromRaw;

    /* ---------- v1.2-I2：名字分组·块编辑器（升级名称解析预览面板，spec 5.3/6） ---------- */
    var previewData = null; // { rows:[{name, blocks, roles, tplId}], mix:{state,ids} }——roles=块索引→角色
    function esc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
      });
    }
    /** 初始角色分配：块引擎推荐（cond/channel/seq/direction/ignored；sep 无角色） */
    function initBlockRoles(name) {
      var cands = P.nameBlockRoles(name);
      var roles = [];
      cands.forEach(function (r) {
        if (r.kind === 'sep') roles[r.blockIndex] = 'sep';
        else roles[r.blockIndex] = r.recommended || 'ignored';
      });
      return roles;
    }
    /** 模板级候选 parts（首行角色分配——与应用落盘 guided 规则同一来源） */
    function candidatePartsFromRow(row) {
      var parts = [];
      for (var i = 0; i < row.blocks.length; i++) {
        var role = row.roles[i];
        if (role === 'cond' || role === 'channel' || role === 'direction') {
          parts.push({ role: role, blockIndex: i, pattern: row.blocks[i].text });
        }
      }
      return parts;
    }
    function isFollowerName(nm, dataObj) {
      if (!nm) return false;
      var d = dataObj || (previewData && previewData.srcData) || currentData();
      if (d && !d.systemFollowerPrefixes && P.detectSystemFollowerPrefixes) {
        var rNames = P.getRecordNames ? P.getRecordNames(d) : d.recordNames;
        if (rNames && rNames.length) d.systemFollowerPrefixes = P.detectSystemFollowerPrefixes(rNames);
      }
      var pfx = d && d.systemFollowerPrefixes;
      if (P.isSystemFollowerName) return P.isSystemFollowerName(nm, pfx);
      return !!(P.isUnnamedSystemName && P.isUnnamedSystemName(nm));
    }

    /** 键语义 = guidedKey（越界/缺失整名回退原名）——预览与应用后完全一致（t34 ISSUE-1）
     *  t65：语义名不取纯数字键——cond 键为「纯数字」且名字不含模板结构（CH_Ref/Device——未命中任何模板的语义命名，
     *  如 '0.5 Mod'/'0.1 Mod'/'1.0 Mod'）→ 键改用完整语义名（原文原样——与解析器条件一致化，260814 型 8 卡=8 条件）。
     *  模板命中型（'25.CH_Ref(1)' 键 '25'）与系统名容器语义（isFollowerName 行不建组）不受影响。 */
    function guideCondKeyFor(name, parts) {
      if (!parts || !parts.length) return name;
      // R1：预览候选键 = 落地 guided 键同一实现（resolveConditionKey 的 guided 分支——ctx 以候选 parts 构造 guidedRule；
      // 与 guidedKey 同判据（t77：名无模板结构→整名）——预览/落地同源）
      var d = (previewData && previewData.srcData) || currentData();
      var rk = P.resolveConditionKey({ name: name }, {
        mode: 'guided',
        guidedRule: { mode: 'guided', parts: parts },
        nameManualMap: null,
        followerPrefixes: d && d.systemFollowerPrefixes
      });
      if (rk.key === null) return name; // 越界/键空 → 整名回退（预览语义，与原实现一致）
      return rk.key;
    }
    /** t37：稳定哈希（组键→0..11，同组同色） */
    function stableHash(s) {
      var str = String(s);
      var h = 5381;
      for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
      return h % 12;
    }
    function groupColor(gid) { return 'bgc-' + stableHash(gid); }
    /** t37：行级自定义？roles ≠ 初始推荐 */
    function refreshRowCustom(row) {
      if (!row || !row.baseRoles) return;
      row.custom = false;
      for (var i = 0; i < row.baseRoles.length; i++) {
        if (row.roles[i] !== row.baseRoles[i]) { row.custom = true; break; }
      }
    }
    /** t37：行条件键——行级自定义 → 行 parts 键；组操作 → 操作键；组内唯一名=1 → 该名（恒等，解析侧回退容器基线）；
     *  否则组键（=模板级键）。预览与落地 manual map 使用同一键函数（t34 教训：一致必须同源）。 */
    function rowKeyOf(ri, group) {
      var row = previewData.rows[ri];
      if (row && row.custom) return guideCondKeyFor(row.name, candidatePartsFromRow(row));
      var op = previewData.groupOps[group.key];
      if (op) {
        if (op.op === 'exclude' || op.op === 'split') return row.name; // 每名一条件（同名多条=同一条件）
        if (op.op === 'mergeAsCond') return op.newName || group.repName;
        if (op.op === 'rename') return op.newName || group.key;
      }
      if (group.uniqName) return group.uniqName; // t45：恒等（名→名）——解析器回退容器（防 '1 3.*' 类记录名拆成独立条件）
      if (group.dirGroup) return row.name; // t45：方向记录组（名全含 Reverse/Forward）→ 每名恒等 → 解析回退容器（并入容器条件）
      return group.key;
    }
    /** t37：组操作下该组的条件贡献数（split/exclude=组内唯一名数；mergeAsCond/rename=1；merge/默认=成员行键 distinct） */
    function groupCondCount(g) {
      if (!g.members.length) return 0;
      var op = previewData.groupOps[g.key];
      if (op && (op.op === 'exclude' || op.op === 'split')) {
        var names = Object.create(null), n0 = 0;
        g.members.forEach(function (ri) {
          var nm = previewData.rows[ri].name;
          if (!names[nm]) { names[nm] = true; n0++; }
        });
        return n0;
      }
      if (op && (op.op === 'mergeAsCond' || op.op === 'rename')) return 1;
      var seen = Object.create(null), n = 0;
      g.members.forEach(function (ri) {
        var k = rowKeyOf(ri, g);
        // t45：键=行名且行名含方向词（Reverse/Forward→方向记录）→ 解析侧回退容器并入（不独立成条件）→ 预览同步不计
        if (k === previewData.rows[ri].name && /\b(Reverse|Forward)\b/i.test(k)) return;
        if (!seen[k]) { seen[k] = true; n++; }
      });
      return n;
    }
    function groupsViewCount() {
      var n = 0;
      (previewData.groups || []).forEach(function (g) { n += groupCondCount(g); });
      return n;
    }
    /** 即时分组预览（模板级候选 parts）→ 组数组 [{key,count,members,repName,color,singleTpl}] */
    function computeGroups() {
      var parts = candidatePartsFromRow(previewData.rows[0]);
      var groups = Object.create(null);
      var order = [];
      previewData.rows.forEach(function (row, ri) {
        // t105：系列成员行（memberOf——拆分数据源）不单独建组
        if (row.memberOf) return;
        // t55：仪器系统名（未命名记录，与解析器容器语义一致）→ 归属最近命名组（前置无命名组则跳过不建组）
        if (isFollowerName(row.name)) {
          if (order.length) {
            var lastK = order[order.length - 1];
            groups[lastK].count++;
            groups[lastK].devCount += row.devN; // t87：跟随器计入总器件（行 devN——普通行=1）
            groups[lastK].members.push(ri);
          }
          return;
        }
        var k = guideCondKeyFor(row.name, parts);
        if (!groups[k]) {
          groups[k] = { key: k, count: 0, devCount: 0, members: [], repName: row.name, color: groupColor(k), singleTpl: true, srcNames: row.srcNames || null, memRowIdxs: (row.memRowIdxs || []).slice() }; // t105：系列成员快照透传（拆分源）
          order.push(k);
        }
        groups[k].count++;
        groups[k].devCount += row.devN; // t87：命名行计入条件器件数（应用态行=完整条件器件数；普通行=1）
        groups[k].members.push(ri);
      });
      var out = order.map(function (k) { return groups[k]; });
      // t49：显式按组内首个记录出现序号排序（文件/测试顺序——防组哈希/键序错乱）
      out.sort(function (a, b) { return a.members[0] - b.members[0]; });
      // t37：组内模板状态（single → 「套用当前模板」；mix/none → 「逐条」）
      out.forEach(function (g) {
        var un = Object.create(null), cnt = 0, name0 = null, allDir = true; // t45：唯一名=1 → uniqName；全方向名 → dirGroup
        g.members.forEach(function (ri) {
          var nm = previewData.rows[ri].name;
          if (!un[nm]) { un[nm] = true; cnt++; name0 = nm; }
          if (!/\b(Reverse|Forward)\b/i.test(nm)) allDir = false;
        });
        g.uniqName = (cnt === 1) ? name0 : null;
        g.dirGroup = allDir && cnt >= 2; // 方向记录组（Reverse/Forward 两名字同模板键）——行级恒等（防拆独立条件）
        if (g.count < 2) return;
        g.singleTpl = P.detectNameTemplateMix(g.members.map(function (ri) { return previewData.rows[ri].name; })).state === 'single';
      });
      previewData.groups = out;
      previewData.rowGroup = [];
      out.forEach(function (g) {
        g.members.forEach(function (ri) { previewData.rowGroup[ri] = g; });
      });
      return out;
    }
    var ROLE_LABEL = { cond: 'nameBlocks.cond', channel: 'nameBlocks.channel', seq: 'nameBlocks.seq', direction: 'nameBlocks.direction', ignored: 'nameBlocks.ignored', auto: 'nameBlocks.auto' };
    /** t93：系列归并——同主体系列组卡合并（31-1/2/3/4→组名 31；主体≥2 组才触发——单组/异主体不误并）
     *  t95：主体组（自身 core=null 如 '41'）纳入成员集——41+41-2（单子成员）时也触发（否则 41-2 残留独立）
     *  t99：主体判定=共享 P.seriesTailCore（候选弹窗/系列归并/落地统一判据） */
    function seriesMerge() {
      var groups = computeGroups();
      var byCore = Object.create(null), order = [];
      groups.forEach(function (g) {
        var core = P.seriesTailCore(g.key);
        if (!core) return;
        if (!byCore[core]) { byCore[core] = []; order.push(core); }
        if (byCore[core].indexOf(g.key) < 0) byCore[core].push(g.key);
      });
      // 主体组加入（keys 中存在主体——41 组被 41-2 剥离指向）
      groups.forEach(function (g) {
        var base = String(g.key).replace(/\.CH_Ref\(\d+\)|\.Device\(\d+\)\s*$/g, '').trim();
        if (byCore[base] && byCore[base].indexOf(g.key) < 0) byCore[base].push(g.key);
      });
      var hit = 0;
      order.forEach(function (core) {
        var keys = byCore[core];
        if (keys.length < 2) return; // 单组不动（不误并）
        keys.forEach(function (k) {
          if (previewData.groupOps[k]) return; // 已有操作保留（不覆盖）
          previewData.groupOps[k] = { op: 'mergeAsCond', newName: core };
        });
        hit++;
      });
      if (hit) renderBlockEditor();
      return hit;
    }
    function roleLabel(r) {
      var key = ROLE_LABEL[r] || (r === 'sep' ? '' : r);
      if (!key) return '';
      return (typeof I18N !== 'undefined') ? I18N.t(key) : key;
    }
    function showNamePreview(data) {
      var m = $('name-preview-modal');
      var body = $('name-preview-body');
      if (!m || !body) return;
      if (!m.hidden) return; // ISSUE-1（t22）：弹窗已开则不重建——保留用户未提交编辑
      var pv = data && data.namePreview;
      // t95：无 namePreview 但 conditions 为事实源（导入合并绘制数据等）→ 也打开（下方 fallback 重建）；两源皆空才返回
      if ((!pv || !pv.length) && (!data.conditions || !data.conditions.length)) return;
      // t85：应用后（合并态）重开画板——基于当前 data.conditions 重建预览行（组卡=应用后分组，不再显示合并前原始分类）；
      // 恢复原始分组后（state.groupApplied=false）回到原始 namePreview
      if (state.groupSeriesSnap && data.conditions && data.conditions.length) {
        // t105/t107：series 态重建优先（t85 的 manual 反查是记录名级——不适用于系列合并；成员行/memRowIdxs 缺失则拆分失效）
        var snapS = state.groupSeriesSnap;
        pv = [];
        data.conditions.forEach(function (c) {
          var mems = snapS[c.name] || null;
          var row = { name: c.name, tplId: null, key: c.name, ch: '', dir: '', devN: c.devices.length, srcNames: null, memRowIdxs: [] };
          pv.push(row);
          if (mems && mems.length) {
            row.srcNames = mems.map(function (m) { return m.name; });
            mems.forEach(function (m) {
              row.memRowIdxs.push(pv.length);
              pv.push({ name: m.name, tplId: null, key: m.name, ch: '', dir: '', devN: m.devN, srcNames: null, memberOf: c.name });
            });
          }
        });
      } else if (state.groupApplied && data.conditions && data.conditions.length) {
        // t87：重建行附带 devN（条件器件数——卡 ×N 显示成员+跟随器总器件）与 srcNames（来源成员名——合并明细展开）
        var snap = state.groupRulesSnapshot && state.groupRulesSnapshot.manual;
        pv = [];
        data.conditions.forEach(function (c) {
          var row = { name: c.name, tplId: null, key: c.name, ch: '', dir: '', devN: c.devices.length, srcNames: null, memRowIdxs: [] };
          if (data.plainFixed) {
            // R10：合并来源（器件记录级 srcCond）只对「真合并产物」展示与还原（plainMerged=块跨 ≥2 个原始条件）；
            //   拆出来的块条件是单块单源 → 不建成员行（否则会多出无意义的拆分按钮）
            var bySrc = Object.create(null), order = [];
            if (c.plainMerged) {
              c.devices.forEach(function (d) {
                if (!d.srcCond) return;
                if (!bySrc[d.srcCond]) { bySrc[d.srcCond] = 0; order.push(d.srcCond); }
                bySrc[d.srcCond]++;
              });
              if (order.length) row.srcNames = order.slice();
            }
            pv.push(row);
            order.forEach(function (src) {
              row.memRowIdxs.push(pv.length);
              pv.push({ name: src, tplId: null, key: src, ch: '', dir: '', devN: bySrc[src], srcNames: null, memberOf: c.name });
            });
            return;
          }
          if (snap) {
            // R10 修复：身份条目（名→同名）不是合并来源——否则未参与合并的条件也会显示「⛓ 拆分」（用户实测反馈）
            var keys = Object.keys(snap).filter(function (k) { return snap[k] === c.name && k !== c.name; });
            if (keys.length) row.srcNames = keys;
          }
          pv.push(row);
        });
      } else if ((!pv || !pv.length) && data.conditions && data.conditions.length) {
        // t95：无 namePreview 的事实源（导入合并绘制数据 mergeData 产物等）→ 依当前条件重建（分组面板=合并后条件集，非原始全部）
        // t105：系列合并快照——主体行带 srcNames/memRowIdxs（成员条件行——拆分数据源）；成员行带 memberOf（不单独建组）
        var snapS = state.groupSeriesSnap || null;
        pv = [];
        data.conditions.forEach(function (c) {
          var mems = (snapS && snapS[c.name]) ? snapS[c.name] : null;
          var row = { name: c.name, tplId: null, key: c.name, ch: '', dir: '', devN: c.devices.length, srcNames: null, memRowIdxs: [] };
          pv.push(row);
          if (mems && mems.length) {
            row.srcNames = mems.map(function (m) { return m.name; });
            mems.forEach(function (m) {
              row.memRowIdxs.push(pv.length);
              pv.push({ name: m.name, tplId: null, key: m.name, ch: '', dir: '', devN: m.devN, srcNames: null, memberOf: c.name });
            });
          }
        });
      }
      // R10：宽表条件行附带「块清单」（画板卡内可直接按块拆分，不必再跑左栏；成员行跳过）
      //  注：行上的 row.blocks 是名字积木（P.splitNameBlocks），与这里的位置块清单是两件事，故用 plainBlocks
      if (data.plainFixed && data.conditions && data.conditions.length) {
        var pbByName = Object.create(null);
        data.conditions.forEach(function (c) { if (c.plainBlocks) pbByName[c.name] = c.plainBlocks; });
        pv.forEach(function (row) { if (!row.memberOf && pbByName[row.name]) row.plainBlocks = pbByName[row.name]; });
      }
      var mix = P.detectNameTemplateMix(pv.map(function (p) { return p.name; }));
      previewData = { rows: pv.slice(), mix: mix, srcData: data }; // t61④：源数据引用（应用后立即重算）
      previewData.rows.forEach(function (row) {
        row.blocks = P.splitNameBlocks(row.name);
        row.roles = initBlockRoles(row.name);
        row.baseRoles = row.roles.slice(); // t37：行级自定义检测基线（初始推荐）
        row.custom = false;
        // t87：行器件数（应用态重建行带条件器件数——卡 ×N 显示成员+跟随器总器件；普通行=1 行语义）；srcNames 保留（来源明细）
        if (row.devN === undefined) row.devN = 1;
      });
      previewData.groups = [];        // t37：组卡数组（computeGroups 填充）
      previewData.rowGroup = [];      // t37：行 → 基础组
      previewData.groupOps = Object.create(null);      // t37：组操作 {组键: {op,newName?}}（组级确认）
      previewData.selGid = null;      // t37：点选组（成员高亮/展开）
      previewData.menuGid = null;     // t37：更多菜单展开的组
      previewData.renameGid = null;   // t37：重命名输入展开的组
      previewData.boardView = 'manual'; // t39：视图（手动分组画板=默认（用户 9.5 反馈），自动分组可切换）
      previewData.board = null;       // t39：手动画板状态（首次切换手动视图时初始化）
      renderBlockEditor();
      m.hidden = false;
    }
    function shorten(s, n) {
      var str = String(s);
      return str.length > n ? str.slice(0, n - 1) + '…' : str;
    }
    /** t37：组卡内更多菜单（合并为条件/保持分开/重命名组/应用规则到全部） */
    function bgMenuHtml(g) {
      var t = function (k) { return (typeof I18N !== 'undefined') ? I18N.t(k) : k; };
      return '<span class="bg-menu">' +
        '<button type="button" class="bg-cbtn" data-op="mergeAsCond" data-gid="' + esc(g.key) + '">' + esc(t('bg.mergeAsCond')) + '</button>' +
        '<button type="button" class="bg-cbtn" data-op="split" data-gid="' + esc(g.key) + '">' + esc(t('bg.keepSplit')) + '</button>' +
        '<button type="button" class="bg-cbtn" data-op="rename" data-gid="' + esc(g.key) + '">' + esc(t('bg.rename')) + '</button>' +
        '<button type="button" class="bg-cbtn" data-op="applyAll" data-gid="' + esc(g.key) + '">' + esc(t('bg.applyAll')) + '</button>' +
        (previewData.groupOps[g.key]
          ? '<button type="button" class="bg-cbtn" data-op="restoreGroup" data-gid="' + esc(g.key) + '">' + esc(t('bg.restoreGroup')) + '</button>' // t95：单组复原（取消该组操作——还原为原成员组）
          : '') + '</span>';
    }
    function bgRenameHtml(g, op) {
      var t = function (k) { return (typeof I18N !== 'undefined') ? I18N.t(k) : k; };
      return '<span class="bg-renamerow"><input type="text" class="bg-renamein" data-gid="' + esc(g.key) + '" placeholder="' + esc(t('bg.newName')) + '" value="' + esc((op && op.newName) || g.repName) + '">' +
        '<button type="button" class="bg-cbtn" data-op="renameOk" data-gid="' + esc(g.key) + '">' + esc(t('bg.confirm')) + '</button></span>';
    }
    function bgMembersHtml(g) {
      var t = function (k) { return (typeof I18N !== 'undefined') ? I18N.t(k) : k; };
      var html = '<span class="bg-members"><b>' + esc(shorten(g.key, 40)) + '</b> · ' + esc(t('bg.members')) + ' (' + g.count + '): ';
      var shown = false;
      g.members.forEach(function (ri, i) {
        var row = previewData.rows[ri];
        // t87：合并态重开（应用后）——来源成员名（srcNames）展开显示（合并明细不丢失）
        var names = (row && row.srcNames && row.srcNames.length) ? row.srcNames : [row ? row.name : ''];
        names.forEach(function (nm) {
          if (shown) html += ' · ';
          html += esc(nm);
          shown = true;
        });
      });
      if (!shown) html += esc(g.repName || '');
      return html + '</span>';
    }
    /* ---------- t39：手动分组画板（spec 13 追加：第二视图，兜底用） ---------- */
    function nbT(k) { return (typeof I18N !== 'undefined') ? I18N.t(k) : k; }
    function nbBaseCards() {
      return computeGroups().map(function (g) {
        return { key: g.key, repName: g.repName, color: g.color, ri: g.members.slice(), grouped: true, sel: false, uniqName: g.uniqName, dirGroup: g.dirGroup, devCount: g.devCount, srcNames: g.srcNames, memRowIdxs: g.memRowIdxs }; // t45：带 uniqName/dirGroup（恒等键回退容器）；t87：devCount（成员+跟随器总器件）；t105：srcNames/memRowIdxs（系列成员拆分源）
      });
    }
    function nbInitBoard() {
      var cards = nbBaseCards();
      previewData.board = { cards: cards, undo: [], history: [], search: '', onlyUn: false, groupName: '', persist: false, initSig: JSON.stringify(cards) }; // t69：密度切换已删（仅常规 155px 单档）；t115：history=条目化操作日志（审计）
    }
    function nbDirty() { return previewData.board && JSON.stringify(previewData.board.cards) !== previewData.board.initSig; }
    /** t115：条目化撤销栈——每操作一条 {type,target,members,expect}（审计）+ 快照（逆操作回放）
     *  type: 'group'(合并) | 'split'(拆分) | 'remove'(移出)；撤销=栈内快照回退 + history.pop（仅撤销，无重做） */
    function nbPushUndo(type, meta) {
      if (!previewData.board) return;
      previewData.board.undo.push(JSON.stringify(previewData.board.cards));
      var h = meta || {};
      previewData.board.history.push({ type: type || 'op', target: h.target || '', members: (h.members || []).slice(0, 8), expect: h.expect || '', at: Date.now() });
      if (previewData.board.undo.length > 20) { previewData.board.undo.shift(); previewData.board.history.shift(); }
    }
    function nbVisible(card) {
      var b = previewData.board;
      if (b.search && card.repName.toLowerCase().indexOf(b.search.toLowerCase()) < 0) return false;
      if (b.onlyUn && card.grouped) return false;
      return true;
    }
    /** R10：卡片若对应「宽表容器条件」（顺序切组出、多于 1 块、非合并产物）→ 返回其块清单，否则 null */
    function nbCardContainerBlocks(card) {
      if (!card || !card.grouped) return null;
      for (var i = 0; i < card.ri.length; i++) {
        var row = previewData.rows[card.ri[i]];
        if (row && row.plainBlocks && row.plainBlocks.length > 1) return row.plainBlocks;
      }
      return null;
    }
    /* ---------- t117：合并链（逐步拆分）——「每一步合并后的成员集合」（叶子名，累积去重保序） ---------- */
    /** t117：深拷贝（链/步骤；ES5 无 structuredClone——JSON 往返，与 plainMap 同款） */
    function nbStepsCopy(x) { return x ? JSON.parse(JSON.stringify(x)) : null; }
    /* R10-1 修：链步对象化——每步 = { name: 本步组名, members: 成员叶名（累积保序） }。
     *   旧格式（纯数组）没有组名：历史存档（__SAVED__/旧产物）读入时归一化为 { name: null }，
     *   末步可在读到条件名时回填（链键即条件名 = 该步组名）。
     *   为什么必须存组名：「名主退出」（组名 = 被退出成员名）时，退出后余卡/余下条件要改回上一步组名——
     *   不存组名就只能保持原名，两张同名卡/同名条件在装配层「同名 = 同条件」原地并回 = 静默 no-op。 */
    function nbStepOf(st) {
      if (!st) return null;
      if (Object.prototype.toString.call(st) === '[object Array]') return { name: null, members: st.slice() };
      return {
        name: (typeof st.name === 'string' && st.name) ? st.name : null,
        members: (st.members && st.members.length) ? st.members.slice() : []
      };
    }
    /** R10-1：链归一化（数组 → 步对象；对象原样浅拷）——所有读链入口统一走这里 */
    function nbStepsNorm(ch) {
      var out = [];
      (ch || []).forEach(function (st) { var o = nbStepOf(st); if (o) out.push(o); });
      return out;
    }
    /** R10-1：取某一步的成员叶名（兼容旧数组格式） */
    function nbStepMembers(st) { var o = nbStepOf(st); return o ? o.members : []; }
    /** t117：卡的叶子名数组（保序去重）——有 mergeSteps → 用最后一步；
     *  否则遍历 card.ri：行有 memRowIdxs（已合并条件的成员行）→ 先自身行名，再各成员行名；普通行 → 行名。
     *  （宽表里 rows[ri].name 就是条件名；标准格式里是记录名——两种都能用） */
    function nbCardLeaves(card) {
      if (!card) return [];
      if (card.mergeSteps && card.mergeSteps.length) return nbStepMembers(card.mergeSteps[card.mergeSteps.length - 1]);
      /* R10-1 修：已应用（数据级）卡——先按卡名查当前数据条件的「叶子名集合」。
       *   标准格式的器件记录是系统名（不打 srcCond），成员集合只能由名称级决策反查；
       *   不取这个口径，跨应用累积的链在第二轮回退成「只剩最后一次合并」的 1 步链（随后被校验判死）。 */
      var mem = nbCondLeafNames(card.key || card.repName || nbDefaultName(card));
      if (mem && mem.length) return mem;
      var out = [], seen = Object.create(null);
      function push(nm) {
        if (!nm || seen[nm]) return;
        seen[nm] = true; out.push(nm);
      }
      (card.ri || []).forEach(function (ri) {
        var row = previewData.rows[ri];
        if (!row) return;
        if (row.memRowIdxs && row.memRowIdxs.length) {
          push(row.name);
          row.memRowIdxs.forEach(function (mi) {
            var mr = previewData.rows[mi];
            if (mr) push(mr.name);
          });
        } else push(row.name);
      });
      return out;
    }
    /** t117：链的最后一步相比前一步多出的名字（= 这一次合并并进来的条件；保序去重） */
    function nbChainDetach(last, prev) {
      var out = [];
      (last || []).forEach(function (nm) { if ((prev || []).indexOf(nm) < 0 && out.indexOf(nm) < 0) out.push(nm); });
      return out;
    }
    /** t117：条件当前实际成员集合（自身名 + 器件来源条件名；顺序无关）
     *  R10-1 修：标准格式（非宽表）的器件记录是系统名——applyRebuildCurrent 的 srcCond 标注会跳过它们，
     *  成员集合永远只有自身名 → 合并链在 apply 当场被 nbPruneChain 误杀。故此处补「名称级决策反查」：
     *  名称映射里值为本条件名的键 = 并入本条件的来源记录名（= 链里存的叶子名口径）。
     *  仅对非宽表数据生效（宽表有 srcCond 定位口径，且其键空间不同，不掺和）。 */
    function nbMembersOfCond(data, c) {
      var s = Object.create(null); s[c.name] = true;
      (c.devices || []).forEach(function (d) { if (d.srcCond) s[d.srcCond] = true; });
      if (data && !data.plainFixed) {
        var mm = (P.getNameManualMap ? P.getNameManualMap() : null);
        if (mm) {
          Object.keys(mm).forEach(function (k) {
            if (mm[k] === c.name && !isFollowerName(k, data)) s[k] = true;
          });
        }
      }
      return Object.keys(s);
    }
    /** R10-1：已应用条件的「叶子名集合」（累积链用——必须只含真来源记录名）。
     *  与 nbMembersOfCond 的差别：**自身名只在它本身就是一条来源记录名（名称映射的键）时才算成员**。
     *  名主合并（组名=成员名）→ 自身名是键 → 计入；新组名合并（组名 ∉ 成员名）→ 自身名是组名，
     *  计进去会把「上一轮组名」混进链尾，下一轮校验必然对不上（链被误杀、跨应用累积断掉）。 */
    function nbCondLeafNames(nm) {
      var cur = currentData();
      if (!cur || !nm) return null;
      var cond = null;
      (cur.conditions || []).forEach(function (c) { if (c.name === nm) cond = c; });
      if (!cond) return null;
      var isSys = function (k) { return isFollowerName(k, cur); };
      var out = [], seen = Object.create(null);
      function push(k) { if (k && !seen[k]) { seen[k] = true; out.push(k); } }
      var mm = (P.getNameManualMap ? P.getNameManualMap() : null);
      if (cur.plainFixed) {
        /* 宽表：自身名只在它本身就是一条来源条件名（名称映射的键）时才算成员——与标准格式分支同判据。
         *  C-1 修：旧实现无条件 push(nm)，于是「新组名合并」在第二轮合并时把上一轮组名混进链尾
         *  （叶子 = [上一轮组名, 成员…]），apply 时 nbChainTailOk 双分支皆不匹配 → nbPruneChain 整链误杀，
         *  宽表「合并→应用→再合并→应用」的跨应用逐步退出失效。名主链（组名=成员条件名）仍是映射键 → 照旧计入。 */
        if (mm && mm[nm] !== undefined) push(nm);
        (cond.devices || []).forEach(function (d) { if (d.srcCond && !isSys(d.srcCond)) push(d.srcCond); });
      } else {
        /* 标准格式：器件记录是系统名（无 srcCond），成员只能由名称级决策反查；
         *  自身名只在它本身就是一条来源记录名（映射的键）时才算成员——
         *  新组名合并（组名 ∉ 成员名）时自身名是「组名」，计进去会把上一轮组名混进链尾。 */
        if (mm && mm[nm] !== undefined) push(nm);
        if (mm) Object.keys(mm).forEach(function (k) { if (mm[k] === nm && !isSys(k)) push(k); });
        (cond.devices || []).forEach(function (d) { if (d.srcCond && !isSys(d.srcCond)) push(d.srcCond); });
      }
      if (!out.length) push(nm); // 无来源信息（未应用/无映射）→ 自身名
      return out;
    }
    /** t117：名字集合相等（顺序无关——链尾与条件成员的一致性判据） */
    function nbSameNameSet(a, b) {
      if (!a || !b || a.length !== b.length) return false;
      var s = Object.create(null), i;
      for (i = 0; i < a.length; i++) s[a[i]] = (s[a[i]] || 0) + 1;
      for (i = 0; i < b.length; i++) { if (!s[b[i]]) return false; s[b[i]]--; }
      return true;
    }
    /** R10-1 修（缺口 3）：链尾合法性判据放宽为二选一——
     *  ① 链尾 == 条件成员集合（组名本身是成员之一：名主合并）；
     *  ② 链尾 == 成员集合去掉条件自身名（新组名合并：组名不是成员，故成员集合多出自身名）。
     *  旧判据只认 ①，于是「新组名合并」的链在 apply 当场必被误杀（nbMembersOfCond 恒含自身名）。 */
    function nbChainTailOk(data, cond, tail) {
      var mem = nbMembersOfCond(data, cond);
      if (nbSameNameSet(tail, mem)) return true;
      var own = mem.indexOf(cond.name);
      if (own < 0) return false;
      mem = mem.slice(); mem.splice(own, 1);
      return nbSameNameSet(tail, mem);
    }
    /** t117：按名读数据对象上的合并链（脏链自清：条件不存在/成员与链尾不一致 → delete 并当无链）
     *  链按条件名存——条件被平铺还原或改名后旧链会串，故使用前一律校验 */
    function nbChainOf(data, name) {
      if (!data || !data.mergeChain || !name) return null;
      var ch = data.mergeChain[name];
      if (!ch || !ch.length) { if (ch !== undefined) delete data.mergeChain[name]; return null; }
      var cond = null;
      (data.conditions || []).forEach(function (c) { if (c.name === name) cond = c; });
      var steps = nbStepsNorm(ch);
      if (!steps.length) { delete data.mergeChain[name]; return null; }
      // R10-1：旧格式（无组名）末步组名 = 链键 = 条件名（链按条件名存，末步就是造出该条件的那一步）
      if (!steps[steps.length - 1].name) steps[steps.length - 1].name = name;
      if (!cond || !nbChainTailOk(data, cond, steps[steps.length - 1].members)) { delete data.mergeChain[name]; return null; }
      return steps;
    }
    /** t117：重算后清理失效链（平铺还原/改名后旧链不留——避免下次合并把旧成员算进来） */
    function nbPruneChain(data) {
      if (!data || !data.mergeChain) return;
      Object.keys(data.mergeChain).forEach(function (k) { nbChainOf(data, k); });
      if (!Object.keys(data.mergeChain).length) data.mergeChain = null;
    }
    /** t117：卡内「行名 = 叶子名」的行（逐步退出时可直接搬走的行） */
    function nbLeafRows(card, nm) {
      var out = [];
      (card.ri || []).forEach(function (ri) {
        var row = previewData.rows[ri];
        if (row && row.name === nm) out.push(ri);
      });
      return out;
    }
    /** t117：本次要退出的名字是否都能在卡内定位到行（定位不到 → 不做画板级逐步退出，交回平铺分支） */
    function nbStepRowsOk(card, detach) {
      for (var i = 0; i < detach.length; i++) { if (!nbLeafRows(card, detach[i]).length) return false; }
      return true;
    }
    /** t117：叶子名 → 器件数（画板基础卡口径——拆出的独立卡 ×N 与来源卡一致） */
    function nbLeafDevCount(nm) {
      var dev = null;
      (nbBaseCards() || []).forEach(function (c) {
        if (dev !== null) return;
        if (c.key === nm || c.repName === nm || nbDefaultName(c) === nm) dev = (c.devCount !== undefined ? c.devCount : c.ri.length);
      });
      return dev;
    }
    /** t117：卡自身的合并链（画板内未应用的合并）——>=2 步且退出名可在卡内定位才可逐步退出 */
    function nbCardChain(card) {
      if (!card || !card.mergeSteps || card.mergeSteps.length < 2) return null;
      var steps = nbStepsNorm(nbStepsCopy(card.mergeSteps));
      if (steps.length < 2) return null;
      var last = steps[steps.length - 1], prev = steps[steps.length - 2];
      var det = nbChainDetach(last.members, prev.members);
      if (!det.length || !nbStepRowsOk(card, det)) return null;
      var cn = card.key || card.repName || nbDefaultName(card);
      /* R10-1 修（缺口 2·画板级）：退出名=卡名（组名就是被退出的成员名）且上一步没存组名（旧格式链）→
       *  余卡无处改名，两张同名卡应用时并回原状（静默 no-op）→ 交回平铺分支（真实变化）。 */
      if (!prev.name && det.indexOf(cn) >= 0) return null;
      return { name: cn, steps: steps };
    }
    /** t117：卡对应的数据级合并链（按应用键/条件名查——已应用的条件；脏链在 nbChainOf 内自清） */
    function nbDataChain(card) {
      var cur = currentData();
      if (!cur || !cur.mergeChain) return null;
      var cands = [];
      function push(v) { if (v && cands.indexOf(v) < 0) cands.push(v); }
      push(card.key); push(card.repName); push(nbDefaultName(card));
      (card.ri || []).forEach(function (ri) { push(boardKeyFor(card, ri)); });
      for (var i = 0; i < cands.length; i++) {
        var ch = nbChainOf(cur, cands[i]);
        if (!ch || !ch.length) continue;
        if (ch.length >= 2) {
          var last = ch[ch.length - 1], prev = ch[ch.length - 2];
          var det = nbChainDetach(last.members, prev.members);
          /* R10-1 修（缺口 2·数据级）：退出名=条件名且上一步没存组名（旧格式链）→
           *  映射恒等、重算零变化（假 toast）→ 交回平铺分支。 */
          if (!prev.name && det.indexOf(cands[i]) >= 0) continue;
        }
        return { name: cands[i], steps: ch };
      }
      return null;
    }
    /** R10-1：按「卡名 / 卡叶子集合」反查已落盘链。
     *  分次「合并 → 应用」时链键 = 上一轮的组名：新组名合并（本轮组名 ≠ 上一轮组名）时，
     *  只按本轮组名查不到链，跨应用累积会断（退化成 1 步链 → 逐步退出的语义丢失）。 */
    function nbChainSeedOf(card) {
      var cur = currentData();
      if (!cur || !cur.mergeChain || !card) return null;
      var leaves = nbCardLeaves(card);
      var names = [card.key, card.repName, nbDefaultName(card)];
      var i, ch;
      for (i = 0; i < names.length; i++) {
        ch = names[i] ? nbChainOf(cur, names[i]) : null;
        if (ch && ch.length && nbSameNameSet(leaves, ch[ch.length - 1].members)) return ch;
      }
      var keys = Object.keys(cur.mergeChain); // 快照遍历（nbChainOf 会就地删脏链）
      for (i = 0; i < keys.length; i++) {
        ch = nbChainOf(cur, keys[i]);
        if (ch && ch.length && nbSameNameSet(leaves, ch[ch.length - 1].members)) return ch;
      }
      return null;
    }
    /** N8 修：应用态下的「记录名 → 当前条件名」翻译表。
     *  背景：应用后画板行是**条件名**口径（showNamePreview 的 applied 分支），而 parser 的 manual 映射
     *  按**记录名**取键（激活判据还是「全记录命中」）。两层之间原本靠上一轮快照
     *  （state.groupRulesSnapshot.manual，键=记录名）翻译（main.js 的 t91 链式累计）。
     *  guided 兜底「无改动点应用」会把 manual 清空、且**首次应用本就没有 manual** → 快照为 null →
     *  无翻译源 → 本轮 bm 的键（条件名）在 parser 侧一个都命不中 → manual 不激活 →
     *  合并静默丢失（画板显示合并成功、假「已应用」toast、重算回默认分组、链不落盘）。
     *  故快照缺失时直接用**当前数据**反查同一张表：
     *    器件取位 fwdPos/revPos → namePreview[pos].name（与 applyRebuildCurrent 来源标注同一口径）；
     *    系统名记录（跟随器）按恒等回填——parser 侧「恒等 + 有方向」回退容器语义（并入最近命名条件），
     *    与 applyPreview 手工路径写恒等映射完全同款，故同名系统记录不会被拽进某一个条件。
     *  仅标准格式（有 namePreview）有效；宽表 namePreview=null、且其键空间本就是条件名，不受影响。 */
    function nbPrevMapOfData(d) {
      if (!d || d.plainFixed || !d.conditions || !d.conditions.length) return null;
      var recordNames = P.getRecordNames(d);
      if (!recordNames.length) return null;
      var out = Object.create(null), n = 0;
      d.conditions.forEach(function (c) {
        (c.devices || []).forEach(function (dev) {
          var poss = [dev.fwdPos, dev.revPos];
          poss.forEach(function (pos) {
            var nm = pos >= 0 ? recordNames[pos] : null;
            if (!nm || out[nm] !== undefined) return;
            out[nm] = isFollowerName(nm, d) ? nm : c.name;
            n++;
          });
        });
      });
      return n ? out : null;
    }
    /** R10c：卡片拆分口径（分层，唯一判定源——按钮显隐/提示文案/实际执行共用）：
     *  chain=退出最后一次合并（合并链 ≥2 步，逐步拆分）｜members=还原成员条件（合并卡，只降一层）｜
     *  blocks=拆成块条件（通道级，单行容器卡）｜rows=按行还原
     *  返回 null = 不可拆。合并卡优先走 members——否则「只拆其中一行、其它行消失」。 */
    function nbSplitInfo(card) {
      if (!card || !card.grouped) return null;
      var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
      /* t117：有链且 ≥2 步 → 逐步退出（画板内链优先于已落盘链）；1 步或无链 → 既有分档 */
      var cch = nbCardChain(card) || nbDataChain(card);
      if (cch && cch.steps.length >= 2) {
        var lastC = cch.steps[cch.steps.length - 1], prevC = cch.steps[cch.steps.length - 2];
        var det = nbChainDetach(lastC.members, prevC.members);
        if (det.length) {
          // R10-1：退出会「改名」时（余卡要回到上一步组名）把目标名一并提示，否则文案与旧版逐字一致
          var cnC = card.key || card.repName || nbDefaultName(card);
          var renC = (prevC.name && prevC.name !== cnC) ? (' → ' + prevC.name) : '';
          return { kind: 'chain', n: cch.steps.length, detach: det,
            tip: (isEn ? ('Split: undo the last merge (restore ' + det.join(', ') + renC + ') · ' + (cch.steps.length - 1) + ' merge step(s) left')
                       : ('拆分：退出最后一次合并（还原 ' + det.join('、') + renC + '）· 还剩 ' + (cch.steps.length - 1) + ' 步')) };
        }
      }
      if (card.srcNames && card.srcNames.length && card.memRowIdxs && card.memRowIdxs.length) {
        return { kind: 'members', n: card.memRowIdxs.length,
          tip: (isEn ? ('Split: restore ' + card.memRowIdxs.length + ' member condition(s) — one level up')
                     : ('拆分：还原为 ' + card.memRowIdxs.length + ' 个成员条件（只降一层，不会直接拆到通道）')) };
      }
      var blocks = (card.ri.length === 1) ? nbCardContainerBlocks(card) : null;
      if (blocks) {
        return { kind: 'blocks', n: blocks.length,
          tip: (isEn ? ('Split: separate this condition into ' + blocks.length + ' block conditions (channel level)')
                     : ('拆分：把这个条件按块拆成 ' + blocks.length + ' 个块条件（通道级）')) };
      }
      if (card.ri.length > 1) {
        return { kind: 'rows', n: card.ri.length,
          tip: (isEn ? 'Split this group back to its rows (one level)' : ('拆分：还原为卡内的 ' + card.ri.length + ' 行（只降一层）')) };
      }
      /* R10-1 修：只剩 1 步链且无成员行可平铺（标准格式已应用态的常态）→ 一次退完全部成员
       *  （放在最后 = 只在前面的分档都不可用时接管，宽表既有「平铺档」语义不受影响）。 */
      if (cch && cch.steps.length === 1 && cch.steps[0].members.length >= 2) {
        return { kind: 'chainEnd', n: cch.steps[0].members.length, detach: cch.steps[0].members.slice(),
          tip: (isEn ? ('Split: undo the merge completely (restore ' + cch.steps[0].members.length + ' original conditions)')
                     : ('拆分：还原为原始条件（一次退出全部 ' + cch.steps[0].members.length + ' 个成员）')) };
      }
      return null;
    }
    /** t117：逐步退出（画板级——画板内合并、尚未应用）——把链尾新并入的名字还原成独立卡，
     *  合并卡自身缩回上一步成员集合（mergeSteps 减一）。定位不到行时返回 false（交回平铺分支）。 */
    function nbSplitStepCard(ci, card, steps) {
      var b = previewData.board;
      if (!b || !steps || steps.length < 2) return false;
      var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
      var lastS = steps[steps.length - 1], prevS = steps[steps.length - 2];
      var detach = nbChainDetach(lastS.members, prevS.members);
      if (!detach.length || !nbStepRowsOk(card, detach)) return false;
      nbPushUndo('split', { target: card.repName, members: detach, expect: 'chain-step' }); // t115：条目化（逐步退出一条）
      var newCards = [], movedRis = [], movedDev = 0;
      detach.forEach(function (nm) {
        var ris = nbLeafRows(card, nm);
        var dev = nbLeafDevCount(nm);
        if (dev === null) {
          dev = 0;
          ris.forEach(function (ri) { var r0 = previewData.rows[ri]; dev += (r0 && r0.devN !== undefined) ? r0.devN : 1; });
        }
        movedDev += dev;
        Array.prototype.push.apply(movedRis, ris);
        newCards.push({ key: nm, repName: nm, color: groupColor(nm), ri: ris, grouped: false, sel: false, devCount: dev });
      });
      card.ri = (card.ri || []).filter(function (ri) { return movedRis.indexOf(ri) < 0; });
      if (card.devCount !== undefined) card.devCount = Math.max(0, card.devCount - movedDev);
      card.sel = false;
      /* R10-1 修（缺口 2·画板级）：余卡改名回上一步组名——组名=被退出成员名时，
       *  不改名会在应用装配层按「同名 = 同条件」原地并回（逐步退出等于没退）。 */
      if (prevS.name && prevS.name !== (card.key || card.repName)) {
        card.key = prevS.name;
        card.repName = prevS.name;
        card.color = groupColor(prevS.name);
        card.dirty = true;
      }
      card.mergeSteps = nbStepsCopy(steps.slice(0, -1)); // 链减一（1 步后下次点击走平铺还原）
      var arr = b.cards.slice();
      Array.prototype.splice.apply(arr, [ci, 1].concat([card].concat(newCards)));
      b.cards = arr;
      b.groupName = '';
      nbRerenderGrid();
      var left = steps.length - 1;
      T.showToast(isEn
        ? ('Exited the last merge (restored ' + detach.join(', ') + ') — ' + left + ' merge step(s) left (click again to continue)')
        : ('已退出「' + detach.join('、') + '」——还剩 ' + left + ' 步合并（再点一次继续）'));
      return true;
    }
    /** t117：逐步退出（数据级——已应用条件的合并链）——改条件名映射 + 宽表位置级决策 → 链减一 → 重算当前文件 → 关面板。
     *  规格：detach 名字 map[nm]=nm（内存+存储同写）；宽表另把 d.srcCond ∈ detach 的器件位置改回自身条件名。
     *  R10-1 修：链只剩 1 步时同样可用（= 一次退完全部成员，还原为原始条件）；
     *            余下成员改名回「上一步组名」（名主退出的关键——不改名就是静默 no-op）。 */
    function nbSplitStepData(card, chinfo) {
      var cur = currentData();
      if (!cur || !chinfo || !chinfo.steps || !chinfo.steps.length) return false;
      var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
      var name = chinfo.name;
      var steps = chinfo.steps;
      var lastS = steps[steps.length - 1];
      var prevS = (steps.length >= 2) ? steps[steps.length - 2] : null;
      var detach = prevS ? nbChainDetach(lastS.members, prevS.members) : lastS.members.slice();
      if (!detach.length) return false;
      var prevName = prevS ? prevS.name : null;
      /* R10-1 修（缺口 2·数据级）：退出名=条件名且上一步没存组名（旧格式链）→ 映射恒等、重算零变化，
       *  只会发一条假 toast「已退出」→ 交回平铺分支（真实变化）。
       *  只对「还有上一步」的多步链成立：1 步链的退出 = 一次退完全部成员（本身就可能是有变化的操作）。 */
      if (steps.length >= 2 && !prevName && detach.indexOf(name) >= 0) return false;
      var isSys = function (nm) { return isFollowerName(nm, cur); };
      /* ① 条件名映射：detach → 恒等（恢复成独立条件；内存与存储同写，与应用路径同一套语义） */
      var m = (P.getNameManualMap ? P.getNameManualMap() : null) || {};
      var changed = false;
      detach.forEach(function (nm) {
        if (isSys(nm)) return;
        if (m[nm] !== nm) changed = true;
        m[nm] = nm;
      });
      /* ①b 余下成员 → 上一步组名（组名=被退出成员名时，不改名会被「同名 = 同条件」并回原状） */
      if (prevName) {
        prevS.members.forEach(function (nm) {
          if (isSys(nm)) return;
          if (m[nm] !== prevName) changed = true;
          m[nm] = prevName;
        });
      }
      if (!changed) return false; // 无任何实际变化 → 不做假动作（交回平铺分支）
      saveManualMapFor(m); // R10-5：会话级规则不因一次退出被提升为持久化
      /* ② 宽表：位置级决策同步（退出成员的块回自身条件名；余下成员的块回上一步组名） */
      if (cur.plainFixed) {
        var pm = (P.getPlainGroupMap ? P.getPlainGroupMap() : null) || cur.plainMap || {};
        var cond = null;
        (cur.conditions || []).forEach(function (c) { if (c.name === name) cond = c; });
        if (cond) {
          (cond.devices || []).forEach(function (d) {
            if (!d.srcCond) return;
            var pos = (d.fwdPos >= 0) ? d.fwdPos : d.revPos;
            if (pos < 0) return;
            if (detach.indexOf(d.srcCond) >= 0) { pm[pos] = d.srcCond; return; } // 退出成员 → 回自身条件名
            /* A2 修：余下成员 → 回上一步组名。旧实现只回退 detach 成员，余下成员的位置级决策不动，
             *  名主退出（组名=被退出条件名）时重算零变化 = 假 toast，新名链同根表现为「余卡改名未落地」。 */
            if (prevName && prevS && prevS.members.indexOf(d.srcCond) >= 0) pm[pos] = prevName;
          });
        }
        if (P.setPlainGroupMap) P.setPlainGroupMap(pm);
        cur.plainMap = pm;
      }
      /* ③ 链减一（深拷贝；长度变 1 后下次点击走「退完全部」；退完则整条删除） */
      if (!cur.mergeChain) cur.mergeChain = {};
      var leftSteps = steps.slice(0, -1);
      if (leftSteps.length) cur.mergeChain[name] = nbStepsCopy(leftSteps);
      else delete cur.mergeChain[name];
      /* C-2 修：余下链随「余下条件改名」改挂到上一步组名下——否则链键仍是已退出的条件名
       *  （重算后该条件已不存在）→ 「还剩 N 步（再点一次继续）」的承诺失真、下次读取必被自清。
       *  旧键随条件消失自清（nbChainOf 读时清理），这里只补新键。 */
      if (leftSteps.length && prevName && prevName !== name && !cur.mergeChain[prevName]) {
        cur.mergeChain[prevName] = nbStepsCopy(leftSteps);
      }
      /* ④ 当前文件按原文重算（原文/位置级决策/链随数据对象携带） */
      var nd = rebuildFromRaw(cur);
      if (!nd) {
        T.showToast(isEn ? 'Split failed — re-load the file.' : '拆分失败——请重新加载文件。');
        return true;
      }
      var f = state.files[state.currentIndex];
      if (f) replaceFileData(f, nd);
      /* C-3 修：数据级退出改写了条件名映射 → 应用态快照必须同步刷新。
       *  不刷新的后果：重开画板按陈旧快照取 srcNames（main.js:486 判据 snap[k]===c.name && k!==c.name），
       *  余下合并卡的来源名全指向已退出条件 → 卡上没有 ⛓ 拆分按钮（逐步退出中断），
       *  且陈旧 srcNames 可能含已退出成员（幽灵成员）——再点拆分+应用会把刚退出的成员并回去。
       *  guided 保持原值（退出不动块规则）；manual 取退出后的映射（与重建口径同源）。 */
      state.groupRulesSnapshot = {
        guided: (state.groupRulesSnapshot && state.groupRulesSnapshot.guided) || null,
        manual: (P.getNameManualMap ? P.getNameManualMap() : null)
      };
      renderAll();
      /* ⑤ 收尾：关面板（与「恢复原始分组」同款——画板行引用已随重算失效） */
      var mm = $('name-preview-modal');
      if (mm) mm.hidden = true;
      previewData = null;
      var left = steps.length - 1;
      var backTxt = prevName ? ('（余下改回「' + prevName + '」）') : '';
      var backEn = prevName ? (' (rest back to "' + prevName + '")') : '';
      T.showToast(left > 0
        ? (isEn ? ('Exited the last merge ("' + detach.join(', ') + '")' + backEn + ' — ' + left + ' merge step(s) left (click again to continue)')
                : ('已退出「' + detach.join('、') + '」' + backTxt + '——还剩 ' + left + ' 步合并（再点一次继续）'))
        : (isEn ? ('Exited the last merge ("' + detach.join(', ') + '")' + backEn + ' — restored to the original conditions')
                : ('已退出「' + detach.join('、') + '」' + backTxt + '——已还原为原始条件')));
      return true;
    }
    /** t103：拆分合并卡——组卡 → 成员唯一名卡（单项还原——即时预览；与 t95「还原此组」同语义但卡片直显）
     *  t105：系列合并卡（srcNames/memRowIdxs——快照成员）→ 拆成成员条件卡（devN 来自快照）
     *  R10：宽表容器卡 → 每个块一张卡（走位置级决策；名字跨条件唯一化，与左栏 ⤢ 同一套命名方案） */
    function nbSplitCard(ci) {
      var b = previewData.board;
      if (!b) return;
      var card = b.cards[ci];
      if (!card || !card.grouped) return;
      /* t117：逐步拆分优先——① 画板内合并链（未应用）② 数据级合并链（已应用的条件）；
       *   都没有 / 只剩 1 步 → 落回下面的既有分档（合并卡=成员条件、容器卡=块、多行卡=按行） */
      var cchain = nbCardChain(card);
      if (cchain && nbSplitStepCard(ci, card, cchain.steps)) return;
      var dchain = nbDataChain(card);
      if (dchain && dchain.steps.length >= 2 && nbSplitStepData(card, dchain)) return;
      /* t117：走到平铺分支 = 卡上的链到此为止（1 步链还原后不该再被后续合并继承——补丁 3）。
       *  数据侧旧链不在此处删：平铺结果要「应用」才落地，提前删会让「↶ 撤销上一次应用」的快照丢链；
       *  应用重算时由 nbPruneChain（applyRebuildCurrent）就地清除，使用前另有一律校验兜底。 */
      if (card.mergeSteps) card.mergeSteps = null;
      /* R10c：拆分分层——一次只降一层，且合并卡永远先还原成成员条件：
       *   ① 合并卡（带成员行 srcNames/memRowIdxs，或卡内多行）→ 还原成成员条件；
       *   ② 单行容器卡（顺序切组出的条件）→ 拆成块条件（通道级）。
       *   注：合并卡里可能某一行本身就是容器，若让容器分支优先会「只拆那一行、其它行凭空消失」（用户实测 1+4 合并后拆分 → 1 被拆到通道级、4 消失）。
       *   判定与按钮显隐/提示文案同源（nbSplitInfo）。 */
      var sinfo = nbSplitInfo(card);
      /* R10-1 修：只剩 1 步链（标准格式已应用态的常态：无成员行可平铺）→ 一次退完全部成员。
       *  放在平铺分档之前判定，但与 nbSplitInfo 同源（唯一的按钮显隐/提示/执行判定源）。 */
      if (sinfo && sinfo.kind === 'chainEnd') {
        var echain = dchain || nbDataChain(card);
        if (echain && nbSplitStepData(card, echain)) return;
      }
      var cblocks = (sinfo && sinfo.kind === 'blocks') ? nbCardContainerBlocks(card) : null;
      if (cblocks) {
        var cname = card.repName || card.key;
        var plan = plainSplitPlan(currentData(), cname, cblocks);
        nbPushUndo('split', { target: cname, members: plan.map(function (p) { return p.label; }), expect: 'plain-blocks' });
        var blockCards = plan.map(function (p) {
          var ri = previewData.rows.length;
          previewData.rows.push({ name: p.label, tplId: null, key: p.label, ch: '', dir: '', devN: 1, srcNames: null, blockPos: p.pos });
          return { key: p.label, repName: p.label, color: groupColor(p.label), ri: [ri], grouped: false, sel: false, devCount: 1 };
        });
        var arr0 = b.cards.slice();
        Array.prototype.splice.apply(arr0, [ci, 1].concat(blockCards));
        b.cards = arr0;
        b.groupName = '';
        nbRerenderGrid();
        T.showToast((typeof I18N !== 'undefined' && I18N.getLang() === 'en')
          ? ('Split into ' + blockCards.length + ' block conditions — click Apply to take effect')
          : ('已拆成 ' + blockCards.length + ' 个块条件——点「应用」生效'));
        return;
      }
      if (card.srcNames && card.srcNames.length && card.memRowIdxs && card.memRowIdxs.length) {
        nbPushUndo('split', { target: card.repName, members: card.srcNames, expect: 'series-split' }); // t115：条目化（type/target/members/expect）
        var newCards = [];
        // 主体行保留（恒等卡——bm 全命中不退化；与成员卡并列为独立条件）
        if (card.ri && card.ri.length) {
          newCards.push({ key: card.key, repName: card.repName, color: card.color, ri: card.ri.slice(), grouped: false, sel: false, devCount: card.devCount });
        }
        card.memRowIdxs.forEach(function (mi) {
          var mrow = previewData.rows[mi];
          newCards.push({ key: mrow.name, repName: mrow.name, color: groupColor(mrow.name), ri: [mi], grouped: false, sel: false, devCount: (mrow.devN !== undefined ? mrow.devN : 1) });
        });
        var arr = b.cards.slice();
        Array.prototype.splice.apply(arr, [ci, 1].concat(newCards));
        b.cards = arr;
        b.groupName = '';
        nbRerenderGrid();
        T.showToast((typeof I18N !== 'undefined' && I18N.getLang() === 'en')
          ? ('Restored ' + (newCards.length - (card.ri && card.ri.length ? 1 : 0)) + ' member condition(s) — click Apply to take effect')
          : ('已还原为 ' + (newCards.length - (card.ri && card.ri.length ? 1 : 0)) + ' 个成员条件——点「应用」生效'));
        return;
      }
      if (card.ri.length <= 1) return;
      var byName = Object.create(null), order = [];
      card.ri.forEach(function (ri) {
        var nm = previewData.rows[ri].name;
        if (!byName[nm]) { byName[nm] = []; order.push(nm); }
        byName[nm].push(ri);
      });
      nbPushUndo('split', { target: card.repName, members: order, expect: 'split' }); // t115：条目化（type/target/members/expect——order 已构建）
      var newCards = order.map(function (nm) {
        // t116 修复：行卡器件数取「行自身器件数」与「行数」的较大者——
        //   宽表：一行 = 一个条件（row.devN = 该条件器件数，如 6），行数=1 → 6（原写行数 → 误显示 ×1）
        //   标准：一行 = 一条同名记录（row.devN=1，行数=N）→ N（原行数口径，行为不变；直接用 devN 会退化成 ×1）
        var r0 = previewData.rows[byName[nm][0]];
        var dn = (r0 && r0.devN !== undefined) ? r0.devN : 1;
        return { key: nm, repName: nm, color: groupColor(nm), ri: byName[nm].slice(), grouped: false, sel: false, devCount: Math.max(dn, byName[nm].length) };
      });
      var arr = b.cards.slice();
      Array.prototype.splice.apply(arr, [ci, 1].concat(newCards));
      b.cards = arr;
      b.groupName = '';
      nbRerenderGrid();
    }
    /** t113：移出单个成员（与 ⛓ 拆分同构——从合并态还原单个成员；组卡 ×N-1 + 独立卡；可撤销）
     *  series 卡按 srcNames 快照成员；ri 卡按成员名（同名多行整组移出）；空/单成员组拒绝（返回 false） */
    function nbRemoveMember(ci, name) {
      var b = previewData.board;
      if (!b) return false;
      var card = b.cards[ci];
      if (!card || !card.grouped) return false;
      var ml = nbMemberListOf(card);
      if (ml.members.length <= 1) return false; // 空/单成员组不可移出
      nbPushUndo('remove', { target: card.repName, members: [name], expect: 'remove1' }); // t115：条目化（移出=一条）
      if (ml.kind === 'series') {
        var idx = -1;
        card.srcNames.forEach(function (n, i) { if (idx < 0 && n === name) idx = i; });
        if (idx < 0) return false;
        var mi = (card.memRowIdxs && card.memRowIdxs[idx] !== undefined) ? card.memRowIdxs[idx] : null;
        var mrow = (mi !== null && previewData.rows[mi]) ? previewData.rows[mi] : null;
        var devN = (mrow && mrow.devN !== undefined) ? mrow.devN : 1;
        var movedName = card.srcNames[idx];
        var sN = card.srcNames.slice(); sN.splice(idx, 1);
        var mN = (card.memRowIdxs || []).slice(); if (idx < mN.length) mN.splice(idx, 1);
        var nc = { key: card.key, repName: card.repName, color: card.color, ri: card.ri.slice(), grouped: true, sel: false, uniqName: card.uniqName, dirGroup: card.dirGroup, devCount: (card.devCount !== undefined ? card.devCount : card.ri.length) - devN, srcNames: sN, memRowIdxs: mN };
        var newCards = [{ key: movedName, repName: movedName, color: groupColor(movedName), ri: (mi !== null ? [mi] : []), grouped: false, sel: false, devCount: devN }];
        var arr = b.cards.slice();
        Array.prototype.splice.apply(arr, [ci, 1].concat([nc].concat(newCards)));
        b.cards = arr;
        b.groupName = '';
        nbRerenderGrid();
        return true;
      }
      // ri 卡：按成员名移出（该名全部行）
      var riMoved = [];
      card.ri.forEach(function (ri) {
        var nm = previewData.rows[ri] ? previewData.rows[ri].name : '';
        if (nm === name) riMoved.push(ri);
      });
      if (!riMoved.length) return false;
      /* R10-4 修：器件数按「叶子条件口径」取（nbLeafDevCount），不再用行数——宽表 1 行 = 6 器件，
       *  用行数会让合并卡显示 ×17（应 ×12）、移出的卡显示 ×1（应 ×6）。取不到时回落到行/行内 devN 之和。 */
      var movedDev2 = nbLeafDevCount(name);
      if (movedDev2 === null) {
        movedDev2 = 0;
        riMoved.forEach(function (ri) { var r0 = previewData.rows[ri]; movedDev2 += (r0 && r0.devN !== undefined) ? r0.devN : 1; });
      }
      var newCards2 = [{ key: name, repName: name, color: groupColor(name), ri: riMoved.slice(), grouped: false, sel: false, devCount: movedDev2 }];
      var riRest = card.ri.filter(function (ri) { return riMoved.indexOf(ri) < 0; });
      var nc2Dev = (card.devCount !== undefined) ? Math.max(0, card.devCount - movedDev2) : Math.max(0, card.ri.length - riMoved.length);
      var nc2 = { key: card.key, repName: card.repName, color: card.color, ri: riRest, grouped: true, sel: false, uniqName: card.uniqName, dirGroup: card.dirGroup, devCount: nc2Dev, srcNames: card.srcNames, memRowIdxs: card.memRowIdxs };
      var arr2 = b.cards.slice();
      Array.prototype.splice.apply(arr2, [ci, 1].concat([nc2].concat(newCards2)));
      b.cards = arr2;
      b.groupName = '';
      nbRerenderGrid();
      return true;
    }
    /** t113：成员清单面板（body 层浮动）——点合并卡成员预览打开；每成员「移出」；空/单成员组禁用；点击外部关闭 */
    function nbOpenMemberList(ci, anchorEl) {
      var b = previewData.board;
      if (!b) return;
      var card = b.cards[ci];
      if (!card || !card.grouped) return;
      var ml = nbMemberListOf(card);
      var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
      var t = function (k) { return (typeof I18N !== 'undefined') ? I18N.t(k) : k; };
      var cnt = (card.devCount !== undefined ? card.devCount : card.ri.length);
      var disAll = ml.members.length <= 1;
      var html = '<div class="nb-ml-head">' + esc(card.repName) + ' · ×' + cnt + ' <span class="nb-ml-headcnt">' + esc(isEn ? '(' + ml.members.length + ' members)' : '（' + ml.members.length + ' 成员）') + '</span>' +
        '<button type="button" class="nb-ml-close" title="' + esc(isEn ? 'Close' : '关闭') + '">✕</button></div>';
      html += '<div class="nb-ml-items">';
      if (ml.members.length === 0) {
        html += '<div class="nb-ml-empty">' + esc(isEn ? 'No removable members' : '无成员可移出') + '</div>';
      }
      ml.members.forEach(function (m) {
        html += '<div class="nb-ml-item"><i class="nb-srcdot bgc-' + stableHash(m.name) + '"></i><span class="nb-ml-name" title="' + esc(m.name) + '">' + esc(m.name) + '</span>' +
          '<button type="button" class="nb-ml-rm" data-name="' + esc(m.name) + '"' + (disAll ? ' disabled' : '') + ' title="' + esc(isEn ? 'Restore this member as its own card (single removal)' : '将成员还原为独立卡（单项移出）') + '">' + esc(t('nameBoard.removeMember')) + '</button></div>';
      });
      if (disAll && ml.members.length === 1) {
        html += '<div class="nb-ml-hint">' + esc(isEn ? 'A group needs at least 2 members to remove one.' : '组内至少 2 名成员才可移出。') + '</div>';
      }
      html += '</div>';
      html += '<div class="nb-ml-foot">' + esc(isEn ? 'Remove = restore as its own card (undoable via Undo)' : '移出 = 还原为独立卡（可用「撤销」恢复）') + '</div>';
      var old = $('nb-memlist');
      if (!old) {
        var div = document.createElement('div');
        div.id = 'nb-memlist';
        div.className = 'nb-memlist';
        document.body.appendChild(div);
      }
      var el = $('nb-memlist');
      el.innerHTML = html;
      el.classList.remove('nb-ml-hidden');
      el.setAttribute('data-ci', String(ci));
      if (anchorEl && anchorEl.getBoundingClientRect) {
        var r = anchorEl.getBoundingClientRect();
        var w = el.offsetWidth || 240;
        var h = el.offsetHeight || 220;
        var left = Math.max(8, Math.min(r.left - 8, window.innerWidth - w - 8));
        var top = r.bottom + 4;
        if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 4);
        el.style.left = left + 'px';
        el.style.top = top + 'px';
      }
    }
    function nbCloseMemberList() {
      var el = $('nb-memlist');
      if (el) el.classList.add('nb-ml-hidden');
    }
    function nbSelCards() {
      return previewData.board.cards.filter(function (c) { return c.sel; });
    }
    function nbCommitGroup() { // 归为一组：选中卡 → 一张组卡（组名=输入框/第一张选中卡名）
      var b = previewData.board;
      if (!b) return;
      var sels = nbSelCards();
      if (!sels.length) return;
      var name = (b.groupName && b.groupName.trim()) ? b.groupName.trim() : nbDefaultName(sels[0]);
      nbPushUndo('group', { target: name, members: sels.map(function (c) { return c.repName; }), expect: 'merge' }); // t115：条目化（合并=一条）
      var riAll = [];
      // t87：归并卡继承 devCount（成员+跟随器总器件——×N 显示不因归并丢失）
      var devAll = 0;
      sels.forEach(function (c) {
        c.sel = false;
        riAll = riAll.concat(c.ri);
        devAll += (c.devCount !== undefined ? c.devCount : c.ri.length);
      });
      var firstIdx = b.cards.indexOf(sels[0]);
      /* t117：合并链累计——叶子（选中卡：有链用链尾，否则卡内叶子）按顺序去重拼接 = 这一步合并后的成员集合。
       *  prevSteps 优先取「选中卡自身的链」，其次取「已落盘的链」（分次「合并→应用」时链要跨应用累积），
       *  都没有才由卡内叶子起步；mergeSteps = prevSteps.concat([累积集合])。 */
      /* 已落盘链（校验通过才算——脏链自清）。种子只在「主卡（第一张选中卡）就是该条件本身」时生效
       * （叶子集合相等判据）——画板里先平铺拆过、数据尚未应用时，不得把旧成员算进来。 */
      var seeded = nbChainOf(currentData(), name);
      if (!seeded || !seeded.length) seeded = nbChainSeedOf(sels[0]); // R10-1：新组名合并——链在「被并入的成员卡」名下
      var seedLast = null;
      if (seeded && seeded.length) {
        if (nbSameNameSet(nbCardLeaves(sels[0]), seeded[seeded.length - 1].members)) seedLast = seeded[seeded.length - 1].members.slice();
        else seeded = null;
      }
      var acc = [], prevSteps = null;
      sels.forEach(function (c, si) {
        var lv;
        if (c.mergeSteps && c.mergeSteps.length) lv = nbStepMembers(c.mergeSteps[c.mergeSteps.length - 1]);
        else if (si === 0 && seedLast) lv = seedLast.slice(); // 种子序（链尾顺序 = 合并历史顺序）
        else lv = nbCardLeaves(c);
        (lv || []).forEach(function (nm) { if (acc.indexOf(nm) < 0) acc.push(nm); });
        if (!prevSteps && c.mergeSteps && c.mergeSteps.length) prevSteps = nbStepsNorm(nbStepsCopy(c.mergeSteps));
      });
      if (!prevSteps && seeded && seeded.length) prevSteps = seeded;
      var mergeSteps;
      if (prevSteps && prevSteps.length && nbSameNameSet(acc, prevSteps[prevSteps.length - 1].members)) {
        mergeSteps = prevSteps; // 退化合并（只选了一张卡/成员被重复并入——累积集合没变）→ 不追加空步（否则「还剩 N 步」虚高）
      } else {
        // R10-1：新步带组名（= 本次合并的组名）——逐步退出时余卡要靠它改回上一步的组名
        mergeSteps = (prevSteps || []).concat([{ name: name, members: acc.slice() }]);
      }
      var excluded = sels.slice();
      var rest = b.cards.filter(function (c) { return excluded.indexOf(c) < 0; });
      var exist = null;
      rest.forEach(function (c) { if (c.key === name) exist = c; });
      if (exist) {
        // t117：并入已存在的同名卡——exist 旧链（或已落盘链）+ 新累积集合（exist 叶子 + 选中卡叶子）
        var exPrev = (exist.mergeSteps && exist.mergeSteps.length) ? nbStepsNorm(nbStepsCopy(exist.mergeSteps)) : null;
        var exLeaves = (exPrev && exPrev.length) ? exPrev[exPrev.length - 1].members.slice() : nbCardLeaves(exist);
        if (!exPrev) {
          var seedE = nbChainOf(currentData(), name);
          if (seedE && seedE.length && nbSameNameSet(exLeaves, seedE[seedE.length - 1].members)) { exPrev = seedE; exLeaves = seedE[seedE.length - 1].members.slice(); }
        }
        var accE = [];
        exLeaves.concat(acc).forEach(function (nm) { if (accE.indexOf(nm) < 0) accE.push(nm); });
        exist.mergeSteps = (exPrev && exPrev.length && nbSameNameSet(accE, exPrev[exPrev.length - 1].members))
          ? exPrev // 退化合并 → 不追加空步
          : (exPrev || []).concat([{ name: name, members: accE.slice() }]);
        exist.ri = exist.ri.concat(riAll);
        exist.devCount = (exist.devCount !== undefined ? exist.devCount : exist.ri.length) + devAll;
        exist.grouped = true;
        exist.dirty = true; // t45：被归并卡 = 用户操作卡（应用写组名键）
        b.cards = rest;
      } else {
        var arr = rest.slice();
        arr.splice(firstIdx, 0, { key: name, repName: name, color: groupColor(name), ri: riAll, grouped: true, sel: false, dirty: true, devCount: devAll, mergeSteps: mergeSteps }); // t45：归组卡 dirty；t87：devCount；t117：mergeSteps（逐步拆分数据源）
        b.cards = arr;
      }
      b.groupName = '';
      nbRerenderGrid();
    }
    /** t45：board 卡的应用键（预览/落地同源）——dirty 卡=组名（用户操作）；名卡=卡名（恒等）；
     *  未操作组卡按初始组语义（方向恒等/唯一名恒等/模板键） */
    function boardKeyFor(card, ri) {
      if (card.dirty) return card.key;
      if (!card.grouped) return card.key; // 名卡（含拆分态）= 恒等（名→名）
      var g = previewData.rowGroup[ri];
      if (!g) return card.key;
      if (g.dirGroup) return previewData.rows[ri].name; // 方向记录组 → 行名恒等（解析回退容器）
      if (g.uniqName) return g.uniqName;
      return g.key;
    }
    function boardCountView() {
      var keys = Object.create(null), n = 0;
      previewData.board.cards.forEach(function (card) {
        card.ri.forEach(function (ri) {
          var row = previewData.rows[ri];
          var k = boardKeyFor(card, ri);
          if (k === row.name && /\b(Reverse|Forward)\b/i.test(k)) return; // 方向恒等 → 回退容器并入（预览同步不计）
          if (!keys[k]) { keys[k] = true; n++; }
        });
      });
      return n;
    }
    /** t113：来源条件名列表（来源色块数据源）——合并卡=成员来源条件名（srcNames/去重成员名）；普通卡=自身条件名
     *  注：来源色=groupColor(src)（12 色稳定系，与卡背景色同语义「同条件同色」）；多文件文件色待行带 file 索引后接入（paletteColor(fileIdx)） */
    function nbSrcList(card) {
      if (card.grouped && card.srcNames && card.srcNames.length) return card.srcNames.slice();
      if (card.grouped) {
        var out = [], seen = Object.create(null);
        card.ri.forEach(function (ri) {
          var nm = previewData.rows[ri] ? previewData.rows[ri].name : '';
          if (!nm || isFollowerName(nm)) return;
          if (seen[nm]) return;
          seen[nm] = true; out.push(nm);
        });
        return out;
      }
      return [card.repName];
    }
    /** t113：系列主体徽标文本——有尾号→主体名（43-2→43）；自身被其他卡指为系列主体→自身（43）；否则 null（不显示徽章）
     *  （与 detectGroupCandidates/seriesMerge 的 P.seriesTailCore 统一判据一致） */
    function nbFamilyCoreOf(name) {
      var core = P.seriesTailCore(name);
      if (core) return core;
      var cards = previewData.board.cards;
      for (var i = 0; i < cards.length; i++) {
        if (P.seriesTailCore(cards[i].repName) === name) return name;
      }
      return null;
    }
    /** t113：成员清单数据——{ kind:'series'|'ri'|'none', members:[{name,mi}] }（mi=系列快照行索引；ri 卡为 null） */
    function nbMemberListOf(card) {
      if (card.grouped && card.srcNames && card.srcNames.length) {
        var ms = [];
        card.srcNames.forEach(function (n, i) {
          var mi = (card.memRowIdxs && card.memRowIdxs[i] !== undefined) ? card.memRowIdxs[i] : null;
          ms.push({ name: n, mi: mi });
        });
        return { kind: 'series', members: ms };
      }
      if (card.grouped) {
        var out = [], seen = Object.create(null);
        card.ri.forEach(function (ri) {
          var nm = previewData.rows[ri] ? previewData.rows[ri].name : '';
          if (!nm || isFollowerName(nm)) return;
          if (seen[nm]) return;
          seen[nm] = true; out.push({ name: nm, mi: null });
        });
        return { kind: 'ri', members: out };
      }
      return { kind: 'none', members: [] };
    }
    /** t116：卡片「依据」小字——这张卡为什么被分在一起（用户看到不合预期的合并时可当场对照）
     *  判据（与 nbSrcList / nbCardContainerBlocks 同源，不新增口径）：
     *   ① 合并卡：成员条件 ≥2 个（srcNames 快照，或卡内去重后的成员行名）→「由 1、4 合并而来」
     *   ② 宽表容器卡：该行 plainBlocks.length > 1 →「6 块共用一个时间戳 → 归为 1 个条件」
     *   ③ 其余 → null（卡片第二行保持原样）
     *  注：标准格式一个条件含多条同名记录（如 26 行同名）→ nbSrcList 去重后=1 → 不误报为「合并」。 */
    function nbWhyText(card) {
      if (!card || !card.grouped) return null;
      var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
      var srcs = nbSrcList(card);
      if (srcs.length > 1) {
        if (srcs.length <= 3) {
          return isEn ? ('Merged from ' + srcs.join(', '))
                      : ('由 ' + srcs.join('、') + ' 合并而来');
        }
        return isEn
          ? ('Merged from ' + srcs.slice(0, 3).join(', ') + ' and ' + (srcs.length - 3) + ' more (' + srcs.length + ' conditions)')
          : ('由 ' + srcs.slice(0, 3).join('、') + ' 等 ' + srcs.length + ' 个条件合并而来');
      }
      var blocks = nbCardContainerBlocks(card);
      if (blocks && blocks.length > 1) {
        return isEn ? (blocks.length + ' blocks, one timestamp → 1 condition')
                    : (blocks.length + ' 块共用一个时间戳 → 归为 1 个条件');
      }
      return null;
    }
    function nbGridHtml() {
      var cards = previewData.board.cards;
      var html = '';
      var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
      cards.forEach(function (card, ci) {
        if (!nbVisible(card)) return;
        var condName = nbDefaultName(card); // t43：主文本=条件名（主键短名；未命中模板→原名兜底）
        var cnt = (card.devCount !== undefined ? card.devCount : card.ri.length); // t87：×N=成员+跟随器总器件（devCount；旧卡兼容 ri.length）
        // t103：合并卡成员真实名预览（前 3 + N 更多——去重+排除系统名）；title 全名列表；「⛓ 拆分」按钮（单项还原）
        var memPrev = '', titleTxt = card.repName;
        if (card.grouped && card.srcNames && card.srcNames.length) {
          // t105：系列合并卡（srcNames 快照）——成员条件名预览（前 3 + N 更多）
          memPrev = card.srcNames.slice(0, 3).join(' · ') + (card.srcNames.length > 3 ? ' +' + (card.srcNames.length - 3) + (isEn ? ' more' : ' 更多') : '');
          titleTxt = card.repName + (isEn ? '\nMembers: ' : '\n成员: ') + card.srcNames.join(', ');
        } else if (card.grouped && card.ri.length > 1) {
          var seen = Object.create(null), mns = [], total = 0;
          card.ri.forEach(function (ri, rii) {
            var nm = previewData.rows[ri] ? previewData.rows[ri].name : '';
            if (!nm || isFollowerName(nm)) return; // 系统名（跟随器）不预览
            if (seen[nm]) return;
            seen[nm] = true; total++;
            if (mns.length < 3) mns.push(nm);
            titleTxt += (total === 1 ? (isEn ? '\nMembers: ' : '\n成员: ') : ', ') + nm;
          });
          if (total > 0) memPrev = mns.join(' · ') + (total > 3 ? ' +' + (total - 3) + (isEn ? ' more' : ' 更多') : '');
          else memPrev = '';
        }
        // t113：右上角角标——来源色块（来源条件色点：普通卡=自身 1 点；合并卡=成员来源条件色点组；最大 4 点 +N）+ 系列主体徽标（家族主体名）
        var badges = '';
        var srcs = nbSrcList(card);
        var srcDots = '';
        srcs.slice(0, 4).forEach(function (s) {
          srcDots += '<i class="nb-srcdot bgc-' + stableHash(s) + '" title="' + esc(s) + '"></i>';
        });
        if (srcs.length > 4) srcDots += '<i class="nb-srcmore" title="' + esc(srcs.slice(4).join(', ')) + '">+' + (srcs.length - 4) + '</i>';
        badges += '<span class="nb-srcbadge" title="' + esc((isEn ? 'Source: ' : '来源: ') + srcs.join(', ')) + '">' + srcDots + '</span>';
        var fam = nbFamilyCoreOf(card.repName);
        if (fam) badges += '<span class="nb-fambadge" title="' + esc((isEn ? 'Series family: ' : '系列主体: ') + fam) + '">' + esc(fam) + '</span>';
        // t116：卡片第二行——主名与 repName 重复时改显「依据」小字（不占额外行高）；不重复时依据并入卡片 title
        var why = nbWhyText(card);
        var whyLine = '', name2Line = '';
        if (why && condName === card.repName) {
          whyLine = '<span class="nb-why" title="' + esc(why) + '">' + esc(why) + '</span>';
        } else {
          name2Line = '<span class="nb-cname2" title="' + esc(card.repName) + '">' + esc(card.repName) + '</span>';
          if (why) titleTxt += '\n' + why;
        }
        html += '<div class="nb-card ' + card.color + (card.sel ? ' sel' : '') + '" data-ci="' + ci + '" title="' + esc(titleTxt) + '">' +
          (badges ? '<span class="nb-badges">' + badges + '</span>' : '') +
          '<span class="nb-cname">' + esc(condName) + '</span>' +
          name2Line + whyLine +
          (memPrev ? '<span class="nb-cmem" data-ci="' + ci + '" title="' + esc(isEn ? 'Member list — click to open' : '成员清单 — 点击打开') + '">' + esc(memPrev) + '</span>' : '') +
          '<span class="nb-ccount">' + (card.grouped ? '🗂 ' : '') + '×' + cnt + (nbSplitInfo(card)
            ? '<button type="button" class="nb-split" data-ci="' + ci + '" title="' + esc(nbSplitInfo(card).tip) + '">' + (isEn ? '⛓ Split' : '⛓ 拆分') + '</button>' : '') + '</span></div>';
      });
      return html;
    }
    function nbSelInfo() {
      var b = previewData.board;
      if (!b) return '';
      var n = nbSelCards().length;
      var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
      return (isEn ? 'Selected ' : '已选 ') + n + (isEn ? ' card(s)' : ' 张卡');
    }
    function nbRerenderGrid() {
      var g = $('nb-grid');
      if (g) g.innerHTML = nbGridHtml();
      var si = $('nb-selinfo');
      if (si) si.textContent = nbSelInfo();
      var ub = document.querySelector('.nb-toolbar [data-nbop="undo"]'); // t115：撤销栈计数恒同步（操作后局部刷新）
      if (ub && previewData.board) {
        var n = previewData.board.undo.length;
        var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
        ub.textContent = isEn ? '↺ Undo (' + n + ')' : '↺ 撤销（' + n + '）';
      }
      var pb = document.querySelector('.nb-toolbar .nb-pending'); // t116：待应用提示恒同步（操作后局部刷新）
      if (pb) {
        var pt = nbPendingText();
        pb.textContent = pt;
        pb.hidden = !pt;
      }
    }
    /** t116：待应用提示（②）——仅 nbDirty() 为真时显示
     *  宽表数据：N 处改动 + 预计条件数（卡片数；合并卡算 1、拆成块后每块算 1。实际可能因空壳条件清理略有出入 → 「约」）
     *  其它数据：只显示 N 处改动（标准格式合并按记录名映射，无法可靠预测条件数） */
    function nbPendingText() {
      var b = previewData.board;
      if (!b || !nbDirty()) return '';
      var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
      var n = (b.history && b.history.length) || 0;
      var src = previewData.srcData;
      if (src && src.plainFixed) {
        var now = (src.conditions && src.conditions.length) || 0;
        return isEn
          ? ('Pending: ' + n + ' change(s) · conditions ' + now + ' → ~' + b.cards.length)
          : ('待应用：' + n + ' 处改动 · 条件 ' + now + ' → 约 ' + b.cards.length);
      }
      return isEn ? ('Pending: ' + n + ' change(s)') : ('待应用：' + n + ' 处改动');
    }
    function nbToolbarHtml() {
      var b = previewData.board;
      // t101：取消合并（toggleMerge）已移除——语义冗余（显示展开破坏 dirty 组决策；恢复合并与「还原此组/恢复原始分组」重复）——
      // 由视图切换（viewseg）+ 组操作（还原此组 t95）+ 全盘恢复（t75）承担
      var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
      var pend = nbPendingText();
      var html = '<div class="nb-toolbar">' +
        '<input type="text" class="nb-search" placeholder="' + esc(nbT('nameBoard.search')) + '" value="' + esc(b.search) + '">' +
        '<label><input type="checkbox" class="nb-chk-un"' + (b.onlyUn ? ' checked' : '') + '> ' + esc(nbT('nameBoard.onlyUn')) + '</label>' +
        '<button type="button" class="nb-btn" data-nbop="selAll">' + esc(nbT('nameBoard.selAll')) + '</button>' +
        '<button type="button" class="nb-btn" data-nbop="clearSel">' + esc(nbT('nameBoard.clear')) + '</button>' +
        '<button type="button" class="nb-btn" data-nbop="undo">' + esc(isEn ? '↺ Undo (' + b.undo.length + ')' : '↺ 撤销（' + b.undo.length + '）') + '</button>' +
        '<label><input type="checkbox" class="nb-chk-save"' + (b.persist ? ' checked' : '') + '> ' + esc(nbT('nameBoard.persist')) + '</label>' +
        '<span class="nb-pending"' + (pend ? '' : ' hidden') + '>' + esc(pend) + '</span></div>'; // t115：撤销栈计数（可回退 N 步）；t116：待应用提示
      html += '<div class="nb-hint">' + esc(isEn ? 'Drag a rectangle to select; Ctrl+click for multi-select.' : '拖拽矩形框选；Ctrl+点击多选。') + '</div>';
      return html;
    }
    function nbActionsHtml() {
      var b = previewData.board;
      var sels = nbSelCards();
      return '<div class="nb-actions">' +
        '<button type="button" class="nb-btn" data-nbop="group">' + esc(nbT('nameBoard.group')) + '</button>' +
        '<input type="text" class="nb-gname" placeholder="' + esc(nbT('nameBoard.groupName')) + '" value="' + esc(b.groupName || (sels.length ? nbDefaultName(sels[0]) : '')) + '">' +
        '<button type="button" class="nb-btn" data-nbop="groupOk">' + esc(nbT('bg.confirm')) + '</button>' +
        '<span class="nb-selinfo" id="nb-selinfo">' + esc(nbSelInfo()) + '</span></div>';
    }
    function nbViewsegHtml() {
      var v = previewData.boardView;
      return '<div class="nb-viewseg">' +
        '<button type="button" class="nb-seg' + (v === 'auto' ? ' on' : '') + '" data-nbview="auto">' + esc(nbT('nameBoard.viewAuto')) + '</button>' +
        '<button type="button" class="nb-seg' + (v === 'manual' ? ' on' : '') + '" data-nbview="manual">' + esc(nbT('nameBoard.viewManual')) + '</button></div>';
    }
    function nbDefaultName(card) {
      var k = (typeof P !== 'undefined' && P.nameClusterKey) ? P.nameClusterKey(card.repName || '') : null;
      return k || (card.repName || '');
    }
    function renderBlockEditor() {
      var body = $('name-preview-body');
      if (!body || !previewData) return;
      nbCloseMemberList(); // t113：画板重渲染（切视图/应用/撤销）时成员清单面板关闭（data-ci 已失效）
      body.classList.toggle('nb-bodyManual', previewData.boardView === 'manual');
      var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
      var t = function (k) { return (typeof I18N !== 'undefined') ? I18N.t(k) : k; };
      var groups = computeGroups();
      var html = nbViewsegHtml(); // t39：视图切换（自动分组=默认 / 手动分组画板）
      // t103：系列归并/合并建议入口两视图共有且醒目（viewseg 下公共行——manual 同位置）
      html += '<div class="nb-toolbar"><button type="button" class="nb-btn" data-nbop="seriesMerge" title="' + esc(isEn ? 'Merge series groups (e.g. 31-1/2/3/4 -> 31) — based on the same root series' : '按同主体系列归并（如 31-1/2/3/4 → 31）——仅当同主体多于一组') + '">' + esc(isEn ? '⧉ Merge series' : '⧉ 系列归并') + '</button>' +
        '<button type="button" class="nb-btn" data-nbop="suggestMerge" title="' + esc(isEn ? 'Re-open condition-series merge suggestions for the current conditions' : '重新检测条件合并建议（当前条件集）——与导入时同款候选窗') + '">' + esc(isEn ? '↺ Merge suggestions' : '↺ 合并建议') + '</button></div>';
      html += '<div class="nb-scrollbody">'; // t71：滚动区（操作条/摘要固定在外，内容区独立滚动）
      // N-r6-3：纯系统名文件空屏引导（两视图通用——默认手动视图 0 卡也提示）
      var isEmptySystem = previewData.rows.length > 0 && previewData.rows.every(function (r) { return isFollowerName(r.name); });
      if (isEmptySystem) {
        html += '<div class="bg-card bg-empty-system">' + esc(t('bg.emptySystem').replace('N', String(previewData.rows.length))) + '</div>';
      }
      var n;
      if (previewData.boardView === 'manual') {
        // t39：手动画板（分组规则面板第二视图，兜底）
        if (!previewData.board) nbInitBoard();
        html += nbToolbarHtml() + '<div class="nb-grid" id="nb-grid">' + nbGridHtml() + '</div>'; // t69：单档 155px 网格（密度切换已删）；t71：操作条移到滚动区外（固定可见）
        n = boardCountView(); // t45：应用语义条件数（方向恒等回退容器不计）
      } else {
        // t37：组卡区（分组候选：组名=代表名 + 条数 + [归并][排除][详情][套用|逐条][▾]）
        // 系列归并/合并建议入口已上移公共行（t103——两视图同位置）
        html += '<div class="bg-cards">';
        groups.slice(0, 200).forEach(function (g) {
          var op = previewData.groupOps[g.key];
          var flag = '';
          if (op) {
            if (op.op === 'merge') flag = '<span class="bg-flag">✓ ' + esc(t('bg.applied')) + '</span>';
            else if (op.op === 'exclude') flag = '<span class="bg-flag">✗ ' + esc(t('bg.exclude')) + '</span>';
            else if (op.op === 'split') flag = '<span class="bg-flag">⧉ ' + esc(t('bg.keepSplit')) + '</span>';
            else if (op.op === 'mergeAsCond') flag = '<span class="bg-flag">➕ ' + esc(t('bg.mergeAsCond')) + '</span>';
            else if (op.op === 'rename') flag = '<span class="bg-flag">✎ ' + esc(t('bg.rename')) + '</span>';
          }
          var selCls = previewData.selGid === g.key ? ' sel' : '';
          var gid = esc(g.key);
          html += '<div class="bg-card ' + g.color + selCls + '" data-gid="' + gid + '" title="' + esc(g.repName) + '"><span class="bg-name" data-gid="' + gid + '">' +
            esc(shorten(g.repName, 26)) + '</span><span class="bg-count">×' + (g.devCount !== undefined ? g.devCount : g.count) + '</span>' + flag +
            '<span class="bg-btns">' +
            '<button type="button" class="bg-cbtn" data-op="merge" data-gid="' + gid + '">' + esc(t('bg.merge')) + '</button>' +
            '<button type="button" class="bg-cbtn" data-op="exclude" data-gid="' + gid + '">' + esc(t('bg.exclude')) + '</button>' +
            '<button type="button" class="bg-cbtn" data-op="detail" data-gid="' + gid + '">' + esc(t('bg.detail')) + '</button>' +
            '<button type="button" class="bg-cbtn" data-op="apply" data-gid="' + gid + '">' + esc(g.singleTpl ? t('bg.applyTemplate') : t('bg.oneByOne')) + '</button>' +
            '<button type="button" class="bg-cbtn" data-op="menu" data-gid="' + gid + '">▾</button></span>' +
            (previewData.menuGid === g.key ? bgMenuHtml(g) : '') +
            (previewData.renameGid === g.key ? bgRenameHtml(g, op) : '') +
            (previewData.selGid === g.key ? bgMembersHtml(g) : '') +
            '</div>';
        });
        html += (groups.length > 200 ? '<div class="bg-card">… ' + (isEn ? 'showing first 200 groups' : '已截断显示前 200 组') + '</div>' : '') + '</div>';
        // 积木列表（每名字一行；块可点击弹菜单分配角色；行/块=组色）
        html += '<div class="np-scroll">';
        previewData.rows.forEach(function (row, ri) {
          var g = previewData.rowGroup[ri];
          var gcls = g ? ' ' + g.color : '';
          var selm = (g && previewData.selGid === g.key) ? ' selm' : '';
          html += '<div class="np-row' + gcls + selm + '" data-i="' + ri + '"><span class="np-name">' + esc(row.name) + '</span><span class="np-blocks">';
          for (var bi = 0; bi < row.blocks.length; bi++) {
            var blk = row.blocks[bi];
            var role = row.roles[bi];
            var rcls = role && role !== 'sep' && role !== 'ignored' ? ('rb-' + role) : '';
            html += '<span class="np-block ' + rcls + (g ? ' bgcb-' + g.color.slice(4) : '') + '" data-i="' + ri + '" data-bi="' + bi + '" role="' + esc(role || '') + '">' +
              esc(blk.text) + (role && role !== 'sep' ? ' <b>' + esc(roleLabel(role)) + '</b>' : '') + '</span>'; // roleLabel 内含 typeof I18N 守卫（t34 观察③）
          }
          html += '</span></div>';
        });
        html += '</div>';
        n = groupsViewCount();
      }
      // t71：组列表（自动视图）移入滚动区尾（避免撐高固定区）
      if (previewData.boardView !== 'manual') {
        html += '<div class="np-groups">';
        groups.slice(0, 200).forEach(function (g) {
          html += '<div class="np-group">' + esc(g.key) + ' · ' + g.count + (isEn ? ' meas' : ' 测量') + ' · ' + esc(g.repName) + '</div>';
        });
        html += (groups.length > 200 ? '<div class="np-group">… ' + (isEn ? 'showing first 200 groups' : '已截断显示前 200 组') + '</div>' : '') + '</div>';
      }
      html += '</div>'; // t71：滚动区结束
      // t71：操作条固定（手动视图——始终可见，不随内容滚动）
      if (previewData.boardView === 'manual') html += nbActionsHtml();
      // 即时预览（当前视图方案条件数）+ 汇总句（固定尾）
      html += '<div class="np-summary-pane"><div class="np-summary">' + previewData.rows.length + ' ' +
        (isEn ? 'names grouped into' : '个名字归为') + ' <b>' + n + '</b> ' +
        (isEn ? 'conditions' : '个条件') + '</div></div>';
      html += '<div class="np-skipfooter"><button type="button" class="btn btn-sm" id="guide-skip-reset">' + esc(t('nameGuide.skipReset')) + '</button></div>'; // v1.2-I3 追加：重置「不再提示」（t31 观察-1）
      body.innerHTML = html;
      var sr = $('guide-skip-reset');
      if (sr) sr.addEventListener('click', function () {
        saveGuideSkip(false);
        T.showToast((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'The guide will ask again on the next import.' : '向导将在下次导入时再次提示。');
      });
      if (typeof I18N !== 'undefined' && I18N.applyTo) { try { I18N.applyTo(body); } catch (e) {} } // ISSUE-4（t22）：裸 typeof I18N
    }
    /** 块点击弹菜单（角色选项） */
    function openBlockMenu(blockEl) {
      closeBlockMenu();
      var menu = document.createElement('div');
      menu.className = 'np-menu';
      var items = [
        { r: 'cond', k: 'nameBlocks.thisCond' },
        { r: 'channel', k: 'nameBlocks.thisChannel' },
        { r: 'direction', k: 'nameBlocks.thisDir' },
        { r: 'ignored', k: 'nameBlocks.ignore' }
      ];
      if (blockEl.getAttribute('role') !== 'ignored') items.push({ r: 'auto', k: 'nameBlocks.autoBack' });
      items.forEach(function (it) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'np-menu-item';
        b.textContent = I18N.t(it.k);
        b.addEventListener('click', function () {
          var ri = parseInt(blockEl.getAttribute('data-i'), 10);
          var bi = parseInt(blockEl.getAttribute('data-bi'), 10);
          var row = previewData && previewData.rows[ri];
          if (row) {
            row.roles[bi] = (it.r === 'auto') ? (P.nameBlockRoles(row.name)[bi] && P.nameBlockRoles(row.name)[bi].recommended || 'ignored') : it.r;
            refreshRowCustom(row); // t37：行级标注（自定义=true → 行键进 manual map）
          }
          closeBlockMenu();
          renderBlockEditor(); // 即时预览
        });
        menu.appendChild(b);
      });
      document.body.appendChild(menu);
      var r = blockEl.getBoundingClientRect();
      menu.style.left = Math.min(r.left, window.innerWidth - 180) + 'px';
      menu.style.top = (r.bottom + 4) + 'px';
    }
    function closeBlockMenu() {
      var m = document.querySelector('.np-menu');
      if (m) m.parentNode.removeChild(m);
    }
    document.addEventListener('click', function (e) {
      var blk = e.target && e.target.closest ? e.target.closest('.np-block') : null;
      if (blk) { openBlockMenu(blk); return; }
      if (e.target && !(e.target && e.target.classList && e.target.classList.contains('np-menu'))) closeBlockMenu();
    }, true);
    /** t37/t39：块编辑器事件委托（body 常驻一次性；视图切换/组卡/画板均从此处理） */
    var nbBlockClick = false; // t41：框选拖拽后抑制点选（须显式声明——严格模式下未声明赋值=ReferenceError）
    var pvBody = $('name-preview-body');
    if (pvBody) pvBody.addEventListener('click', function (e) {
      if (!previewData) return;
      if (nbBlockClick) {
        nbBlockClick = false;
        return; // t73：阈值 8px 后微动不再进框选分支（点选走 click toggle）；>8px 框选均视为明确拖动——click 统一抑制（防 Ctrl 框选后 click toggle 抵消框选结果）；t61② 的「ctrl 放行」场景（微动框选）已由阈值修复从根上消灭
      }
      var tgt = e.target;
      // t39：视图切换（自动分组 / 手动分组画板——segmented 两视图共用）
      var seg = tgt && tgt.closest ? tgt.closest('.nb-seg') : null;
      if (seg) {
        var nv = seg.getAttribute('data-nbview');
        if (nv !== previewData.boardView) { previewData.boardView = nv; renderBlockEditor(); }
        return;
      }
      // t93：系列归并按钮（组卡区工具条）
      if (tgt && tgt.closest && tgt.closest('[data-nbop="seriesMerge"]')) {
        seriesMerge();
        return;
      }
      // t101：「↺ 合并建议」——重新检测当前条件集（候选窗与导入时机同——确认后走 t97/t99 崩溃路径：namePreview=null → 事实源重建）
      if (tgt && tgt.closest && tgt.closest('[data-nbop="suggestMerge"]')) {
        var cdata = currentData();
        if (cdata) {
          var cands = P.detectGroupCandidates(cdata.conditions);
          if (cands.length) showGroupModal(cdata, cands);
          else T.showToast((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'No merge candidates found.' : '未发现可合并的系列候选。');
        }
        return;
      }
      // t39：手动画板交互（画板按钮/卡片点选=ctrl 多选）
      if (previewData.boardView === 'manual' && previewData.board) {
        var nbBtn = tgt && tgt.closest ? tgt.closest('.nb-btn') : null;
        if (nbBtn) {
          var op = nbBtn.getAttribute('data-nbop');
          if (op === 'selAll') {
            previewData.board.cards.forEach(function (c) { if (nbVisible(c)) c.sel = true; });
            nbRerenderGrid();
          } else if (op === 'clearSel') {
            previewData.board.cards.forEach(function (c) { c.sel = false; });
            nbRerenderGrid();
          } else if (op === 'undo') {
            if (previewData.board.undo.length) {
              previewData.board.cards = JSON.parse(previewData.board.undo.pop()); // t113：撤销含移出——面板同步关闭（ci 已失效）
              if (previewData.board.history && previewData.board.history.length) previewData.board.history.pop(); // t115：条目日志同步消费（仅撤销无重做）
              nbCloseMemberList();
              previewData.board.groupName = '';
              renderBlockEditor();
            }
          } else if (op === 'group') {
            var sels0 = nbSelCards();
            if (!sels0.length) {
              T.showToast((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Select at least one card first.' : '请先选中至少一张卡。');
              return;
            }
            previewData.board.groupName = nbDefaultName(sels0[0]); // 默认=第一张选中卡的主键短名（观察①）
            renderBlockEditor();
          } else if (op === 'groupOk') {
            nbCommitGroup();
            renderBlockEditor();
          }
          return;
        }
        var nbCard = tgt && tgt.closest ? tgt.closest('.nb-card') : null;
        // t103：拆分按钮（卡内）——优先于卡片点选（单项还原）
        var nbSplit = tgt && tgt.closest ? tgt.closest('.nb-split') : null;
        if (nbSplit) {
          var sci = parseInt(nbSplit.getAttribute('data-ci'), 10);
          nbSplitCard(sci);
          return;
        }
        // t113：成员预览 → 成员清单面板（点开/再点关闭）
        var nbCmem = tgt && tgt.closest ? tgt.closest('.nb-cmem') : null;
        if (nbCmem) {
          var mci = parseInt(nbCmem.getAttribute('data-ci'), 10);
          var mlEl = $('nb-memlist');
          if (mlEl && !mlEl.classList.contains('nb-ml-hidden') && mlEl.getAttribute('data-ci') === String(mci)) nbCloseMemberList();
          else nbOpenMemberList(mci, nbCmem);
          return;
        }
        if (nbCard) {
          var ci = parseInt(nbCard.getAttribute('data-ci'), 10);
          var nbC = previewData.board.cards[ci];
          if (nbC) {
            if (e.ctrlKey) {
              nbC.sel = !nbC.sel;
              nbCard.classList.toggle('sel', nbC.sel); // 不重建 DOM：连续多选期间引用稳定
            } else {
              previewData.board.cards.forEach(function (c) { c.sel = false; });
              Array.prototype.forEach.call(document.querySelectorAll('.nb-card.sel'), function (el) { el.classList.remove('sel'); });
              nbC.sel = true;
              nbCard.classList.add('sel');
            }
            var si = $('nb-selinfo');
            if (si) si.textContent = nbSelInfo();
          }
          return;
        }
        return;
      }
      // t37：自动视图组卡事件
      if (!previewData.groups) return;
      var card = tgt && tgt.closest ? tgt.closest('.bg-card') : null;
      if (!card) return;
      var gidRaw = card.getAttribute('data-gid');
      var g = null;
      for (var i = 0; i < previewData.groups.length; i++) {
        if (previewData.groups[i].key === gidRaw) { g = previewData.groups[i]; break; }
      }
      if (!g) return;
      var btn = tgt && tgt.closest ? tgt.closest('.bg-cbtn') : null;
      if (btn) {
        var op = btn.getAttribute('data-op');
        var gid = g.key;
        if (op === 'merge') { previewData.groupOps[gid] = { op: 'merge' }; previewData.menuGid = null; }
        else if (op === 'exclude') { previewData.groupOps[gid] = { op: 'exclude' }; previewData.menuGid = null; }
        else if (op === 'split') { previewData.groupOps[gid] = { op: 'split' }; previewData.menuGid = null; }
        else if (op === 'mergeAsCond') { previewData.groupOps[gid] = { op: 'mergeAsCond', newName: g.repName }; previewData.menuGid = null; }
        else if (op === 'apply') {
          if (!g.singleTpl) {
            // t57（恢复）：auto 视图无积木列表，「逐条」（混合组）→ 跳切手动分组画板（行级/逐条操作入口）
            previewData.boardView = 'manual';
            renderBlockEditor();
            return;
          }
          previewData.groupOps[gid] = { op: 'merge' };
          previewData.renameGid = null;
        }
        else if (op === 'menu') { previewData.menuGid = (previewData.menuGid === gid) ? null : gid; previewData.renameGid = null; }
        else if (op === 'rename') { previewData.menuGid = null; previewData.renameGid = gid; }
        else if (op === 'renameOk') {
          var inp = card.querySelector('.bg-renamein');
          var v = (inp && inp.value && inp.value.trim()) ? inp.value.trim() : g.repName;
          previewData.groupOps[gid] = { op: 'rename', newName: v };
          previewData.menuGid = null; previewData.renameGid = null;
        }
        else if (op === 'restoreGroup') { delete previewData.groupOps[gid]; previewData.menuGid = null; } // t95：单组复原（取消该组操作）
        else if (op === 'applyAll') { previewData.groupOps = Object.create(null); previewData.menuGid = null; previewData.renameGid = null; }
        else if (op === 'detail') { previewData.selGid = (previewData.selGid === gid) ? null : gid; }
        renderBlockEditor();
        return;
      }
      // 卡片空白处：选中/展开成员
      previewData.selGid = (previewData.selGid === g.key) ? null : g.key;
      renderBlockEditor();
    });
    /** t113：成员清单面板——body 层浮动；移出/关闭按钮 + 点击面板外关闭（捕获阶段：先于 pvBody 冒泡处理） */
    document.addEventListener('click', function (e) {
      var ml = $('nb-memlist');
      if (!ml || ml.classList.contains('nb-ml-hidden')) return;
      var inside = e.target && e.target.closest ? e.target.closest('#nb-memlist') : null;
      if (!inside) { nbCloseMemberList(); return; }
      var rm = e.target && e.target.closest ? e.target.closest('.nb-ml-rm') : null;
      if (rm) {
        var ci = parseInt(ml.getAttribute('data-ci'), 10);
        var nm = rm.getAttribute('data-name');
        if (nbRemoveMember(ci, nm)) nbCloseMemberList();
        return;
      }
      var cls = e.target && e.target.closest ? e.target.closest('.nb-ml-close') : null;
      if (cls) nbCloseMemberList();
    }, true);
    /** t39：画板输入/勾选/框选事件（搜索、仅显示未分组、保存开关、拖拽矩形框选） */
    var nbSelRect = null; // 框选状态 {x1,y1,grid,rectEl}
    if (pvBody) pvBody.addEventListener('input', function (e) {
      if (!previewData || !previewData.board || previewData.boardView !== 'manual') return;
      var tg = e.target;
      if (tg.classList && tg.classList.contains('nb-search')) {
        previewData.board.search = tg.value;
        nbRerenderGrid();
      } else if (tg.classList && tg.classList.contains('nb-gname')) {
        previewData.board.groupName = tg.value;
      }
    });
    if (pvBody) pvBody.addEventListener('change', function (e) {
      if (!previewData || !previewData.board || previewData.boardView !== 'manual') return;
      var tg = e.target;
      if (tg.classList && tg.classList.contains('nb-chk-un')) {
        previewData.board.onlyUn = tg.checked;
        nbRerenderGrid();
      } else if (tg.classList && tg.classList.contains('nb-chk-save')) {
        previewData.board.persist = tg.checked;
      }
    });
    if (pvBody) pvBody.addEventListener('mousedown', function (e) {
      if (!previewData || !previewData.board || previewData.boardView !== 'manual') return;
      var grid = e.target && e.target.closest ? e.target.closest('#nb-grid') : null;
      if (!grid) return;
      nbSelRect = { x1: e.clientX, y1: e.clientY, grid: grid, rectEl: null, moved: false };
      e.preventDefault(); // 开始记录——移动超过阈值即框选（卡片上按住拖也能框选，点击仍走 click 点选）
    });
    document.addEventListener('mousemove', function (e) {
      if (!nbSelRect) return;
      // t73：点选阈值 4px→8px（业界常用拖拽阈值；触控板/鼠标微动 5-7px 容差——微动视为点击，click handler 走点选 toggle）
      if (!nbSelRect.moved && Math.abs(e.clientX - nbSelRect.x1) < 8 && Math.abs(e.clientY - nbSelRect.y1) < 8) return;
      if (!nbSelRect.rectEl) {
        nbSelRect.moved = true;
        var r0 = document.createElement('div');
        r0.className = 'nb-selrect';
        var g0 = nbSelRect.grid.getBoundingClientRect();
        r0.style.left = (nbSelRect.x1 - g0.left) + 'px';
        r0.style.top = (nbSelRect.y1 - g0.top) + 'px';
        r0.style.width = '0'; r0.style.height = '0';
        nbSelRect.grid.appendChild(r0);
        nbSelRect.rectEl = r0;
      }
      var gr = nbSelRect.grid.getBoundingClientRect();
      var L = Math.min(nbSelRect.x1, e.clientX) - gr.left;
      var T = Math.min(nbSelRect.y1, e.clientY) - gr.top;
      nbSelRect.rectEl.style.left = L + 'px';
      nbSelRect.rectEl.style.top = T + 'px';
      nbSelRect.rectEl.style.width = Math.abs(e.clientX - nbSelRect.x1) + 'px';
      nbSelRect.rectEl.style.height = Math.abs(e.clientY - nbSelRect.y1) + 'px';
    });
    document.addEventListener('mouseup', function (e) {
      if (!nbSelRect) return;
      var grid = nbSelRect.grid, rectEl = nbSelRect.rectEl, moved = nbSelRect.moved;
      var isCard = e.target && e.target.closest ? !!e.target.closest('.nb-card') : false;
      var needRerender = false;
      if (moved) {
        var L = Math.min(nbSelRect.x1, e.clientX), T = Math.min(nbSelRect.y1, e.clientY);
        var R = Math.max(nbSelRect.x1, e.clientX), B = Math.max(nbSelRect.y1, e.clientY);
        var hit = [];
        Array.prototype.forEach.call(grid.querySelectorAll('.nb-card'), function (el) {
          var r = el.getBoundingClientRect();
          if (L < r.right && R > r.left && T < r.bottom && B > r.top) hit.push(el);
        });
        if (!e.ctrlKey) previewData.board.cards.forEach(function (c) { c.sel = false; });
        hit.forEach(function (el) {
          var ci = parseInt(el.getAttribute('data-ci'), 10);
          if (previewData.board.cards[ci]) previewData.board.cards[ci].sel = true;
        });
        nbBlockClick = true; // 拖选后抑制随后的 click（防误点选）
        needRerender = true;
      } else {
        if (!e.ctrlKey && !isCard) {
          previewData.board.cards.forEach(function (c) { c.sel = false; }); // 空白处点击=清选区
          needRerender = true;
        }
        // t73：卡上微动（moved=false & isCard）→ 不重建 grid：点选 toggle 由后续浏览器 click 完成（classList 直改）；
        // 此处若无条件 nbRerenderGrid()，grid 重建会分离旧卡节点——click 派发在已分离节点上冒泡失效，点选丢失（用户实测「点选不切换」根因之一）
      }
      if (rectEl && rectEl.parentNode) rectEl.parentNode.removeChild(rectEl);
      nbSelRect = null;
      if (needRerender) nbRerenderGrid();
      if (nbBlockClick) {
        // t73：nbBlockClick 只为「紧随框选同元素的 click」服务（浏览器 mouseup→click 同步序列）；
        // 若框选收在不同元素（click 不触发），定时清除——残留 true 会误吞用户下一次点击（框选后首次点击丢失）
        setTimeout(function () { nbBlockClick = false; }, 0);
      }
    });
    /** t116：关闭分组面板前的「有改动未应用」确认（②；须先于 pvModal 的关闭逻辑） */
    function nbConfirmDiscard() {
      if (!nbDirty()) return true;
      var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
      var n = (previewData.board.history && previewData.board.history.length) || 0;
      return window.confirm(isEn
        ? (n + ' change(s) not applied — they will be lost if you close. Close anyway?')
        : ('有 ' + n + ' 处改动未应用，关闭后不会生效。仍要关闭吗？'));
    }
    var pvKeep = $('name-preview-keep');
    if (pvKeep) pvKeep.addEventListener('click', function () {
      var m = $('name-preview-modal');
      if (m) m.hidden = true;
      previewData = null;
    });
    /** t61④：应用=立即在当前数据重算生效（parseFile(rawText)→替换当前 data + renderAll；无 rawText 兜底提示重载） */
    function applyRebuildCurrent() {
      var src = previewData && previewData.srcData;
      if (!src || !src.rawText) {
        T.showToast((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Applied — re-load the file to see the result.' : '已应用——重新加载文件后生效。');
        return;
      }
      try {
        // R1：应用重算切换分组模型管线（buildGroupModel→groupsToConditions——行为等价，模型层承载归属视图）
        P.setPlainGroupMap(src.plainMap || null); // R10：宽表位置级决策（已拆分的块）不因画板应用而丢失
        var nd = P.buildGroupModel(src.rawText, src.fileName || '');
        if (nd) nd = P.groupsToConditions(nd);
        if (!nd) throw new Error('reparse null');
        // t75：空壳清理——应用合并/组操作后 0 器件条件自动移除（不留全 — 空行；防 processed 列空块或被归并后的残留条件）
        nd.conditions = nd.conditions.filter(function (c) { return c.devices.length > 0; });
        nd.stats.conditionCount = nd.conditions.length;
        // t89：合并来源标注——名称分组应用后器件显示来源（条件名≠器件记录名时 → srcCond=记录名）；
        // 系统名记录（跟随器）不作为独立来源标注（噪音——其归属即所属条件）；与左栏整理（mergeConditions 打标）同一显示路径
        if (nd.namePreview) {
          nd.conditions.forEach(function (c) {
            c.devices.forEach(function (d) {
              if (d.srcCond) return; // 旧整理路径已标注
              var srcIdx = d.fwdPos >= 0 ? d.fwdPos : d.revPos;
              if (srcIdx >= 0 && nd.namePreview[srcIdx]) {
                var nm = nd.namePreview[srcIdx].name;
                if (nm !== c.name && !isFollowerName(nm, nd)) d.srcCond = nm;
              }
            });
          });
        }
        nd.rawText = src.rawText; // t75：恢复可逆——重算产物保留原文（后续「恢复原始分组」仍可还原）
        nd.plainMap = src.plainMap || null; // R10：位置级决策随数据对象携带（拆分态在画板应用后保持）
        nd.mergeChain = src.mergeChain ? JSON.parse(JSON.stringify(src.mergeChain)) : null; // t117：合并链随数据对象携带（逐步拆分数据源）
        nbPruneChain(nd); // t117：与重算结果不符的链就地清除（平铺还原/条件改名后，旧链不得留用）
        // R3：可逆状态机——应用完成 = 规则快照 + GROUP_APPLIED 状态位（恢复=快照清零+规则清除+模型重算——与 t75 恢复语义统一）
        state.groupApplied = true;
        state.groupRulesSnapshot = {
          guided: (P.getGuidedRule ? P.getGuidedRule() : null),
          manual: (P.getNameManualMap ? P.getNameManualMap() : null)
        };
        var f = state.files[state.currentIndex];
        if (f) replaceFileData(f, nd);
        renderAll();
        T.showToast((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Applied — the current data has been recalculated.' : '已应用——当前数据已立即重算生效。');
      } catch (e) {
        T.showToast((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Applied — re-load the file to see the result.' : '已应用——重新加载文件后生效。');
      }
    }
    /** 应用：t39 手动画板 / t37 组级确认——存在方案改动 → manual map 全覆盖（清 guided 防优先级覆盖）；
     *  否则按首行角色分配生成 guided 规则（cond 必选；无 cond → 提示）。
     *  t39 保存开关：persist ON=持久化（下次导入自动应用）；OFF=仅本次会话生效（清持久残留）。 */
    function applyPreview() {
      if (!previewData || !previewData.rows.length) return;
      computeGroups(); // 保 rowGroup 就绪
      // t107：series 态无操作确认（合并建议后未做任何改动点「应用」）——直接关闭面板（不保存 guided——数据保持合并集）
      if (previewData.boardView === 'manual' && previewData.board && !nbDirty() &&
          Object.keys(previewData.groupOps).length === 0 && !previewData.rows.some(function (r) { return r.custom; })) {
        var mm0 = $('name-preview-modal');
        if (mm0) mm0.hidden = true;
        previewData = null;
        T.showToast((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Confirmed — current grouping kept.' : '已确认——当前分组保持。');
        return;
      }
      // t39：手动分组画板方案（视图=manual 且方案相对初始有改动）
      if (previewData.boardView === 'manual' && previewData.board && nbDirty()) {
        pushGroupUndo(); // t116：落地前压快照（撤销上一次应用用）
        var bm = Object.create(null);
        previewData.board.cards.forEach(function (card) {
          card.ri.forEach(function (ri) {
            var row = previewData.rows[ri];
            if (!row) return;
            // t75：系统名行写恒等映射——同名（Reverse/Forward）跨数据段：恒等值无覆盖问题（bm 键唯一但值恒等）；
            // 并保证 mapHit 全命中激活 manual；解析器对「恒等+方向记录」走容器语义段归属（与初始解析同源——归组/恢复往返一致）
            if (isFollowerName(row.name)) {
              bm[row.name] = row.name;
              return;
            }
            bm[row.name] = boardKeyFor(card, ri); // t45：board 键（dirty 组名/恒等/方向回退）——条件名=用户数据不翻译
          });
        });
        // R10：宽表——把画板的块级决策同步写成「位置级映射」（块位置 → 条件名）。
        //  与条件名级映射叠加：位置级定「这个块属于哪个条件」，条件名级定「这个条件并入哪个组」。
        //  逐卡遍历即可覆盖全部块：拆出来的块卡带 blockPos；未拆的容器卡由其 plainBlocks 整段覆盖。
        if (previewData.srcData && previewData.srcData.plainFixed) {
          var pm = Object.create(null);
          previewData.board.cards.forEach(function (card) {
            card.ri.forEach(function (ri) {
              var row = previewData.rows[ri];
              if (!row) return;
              var ck = boardKeyFor(card, ri);
              if (row.blockPos !== undefined) pm[row.blockPos] = ck;
              else if (row.plainBlocks && row.plainBlocks.length) {
                row.plainBlocks.forEach(function (bb) { pm[bb.pos] = ck; });
              }
            });
          });
          previewData.srcData.plainMap = pm;
        }
        // t117：合并链落盘——画板「每一步合并后的成员集合」随数据对象携带（逐步拆分的数据源），与 plainMap 并存互不覆盖。
        //  ≥1 步即收集（分次「合并→应用」时链要跨应用累积）；已存在且仍与当前条件一致的链继承保留。
        var mc = Object.create(null), mcN = 0;
        var srcMC = previewData.srcData;
        if (srcMC && srcMC.mergeChain) {
          Object.keys(srcMC.mergeChain).forEach(function (k) {
            var chK = nbChainOf(srcMC, k); // 校验（脏链自清）
            if (chK && chK.length) { mc[k] = chK; mcN++; }
          });
        }
        previewData.board.cards.forEach(function (card) {
          if (!card.mergeSteps || !card.mergeSteps.length) return;
          var stepsC = nbStepsNorm(nbStepsCopy(card.mergeSteps));
          if (!stepsC.length) return;
          var ri0 = (card.ri && card.ri.length) ? card.ri[0] : -1;
          var ck = (ri0 >= 0) ? (boardKeyFor(card, ri0) || card.key) : card.key; // 应用键（合并卡=组名）
          if (!ck) return;
          if (!stepsC[stepsC.length - 1].name) stepsC[stepsC.length - 1].name = ck; // R10-1：末步组名=应用键
          mc[ck] = stepsC;
          mcN++;
        });
        if (srcMC) srcMC.mergeChain = mcN ? mc : null;
        // t91：连续应用规则链式累计——应用态下再次分组：本轮 bm 键=上一轮映射值（条件名）→ 合成后
        // （记录名→上一轮条件名→本轮组名）再以 rawText 重算——叠加合并语义（23→20→18；不丢第一轮）
        // t107：series 态链式——board 出现成员卡（bm 键=记录名 strip 后条件名）时成员优先（拆分态拆回）
        var prev = (state.groupApplied && state.groupRulesSnapshot && state.groupRulesSnapshot.manual) ? state.groupRulesSnapshot.manual : null;
        if (!prev && state.groupApplied) prev = nbPrevMapOfData(previewData.srcData || currentData()); // N8 修：快照缺失时的翻译源
        if (prev) {
          var chained = Object.create(null);
          Object.keys(prev).forEach(function (k) {
            var mid = prev[k];
            var b0 = String(k).replace(/\.CH_Ref\(\d+\)|\.Device\(\d+\)\s*$/g, '').trim(); // 记录名→条件名/成员名
            chained[k] = (bm[b0] !== undefined) ? bm[b0] : ((bm[mid] !== undefined) ? bm[mid] : mid); // 拆分态成员优先；否则链式
          });
          bm = chained;
        }
        P.saveGuidedRuleToStorage(null); // manual 必须生效（防旧 guided 覆盖）
        if (previewData.board.persist) {
          P.saveNameManualMapToStorage(bm); // 保存规则勾选：持久化（下次导入自动应用）
        } else {
          P.setNameManualMap(bm);           // t61④：应用=立即生效（仅内存，不动 storage——解耦 persist）
        }
        if (P.getNameRules && P.getNameRules()) {
          T.showToast((typeof I18N !== 'undefined' && I18N.getLang() === 'en')
            ? 'Note: a saved custom regex rule has the highest priority — it may override this grouping.'
            : '注意：已保存的自定义规则（最高优先）可能覆盖本次分组。');
        }
        applyRebuildCurrent(); // t61④：应用=立即在当前数据重算生效
        var mm = $('name-preview-modal');
        if (mm) mm.hidden = true;
        previewData = null;
        return;
      }
      var hasOps = false, ok;
      for (ok in previewData.groupOps) {
        if (Object.prototype.hasOwnProperty.call(previewData.groupOps, ok)) { hasOps = true; break; }
      }
      var hasRowCust = previewData.rows.some(function (r) { return r.custom; });
      if (hasOps || hasRowCust) {
        pushGroupUndo(); // t116：落地前压快照
        // t37：组级批量操作落地 = manual 映射（零新对象；优先级链不变：guided 清空后 manual 生效）
        var map = Object.create(null);
        previewData.rows.forEach(function (row, ri) {
          // t75：系统名行写恒等（防同名跨段覆盖 + 保 mapHit 全命中激活 manual；解析器按容器语义段归属）
          if (isFollowerName(row.name)) {
            map[row.name] = row.name;
            return;
          }
          var g = previewData.rowGroup[ri];
          map[row.name] = rowKeyOf(ri, g);
        });
        // t91：组级路径同样链式累计（应用态下再分组叠加）；t107：成员优先公式（同手动）
        var prevM = (state.groupApplied && state.groupRulesSnapshot && state.groupRulesSnapshot.manual) ? state.groupRulesSnapshot.manual : null;
        if (!prevM && state.groupApplied) prevM = nbPrevMapOfData(previewData.srcData || currentData()); // N8 修：同上（组级路径同款翻译源）
        if (prevM) {
          var chainedM = Object.create(null);
          Object.keys(prevM).forEach(function (k) {
            var mid = prevM[k];
            var b0 = String(k).replace(/\.CH_Ref\(\d+\)|\.Device\(\d+\)\s*$/g, '').trim();
            chainedM[k] = (map[b0] !== undefined) ? map[b0] : ((map[mid] !== undefined) ? map[mid] : mid);
          });
          map = chainedM;
        }
        P.saveGuidedRuleToStorage(null); // manual 必须生效（防旧 guided 覆盖）
        P.saveNameManualMapToStorage(map);
        // t38 观察③：用户自定义正则（最高优先）存在时——提示可能覆盖本次分组（语义透明）
        if (P.getNameRules && P.getNameRules()) {
          T.showToast((typeof I18N !== 'undefined' && I18N.getLang() === 'en')
            ? 'Note: a saved custom regex rule has the highest priority — it may override this grouping.'
            : '注意：已保存的自定义规则（最高优先）可能覆盖本次分组。');
        }
      } else {
        var row0 = previewData.rows[0];
        var parts = [];
        for (var i = 0; i < row0.blocks.length; i++) {
          var role = row0.roles[i];
          if (role === 'cond' || role === 'channel' || role === 'direction') {
            parts.push({ role: role, blockIndex: i, pattern: row0.blocks[i].text });
          }
        }
        var hasCond = parts.some(function (p) { return p.role === 'cond'; });
        if (!hasCond) {
          var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
          T.showToast(isEn ? 'Mark at least one block as the condition first.' : '请先标记至少一个「条件」块。');
          return;
        }
        pushGroupUndo(); // t116：落地前压快照（guided 自动路径）
        P.saveGuidedRuleToStorage({ mode: 'guided', parts: parts, compiled: '' });
        P.saveNameManualMapToStorage(null); // 清旧 manual 残留（自动路径）
      }
      applyRebuildCurrent(); // t75：组级应用同样立即在当前数据重算生效（与手动路径一致——应用即时生效，恢复才有对称语义）
      var m = $('name-preview-modal');
      if (m) m.hidden = true;
      previewData = null;
    }
    var pvApply = $('name-preview-apply');
    if (pvApply) pvApply.addEventListener('click', applyPreview);
    /* R10-2 修：撤销后面板里的画板内容已陈旧（数据已回滚，画板还是撤销前的决策），
     *  再点「应用」会把撤销前的 plainMap/映射重新落地 = 静默回滚撤销。
     *  故绑定处自己接管 click（undo + 关面板 + 置空 previewData，与 apply/恢复原始分组同口径），
     *  不再走 bindGroupUndoBtn——否则会绑上第二个监听器把撤销连做两次。 */
    (function () {
      var b = $('name-preview-undo-apply');
      if (b) b.addEventListener('click', function () {
        undoLastApply();
        var mm0 = $('name-preview-modal');
        if (mm0 && !mm0.hidden) { mm0.hidden = true; previewData = null; }
      });
      refreshGroupUndoBtn();
    })();
    var pvClear = $('name-preview-clear');
    if (pvClear) pvClear.addEventListener('click', function () {
      // t75：恢复原始分组（应用可逆）——清规则（guided/manual 内存+存储）→ 原始文本无规则重解析 → 还原数据 + 条件列表回流
      P.saveGuidedRuleToStorage(null);
      P.saveNameManualMapToStorage(null);
      P.setPlainGroupMap(null); // R10：宽表位置级决策一并清除（恢复=回到顺序切组默认）
      var restored = false;
      var cur = currentData();
      if (cur) cur.mergeChain = null; // t117：合并链一并清除（恢复=回到原始条件；与 plainMap 清空同位）
      if (cur && cur.rawText) {
        try {
          // R1：恢复走分组模型管线（buildGroupModel→groupsToConditions——与应用同源；行为等价）
          var nd = P.buildGroupModel(cur.rawText, cur.fileName || '');
          if (nd) nd = P.groupsToConditions(nd);
          if (nd) {
            nd.rawText = cur.rawText; // t75：保持原文（下次恢复仍可还原）
            nd.mergeChain = null; // t117：合并链不留（恢复=回到原始条件）
            var f = state.files[state.currentIndex];
            if (f) replaceFileData(f, nd);
            restored = true;
          }
        } catch (e) { /* 还原失败 → 回退提示 */ }
      }
      // R3：可逆状态机——恢复 = GROUP_ORIGINAL（快照清零）+ 规则清除 + 模型重算（与应用对称）
      state.groupApplied = false;
      state.groupRulesSnapshot = null;
      state.groupSeriesSnap = null; // t105：系列合并决策快照一并清除（恢复=全量）
      clearGroupUndo(); // t116：全量恢复 → 应用撤销栈一并清空（栈内快照已无意义）
      renderAll(); // 左侧条件列表/汇总/详情/图表同步回流（含 prefs 按名匹配）
      var m = $('name-preview-modal');
      if (m) m.hidden = true;
      previewData = null;
      T.showToast((typeof I18N !== 'undefined' && I18N.getLang() === 'en')
        ? (restored ? 'Restored — original grouping recalculated.' : 'Rules cleared — re-load the file to restore.')
        : (restored ? '已恢复原始分组——当前数据已还原。' : '规则已清除——重新加载文件以还原。'));
    });
    var pvModal = $('name-preview-modal');
    if (pvModal) {
      // t116：未应用就关面板（点遮罩空白处）先问一次；「全部保持原样」按钮不问（那本来就是放弃预览）
      pvModal.addEventListener('click', function (e) {
        if (e.target !== pvModal) return;
        if (!nbConfirmDiscard()) return;
        pvModal.hidden = true;
      });
      // t61③：滚轮穿透——面板内滚动容器（np-scroll/滚动区）滚到边界时阻止，主页面不随滚；t71：滚动容器换为 .nb-scrollbody（nb-grid 已在滚动区内自然伸展，不再自滚）
      // t93：np-scroll 已取消内滚（t85 单滚动层）——非滚动容器不作边界判定（否则 scrollTop=0/无余量 → 全部 preventDefault——内容区滚轮偶发失效）
      pvModal.addEventListener('wheel', function (e) {
        var sc = null, tgt = e.target;
        if (tgt && tgt.closest) {
          sc = tgt.closest('.nb-scrollbody .np-scroll');
          if (sc && sc.scrollHeight <= sc.clientHeight + 1) sc = null; // t93：无滚动余量的 np-scroll → 下移滚动层
          if (!sc) sc = tgt.closest('.nb-scrollbody');
          if (!sc) sc = tgt.closest('.name-preview-body');
        }
        if (sc) {
          var top = sc.scrollTop <= 0;
          var bottom = (sc.scrollHeight - sc.scrollTop - sc.clientHeight) <= 1;
          if ((e.deltaY < 0 && top) || (e.deltaY > 0 && bottom)) e.preventDefault();
        } else {
          e.preventDefault(); // modal 内非滚动区（标题/msg/actions）→ 主页面不滚
        }
      });
    }
    /** t63-F2：maybeShowNamePreview 死代码清理——t47 轻提示改造后不再被调用（触发走 maybeShowNameGuideOrPreview）；手动入口 btn-name-groups 直接 showNamePreview */
    var ngBtn = $('btn-name-groups');
    if (ngBtn) ngBtn.addEventListener('click', function () {
      var cur = currentData();
      // t99：合并落地后 namePreview=null（t97）——按钮仍可打开（conditions 事实源 fallback）
      if (cur && (cur.namePreview || (cur.conditions && cur.conditions.length))) showNamePreview(cur);
    });
    JVMain.showNamePreview = showNamePreview; // 供强制打开/测试

    /* ---------- v1.2-I3：名字理解向导（导入自动弹，spec 5.1/5.2） ---------- */
    var guideData = null; // { data, step, choice, mode, samples }
    var guideSkip = false;
    function loadGuideSkip() { guideSkip = false; try { guideSkip = localStorage.getItem('jv_guide_skip') === '1'; } catch (e) {} }
    function saveGuideSkip(v) { try { v ? localStorage.setItem('jv_guide_skip', '1') : localStorage.removeItem('jv_guide_skip'); } catch (e) {} guideSkip = !!v; }
    /** 触发：mix/none 非单一明确 → 弹向导（skip 记忆则不弹）；single 高置信不弹 */
    function maybeShowNameGuide(data) {
      if (guideSkip) return false;
      if (!data || data.sourceFormat !== 'raw' || !data.namePreview || !data.namePreview.length) return false;
      var mix = P.detectNameTemplateMix(data.namePreview.map(function (p) { return p.name; }));
      if (mix.state === 'single') return false;
      showNameGuide(data);
      return true;
    }
    function showNameGuide(data) {
      var m = $('name-guide-modal'), body = $('name-guide-body');
      if (!m || !body) return;
      if (!m.hidden) return;
      var seen = Object.create(null), samples = [];
      data.namePreview.forEach(function (p) { if (!seen[p.name] && samples.length < 4) { seen[p.name] = true; samples.push(p.name); } });
      guideData = { data: data, step: 1, choice: 'recommended', mode: 'mode2', samples: samples };
      m.hidden = false;
      renderGuide();
    }
    function guideRoleLabel(r) {
      var map = { cond: 'nameBlocks.cond', channel: 'nameBlocks.channel', seq: 'nameBlocks.seq', direction: 'nameBlocks.direction', ignored: 'nameBlocks.ignored' };
      var key = map[r];
      return key ? (typeof I18N !== 'undefined' ? I18N.t(key) : key) : '';
    }
    /** 由 choice/mode 生成候选 guided parts（首行块索引；'whole'/'mode1'=整名=null 特殊） */
    function guideCandidate() {
      if (!guideData || !guideData.data.namePreview.length) return null;
      if (guideData.choice === 'whole' || guideData.mode === 'mode1') return null; // 整名=条件（旧行为）
      var row0 = guideData.data.namePreview[0];
      var blocks = P.splitNameBlocks(row0.name);
      var roles = P.nameBlockRoles(row0.name);
      var parts = [];
      var condIdx = null;
      blocks.forEach(function (b, i) {
        var rec = roles[i];
        if (guideData.mode === 'mode3') { if (i === 0) condIdx = 0; return; }
        if (!rec || !rec.recommended) return;
        if (rec.recommended === 'cond') condIdx = i;
        else if (rec.recommended === 'channel') parts.push({ role: 'channel', blockIndex: i, pattern: b.text });
        else if (rec.recommended === 'direction') parts.push({ role: 'direction', blockIndex: i, pattern: b.text });
      });
      if (condIdx === null && guideData.mode !== 'mode3') return null; // 无 cond 候选 → 走手动
      if (condIdx === null && guideData.mode === 'mode3') condIdx = 0;
      parts.unshift({ role: 'cond', blockIndex: condIdx, pattern: blocks[condIdx].text });
      return { mode: 'guided', parts: parts, compiled: '' };
    }
    /** 按候选 parts 模拟分组（预览） */
    function groupsForCandidate(cand) {
      var groups = Object.create(null), order = [];
      guideData.data.namePreview.forEach(function (p) {
        var k;
        if (!cand) k = p.name; // 整名=条件
        else {
          var blocks = P.splitNameBlocks(p.name);
          k = '';
          var ok = true;
          cand.parts.forEach(function (part) {
            if (part.role !== 'cond') return;
            var b = blocks[part.blockIndex];
            if (!b) { ok = false; return; }
            k += b.text;
          });
          if (!ok || k === '') k = p.name;
        }
        if (!groups[k]) { groups[k] = { key: k, count: 0, example: p.name }; order.push(k); }
        groups[k].count++;
      });
      return order.map(function (k) { return groups[k]; });
    }
    function renderGuide() {
      var body = $('name-guide-body');
      if (!body || !guideData) return;
      var isEn = (typeof I18N !== 'undefined' && I18N.getLang() === 'en');
      var html = '';
      var t = function (k) { return (typeof I18N !== 'undefined') ? I18N.t(k) : k; }; // t34 观察③：typeof 守卫统一
      if (guideData.step === 1) {
        html += '<div class="np-step-title"><b>' + (isEn ? 'Step 1 · ' : '第 1 步 · ') + esc(t('nameGuide.step1')) + '</b></div>';
        html += '<div class="np-step-desc">' + esc(t('nameGuide.step1Desc')) + '</div>';
        guideData.samples.forEach(function (nm) {
          var blocks = P.splitNameBlocks(nm);
          var roles = P.nameBlockRoles(nm);
          html += '<div class="np-row"><span class="np-name">' + esc(nm) + '</span><span class="np-blocks">';
          blocks.forEach(function (b, i) {
            var r = roles[i];
            var lbl = r && r.recommended ? guideRoleLabel(r.recommended) : '';
            var rcls = r && r.recommended ? ('rb-' + r.recommended) : '';
            html += '<span class="np-block ' + rcls + '">' + esc(b.text) + (lbl ? ' <b>' + esc(lbl) + '</b>' : '') + '</span>';
          });
          html += '</span></div>';
        });
      } else if (guideData.step === 2) {
        html += '<div class="np-step-title"><b>' + (isEn ? 'Step 2 · ' : '第 2 步 · ') + esc(t('nameGuide.step2')) + '</b></div>';
        html += '<div class="np-step-desc">' + esc(t('nameGuide.step2Desc')) + '</div>';
        var choiceKey = guideData.choice === 'whole' ? 'whole' : (guideData.choice === 'none' ? 'none' : 'recommended');
        html += '<div class="np-choices">';
        [['recommended', 'nameGuide.optRecommended'], ['whole', 'nameGuide.optWhole'], ['none', 'nameGuide.optNone']].forEach(function (c) {
          html += '<label class="np-choice"><input type="radio" name="guide-choice" value="' + c[0] + '"' + (choiceKey === c[0] ? ' checked' : '') + '> ' + esc(t(c[1])) + '</label>';
        });
        html += '</div>';
        html += '<div class="np-modes">';
        [['mode1', 'nameGuide.modeCard1', 'nameGuide.modeCard1Desc'], ['mode2', 'nameGuide.modeCard2', 'nameGuide.modeCard2Desc'], ['mode3', 'nameGuide.modeCard3', 'nameGuide.modeCard3Desc']].forEach(function (c) {
          html += '<label class="np-mode' + (guideData.mode === c[0] ? ' np-mode-sel' : '') + '"><input type="radio" name="guide-mode" value="' + c[0] + '"' + (guideData.mode === c[0] ? ' checked' : '') + '><b>' + esc(t(c[1])) + '</b><span>' + esc(t(c[2])) + '</span></label>';
        });
        html += '</div>';
      } else {
        var cand = guideCandidate();
        var groups = groupsForCandidate(cand);
        html += '<div class="np-step-title"><b>' + (isEn ? 'Step 3 · ' : '第 3 步 · ') + esc(t('nameGuide.step3')) + '</b></div>';
        html += '<div class="np-summary">' + guideData.data.namePreview.length + ' ' +
          (isEn ? 'names grouped into' : '个名字归为') + ' <b>' + groups.length + '</b> ' + (isEn ? 'conditions' : '个条件') + '</div>';
        html += '<div class="np-groups">';
        groups.slice(0, 200).forEach(function (g) {
          html += '<div class="np-group">' + esc(g.key) + ' · ' + g.count + (isEn ? ' meas' : ' 测量') + ' · ' + esc(g.example) + '</div>';
        });
        html += (groups.length > 200 ? '<div class="np-group">… ' + (isEn ? 'showing first 200 groups' : '已截断显示前 200 组') + '</div>' : '') + '</div>';
        html += '<div class="np-step-actions">' +
          '<button type="button" class="btn btn-primary" data-gid="confirm">' + esc(t('nameGuide.confirm')) + '</button>' +
          '<button type="button" class="btn" data-gid="review">' + esc(t('nameGuide.review')) + '</button>' +
          '<button type="button" class="btn" data-gid="keep">' + esc(t('nameGuide.keep')) + '</button></div>';
      }
      body.innerHTML = html;
      var backB = $('name-guide-back'), nextB = $('name-guide-next');
      if (backB) backB.hidden = guideData.step === 1;
      if (nextB) nextB.hidden = guideData.step === 3;
    }
    /** body 事件委托：单选/模式卡/step3 按钮 */
    var gBody = $('name-guide-body');
    if (gBody) gBody.addEventListener('change', function (e) {
      var t = e.target;
      if (t.name === 'guide-choice') { guideData.choice = t.value; if (t.value !== 'none') guideData.mode = 'mode2'; }
      else if (t.name === 'guide-mode') { guideData.mode = t.value; guideData.choice = 'recommended'; }
    });
    if (gBody) gBody.addEventListener('click', function (e) {
      var g = e.target && e.target.getAttribute ? e.target.getAttribute('data-gid') : null;
      if (!g) return;
      if (g === 'confirm') {
        var cand = guideCandidate();
        if (cand) { P.saveGuidedRuleToStorage(cand); saveGuideSkip(true); }
        else { saveGuideSkip(true); } // 整名=条件：无规则（旧行为），记忆 skip
        closeGuide();
        T.showToast((typeof I18N !== 'undefined' && I18N.getLang() === 'en') ? 'Applied — re-load the file to see the result.' : '已应用——重新加载文件后生效。');
      } else if (g === 'review') { guideData.step = 2; renderGuide(); }
      else if (g === 'keep') { closeGuide(); }
    });
    function closeGuide() { var m = $('name-guide-modal'); if (m) m.hidden = true; guideData = null; }
    var gBack = $('name-guide-back');
    if (gBack) gBack.addEventListener('click', function () {
      if (guideData && guideData.step > 1) { guideData.step--; renderGuide(); }
      else closeGuide();
    });
    var gNext = $('name-guide-next');
    if (gNext) gNext.addEventListener('click', function () {
      if (!guideData) return;
      if (guideData.step === 1) { guideData.step = 2; renderGuide(); }
      else if (guideData.step === 2) {
        if (guideData.choice === 'none') { closeGuide(); var cur = currentData(); if (cur && cur.namePreview) showNamePreview(cur); return; } // 手动 → 块编辑器
        guideData.step = 3; renderGuide();
      }
    });
    var gModal = $('name-guide-modal');
    if (gModal) gModal.addEventListener('click', function (e) { if (e.target === gModal) closeGuide(); });
    /** 触发集成（t47）：addFile 后默认**不弹**分组 modal——多模板/低置信仅轻提示（手动入口 🧩）；
     *  single 高置信静默；已有规则（nameRules/guided/manual 全覆盖）生效时静默（语义不变）。 */
    function maybeShowNameGuideOrPreview(data) {
      if (!data || data.sourceFormat !== 'raw' || !data.namePreview || !data.namePreview.length) return;
      var mixRows = data.namePreview.filter(function (p) { return !isFollowerName(p.name, data); });
      if (!mixRows.length) return;
      var mix = P.detectNameTemplateMix(mixRows.map(function (p) { return p.name; }));
      if (mix.state === 'single') return; // 单模板高置信：自动归并，静默
      var allPlain = mixRows.every(function (p) { return !/(CH_Ref|Device)/i.test(p.name); });
      if (allPlain && data.conditions && data.conditions.length === mixRows.length) return; // 容器主名均为独立条件名，无需打扰
      if (P.getNameRules && P.getNameRules()) return; // 自定义正则（最高优先）已生效 → 静默
      var guided = P.getGuidedRule && P.getGuidedRule();
      if (guided) return; // guided 块规则已生效 → 静默
      var manual = P.getNameManualMap && P.getNameManualMap();
      if (manual && Object.keys(manual).length) {
        var hit = 0;
        data.namePreview.forEach(function (p) { if (manual[p.name] !== undefined) hit++; });
        if (hit === data.namePreview.length) return; // 手动映射记忆全覆盖：解析时已自动应用 → 静默
      }
      T.showToast((typeof I18N !== 'undefined' && I18N.getLang() === 'en')
        ? 'Multiple name patterns detected — open "🧩 Condition Grouping" if you need to group them.'
        : '检测到多种命名模式——如需分组请打开「🧩 条件分组」。');
    }
    loadGuideSkip();
    JVMain.showNameGuide = showNameGuide; // 供强制打开/测试
    JVMain._nbBoard = function () { return previewData ? previewData.board : null; }; // t115：只读审计口——条目化撤销栈/操作日志（history）
    JVMain._maybeShowNameGuideOrPreview = maybeShowNameGuideOrPreview;
    JVMain._loadGuideSkip = loadGuideSkip; // 供测试（重置「不再提示」场景同步模块变量）

    return {
      onLangChanged: function () {
        var gm2 = $('name-guide-modal');
        if (gm2 && !gm2.hidden && guideData && typeof renderGuide === 'function') renderGuide();
        var pe = $('name-preview-modal');
        if (pe && !pe.hidden && previewData && typeof renderBlockEditor === 'function') renderBlockEditor();
      }
    };
  }

  global.JVGroupingUI = { init: init };
})(typeof window !== 'undefined' ? window : globalThis);
