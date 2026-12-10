// ==UserScript==
// ==抵制欺诈用户，愿世界没有网络诈骗！==
// @name         知乎发评反诈检测
// @namespace    com.antifraud.zhihu.viax
// @version      1.0.30
// @description  检测知乎评论是否真实发出：登录视角走页面 fetch，游客视角走 GM+显式 Cookie/UA/Referer，双视角扫描旧版评论接口，判定「正常发出 / 仅自己可见 / 未公开」。三保险触发：网络捕获 + DOM 监听 + 手动按钮；按钮自动贴住蓝色「发布」按钮，发布后原地保持，快速滚动不脱队。当前适配安卓Via、X浏览器。
// @match        https://www.zhihu.com/*
// @match        https://zhuanlan.zhihu.com/*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @grant        GM_addStyle
// ==/UserScript==

/*
 * 数据通道：旧版 /api/v4/answers|articles/<id>/comments 接口（v5 被风控墙时依旧 200）。
 * 双视角：登录=GM 默认带 Cookie；游客=GM({anonymous:true})（Via 实现完全跳过 Cookie）。
 * 判定：游客可见=正常发出；登录可见+游客缺失=仅自己可见（shadowban 嫌疑）；
 *       登录不可见=未公开；403=该视角被风控，如实标注。
 * v1.0.2 幂等守卫 + 按钮自愈；v1.0.3 visualViewport 定位（修缩放漂移）；
 * v1.0.4 尝试 sticky 容器；v1.0.5 改 fixed 宿主 + visualViewport 平移补偿
 * （快滑不再脱队；意外移出可视区时自动回到右上角），并新增「发布」按钮锚定：
 * 评论区出现蓝色「发布」时按钮自动停在其下方 8px，发布完成后原地保持。
 * v1.0.6 修复 status=0 / 数据不可达：
 *   - 登录视角改用 unsafeWindow.fetch（自动带 HttpOnly z_c0，是真正的登录态请求）
 *   - 游客视角 GM_xmlhttpRequest 显式补 UA / Referer / Accept-Language / Origin +
 *     headers.cookie（把可读的 d_c0/token_z 拼上），模拟真浏览器请求
 *   - parsePage 补上 /question/<qid>/answer/<aid> 正则（知乎最常见的回答页）
 *   - 错误日志里打印响应体前 300 字，下次报错能直接看到原因
 * v1.0.7 修复楼中楼（reply-in-reply）检测：
 *   - 捕获评论 POST body，抽取 reply_comment_id（父评论 ID）
 *   - saveCapturedComment 新增 replyCommentId 字段
 *   - scanLegacy 有 replyCommentId 时直接扫 /comments/<pid>/child_comments
 *   - buildTask 透传 replyCommentId
 * v1.0.8 支持首页/推荐流等任意页面自动检测：
 *   - saveCapturedComment 持久化 resourceType + resourceId（从 POST body 或响应 comment 对象抽）
 *   - buildTask 资源优先级：last 记录 > POST body > 响应 comment > URL 解析
 *   - 根评论/楼中楼统一：只要发过评论就自动检测，不再限定在回答/专栏页
 *   - toast 提示「已记录 answer/12345 根评论」或「已记录楼中楼 父=12345」
 * v1.0.9 修复根评论 resourceType/Id 抽不到：
 *   - extractNodeMeta 加深兜底：从 comment.url / POST 响应根结构 / comment.resource
 *     等多路径解析 resourceType/Id/replyCommentId
 *   - 资源类型自动单数化（answers→answer, articles→article）
 *   - buildTask 返回 null 时 toast 明确说明缺少什么，便于用户反馈定位
 * v1.0.10 修复 POST 响应找不到 comment 对象：
 *   - isCommentLike 条件大幅放宽：任何带 id + content 的对象都视为 comment
 *   - collectComments 额外扫顶层 data/comment/result 等常见字段
 *   - handleApiCapture 失败时把响应体前 400 字打到 toast 方便定位
 *   - isCommentWrite 放宽排除列表，POST /comments 一律捕获（除了点赞/举报）
 * v1.0.11 修复根评论被误判为楼中楼：
 *   - 根因：reply_comment_id/resource_id 在"不存在"时被 API 填 0（而不是 null），
 *     导致 replyCommentId='0' 被当真，走 /comments/0/child_comments → 404 评论不存在
 *   - 所有 meta 抽取路径统一过滤 0 值（0 / "0" / "" → null）
 *   - buildTask 再兜底：replyCommentId === '0' 强制走根评论分支
 * v1.0.12 修复 replyCommentId 被 resourceId 污染（幽灵命中根因）：
 *   - 根因：知乎 POST 响应根对象 parent_comment_id 字段，根评论时被填成 resource_id
 *     （如 answer id=2108243336775652188），extractNodeMeta 路径 5 把它当成 replyCommentId
 *     存入 → buildTask 走 child_comments 分支 → API 404 + 幽灵命中（扫了别的评论列表）
 *   - sanitizeMeta 增加 replyCommentId 与 resourceId 冲突检测：相等时 replyCommentId=null
 *   - mergeMeta replyCommentId 赋值改成显式检查 null/0/空，防 truthy "0" 覆盖
 *   - extractNodeMeta 路径 5 (root.parent_comment_id/root.root_comment_id) 加条件：
 *     只有当 resourceId 不同时才把 root.parent_comment_id 当作 replyCommentId
 * v1.0.13 修复搜索页/信息流发评论后 resourceId 缺失（rid=null）：
 *   - 根因：知乎 SPA 内嵌评论面板（搜索页、推荐流等）comment 对象里可能不带 resource_id，
 *     且 parsePage 无法解析搜索页 URL → resourceId 全程为 null → buildTask 缺少资源定位
 *   - handleApiCapture 把 POST URL 传给 saveCapturedComment，mergeMeta 时加 extractMetaFromUrl(postUrl)
 *     兜底：POST URL 格式 /api/v4/<type>s/<id>/comments 一定带资源 ID，是最可靠兜底
 * v1.0.14 修复楼中楼检测（回复楼中楼/回复根评论均可靠）：
 *   - 根因：extractPostMeta 优先级 reply_comment_id→root_comment_id，错把"直接回复目标 id"
 *     当作 child_comments URL 的父 id。知乎评论只有两级，child_comments 必须用 root_comment_id
 *   - meta 字段新增 rootCommentId（根评论 id），legacyUrlFor 优先用它
 *   - extractMetaFromUrl 抽 POST URL /api/v4/comments/<root_id>/child_comments 里的 root_id
 *   - sanitizeMeta 过滤 rootCommentId 的 0 值，replyCommentId==resourceId 时置 null
 * v1.0.24 大评论区可达性修复（实测 answer/2108963304479650225，totals=304，评论不可达根因）：
 *   - 根因1：旧版顶层列表实测是【扁平列表】——回复楼中楼的评论也出现在顶层 data 里
 *     （实测排在最后一条），而楼中楼任务此前只扫 child_comments；child_comments 被风控墙
 *     （200 + {"error":{need_login:true,redirect:".../unhuman..."}}）时 all 为空 →
 *     被误报成「评论数据不可达（nocache）」
 *   - 根因2：PAGE_LIMIT=8 页×20 条只覆盖 160 条，评论多的回答（本例 259 条可达）扫不到表尾
 *   - 修复：楼中楼 child_comments 被墙/未命中 → 兜底扫顶层扁平列表；顶层列表用 totals 反推
 *     末页 offset 从表尾向前扫（新评论在表尾，1-3 页即命中）；全量分页上限提到 30 页（600 条）；
 *     分页跟随 paging.next；风控墙响应显式识别记 log；网络瞬时失败自动重试一次；
 *     顶层 miss 后补充扫已收根评论的 child_comments（并修原来 is_end 误 break 整个循环的 bug）
 * v1.0.25 面板新增「继续检测」按钮（「开始检测」右侧，灰色次按钮）：
 *   - 一键重复上一次检测：直接复用 zaf_last_result 里存的完整 task（含 resourceType/Id、
 *     rootCommentId 等已解析字段），无需手动往输入框粘贴内容；无历史记录时退化为
 *     buildTask(null)（按最新捕获记录检测）
 *   - 适用：首次检测遇「评论未刷新出 / 后台审核超 10 秒」漏检时一键重扫
 * v1.0.29 面板右上角控制按钮优化：
 *   - 「×」关闭按钮放大为 26×26 正方形热区（与「开始检测」按钮等高，易于触摸），
 *     并新增同尺寸「–」最小化按钮
 *   - 最小化只隐藏界面、不中断正在进行的检测；检测完成（done/error）后自动恢复显示
 *   - 「×」为彻底关闭：检测结束也不会自动弹出；点「检」重新打开会重置该状态
 * v1.0.30 按钮定位与结果面板行为：
 *   - 默认「检」固定在左上角，不随页面滚动改变相对屏幕位置；点「回复」也不再自动贴到发布按钮下
 *   - 拖到右下角（12 小时制 4–5 点钟区域）松手 → 开启「跟随发布按钮」模式，回复时自动贴到发布按钮下方；
 *     拖到其他位置松手 → 固定在落点（并取消该模式）
 *   - 检测结果为「已正常发出」时，面板 10 秒后自动最小化收起；其他结论（疑似 shadowban/被拦截/无法判定等）不自动收起
 *   - 自动收起计时期间，用户触碰面板或任一按钮即取消本次自动收起
 */

(function () {
  'use strict';

  // 幂等守卫：Via 按 tab 去重注入，但个别路径可能重复注入；本脚本全局只初始化一次
  var PAGE_WIN;
  try {
    PAGE_WIN = (typeof unsafeWindow !== 'undefined') ? unsafeWindow : window;
  } catch (e) {
    PAGE_WIN = window;
  }
  try {
    if (PAGE_WIN.__zafLoaded) return;
  } catch (e) { }
  try { PAGE_WIN.__zafLoaded = 1; } catch (e) { }
  try { console.log('[ZAF] userscript eval ' + location.href); } catch (e) { }

  // ================= 基础工具 =================
  var WWW_BASE = 'https://www.zhihu.com';
  var ZH_BASE = 'https://zhuanlan.zhihu.com';
  var PAGE_SIZE = 20;
  var PAGE_MAX = 30;       // 顶层列表单视角最多页数（~600 条；命中/is_end 提前退出）
  var PAGE_SLEEP = 350;
  var CHILD_PAGE_MAX = 12; // 楼中楼 child_comments 快通道最多页数
  var SUPP_ROOTS = 24;     // 顶层 miss 后补充扫描的根评论数（每个只扫 1 页）

  function clip(s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.substring(0, n) : s;
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function normalizeText(s) {
    if (s == null) return '';
    s = String(s).replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
    return s.replace(/\s+/g, ' ').trim();
  }

  function textOfContent(c) {
    if (c == null) return '';
    if (typeof c === 'string') return normalizeText(c);
    if (typeof c === 'object') {
      if (typeof c.text === 'string') return normalizeText(c.text);
      if (typeof c.html === 'string') return normalizeText(c.html);
    }
    return '';
  }

  // 游客视角 GM 请求，降级链：
  // 有辅助 Cookie 时：优先用辅助 Cookie（真·第三方视角，能检测 shadowban）
  // 无辅助 Cookie 时：三层降级保证可达（但 guest==login，shadowban 检测失效）
  // 1) GM anonymous:true + 显式 Cookie 头
  // 2) GM anonymous:false
  // 3) fetch credentials:'same-origin'
  function gmFetchJson(url, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      if (typeof GM_xmlhttpRequest === 'undefined') {
        resolve({ status: -1, json: null, head: 'GM_xmlhttpRequest unavailable' });
        return;
      }
      // Cookie 优先级：辅助 Cookie（第三方视角）> 显式传参 > document.cookie
      var cookieHeader = opts.cookies || getHelperCookieHeader();
      var hasHelper = !!getHelperCookieHeader();
      if (!cookieHeader) {
        try { cookieHeader = document.cookie || ''; } catch (e) { cookieHeader = ''; }
      }
      var headers = {
        'Accept': opts.accept || 'application/json, text/plain, */*',
        'Accept-Language': opts.acceptLanguage || 'zh-CN,zh;q=0.9',
        'Referer': opts.referer || WWW_BASE + '/',
        'User-Agent': opts.ua || navigator.userAgent,
        'Origin': opts.origin || WWW_BASE
      };
      if (cookieHeader) headers['Cookie'] = cookieHeader;

      // 终极降级：fetch credentials:'same-origin'
      var tryFetchSameOrigin = function () {
        try {
          PAGE_WIN.fetch(url, { credentials: 'same-origin', cache: 'no-store' })
            .then(function (r) {
              return r.text().then(function (txt) {
                var j = null;
                try { j = JSON.parse(txt); } catch (e) { }
                var res = { status: r.status, json: j, head: '[fetch-so] ' + clip(txt, 300) };
                if (hasHelper) res.head += ' (helperCookie-fetchFallback)';
                resolve(res);
              });
            })
            .catch(function (e) {
              resolve({ status: 0, json: null, head: 'fetch-so-fail:' + clip(e && e.message || e, 80) });
            });
        } catch (e) {
          resolve({ status: 0, json: null, head: 'fetch-so-throw:' + clip(e && e.message || e, 80) });
        }
      };

      var attempt = 0;
      var doRequest = function () {
        var anonymousMode = (attempt === 0);
        GM_xmlhttpRequest({
          method: 'GET',
          url: url,
          anonymous: anonymousMode,
          headers: headers,
          timeout: opts.timeout || 15000,
          onload: function (r) {
            var j = null;
            try { j = JSON.parse(r.responseText); } catch (e) { }
            var res = { status: r.status, json: j, head: clip(r.responseText, 300), usedHelper: hasHelper };
            if (attempt > 0) res.head = '[gm' + attempt + '] ' + res.head;
            resolve(res);
          },
          onerror: function () {
            attempt++;
            if (attempt < 2) { doRequest(); } else { tryFetchSameOrigin(); }
          },
          ontimeout: function () {
            attempt++;
            if (attempt < 2) { doRequest(); } else { tryFetchSameOrigin(); }
          }
        });
      };
      doRequest();
    });
  }

  // 登录视角：页面内 fetch，自动带 HttpOnly z_c0 和所有 Cookie，请求最接近真实浏览器
  function fetchLoggedJson(url) {
    return new Promise(function (resolve) {
      var f = PAGE_WIN.fetch;
      if (typeof f !== 'function') {
        resolve({ status: -1, json: null, head: 'fetch unavailable' });
        return;
      }
      var timer = setTimeout(function () { resolve({ status: 0, json: null, head: 'timeout' }); }, 15000);
      try {
        f.call(PAGE_WIN, url, { credentials: 'include', cache: 'no-store' })
          .then(function (r) {
            clearTimeout(timer);
            return r.text().then(function (txt) {
              var j = null;
              try { j = JSON.parse(txt); } catch (e) { }
              resolve({ status: r.status, json: j, head: clip(txt, 300) });
            });
          })
          .catch(function (e) {
            clearTimeout(timer);
            resolve({ status: 0, json: null, head: 'fetch-catch:' + clip(e && e.message || e, 120) });
          });
      } catch (e) {
        clearTimeout(timer);
        resolve({ status: 0, json: null, head: 'fetch-throw:' + clip(e && e.message || e, 120) });
      }
    });
  }

  function readableCookies() {
    // 页面可读 Cookie（不含 HttpOnly z_c0）——主要是 d_c0 / token_z 等游客态标志
    try { return document.cookie || ''; } catch (e) { return ''; }
  }

  // ================= 评论对象识别与匹配 =================
  function authorInfo(node) {
    if (!node || typeof node !== 'object') return null;
    var a = node.author || node.member || node.user;
    if (!a || typeof a !== 'object') return null;
    if (a.member && a.member.url_token) a = a.member;
    var token = a.url_token || a.urlToken || null;
    var name = typeof a.name === 'string' ? a.name : null;
    return (token || name) ? { token: token, name: name } : null;
  }

  function recentEnough(node, task) {
    if (node.created_time == null) return true;
    try {
      return Number(node.created_time) * 1000 >= (task.createdAt || Date.now()) - 300000;
    } catch (e) { return true; }
  }

  function matchComment(node, task) {
    if (!node || typeof node !== 'object') return false;
    if (task.commentId && node.id != null && String(node.id) === String(task.commentId)) return true;
    if (task.authorToken) {
      var ai = authorInfo(node);
      if (ai && ai.token && ai.token === String(task.authorToken) && recentEnough(node, task)) return true;
    }
    var t = textOfContent(node.content);
    if (t && task.contentText) {
      var a = normalizeText(task.contentText);
      if (a.length >= 4) {
        var head = a.substring(0, 24);
        if (t.indexOf(head) !== -1) return true;
        if (a.length > 28 && t.length > 28) {
          var tail = a.substring(a.length - 16);
          if (t.indexOf(tail) !== -1) return true;
        }
      }
    }
    return false;
  }

  function isCommentLike(o) {
    if (!o || typeof o !== 'object') return false;
    var id = o.id != null ? String(o.id) : '';
    if (!id) return false;                                  // 必须有 id
    var t = String(o.type || o.objectType || o.itemType || '').toLowerCase();
    if (t === 'people' || t === 'user' || t === 'member' || t === 'author' || t === 'question' || t === 'answer') return false;
    // 强命中：类型明确含 comment
    if (t.indexOf('comment') !== -1) return true;
    if (typeof o.url === 'string' && o.url.indexOf('/comments/' + id) !== -1) return true;
    // 宽松命中：有 id 且具备"评论"特征字段（content / author / created_time）
    // POST 响应常简化为 { id, content, author, created_time } 甚至只有 { id, content }
    if (o.content != null && typeof o.content === 'object') {
      // content 是对象（知乎 API 把 content 存为 { text: "...", richtext: [...] }）
      if (o.author || o.member || o.user != null) return true;
      if (o.created_time != null) return true;
      if (o.vote_count != null || o.like_count != null) return true;
      return true; // 有 content 对象就当 comment
    }
    if (o.content != null && typeof o.content === 'string' && o.content.length > 0) {
      return true; // 有字符串 content 也当 comment
    }
    return false;
  }

  function collectComments(root) {
    var arr = [];
    var budget = { n: 12000 };
    // 先扫顶层常见字段（知乎 POST 响应通常形如 { data: {...comment...} } 或 { comment: {...} }）
    var topCandidates = [];
    if (root && typeof root === 'object') {
      ['data', 'comment', 'result', 'content', 'resp', 'response'].forEach(function (k) {
        if (root[k] && typeof root[k] === 'object') topCandidates.push(root[k]);
      });
      if (isCommentLike(root)) topCandidates.unshift(root); // 顶层本身就是 comment
    }
    var seen = {};
    (function walk(x, d) {
      if (x == null || d > 7 || budget.n <= 0 || arr.length > 500) return;
      if (typeof x !== 'object') return;
      budget.n--;
      if (Array.isArray(x)) {
        for (var i = 0; i < x.length && i < 200; i++) {
          var e = x[i];
          if (e && typeof e === 'object' && isCommentLike(e)) {
            var k = String(e.id);
            if (!seen[k]) { seen[k] = 1; arr.push(e); }
          } else walk(e, d + 1);
        }
      } else {
        if (isCommentLike(x)) {
          var k2 = String(x.id);
          if (!seen[k2]) { seen[k2] = 1; arr.push(x); }
        }
        for (var k in x) {
          if (Object.prototype.hasOwnProperty.call(x, k)) walk(x[k], d + 1);
        }
      }
    })(root, 0);
    // 顶层候选兜底
    for (var ti = 0; ti < topCandidates.length && arr.length === 0; ti++) {
      var tc = topCandidates[ti];
      if (isCommentLike(tc)) arr.push(tc);
    }
    return arr;
  }

  function findByComments(list, task) {
    for (var i = 0; i < list.length; i++) {
      if (matchComment(list[i], task)) return list[i];
    }
    return null;
  }

  // ================= 身份探测（登录态下当前用户 token） =================
  function probeMe() {
    fetchLoggedJson(WWW_BASE + '/api/v4/me').then(function (r) {
      if (r.status === 200 && r.json && r.json.url_token) {
        GM_setValue('zaf_me', JSON.stringify({
          token: String(r.json.url_token),
          name: r.json.name || '',
          id: r.json.id || '',
          at: Date.now()
        }));
      } else {
        GM_setValue('zaf_me', 'null');
      }
    });
  }

  function getMe() {
    try { return JSON.parse(GM_getValue('zaf_me', 'null')); } catch (e) { return null; }
  }

  // ================= A. 评论写请求捕获（patch fetch/XHR） =================
  function isCommentWrite(method, url) {
    if (!/post|put|delete|patch/i.test(String(method || ''))) return false;
    var u = String(url || '');
    if (!/comment/i.test(u)) return false;
    if (/\/(like|unlike|report|hide|thanks|unthanks|vote|recommend|follow|unfollow|accept|unaccept|ignore|unignore|dislike|undislike)\b/i.test(u)) return false;
    return true;
  }

  function parseJsonOrNull(txt) {
    try { return JSON.parse(txt); } catch (e) { return null; }
  }

  // 从 POST body 里抽取 meta：rootCommentId（根评论 id，child_comments 必须用这个）、
  // replyCommentId（你直接回复的那条评论的 id，辅助定位）、resource_id/type 兜底
  function extractPostMeta(bodyText) {
    var out = {};
    if (!bodyText) return out;
    var text = String(bodyText);
    var j = parseJsonOrNull(text);
    if (j && typeof j === 'object') {
      // root_comment_id 是知乎 child_comments API 必需的父 id（评论只有两级）
      out.rootCommentId = j.root_comment_id || null;
      out.replyCommentId = j.reply_comment_id || j.parent_comment_id || null;
      out.resourceId = j.resource_id || j.content_id || null;
      out.resourceType = j.resource_type || j.content_type || null;
      if (out.replyCommentId == null && j.reply_to && typeof j.reply_to === 'object') {
        out.replyCommentId = j.reply_to.id || j.reply_to.comment_id || null;
      }
      if (out.rootCommentId != null) out.rootCommentId = String(out.rootCommentId);
      if (out.replyCommentId != null) out.replyCommentId = String(out.replyCommentId);
      if (out.resourceId != null) out.resourceId = String(out.resourceId);
    } else if (/(?:^|&)reply_comment_id=/.test(text) || /(?:^|&)resource_id=/.test(text)) {
      var pairs = text.split('&');
      for (var i = 0; i < pairs.length; i++) {
        var kv = pairs[i].split('=');
        if (kv.length !== 2) continue;
        var k = decodeURIComponent(kv[0]);
        var v = decodeURIComponent(kv[1]);
        if (k === 'root_comment_id' && !out.rootCommentId) out.rootCommentId = v;
        else if (k === 'reply_comment_id' && !out.replyCommentId) out.replyCommentId = v;
        else if (k === 'resource_id' && !out.resourceId) out.resourceId = v;
        else if (k === 'resource_type' && !out.resourceType) out.resourceType = v;
      }
    }
    return sanitizeMeta(out);
  }

  // 从 URL 解析 resourceType + resourceId，同时抽 rootCommentId（child_comments/replies 的父 id）
  function extractMetaFromUrl(u) {
    var out = {};
    if (!u || typeof u !== 'string') return out;
    // 根评论 POST /answers/<id>/comments 或 /articles/<id>/comments 或 /questions/<id>/answers/<aid>/comments
    var m1 = u.match(/\/(answers|articles|questions)\/(\d+)/);
    if (m1) {
      out.resourceType = m1[1].replace(/s$/, ''); // answers→answer
      out.resourceId = m1[2];
    }
    // 楼中楼 POST：知乎可能用 child_comments 或 replies 两种路径
    // /api/v4/comments/<root_id>/child_comments
    // /api/v4/comments/<root_id>/replies
    var m2 = u.match(/\/comments\/(\d+)\/(child_comments|replies)/);
    if (m2) out.rootCommentId = m2[1];
    // 补充：可能还有 /comments/<id>/comments 格式
    if (!out.rootCommentId) {
      var m3 = u.match(/\/comments\/(\d+)\/comments/);
      if (m3) out.rootCommentId = m3[1];
    }
    return out;
  }

  function singularizeType(t) {
    if (!t) return t;
    return t.replace(/s$/, '');
  }

  // 知乎 API 里"不存在"经常用 0 表示（而非 null），统一清洗
  // 同时解决：replyCommentId 被 resourceId 污染的情况（根评论时 parent_comment_id==resource_id）
  function sanitizeMeta(meta) {
    if (!meta) return meta;
    ['replyCommentId', 'resourceId', 'rootCommentId'].forEach(function (k) {
      if (meta[k] == null) return;
      var v = String(meta[k]);
      if (v === '0' || v === '' || v === 'null' || v === 'undefined') meta[k] = null;
      else meta[k] = v;
    });
    if (meta.resourceType) meta.resourceType = singularizeType(String(meta.resourceType).trim());
    // replyCommentId 与 resourceId 冲突检测：
    // 根评论时 root.parent_comment_id 常被填成 resource_id，二者相等则 replyCommentId 是污染
    if (meta.replyCommentId && meta.resourceId && meta.replyCommentId === meta.resourceId) {
      meta.replyCommentId = null;
    }
    return meta;
  }

  // 从评论响应对象抽 resource_type / resource_id / root_comment_id / reply_comment_id
  // 多路径兜底：直接字段 / 驼峰 / 复数 / url 字段 / resource 嵌套 / 上层对象嵌套
  function extractNodeMeta(node, root) {
    var out = {};
    if (!node || typeof node !== 'object') return out;
    // 路径 1: comment 对象自身字段
    out.resourceType = node.resource_type || node.resourceType || node.content_type || node.object_type || null;
    out.resourceId = node.resource_id || node.resourceId || node.content_id || null;
    // root_comment_id 单独抽（child_comments API 必需的根评论 id）
    out.rootCommentId = node.root_comment_id || node.rootCommentId || null;
    // reply_comment_id = 你直接回复的那条评论的 id（辅助定位）
    out.replyCommentId = node.reply_comment_id || node.replyCommentId || node.parent_comment_id || null;
    // 路径 2: reply_to 嵌套（楼中楼父评论 ID）
    if (out.replyCommentId == null && node.reply_to && typeof node.reply_to === 'object') {
      out.replyCommentId = node.reply_to.id || node.reply_to.comment_id || node.reply_to.reply_comment_id || null;
    }
    if (out.rootCommentId == null && node.reply_to && typeof node.reply_to === 'object') {
      out.rootCommentId = node.reply_to.root_comment_id || node.reply_to.rootCommentId || null;
    }
    // 路径 3: resource 嵌套对象 { resource: { type: 'answer', id: 123 } }
    if ((out.resourceType == null || out.resourceId == null) && node.resource && typeof node.resource === 'object') {
      if (out.resourceType == null) out.resourceType = node.resource.type || node.resource.resource_type || null;
      if (out.resourceId == null) out.resourceId = node.resource.id || node.resource.resource_id || null;
    }
    // 路径 4: comment.url 字段解析（知乎 API comment 常带 url = "/api/v4/answers/123/comments/456"）
    if ((out.resourceType == null || out.resourceId == null) && node.url) {
      var um = extractMetaFromUrl(node.url);
      if (out.resourceType == null) out.resourceType = um.resourceType;
      if (out.resourceId == null) out.resourceId = um.resourceId;
      if (out.rootCommentId == null) out.rootCommentId = um.rootCommentId;
    }
    // 路径 5: root 响应对象顶层字段（POST 响应有时顶层带 resource_type/resource_id/root_comment_id）
    if (root && typeof root === 'object') {
      if (out.resourceType == null) out.resourceType = root.resource_type || root.resourceType || root.content_type || null;
      if (out.resourceId == null) out.resourceId = root.resource_id || root.resourceId || root.content_id || null;
      // root.root_comment_id 优先（根评论 id 是 child_comments 的必需父 id）
      if (out.rootCommentId == null) {
        var rcid = root.root_comment_id || null;
        if (rcid != null) {
          var rcidStr = String(rcid);
          if (rcidStr !== '0' && rcidStr !== '') out.rootCommentId = rcidStr;
        }
      }
      // root.reply_comment_id / root.parent_comment_id 只有当与 resourceId 不同时才可信
      // 根评论时知乎会把 parent_comment_id 填成 resource_id → 污染 replyCommentId
      if (out.replyCommentId == null) {
        var pid = root.reply_comment_id || root.parent_comment_id || null;
        if (pid != null) {
          var pidStr = String(pid);
          var ridStr = out.resourceId != null ? String(out.resourceId) : null;
          if (pidStr !== '0' && pidStr !== '' && (!ridStr || pidStr !== ridStr)) {
            out.replyCommentId = pidStr;
          }
        }
      }
    }
    if (out.resourceType) out.resourceType = singularizeType(out.resourceType);
    if (out.resourceId != null) out.resourceId = String(out.resourceId);
    if (out.rootCommentId != null) out.rootCommentId = String(out.rootCommentId);
    if (out.replyCommentId != null) out.replyCommentId = String(out.replyCommentId);
    return sanitizeMeta(out);
  }

  function mergeMeta() {
    var args = [].slice.call(arguments);
    var out = {};
    for (var i = 0; i < args.length; i++) {
      var m = args[i] || {};
      // 显式检查 null/空/"0"，防 truthy "0" 覆盖空值
      if (isEmptyRootCommentId(out.rootCommentId)) {
        if (!isEmptyRootCommentId(m.rootCommentId)) out.rootCommentId = m.rootCommentId;
      }
      if (isEmptyReplyCommentId(out.replyCommentId)) {
        if (!isEmptyReplyCommentId(m.replyCommentId)) out.replyCommentId = m.replyCommentId;
      }
      if (!out.resourceType && m.resourceType) out.resourceType = m.resourceType;
      if (isEmptyResourceId(out.resourceId)) {
        if (!isEmptyResourceId(m.resourceId)) out.resourceId = m.resourceId;
      }
    }
    return sanitizeMeta(out);
  }

  function isEmptyRootCommentId(v) {
    if (v == null) return true;
    var s = String(v);
    return s === '' || s === '0' || s === 'null' || s === 'undefined';
  }

  function isEmptyReplyCommentId(v) {
    if (v == null) return true;
    var s = String(v);
    return s === '' || s === '0' || s === 'null' || s === 'undefined';
  }

  function isEmptyResourceId(v) {
    if (v == null) return true;
    var s = String(v);
    return s === '' || s === '0' || s === 'null' || s === 'undefined';
  }

  function saveCapturedComment(node, postMeta, rootResp, postUrl) {
    try {
      var nodeMeta = extractNodeMeta(node, rootResp);
      // POST URL 兜底：知乎 POST /api/v4/<type>s/<id>/comments 一定带资源 ID
      var urlMeta = postUrl ? extractMetaFromUrl(postUrl) : null;
      var meta = mergeMeta(postMeta, nodeMeta, urlMeta);
      if (meta.resourceType) meta.resourceType = singularizeType(meta.resourceType);

      var rec = {
        id: node.id != null ? String(node.id) : null,
        contentText: textOfContent(node.content),
        createdAt: node.created_time != null ? Number(node.created_time) * 1000 : Date.now(),
        authorToken: (authorInfo(node) || {}).token || null,
        rootCommentId: meta.rootCommentId || null,
        replyCommentId: meta.replyCommentId || null,
        resourceType: meta.resourceType || null,
        resourceId: meta.resourceId || null,
        pageUrl: location.href,
        capturedAt: Date.now()
      };
      GM_setValue('zaf_last_comment', JSON.stringify(rec));

      var label;
      if (rec.rootCommentId) {
        // 楼中楼（回复根评论或回复楼中楼都算，因为 rootCommentId 存在说明 POST 走了 child_comments 路径）
        label = rec.replyCommentId
          ? ('已记录楼中楼（根=' + rec.rootCommentId + ' 目标=' + rec.replyCommentId + '）')
          : ('已记录楼中楼（根=' + rec.rootCommentId + '）');
      } else if (rec.resourceType && rec.resourceId) {
        label = '已记录 ' + rec.resourceType + '/' + rec.resourceId + ' 根评论';
      } else {
        label = '已捕获评论';
      }
      toast(label + '，10 秒后自动检测…');
      setTimeout(function () { autoCheck(); }, 10000);
    } catch (e) { }
  }

  function handleApiCapture(method, url, status, respText, bodyText) {
    try {
      if (!isCommentWrite(method, url)) return;
      var postMeta = extractPostMeta(bodyText);
      var urlMeta = extractMetaFromUrl(url);
      var j = parseJsonOrNull(respText);
      if (!j) { toast('⚠️ POST 响应不是 JSON: ' + clip(respText, 200)); return; }
      var cands = collectComments(j);
      if (!cands.length) {
        var keys = [];
        try { for (var k in j) { if (Object.prototype.hasOwnProperty.call(j, k)) keys.push(k + ':' + (typeof j[k])); } } catch (e) { }
        toast('⚠️ 评论 POST 响应没找到 comment\nurl=' + url + '\ntop keys=' + keys.join(',') + '\nbody=' + clip(respText, 400));
        return;
      }
      var best = null;
      for (var i = 0; i < cands.length; i++) {
        if (!best || Number(cands[i].created_time || 0) > Number(best.created_time || 0)) best = cands[i];
      }
      if (!best && cands.length) best = cands[0];
      if (best) saveCapturedComment(best, postMeta, j, url);
    } catch (e) { toast('handleApiCapture 异常: ' + clip(e && e.message || e, 120)); }
  }

  function readBodyText(body) {
    if (body == null) return '';
    if (typeof body === 'string') return body;
    if (body instanceof ArrayBuffer) { try { return new TextDecoder().decode(body); } catch (e) { return ''; } }
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      try {
        var pairs = [];
        body.forEach(function (v, k) { if (typeof v === 'string') pairs.push(encodeURIComponent(k) + '=' + encodeURIComponent(v)); });
        return pairs.join('&');
      } catch (e) { return ''; }
    }
    if (typeof Blob !== 'undefined' && body instanceof Blob) { try { return ''; } catch (e) { return ''; } } // Blob 不阻塞读取
    try { return String(body); } catch (e) { return ''; }
  }

  function installCaptureHooks() {
    try {
      var origFetch = PAGE_WIN.fetch;
      if (typeof origFetch === 'function') {
        PAGE_WIN.fetch = function (input, init) {
          var method = (init && init.method) || (input && input.method) || 'GET';
          var url = (input && input.url) || String(input || '');
          var bodyText = '';
          try { bodyText = readBodyText(init && init.body); } catch (e) { }
          var p = origFetch.apply(this, arguments);
          if (isCommentWrite(method, url)) {
            // 关键：在返回前先 clone 一份，避免前端代码先读了 body 导致我们读不到
            var captured = p.then(function (resp) {
              try {
                var clone = resp.clone();
                clone.text().then(function (t) { handleApiCapture(method, url, resp.status, t, bodyText); }).catch(function () { });
              } catch (e) { }
              return resp;
            });
            return captured;
          }
          return p;
        };
      }
      var XO = PAGE_WIN.XMLHttpRequest;
      if (XO && XO.prototype) {
        var origOpen = XO.prototype.open;
        var origSend = XO.prototype.send;
        XO.prototype.open = function (method, url) {
          try { this.__zafM = method; this.__zafU = url; } catch (e) { }
          return origOpen.apply(this, arguments);
        };
        XO.prototype.send = function (body) {
          var bodyText = '';
          try { bodyText = readBodyText(body); } catch (e) { }
          try {
            var self = this;
            if (isCommentWrite(this.__zafM, this.__zafU)) {
              this.addEventListener('load', function () {
                handleApiCapture(self.__zafM, self.__zafU, self.status, self.responseText, bodyText);
              });
            }
          } catch (e) { }
          return origSend.apply(this, arguments);
        };
      }
    } catch (e) { }
  }
  installCaptureHooks();

  // ================= B. DOM 监听兜底（评论区新增自己的评论节点） =================
  function commentNodeInfo(el) {
    try {
      var a = el.querySelector('a[href*="/people/"]');
      var token = null;
      if (a) {
        var m = (a.getAttribute('href') || '').match(/\/people\/([^\/?#]+)/);
        if (m) token = m[1];
      }
      var txt = normalizeText(el.textContent || '');
      return token || txt ? { token: token, text: txt } : null;
    } catch (e) { return null; }
  }

  function findCommentContainers() {
    var sels = ['#CommentContainer', '.Comments-container', '[class*="CommentList"]',
      '[class*="Comments"]', '[data-za-detail-view-path-module="CommentList"]'];
    var out = [];
    for (var i = 0; i < sels.length; i++) {
      try {
        var els = document.querySelectorAll(sels[i]);
        for (var j = 0; j < els.length; j++) out.push(els[j]);
      } catch (e) { }
    }
    return out;
  }

  function watchDom() {
    function attach() {
      try {
        if (!document.body) { setTimeout(attach, 800); return; }
        var targets = findCommentContainers();
        if (!targets.length) { setTimeout(attach, 1500); return; }
        var obs = new MutationObserver(function (muts) {
          try {
            var me = getMe();
            if (!me || !me.token) return;
            for (var i = 0; i < muts.length; i++) {
              var nodes = muts[i].addedNodes;
              for (var j = 0; j < nodes.length; j++) {
                var n = nodes[j];
                if (!n || n.nodeType !== 1) continue;
                var infos = [];
                if (n.matches && n.matches('[class*="omment"]')) infos.push(n);
                try {
                  var inner = n.querySelectorAll ? n.querySelectorAll('[class*="omment"]') : [];
                  for (var k = 0; k < inner.length && k < 20; k++) infos.push(inner[k]);
                } catch (e) { }
                for (var q = 0; q < infos.length; q++) {
                  var info = commentNodeInfo(infos[q]);
                  if (info && info.token === me.token && info.text) {
                    var last = null;
                    try { last = JSON.parse(GM_getValue('zaf_last_comment', 'null')); } catch (e) { }
                    if (!last || last.contentText !== info.text
                      || Date.now() - (last.capturedAt || 0) > 120000) {
                      saveCapturedComment({
                        id: null, contentText: info.text,
                        createdAt: Date.now(), authorToken: me.token,
                        created_time: null, content: info.text
                      });
                    }
                  }
                }
              }
            }
          } catch (e) { }
        });
        for (var t = 0; t < targets.length; t++) {
          obs.observe(targets[t], { childList: true, subtree: true });
        }
      } catch (e) { }
    }
    attach();
  }

  // ================= C. 从 DOM 提取自己最后一条评论（手动兜底） =================
  function extractMyLastCommentFromDom() {
    var me = getMe();
    if (!me || !me.token) return null;
    try {
      var cards = document.querySelectorAll('[class*="omment"]');
      for (var i = cards.length - 1; i >= 0; i--) {
        var info = commentNodeInfo(cards[i]);
        if (info && info.token === me.token && info.text) {
          return { contentText: info.text, authorToken: me.token, createdAt: Date.now() };
        }
      }
    } catch (e) { }
    return null;
  }

  // ================= 页面解析 =================
  function parsePage() {
    try {
      var host = location.hostname || '';
      var path = location.pathname || '';
      if (/(^|\.)zhuanlan\.zhihu\.com$/i.test(host)) {
        var m = path.match(/\/p\/(\d+)/);
        if (m) return { resourceType: 'article', resourceId: m[1] };
      }
      // 问题页：/question/<qid>/answer/<aid> —— 知乎最常见的回答页
      var m1 = path.match(/\/question\/\d+\/answer\/(\d+)/);
      if (m1) return { resourceType: 'answer', resourceId: m1[1] };
      var m2 = path.match(/\/answer\/(\d+)/);
      if (m2) return { resourceType: 'answer', resourceId: m2[1] };
      var m3 = path.match(/\/articles\/(\d+)/);
      if (m3) return { resourceType: 'article', resourceId: m3[1] };
    } catch (e) { }
    return null;
  }

  // ================= 检测引擎 =================
  // 2026-11 实测（answer/2108963304479650225，totals=304）：
  // 1) 旧版顶层列表 /api/v4/<type>s/<id>/comments 是【扁平列表】：回复楼中楼的评论也出现在
  //    顶层 data 里（实测排在最后一条），259/304 条可达，paging.next / is_end 可靠
  // 2) child_comments 接口独立于列表，可能被风控墙：200 + {"error":{need_login:true,
  //    redirect:".../unhuman...anticrawl..."}}，无 data —— 老版把这种响应当空数据 → 误报不可达
  // 3) 评论较多的回答里新评论位于表尾 → 用 totals 反推末页 offset 从表尾向前扫，几页内命中
  function topLevelUrl(task, offset) {
    var base = (task.resourceType === 'article') ? ZH_BASE : WWW_BASE;
    return base + '/api/v4/' + task.resourceType + 's/' + task.resourceId
      + '/comments?order=normal&limit=' + PAGE_SIZE + '&offset=' + offset;
  }
  function childUrl(rootId, offset) {
    return WWW_BASE + '/api/v4/comments/' + rootId + '/child_comments?limit=' + PAGE_SIZE + '&offset=' + offset;
  }

  async function scanLegacy(task, anonymous, log) {
    var totals = -1;
    var all = [];
    var seen = {};
    var cookies = anonymous ? readableCookies() : '';
    var referer = location.href || WWW_BASE + '/';
    // 选择通道：登录视角=页面 fetch（自动带 z_c0）；游客视角=GM+显式 headers（补 d_c0/UA/Referer）
    var fetchOne = async function (url) {
      if (!anonymous) return await fetchLoggedJson(url);
      return await gmFetchJson(url, {
        anonymous: true,
        cookies: cookies,
        referer: referer,
        ua: navigator.userAgent,
        origin: WWW_BASE
      });
    };
    // 网络层瞬时失败（status 0/-1）自动重试一次再定性
    var fetchRetry = async function (url) {
      var r = await fetchOne(url);
      if (r.status === 0 || r.status === -1) {
        await sleep(500);
        r = await fetchOne(url);
      }
      return r;
    };
    // 风控墙特征：200 + {error:{need_login / redirect 含 unhuman / code}}，无 data
    function walled(j) {
      try {
        return j && !Array.isArray(j) && j.error && !j.data
          && (j.error.need_login
            || (typeof j.error.redirect === 'string' && j.error.redirect.indexOf('unhuman') !== -1)
            || j.error.code != null);
      } catch (e) { return false; }
    }
    // 吸收一页数据（按 id 去重合并 + 更新 totals）
    function absorb(j) {
      var pg = j.paging || {};
      if (pg.totals != null) totals = Math.max(totals, Number(pg.totals) || 0);
      var arr = j.data || (Array.isArray(j) ? j : []);
      for (var i = 0; i < arr.length; i++) {
        var c = arr[i]; var k = String(c.id);
        if (!seen[k]) { seen[k] = 1; all.push(c); }
      }
      return arr.length;
    }
    function hit() { return findByComments(all, task); }

    // 楼中楼快通道：child_comments（可达时最准）。
    // 被墙 / 失败 / 扫完未命中 → 返回 false，交由顶层扁平列表兜底（不直接定性）
    async function scanChild(rootId, pageMax) {
      var url = childUrl(rootId, 0);
      var off = 0;
      for (var page = 0; url && page < (pageMax || CHILD_PAGE_MAX); page++) {
        var r = await fetchRetry(url);
        if (r.status === 200 && r.json && walled(r.json)) { log.push('child' + off + '=wall'); return false; }
        if (r.status === -1 || r.status === 0) { log.push('child' + off + '=net:' + clip(r.head, 60)); return false; }
        if (r.status === 401 || r.status === 403) { log.push('child' + off + '=' + r.status); return false; }
        if (r.status !== 200 || !r.json) { log.push('child' + off + '=' + r.status + ':' + clip(r.head, 60)); return false; }
        absorb(r.json);
        if (hit()) return true;
        var pg = r.json.paging || {};
        if (pg.is_end) return false;
        off += PAGE_SIZE;
        url = pg.next || childUrl(rootId, off);
        await sleep(PAGE_SLEEP);
      }
      return false;
    }

    // 顶层扁平列表：首页探可达 + 拿 totals，然后从表尾向前扫（与 next 链同一批整页 offset，反向）
    async function scanTop() {
      var r = await fetchRetry(topLevelUrl(task, 0));
      if (r.status === -1 || r.status === 0) { log.push('top0=net:' + clip(r.head, 60)); return 'err'; }
      if (r.status === 401 || r.status === 403) { log.push('top0=' + r.status); return 'bad'; }
      if (r.status !== 200 || !r.json) { log.push('top0=' + r.status + ':' + clip(r.head, 60)); return 'nocache'; }
      if (walled(r.json)) { log.push('top0=wall'); return 'nocache'; }
      absorb(r.json);
      if (hit()) return 'found';
      if (totals > PAGE_SIZE) {
        // 表尾反向：新评论在表尾，通常 1-3 页即命中
        var off = Math.floor((totals - 1) / PAGE_SIZE) * PAGE_SIZE;
        for (var page = 0; off >= PAGE_SIZE && page < PAGE_MAX; page++, off -= PAGE_SIZE) {
          await sleep(PAGE_SLEEP);
          var rr = await fetchRetry(topLevelUrl(task, off));
          if (rr.status === 401 || rr.status === 403) { log.push('top' + off + '=' + rr.status); return 'bad'; }
          if (rr.status !== 200 || !rr.json) { log.push('top' + off + '=' + rr.status + ':' + clip(rr.head, 60)); return 'nocache'; }
          if (walled(rr.json)) { log.push('top' + off + '=wall'); return 'nocache'; }
          absorb(rr.json);
          if (hit()) return 'found';
        }
      } else {
        // totals 缺失：退化为跟随 next 顺序分页
        var url = (r.json.paging || {}).next;
        for (var p2 = 0; url && p2 < PAGE_MAX; p2++) {
          await sleep(PAGE_SLEEP);
          var r2 = await fetchRetry(url);
          if (r2.status === 401 || r2.status === 403) { log.push('top' + p2 + '=' + r2.status); return 'bad'; }
          if (r2.status !== 200 || !r2.json) { log.push('top' + p2 + '=' + r2.status + ':' + clip(r2.head, 60)); return 'nocache'; }
          if (walled(r2.json)) { log.push('top' + p2 + '=wall'); return 'nocache'; }
          absorb(r2.json);
          if (hit()) return 'found';
          if ((r2.json.paging || {}).is_end) break;
          url = (r2.json.paging || {}).next;
        }
      }
      log.push('top scanned=' + all.length + ' totals=' + totals);
      return 'miss';
    }

    // 顶层 miss 后补充：扫已收根评论的 child_comments（防个别视角列表不扁平），每根只扫 1 页
    async function supplement() {
      for (var ri = 0; ri < all.length && ri < SUPP_ROOTS; ri++) {
        if (await scanChild(all[ri].id, 1)) return true;
        await sleep(250);
      }
      return false;
    }

    if (task.parentCommentId) {
      // 楼中楼：先走 child_comments 快通道
      if (await scanChild(task.parentCommentId)) return { state: 'found', totals: totals, all: all };
    }
    // 顶层扁平列表兜底（楼中楼被墙/未命中、根评论主路径）
    var st = await scanTop();
    if (st === 'found') return { state: 'found', totals: totals, all: all };
    if (st !== 'miss') return { state: st, totals: totals, all: all };
    if (all.length && await supplement()) return { state: 'found', totals: totals, all: all };
    log.push('scanned=' + all.length + ' totals=' + totals);
    return { state: all.length ? 'miss' : 'nocache', totals: totals, all: all };
  }

  function verdictOf(task, login, guest) {
    if (guest.state === 'found') return { key: 'visible', text: '✅ 已正常发出（游客视角可见，公开状态）' };
    if (login.state === 'found') {
      if (guest.state === 'bad') return { key: 'suspect-blocked', text: '⚠️ 登录视角可见，但游客视角被风控拦截（403）——无法确认他人可见性，建议换网络环境重试' };
      if (guest.state === 'miss') return { key: 'shadow', text: '⛔ 仅自己可见（登录可见、游客视角缺失）——疑似 shadowban' };
      if (guest.state === 'err') return { key: 'suspect-net', text: '⚠️ 登录视角可见，但游客视角请求失败——无法确认他人可见性，建议重试' };
      return { key: 'suspect-nocache', text: '⚠️ 登录视角可见，游客视角无数据返回——无法确认他人可见性' };
    }
    if (login.state === 'bad') {
      if (guest.state === 'bad') return { key: 'blocked', text: '❓ 登录与游客视角均被风控拦截（403/401）——当前 IP 信誉差，无法判定，建议换网络环境重试' };
      return { key: 'blocked-login', text: '❓ 登录视角被风控拦截——无法判定' };
    }
    if (login.state === 'miss') return { key: 'missing', text: '⛔ 登录视角也未找到该评论——可能已删除或被隐藏（评论量大时可能漏检，可重试）' };
    if (login.state === 'err' || login.state === 'nocache') return { key: 'unavailable', text: '❓ 评论数据不可达（' + login.state + '）——无法判定' };
    return { key: 'unknown', text: '❓ 无法判定' };
  }

  async function runCheck(task) {
    var log = [];
    try {
      var mode = task.replyCommentId ? ('楼中楼（父评论=' + task.replyCommentId + '）') : (task.resourceType + '/' + task.resourceId);
      showPanel('running', '检测中…（' + mode + ' 登录/游客双视角扫描）');
      var login = await scanLegacy(task, false, log);
      await sleep(400);
      var guest = await scanLegacy(task, true, log);
      log.push('login=' + login.state + '/' + login.totals + ' guest=' + guest.state + '/' + guest.totals);
      var v = verdictOf(task, login, guest);
      var matched = (login.state === 'found' ? login : guest);
      var node = findByComments(matched.all || [], task);
      GM_setValue('zaf_last_result', JSON.stringify({
        at: Date.now(), url: location.href, task: task,
        verdict: v, totals: login.totals, logs: log
      }));
      showPanel('done', v.text
        + (node ? '<br><span class="zaf-sub">命中：id=' + node.id + ' · ' + clip((authorInfo(node) || {}).name || '?', 20) + ' · ' + clip(textOfContent(node.content), 40) + '</span>' : '')
        + '<br><span class="zaf-sub">totals=' + login.totals + ' · ' + log.slice(-3).join(' | ') + '</span>',
        v.key === 'visible' ? 10000 : 0);   // 仅「已正常发出」10 秒后自动收起
    } catch (e) {
      showPanel('error', '❌ 检测异常：' + clip(e && e.message || e, 120));
    }
  }

  function buildTask(extra) {
    extra = extra || {};
    // 优先级：last 记录（POST 捕获）> 当前 URL 解析
    var last = null;
    try { last = JSON.parse(GM_getValue('zaf_last_comment', 'null')); } catch (e) { }
    var page = parsePage();

    // 1) 内容 & 评论线索
    var contentText = extra.contentText || (last && last.contentText) || null;
    var commentId = extra.commentId || (last && last.id) || null;
    var authorToken = extra.authorToken || (last && last.authorToken) || null;
    var rootCommentId = extra.rootCommentId || (last && last.rootCommentId) || null;
    var replyCommentId = extra.replyCommentId || (last && last.replyCommentId) || null;

    // 2) 资源定位：优先级 extra > last > page
    var resourceType = extra.resourceType || (last && last.resourceType) || (page && page.resourceType) || null;
    var resourceId = extra.resourceId || (last && last.resourceId) || (page && page.resourceId) || null;

    // 0 值 + 污染兜底过滤（旧版持久化记录可能残留 "0"）
    if (rootCommentId == null || String(rootCommentId) === '0' || String(rootCommentId) === '') rootCommentId = null;
    if (replyCommentId == null || String(replyCommentId) === '0' || String(replyCommentId) === '') replyCommentId = null;
    if (resourceId == null || String(resourceId) === '0' || String(resourceId) === '') resourceId = null;
    // 污染：replyCommentId 与 resourceId 相等（根评论 parent_comment_id 被填成 resource_id）
    if (replyCommentId && resourceId && replyCommentId === resourceId) replyCommentId = null;

    // 楼中楼检测：优先用 rootCommentId（child_comments API 必需的根评论 id）
    // 没有 rootCommentId 再退而用 replyCommentId
    var parentCommentId = rootCommentId || replyCommentId || null;

    var task = {
      resourceType: resourceType,
      resourceId: resourceId,
      rootCommentId: rootCommentId,
      replyCommentId: replyCommentId,
      parentCommentId: parentCommentId, // 用于 child_comments URL 的父 id
      commentId: commentId,
      contentText: contentText,
      authorToken: authorToken,
      createdAt: (last && last.createdAt) || Date.now(),
      source: extra.source || 'manual'
    };

    // 3) 校验 & 诊断提示
    if (task.parentCommentId) {
      if (!task.commentId && !task.contentText) {
        toast('楼中楼检测缺少评论内容或 ID：请重新发一条评论再试');
        return null;
      }
      return task;
    }
    // 根评论：必须同时有 resourceType + resourceId
    var missing = [];
    if (!task.resourceType) missing.push('resourceType');
    if (!task.resourceId) missing.push('resourceId');
    if (missing.length) {
      // 诊断：让用户一眼看到当前状态
      var diag = [
        '缺少: ' + missing.join('+'),
        'page解析: ' + (page ? (page.resourceType + '/' + page.resourceId) : 'null'),
        'last记录: ' + (last ? JSON.stringify({ rt: last.resourceType, rid: last.resourceId, cid: last.id, root: last.rootCommentId, rpid: last.replyCommentId }) : 'null'),
        'contentText: ' + (task.contentText ? ('有(' + task.contentText.length + '字)') : '无')
      ];
      toast('❌ 无法检测根评论\n' + diag.join('\n'));
      return null;
    }
    if (!task.commentId && !task.contentText) {
      toast('缺少评论线索：请先发一条评论自动捕获，或在检测框粘贴内容');
      return null;
    }
    return task;
  }

  function autoCheck() {
    try {
      var last = null;
      try { last = JSON.parse(GM_getValue('zaf_last_comment', 'null')); } catch (e) { }
      if (!last || (!last.id && !last.contentText)) return;
      if (Date.now() - (last.autoAt || 0) < 60000) return;
      var task = buildTask(null);
      if (!task) return;
      last.autoAt = Date.now();
      GM_setValue('zaf_last_comment', JSON.stringify(last));
      runCheck(task);
    } catch (e) { }
  }

  // ========== fixed 宿主 + visualViewport 平移补偿（快滑/键盘弹出都不脱队） ==========
  // fixed 由合成器直接钉住，滚动零延迟；visualViewport 平移/缩放时整体补偿。
  // 所有 UI（按钮/弹窗/toast）都挂在这个 height:0 的 fixed 容器里。
  var fabMode = 'manual';   // manual=手动位置  anchor=跟随发布按钮  hold=发布后原地停住
  var fabAnchorMode = false; // true=「右下角模式」：回复时自动贴到「发布」按钮下方
  var dragBusyUntil = 0;
  var lastTick = 0;

  function getFabAnchorMode() {
    try { return GM_getValue('zaf_fab_anchor', '0') === '1'; } catch (e) { return false; }
  }

  function setFabAnchorMode(v) {
    fabAnchorMode = !!v;
    try { GM_setValue('zaf_fab_anchor', fabAnchorMode ? '1' : '0'); } catch (e) { }
  }

  function getBtnPos() {
    // 默认 10 点钟（左上）；拖动后持久化为可视区比例
    try { return JSON.parse(GM_getValue('zaf_btn_pos', '{"x":0,"y":0}')); } catch (e) { }
    return { x: 0, y: 0 };
  }

  function setBtnPos(x, y) {
    try { GM_setValue('zaf_btn_pos', JSON.stringify({ x: x, y: y })); } catch (e) { }
  }

  function vpSize() {
    var vv = window.visualViewport;
    if (vv && vv.width && vv.height) return { w: vv.width, h: vv.height };
    return { w: window.innerWidth || 360, h: window.innerHeight || 640 };
  }

  function vpOffset() {
    var vv = window.visualViewport;
    if (vv) return { x: vv.offsetLeft || 0, y: vv.offsetTop || 0 };
    return { x: 0, y: 0 };
  }

  function syncHost() {
    try {
      if (!hostEl) return;
      var s = vpSize(), o = vpOffset();
      hostEl.style.width = Math.round(s.w) + 'px';
      hostEl.style.transform = 'translate(' + Math.round(o.x) + 'px,' + Math.round(o.y) + 'px)';
    } catch (e) { }
  }

  function setFabPx(left, top) {
    try {
      if (!fabEl) return;
      var s = vpSize();
      left = Math.min(Math.max(6, left), Math.max(6, s.w - 52));
      top = Math.min(Math.max(6, top), Math.max(6, s.h - 52));
      fabEl.style.left = Math.round(left) + 'px';
      fabEl.style.top = Math.round(top) + 'px';
    } catch (e) { }
  }

  function applyBtnPos() {
    try {
      if (!fabEl) return;
      var p = getBtnPos();
      var s = vpSize();
      setFabPx(8 + p.x * Math.max(0, s.w - 60), 8 + p.y * Math.max(0, s.h - 60));
    } catch (e) { }
  }

  function saveFabRatio() {
    try {
      if (!fabEl) return;
      var s = vpSize();
      var lx = parseFloat(fabEl.style.left) || 0;
      var ly = parseFloat(fabEl.style.top) || 0;
      setBtnPos(
        Math.min(1, Math.max(0, (lx - 8) / Math.max(1, s.w - 60))),
        Math.min(1, Math.max(0, (ly - 8) / Math.max(1, s.h - 60)))
      );
    } catch (e) { }
  }

  // ---- 蓝色「发布」按钮锚定 ----
  function pickPublishFrom(selector, state) {
    var list = document.querySelectorAll(selector);
    for (var i = 0; i < list.length && i < 600; i++) {
      var el = list[i];
      if (hostEl && hostEl.contains(el)) continue;
      var txt = String(el.textContent || el.value || '').replace(/\s+/g, '');
      if (!txt || txt.length > 6) continue;               // 排除把整段文案包进去的外层容器
      if (!/^发布(评论|回复)?$/.test(txt)) continue;
      var r = el.getBoundingClientRect();
      var s = vpSize(), o = vpOffset();
      if (!(r.width >= 20 && r.height >= 16)) continue;
      if (r.bottom <= o.y || r.right <= o.x) continue;
      if (r.top >= o.y + s.h || r.left >= o.x + s.w) continue;
      if (r.top > state.top) { state.top = r.top; state.el = el; }
    }
  }

  function hasActiveEditor() {
    try {
      var list = document.querySelectorAll('textarea,[contenteditable="true"],[contenteditable=""]');
      for (var i = 0; i < list.length && i < 20; i++) {
        var r = list[i].getBoundingClientRect();
        if (r.width >= 40 && r.height >= 12) return true;
      }
    } catch (e) { }
    return false;
  }

  function findPublishButton() {
    var state = { el: null, top: -1 };
    try {
      pickPublishFrom('button,[role="button"],input[type="submit"]', state);
      if (!state.el && hasActiveEditor()) pickPublishFrom('[class*="Button"],[class*="button"]', state);
    } catch (e) { }
    return state.el;
  }

  function anchorToPublish() {
    var btn = findPublishButton();
    if (!btn) return false;
    try {
      var r = btn.getBoundingClientRect();
      var o = vpOffset(), s = vpSize();
      var left = r.left - o.x;
      var top = r.bottom + 8 - o.y;                       // 优先：贴在发布按钮下方 8px
      if (top + 44 > s.h - 4) {                           // 下方放不下 → 放到按钮左侧，避免压住「发布」
        top = r.top - o.y;
        left = r.left - o.x - 52;
        if (left < 4) {                                   // 左侧也放不下 → 按钮上方
          left = r.left - o.x;
          top = r.top - o.y - 52;
        }
      }
      setFabPx(left, top);
      fabMode = 'anchor';
      return true;
    } catch (e) { return false; }
  }

  // 判断按钮落点是否在「右下角」区域（12 小时制 4–5 点钟方向）
  // 该区域内拖动松手 → 开启「跟随发布按钮」模式；其余位置 → 固定在当前坐标
  function isBottomRightZone(left, top) {
    try {
      var s = vpSize();
      var cx = (left + 22) / Math.max(1, s.w);
      var cy = (top + 22) / Math.max(1, s.h);
      return cx >= 0.58 && cy >= 0.62;
    } catch (e) { return false; }
  }

  function keepFabInView() {
    try {
      if (!fabEl) return;
      var s = vpSize();
      var l = parseFloat(fabEl.style.left) || 0;
      var t = parseFloat(fabEl.style.top) || 0;
      var maxL = Math.max(6, s.w - 52), maxT = Math.max(6, s.h - 52);
      var nl = Math.min(Math.max(6, l), maxL);
      var nt = Math.min(Math.max(6, t), maxT);
      if (nl !== l || nt !== t) {                 // 视口变化（键盘弹出/缩放）→ 就地夹回可视区
        setFabPx(nl, nt);
      }
    } catch (e) { }
  }

  function tickPosition() {
    var now = Date.now();
    if (now - lastTick < 100) return;
    lastTick = now;
    try {
      syncHost();
      if (!fabEl) return;
      if (now < dragBusyUntil) return;                    // 拖动中不抢位置
      if (fabAnchorMode && anchorToPublish()) return;      // 仅右下角模式：贴「发布」下方
      if (fabMode === 'anchor') {                          // 发布完成、按钮消失：原地停住
        fabMode = 'hold';
      }
      keepFabInView();
    } catch (e) { }
  }

  function placePanel() {
    try {
      if (!panelEl) return;
      var s = vpSize();
      var w = Math.min(panelEl.offsetWidth || 340, s.w - 12);
      panelEl.style.left = Math.round(Math.max(6, (s.w - w) / 2)) + 'px';
      panelEl.style.top = Math.round(10 + 0.05 * Math.max(0, s.h - 80)) + 'px';
    } catch (e) { }
  }

  function placeToastEl(el) {
    try {
      var s = vpSize();
      var w = el.offsetWidth || 200;
      el.style.left = Math.round(Math.max(6, (s.w - w) / 2)) + 'px';
      el.style.top = Math.round(s.h * 0.72) + 'px';
    } catch (e) { }
  }

  function relayoutAll() {
    try {
      syncHost();
      if (fabMode === 'manual') applyBtnPos();
      if (panelEl && panelEl.style.display !== 'none') placePanel();
      tickPosition();
    } catch (e) { }
  }

  function attachDrag(el) {
    // 触摸拖动；位移 <10px 视为点击（不拦截 click）
    try {
      var sx = 0, sy = 0, baseL = 0, baseT = 0, moved = false;
      el.addEventListener('touchstart', function (e) {
        try {
          if (e.touches.length !== 1) return;
          sx = e.touches[0].clientX; sy = e.touches[0].clientY;
          baseL = parseFloat(el.style.left) || 0;
          baseT = parseFloat(el.style.top) || 0;
          moved = false;
          dragBusyUntil = Date.now() + 5000;
        } catch (e2) { }
      }, { passive: true });
      el.addEventListener('touchmove', function (e) {
        try {
          if (e.touches.length !== 1) return;
          var dx = e.touches[0].clientX - sx, dy = e.touches[0].clientY - sy;
          if (!moved && Math.abs(dx) + Math.abs(dy) < 10) return;
          moved = true;
          e.preventDefault();
          dragBusyUntil = Date.now() + 5000;
          setFabPx(baseL + dx, baseT + dy);
        } catch (e2) { }
      }, { passive: false });
      el.addEventListener('touchend', function () {
        try {
          dragBusyUntil = Date.now() + 800;
          if (!moved) return;
          fabMode = 'manual';
          saveFabRatio();
          // 落点在右下角 → 开启跟随「发布」按钮；否则固定当前位置
          var l = parseFloat(el.style.left) || 0;
          var t = parseFloat(el.style.top) || 0;
          var zone = isBottomRightZone(l, t);
          if (zone !== fabAnchorMode) {
            setFabAnchorMode(zone);
            toast(zone ? '已开启「跟随发布按钮」模式（拖出右下角可取消）' : '按钮已固定在此位置');
          }
        } catch (e) { }
      });
      el.addEventListener('touchcancel', function () {
        dragBusyUntil = Date.now() + 800;
      });
    } catch (e) { }
  }

  // ================= 浮层 UI =================
  var panelEl = null;
  var fabEl = null;
  var hostEl = null;
  var panelKind = '';        // 当前面板状态：manual / running / done / error
  var panelMinimized = false; // 用户点了最小化（检测完成后自动恢复）
  var panelClosed = false;    // 用户点了关闭（检测完成也不恢复）
  var autoMinTimer = null;    // 检测成功后自动收起的计时器

  // 取消「检测成功后自动收起」
  function cancelAutoMinimize() {
    if (autoMinTimer) { clearTimeout(autoMinTimer); autoMinTimer = null; }
  }

  // 检测成功（已正常发出）后延时自动最小化；期间用户触碰 UI 则本次取消
  function armAutoMinimize(ms) {
    cancelAutoMinimize();
    autoMinTimer = setTimeout(function () {
      autoMinTimer = null;
      try {
        if (!panelEl || panelKind !== 'done') return;          // 状态已变（又发起新检测等）
        if (panelEl.style.display === 'none') return;          // 已不可见
        panelClosed = false;
        panelMinimized = true;
        panelEl.style.display = 'none';                        // 收起 UI（等价最小化）
      } catch (e) { }
    }, ms);
  }

  function ensureStyle() {
    try {
      GM_addStyle(
        '.zaf-host{position:fixed;top:0;left:0;width:100%;height:0;z-index:2147483647;'
        + 'transform:translate(0,0);pointer-events:none}'
        + '.zaf-fab{position:absolute;z-index:2147483647;width:44px;height:44px;pointer-events:auto;'
        + 'border-radius:50%;background:#0066ff;color:#fff;font-size:15px;font-weight:700;border:0;'
        + 'box-shadow:0 2px 10px rgba(0,102,255,.4);cursor:pointer;line-height:44px;text-align:center;padding:0;font-family:sans-serif}'
        + '.zaf-panel{position:absolute;z-index:2147483647;width:min(340px,94%);pointer-events:auto;'
        + 'background:#fff;color:#1a1a1a;border:1px solid #0066ff;border-radius:10px;'
        + 'box-shadow:0 4px 20px rgba(0,102,255,.25);font-size:13px;line-height:1.5;padding:12px 14px;font-family:sans-serif}'
        + '.zaf-title{font-weight:700;color:#0066ff;margin-bottom:6px}'
        + '.zaf-body{word-break:break-all}'
        + '.zaf-sub{color:#888;font-size:11px}'
        + '.zaf-ctrls{position:absolute;top:5px;right:6px;display:flex;gap:2px;align-items:center}'
        + '.zaf-ctrl{width:26px;height:26px;line-height:26px;text-align:center;border-radius:6px;color:#999;'
        + 'font-size:18px;cursor:pointer;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent}'
        + '.zaf-ctrl:active{background:#eef3ff;color:#0066ff}'
        + '.zaf-input{width:100%;box-sizing:border-box;margin-top:8px;padding:6px 8px;border:1px solid #ccc;border-radius:6px;font-size:12px}'
        + '.zaf-btn{margin-top:8px;background:#0066ff;color:#fff;border:0;border-radius:6px;padding:6px 14px;font-size:12px;cursor:pointer}'
        + '.zaf-toast{position:absolute;z-index:2147483647;background:rgba(0,0,0,.8);color:#fff;font-size:12px;pointer-events:none;'
        + 'padding:8px 14px;border-radius:20px;font-family:sans-serif;max-width:80%}');
    } catch (e) { }
  }

  function mountHost() {
    // fixed 容器：挂在 documentElement 末尾，height:0 不占布局、不随页面滚动
    try {
      if (!document.documentElement) { setTimeout(mountHost, 600); return; }
      ensureStyle();
      if (hostEl && document.documentElement.contains(hostEl)) return;
      if (!hostEl) {
        hostEl = document.createElement('div');
        hostEl.className = 'zaf-host';
      }
      document.documentElement.appendChild(hostEl);
      syncHost();
      startBodyGuard();
    } catch (e) { }
  }

  function toast(msg) {
    try {
      mountHost();
      if (!hostEl) { setTimeout(function () { toast(msg); }, 300); return; }
      var t = document.createElement('div');
      t.className = 'zaf-toast';
      t.textContent = msg;
      hostEl.appendChild(t);
      placeToastEl(t);
      setTimeout(function () { try { t.remove(); } catch (e) { } }, 5000);
    } catch (e) { }
  }

  function mountFab() {
    try {
      mountHost();
      if (!hostEl) { setTimeout(mountFab, 600); return; }
      if (fabEl && hostEl.contains(fabEl)) return;
      if (!fabEl) {
        fabEl = document.createElement('button');
        fabEl.className = 'zaf-fab';
        fabEl.textContent = '检';
        fabEl.title = '知乎发评反诈检测（可拖动；拖到右下角可跟随「发布」按钮）';
        fabEl.onclick = function () {
          try {
            cancelAutoMinimize();
            showPanel('manual', '刚发完评论？点下方「开始检测」；或先在输入框粘贴评论内容片段。<br><span class="zaf-sub">提示：按钮可拖动换位置，位置会记住；拖到右下角则回复时自动跟随「发布」按钮。</span>');
          } catch (e) { }
        };
        attachDrag(fabEl);
        fabAnchorMode = getFabAnchorMode();
      }
      hostEl.appendChild(fabEl);
      if (fabMode === 'manual') applyBtnPos();
      tickPosition();
    } catch (e) { }
  }

  function showPanel(kind, html, autoHideMs) {
    try {
      mountHost();
      mountFab();
      if (!hostEl) { setTimeout(function () { showPanel(kind, html, autoHideMs); }, 300); return; }
      if (!panelEl) {
        panelEl = document.createElement('div');
        panelEl.className = 'zaf-panel';
        panelEl.innerHTML = '<div class="zaf-ctrls">'
          + '<div class="zaf-ctrl" id="zaf-min" title="最小化（不中断检测）">–</div>'
          + '<div class="zaf-ctrl" id="zaf-x" title="关闭">×</div>'
          + '</div>'
          + '<div class="zaf-title">知乎发评反诈检测</div>'
          + '<div class="zaf-body" id="zaf-body"></div>'
          + '<input class="zaf-input" id="zaf-in" placeholder="可选：粘贴你发的评论内容片段"/>'
          + '<div style="margin-top:8px;display:flex;gap:8px;">'
          + '<button class="zaf-btn" id="zaf-go" style="flex:1;margin-top:0;">开始检测</button>'
          + '<button class="zaf-btn" id="zaf-again" style="flex:1;margin-top:0;background:#f5f5f5;color:#1a1a1a;border:1px solid #ddd;">继续检测</button>'
          + '</div>';
        hostEl.appendChild(panelEl);
        // 检测成功后「10 秒自动收起」期间，只要用户碰了面板或按钮，本次取消自动收起
        var cancelOnTouch = function () { cancelAutoMinimize(); };
        panelEl.addEventListener('touchstart', cancelOnTouch, { passive: true });
        panelEl.addEventListener('mousedown', cancelOnTouch);
        panelEl.querySelector('#zaf-x').onclick = function () {
          cancelAutoMinimize();
          panelClosed = true;
          panelMinimized = false;
          panelEl.style.display = 'none';
        };
        // 最小化：仅隐藏界面，不中断正在进行的检测；检测完成（done/error）自动恢复显示
        panelEl.querySelector('#zaf-min').onclick = function () {
          cancelAutoMinimize();
          panelClosed = false;
          panelMinimized = true;
          panelEl.style.display = 'none';
          if (panelKind === 'running') toast('已最小化，检测继续进行，完成后自动弹出结果');
        };
        panelEl.querySelector('#zaf-go').onclick = function () {
          try {
            var t = panelEl.querySelector('#zaf-in').value || '';
            var task = buildTask(t ? { contentText: t } : null);
            if (task) {
              toast('开始检测…');
              runCheck(task);
            }
          } catch (e) {
            toast('❌ ' + clip(e && e.message || e, 100));
          }
        };
        // 继续检测：一键重复上一次检测——直接复用 zaf_last_result 存的完整 task
        // （含 resourceType/Id、rootCommentId 等已解析字段），无需手动填输入框。
        // 适用：首次检测遇「评论未刷新出 / 后台审核超 10 秒」漏检时重扫。
        panelEl.querySelector('#zaf-again').onclick = function () {
          try {
            var task = null;
            try {
              var lr = JSON.parse(GM_getValue('zaf_last_result', 'null'));
              if (lr && lr.task) task = lr.task;
            } catch (e) { }
            if (!task) task = buildTask(null); // 无历史检测记录时退化为按最新捕获记录检测
            if (task) {
              toast('继续检测：重复上一次检测…');
              runCheck(task);
            }
          } catch (e) {
            toast('❌ ' + clip(e && e.message || e, 100));
          }
        };
      }
      panelKind = kind || '';
      // 手动打开 / 开始新检测：清空隐藏状态并取消上一次的自动收起
      if (kind === 'manual' || kind === 'running') {
        cancelAutoMinimize();
        panelClosed = false;
        panelMinimized = false;
      }
      // 最小化状态下检测结束：自动恢复界面
      if (panelMinimized && (kind === 'done' || kind === 'error')) {
        panelMinimized = false;
        toast('检测已完成，界面已恢复');
      }
      // 用户主动关闭过的面板，检测结束也不弹出
      var shouldShow = !(panelClosed && (kind === 'done' || kind === 'error'));
      panelEl.style.display = shouldShow ? 'block' : 'none';
      panelEl.querySelector('#zaf-body').innerHTML = html;
      if (shouldShow) placePanel();
      // 仅「已正常发出」才在 10 秒后自动收起；其他结论保持显示
      if (kind === 'done') {
        if (shouldShow && autoHideMs > 0) armAutoMinimize(autoHideMs);
        else cancelAutoMinimize();
      } else {
        cancelAutoMinimize();
      }
    } catch (e) { }
  }

  var bodyGuardOn = false;
  function startBodyGuard() {
    if (bodyGuardOn) return;
    bodyGuardOn = true;
    try {
      // 容器被页面重渲染移除时重新插回 documentElement 末尾
      var obs = new MutationObserver(function () {
        try {
          if (hostEl && document.documentElement && !document.documentElement.contains(hostEl)) {
            document.documentElement.appendChild(hostEl);
            syncHost();
          }
        } catch (e) { }
      });
      obs.observe(document.documentElement, { childList: true, subtree: false });
    } catch (e) { }
    try {
      window.addEventListener('resize', relayoutAll);
      window.addEventListener('scroll', tickPosition, { passive: true });
      var vv = window.visualViewport;
      if (vv) {
        vv.addEventListener('resize', relayoutAll);
        vv.addEventListener('scroll', tickPosition);
      }
    } catch (e) { }
    setInterval(function () {
      try {
        if (hostEl && document.documentElement && !document.documentElement.contains(hostEl)) {
          document.documentElement.appendChild(hostEl);
          syncHost();
        }
      } catch (e) { }
      tickPosition();
    }, 300);
  }

  // ================= 辅助 Cookie 设置（shadowban 检测） =================
  // 辅助账号 = 另一个知乎号，用来"侧看"主账号的评论能不能被别人看到
  // 使用方法：辅助账号登录知乎后，从 DevTools → Application → Cookies 复制 z_c0（HttpOnly）
  //   和 d_c0/token_z（非 HttpOnly，document.cookie 能读到），粘贴到弹窗里
  function openHelperCookieDialog() {
    var cur = {};
    try { cur = JSON.parse(GM_getValue('zaf_helper_cookie', '{}')); } catch (e) { }
    var html = [
      '<div style="position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,.6);z-index:2147483647;display:flex;align-items:center;justify-content:center;">',
      '<div style="background:#fff;border-radius:12px;padding:20px;width:88%;max-width:400px;max-height:92vh;overflow-y:auto;box-shadow:0 10px 40px rgba(0,0,0,.3);font-family:-apple-system,sans-serif;">',
      '<div style="font-size:16px;font-weight:600;margin-bottom:8px;">设置辅助 Cookie</div>',
      '<div style="font-size:12px;color:#888;margin-bottom:12px;line-height:1.6;">',
      '辅助账号 = 另一个知乎号，用来"侧看"你发的评论是否被 shadowban（仅自己可见）。<br>',
      '<b>获取方法</b>：辅助账号在 Via 浏览器登录后，按 F12 → Application → Cookies → www.zhihu.com，复制以下字段值：',
      '</div>',
      '<div style="margin-bottom:10px;">',
      '<div style="font-size:13px;font-weight:500;margin-bottom:4px;">① z_c0（HttpOnly，必需要）</div>',
      '<input id="zaf_hc_zc0" value="' + (cur.z_c0 || '') + '" placeholder="从 DevTools 复制 z_c0 的值" style="width:100%;padding:10px;border:1px solid #ddd;border-radius:6px;font-size:13px;box-sizing:border-box;" />',
      '</div>',
      '<div style="margin-bottom:10px;">',
      '<div style="font-size:13px;font-weight:500;margin-bottom:4px;">② d_c0（document.cookie 可读）</div>',
      '<input id="zaf_hc_dc0" value="' + (cur.d_c0 || '') + '" placeholder="可从辅助账号 document.cookie 复制" style="width:100%;padding:10px;border:1px solid #ddd;border-radius:6px;font-size:13px;box-sizing:border-box;" />',
      '</div>',
      '<div style="margin-bottom:10px;">',
      '<div style="font-size:13px;font-weight:500;margin-bottom:4px;">③ token_z（可选）</div>',
      '<input id="zaf_hc_tkz" value="' + (cur.token_z || '') + '" placeholder="document.cookie 可读" style="width:100%;padding:10px;border:1px solid #ddd;border-radius:6px;font-size:13px;box-sizing:border-box;" />',
      '</div>',
      '<div style="font-size:11px;color:#999;margin-bottom:14px;line-height:1.5;">Cookie 有效期 1-2 周，过期后重新登录辅助账号再设置。我们只存到脚本 GM_setValue，不上传任何服务器。</div>',
      '<div style="display:flex;gap:8px;">',
      '<button id="zaf_hc_save" style="flex:1;padding:12px;background:#0066ff;color:#fff;border:none;border-radius:6px;font-size:14px;cursor:pointer;">保存</button>',
      '<button id="zaf_hc_cancel" style="flex:1;padding:12px;background:#f5f5f5;color:#333;border:none;border-radius:6px;font-size:14px;cursor:pointer;">取消</button>',
      '</div>',
      '</div></div>'
    ].join('');
    var overlay = document.createElement('div');
    overlay.innerHTML = html;
    document.documentElement.appendChild(overlay.firstChild);
    var close = function () { document.body && (document.body.scrollTop += 0); var o = document.querySelector('div[style*="z-index:2147483647"]'); if (o) o.remove(); };
    setTimeout(function () {
      document.getElementById('zaf_hc_save').onclick = function () {
        var zc0 = document.getElementById('zaf_hc_zc0').value.trim();
        var dc0 = document.getElementById('zaf_hc_dc0').value.trim();
        var tkz = document.getElementById('zaf_hc_tkz').value.trim();
        if (!zc0 && !dc0) { toast('至少填 z_c0 或 d_c0 之一'); return; }
        GM_setValue('zaf_helper_cookie', JSON.stringify({ z_c0: zc0, d_c0: dc0, token_z: tkz, savedAt: Date.now() }));
        toast('✅ 辅助 Cookie 已保存，游客视角将用此账号检测 shadowban');
        close();
      };
      document.getElementById('zaf_hc_cancel').onclick = close;
    }, 10);
  }

  // 读辅助 Cookie 并拼成 Cookie header 字符串
  function getHelperCookieHeader() {
    var raw = '';
    try { raw = GM_getValue('zaf_helper_cookie', ''); } catch (e) { return ''; }
    if (!raw) return '';
    var j = null;
    try { j = JSON.parse(raw); } catch (e) { return ''; }
    if (!j) return '';
    var parts = [];
    if (j.z_c0) parts.push('z_c0=' + j.z_c0);
    if (j.d_c0) parts.push('d_c0=' + j.d_c0);
    if (j.token_z) parts.push('token_z=' + j.token_z);
    return parts.join('; ');
  }

  // ================= 菜单命令 =================
  try {
    GM_registerMenuCommand('反诈检测：最近发出的评论', function () {
      var task = buildTask(null);
      if (!task) {
        var dom = extractMyLastCommentFromDom();
        if (dom) task = buildTask({ contentText: dom.contentText, authorToken: dom.authorToken });
      }
      if (task) {
        toast('开始检测…');
        runCheck(task);
      } else {
        showPanel('manual', '在输入框粘贴你发的评论内容片段后点「开始检测」。');
      }
    });
    GM_registerMenuCommand('按钮位置复位（左上角）', function () {
      fabMode = 'manual';
      setFabAnchorMode(false);
      setBtnPos(0, 0);
      applyBtnPos();
      toast('按钮已复位到左上角（不再跟随发布按钮）');
    });
    GM_registerMenuCommand('清除捕获记录', function () {
      GM_setValue('zaf_last_comment', 'null');
      toast('已清除捕获记录');
    });
    GM_registerMenuCommand('设置辅助 Cookie', function () {
      openHelperCookieDialog();
    });
    GM_registerMenuCommand('查看/清除辅助 Cookie', function () {
      var hc = GM_getValue('zaf_helper_cookie', '');
      if (!hc) {
        toast('当前未设置辅助 Cookie');
      } else {
        var j = null;
        try { j = JSON.parse(hc); } catch (e) { }
        var mask = '';
        if (j) {
          mask = 'z_c0=' + clip(j.z_c0 || '', 10) + '...  d_c0=' + clip(j.d_c0 || '', 10) + '...';
        }
        if (confirm('当前辅助 Cookie：\n' + mask + '\n\n点确定清除')) {
          GM_deleteValue('zaf_helper_cookie');
          toast('已清除辅助 Cookie');
        }
      }
    });
    GM_registerMenuCommand('一键清理所有脏数据', function () {
      var keys = ['zaf_last_comment', 'zaf_me', 'zaf_last_result', 'zaf_btn_pos', 'zaf_helper_cookie', 'zaf_fab_anchor'];
      var cleared = [];
      keys.forEach(function (k) {
        try { GM_deleteValue(k); cleared.push(k); } catch (e) { }
      });
      toast('已清理 ' + cleared.length + ' 项旧版数据');
      fabMode = 'manual';
      setFabAnchorMode(false);
      setBtnPos(0, 0);
      applyBtnPos();
    });
  } catch (e) { }

  // ================= 旧版脏数据清理 =================
  // 启动时自动清理旧版本（v1.0.10-1.0.12）可能残留的污染数据：
  // - replyCommentId='0'（根评论被误判为楼中楼）
  // - replyCommentId == resourceId（根评论时 parent_comment_id 被填成 resource_id）
  // - rootCommentId='0'（同上）
  function cleanupLegacyData() {
    // v1.0.30 一次性迁移：旧版会把「检」按钮停在发布按钮附近，
    // 新版默认固定在左上角且不自动跟随 → 首次运行时重置位置与跟随开关
    try {
      if (GM_getValue('zaf_ui_v130', '0') !== '1') {
        GM_setValue('zaf_btn_pos', JSON.stringify({ x: 0, y: 0 }));
        GM_setValue('zaf_fab_anchor', '0');
        GM_setValue('zaf_ui_v130', '1');
      }
    } catch (e) { }
    try {
      var raw = GM_getValue('zaf_last_comment', 'null');
      if (!raw || raw === 'null') return;
      var rec = JSON.parse(raw);
      if (!rec || typeof rec !== 'object') { GM_setValue('zaf_last_comment', 'null'); return; }
      var dirty = false;
      ['replyCommentId', 'rootCommentId', 'resourceId'].forEach(function (k) {
        var v = rec[k];
        if (v != null && (v === '0' || v === 0 || v === '' || v === 'null' || v === 'undefined')) {
          rec[k] = null;
          dirty = true;
        }
      });
      // 旧版 replyCommentId==resourceId 污染 → 清除
      if (rec.replyCommentId && rec.resourceId && String(rec.replyCommentId) === String(rec.resourceId)) {
        rec.replyCommentId = null;
        dirty = true;
      }
      // 超过 24 小时的旧记录清掉（不再有效）
      if (rec.capturedAt && (Date.now() - rec.capturedAt) > 24 * 3600 * 1000) {
        GM_setValue('zaf_last_comment', 'null');
        return;
      }
      if (dirty) {
        GM_setValue('zaf_last_comment', JSON.stringify(rec));
      }
    } catch (e) { }
  }

  // ================= 启动序列 =================
  function boot() {
    cleanupLegacyData();
    mountFab();
    probeMe();
    watchDom();
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
