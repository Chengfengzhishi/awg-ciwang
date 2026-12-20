/* 句子翻译 · 汉译英
 * 主线: 接入大模型 API（OpenAI 兼容 /chat/completions）→ 完整句给多级翻译，片段先补全成句再多级翻译
 * 兜底: 未配置 Key 或调用失败 → 语料检索（Tatoeba 73k 句对）+ MyMemory 免费机翻 + 词条拆解
 */
(function () {
  'use strict';
  var D = window.DICT;
  if (!D) return;
  var W = D.words;
  /* 语料 5.3MB：不在首屏加载，首次需要（未配 API Key 的翻译 / 机翻失败）时才拉取 */
  var ZH = window.ZHEN || null;
  var ZH_LOADING = null;
  function ensureCorpus() {
    if (ZH) return Promise.resolve(ZH);
    if (ZH_LOADING) return ZH_LOADING;
    ZH_LOADING = new Promise(function (resolve) {
      var s = document.createElement('script');
      s.src = 'data/zh-en.js';
      s.onload = function () { ZH = window.ZHEN || []; NORM = null; resolve(ZH); };
      s.onerror = function () { ZH = []; resolve(ZH); };
      document.head.appendChild(s);
    });
    return ZH_LOADING;
  }

  var $btn = document.getElementById('btnTr');
  var $modal = document.getElementById('trModal');
  var $input = document.getElementById('trInput');
  var $go = document.getElementById('trGo');
  var $res = document.getElementById('trResults');
  var $st = document.getElementById('trStatus');
  var $words = document.getElementById('trWords');
  var $cfgBox = document.getElementById('trCfg');
  var $cfgBtn = document.getElementById('trCfgBtn');
  var $preset = document.getElementById('trPreset');
  var $base = document.getElementById('trBase');
  var $model = document.getElementById('trModel');
  var $key = document.getElementById('trKey');
  if (!$btn || !$modal) return;

  var ESC_RE = /[，。！？、；：,.!?;:\s"'“”‘’()（）《》…\-]/g;
  function norm(s) { return (s || '').replace(ESC_RE, ''); }
  function grams(s) {
    var out = [];
    for (var i = 0; i < s.length - 1; i++) out.push(s.substr(i, 2));
    if (!out.length && s) out.push(s);
    return out;
  }

  /* ── 接口配置（存本地）────────────────── */
  var STORE = 'ciwang.api.v1';
  var PRESETS = {
    deepseek: { base: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    openai: { base: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    moonshot: { base: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
    dashscope: { base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
    zhipu: { base: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
    custom: { base: '', model: '' }
  };

  function loadCfg() {
    try {
      var raw = localStorage.getItem(STORE);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || !o.key || !o.base) return null;
      return o;
    } catch (e) { return null; }
  }
  function saveCfg(o) {
    try { localStorage.setItem(STORE, JSON.stringify(o)); } catch (e) {}
  }
  function clearCfg() { try { localStorage.removeItem(STORE); } catch (e) {} }

  function fillCfgForm() {
    var c = loadCfg() || {};
    var pid = c.preset || 'deepseek';
    $preset.value = pid;
    $base.value = c.base || PRESETS[pid].base;
    $model.value = c.model || PRESETS[pid].model;
    $key.value = c.key || '';
  }
  function cfgStatus() {
    var c = loadCfg();
    return c ? ('已接入 ' + (c.model || 'API')) : '未接入 API（当前用离线语料 + 免费机翻）';
  }

  /* ── 语料检索（兜底）──────────────────── */
  var NORM = null;
  function ensureNorm() {
    if (NORM || !ZH) return;
    NORM = new Array(ZH.length);
    for (var i = 0; i < ZH.length; i++) NORM[i] = norm(ZH[i][0]);
  }
  function searchCorpus(q, limit) {
    if (!ZH) return [];
    ensureNorm();
    var qn = norm(q);
    if (!qn) return [];
    var qg = grams(qn), qset = new Set(qg), qlen = qn.length;
    var qNeg = /[不没别未无非]/.test(qn);
    var hits = [];
    for (var i = 0; i < NORM.length; i++) {
      var zn = NORM[i];
      if (!zn) continue;
      if (Math.abs(zn.length - qlen) > Math.max(6, qlen * 0.9)) continue;
      var zg = grams(zn), inter = 0;
      for (var k = 0; k < zg.length; k++) if (qset.has(zg[k])) inter++;
      if (!inter) continue;
      var dice = (2 * inter) / (qg.length + zg.length);
      var enNeg = /(n't\b)|\b(not|never|none|nothing|without)\b/i.test(ZH[i][1]);
      if (qNeg !== enNeg) continue;
      dice *= 1 - 0.15 * Math.abs(zn.length - qlen) / Math.max(1, qlen);
      if (dice > 0.22) hits.push([dice, i]);
    }
    hits.sort(function (a, b) { return b[0] - a[0]; });
    var out = [], seen = {};
    for (var h = 0; h < hits.length && out.length < limit; h++) {
      var pair = ZH[hits[h][1]];
      var key = pair[1].toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
      if (seen[key]) continue;
      seen[key] = 1;
      out.push({ score: hits[h][0], zh: pair[0], en: pair[1] });
    }
    return out;
  }

  function sceneOf(en) {
    var e = en.toLowerCase();
    if (/\b(please|excuse me|could you|would you|may i|do you mind|would you mind)\b/.test(e))
      return { tag: '礼貌请求', note: '当面或书面向别人提要求时用，语气最稳妥' };
    if (/\b(i would like|i'd like|would like to)\b/.test(e))
      return { tag: '客气表达', note: '对陌生人、服务人员、正式场合' };
    if (/\b(i want|i need|give me|let me|i'll have)\b/.test(e))
      return { tag: '直率表达', note: '熟人之间直接说，不绕弯子' };
    if (/\b(dear|sincerely|regards|best wishes|yours)\b/.test(e))
      return { tag: '书信往来', note: '信件开头 / 结尾的固定说法' };
    if (/\b(therefore|thus|moreover|furthermore|regarding|hereby|pursuant|assistance|require|shall be)\b/.test(e))
      return { tag: '书面正式', note: '邮件、报告、通知这类正式场合' };
    if (/\b(i think|i believe|in my opinion|i guess|i suppose|it seems)\b/.test(e))
      return { tag: '观点表达', note: '讨论、辩论里表达看法，留有余地' };
    if (/\?\s*$/.test(en)) return { tag: '提问', note: '日常问句；加 please / excuse me 更客气' };
    if (/!\s*$/.test(en)) return { tag: '口语感叹', note: '聊天、口语里表达情绪' };
    if (/\b(don't|can't|it's|i'm|you're|we're|doesn't|isn't|won't|let's|that's)\b/.test(e))
      return { tag: '日常口语', note: '熟人之间随口说，非正式场合' };
    return { tag: '通用表达', note: '书面、口语都成立，最安全的说法' };
  }

  function onlineMT(q, ms) {
    if (!window.fetch) return Promise.resolve(null);
    var url = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(q) + '&langpair=zh-CN%7Cen';
    var timer = new Promise(function (res) { setTimeout(function () { res(null); }, ms || 4500); });
    var req = fetch(url).then(function (r) { return r.json(); }).then(function (d) {
      var t = d && d.responseData && d.responseData.translatedText;
      if (!t) return null;
      var tt = String(t).trim().replace(/^[\s"'“”]+|[\s"'“”]+$/g, '');
      return { en: tt, match: d.responseData.match || 0 };
    }).catch(function () { return null; });
    return Promise.race([req, timer]);
  }

  /* ── 词典拆解（兜底）──────────────────── */
  var REV = null;
  function buildRev() {
    REV = new Map();
    for (var i = 0; i < W.length; i++) {
      var e = W[i];
      (e.s || []).slice(0, 3).forEach(function (s) {
        s[1].slice(0, 4).forEach(function (g) {
          var k = g.replace(/[的了着过是有在和与或及等·\s]/g, '');
          if (k.length < 2 || k.length > 6) return;
          var a = REV.get(k);
          if (!a) { a = []; REV.set(k, a); }
          if (a.length < 5 && a.indexOf(i) < 0) a.push(i);
        });
      });
    }
  }
  function decompose(q) {
    if (!REV) buildRev();
    var s = norm(q), out = [], i = 0;
    while (i < s.length) {
      var hit = null;
      for (var len = Math.min(6, s.length - i); len >= 2; len--) {
        var frag = s.substr(i, len);
        if (REV.has(frag)) { hit = { frag: frag, ids: REV.get(frag) }; break; }
      }
      if (hit) { out.push(hit); i += hit.frag.length; } else i++;
      if (out.length >= 8) break;
    }
    return out;
  }

  /* ── 渲染基件 ─────────────────────────── */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function pct(x) { return Math.round(x * 100); }
  function whyOf(en) {
    var e = en.toLowerCase();
    if (/\bwould like\b/.test(e)) return '比 want 客气，服务、商务场合优先用它';
    if (/\brequire\b/.test(e)) return 'require 比 need 正式，多见于书面与通知';
    if (/\b(i want|i need|give me|let me)\b/.test(e)) return '直接说明需求，熟人之间更自然';
    if (/\b(please|excuse me)\b/.test(e)) return '加 please / excuse me，语气立刻软下来';
    if (/\b(don't|can't|it's|i'm|isn't)\b/.test(e)) return '缩略形式，口语里更自然；正式书面要展开';
    if (/\b(therefore|thus|moreover|furthermore)\b/.test(e)) return '连接词偏书面，演讲、报告常用';
    return '';
  }
  function copyBtn(text) {
    return '<span class="tr-copy" role="button" tabindex="0" data-copy="' + esc(encodeURIComponent(text)) + '">复制</span>';
  }
  function card(it, kind) {
    var sc = sceneOf(it.en);
    var why = it.why !== undefined ? it.why : whyOf(it.en);
    var srcTag = kind === 'mt' ? '在线机翻' : (it.score != null ? '语料 ' + pct(it.score) + '%' : '');
    var srcNote = kind === 'mt'
      ? (it.match ? '与数据库记忆匹配度 ' + pct(it.match) + '%，建议人工校对' : '机器翻译，建议人工校对')
      : '语料原句：' + it.zh;
    return '<div class="tr-item">' +
      '<div class="tr-en-row"><div class="tr-en">' + esc(it.en) + '</div>' + copyBtn(it.en) + '</div>' +
      '<div class="tr-meta"><span class="tr-scene">' + sc.tag + '</span>' +
      '<span class="tr-src">' + srcTag + '</span></div>' +
      '<div class="tr-note">' + esc(sc.note) +
      (why ? ' · <span class="tr-why">' + esc(why) + '</span>' : '') + '</div>' +
      '<div class="tr-zh">' + esc(srcNote) + '</div>' +
      '</div>';
  }
  function renderWords(q) {
    if (!$words) return;
    var parts = decompose(q);
    if (!parts.length) { $words.hidden = true; $words.innerHTML = ''; return; }
    var html = '<div class="tr-sec">词条拆解（可点词跳到词网）</div>';
    parts.forEach(function (p) {
      var cands = p.ids.slice(0, 3).map(function (id) {
        var e = W[id];
        return '<button data-w="' + esc(e.w) + '">' + esc(e.w) + '<i>' + esc((e.pos || []).join('/')) + '</i></button>';
      }).join('');
      html += '<div class="tr-wrow"><span class="tr-frag">' + esc(p.frag) + '</span>' +
        '<span class="tr-cands">' + cands + '</span></div>';
    });
    $words.innerHTML = html;
    $words.hidden = false;
  }

  /* ── 大模型多级翻译 ───────────────────── */
  var SYS = [
    '你是英语写作与口语老师，服务对象是中国大学生（四六级水平）。',
    '用户会输入一句中文，可能是完整句子，也可能只是短语、半句、关键词串。',
    '严格按下面步骤处理：',
    '1) 判断是否完整句子。不完整就先补成一句自然、具体、日常的中文句子（别扩写成小说，补到能独立成句即可），并说明补了什么。',
    '2) 对（补全后的）句子给出 4 档英文翻译，逐档递进：',
    '   - 口语：朋友聊天会这么说，可用缩写、短句；',
    '   - 标准：最通用、最安全的表达；',
    '   - 正式：邮件、报告、面试、书面场合；',
    '   - 地道：母语者更地道的说法（可换句型、习语、被动等），不要中式英语。',
    '3) 每档都要给：英文原句、适用场景（不超过 16 字）、这一档和上一档的差别（不超过 24 字）。',
    '4) 再给 2-4 个关键词的中英对照（挑这句里最值得记的词）。',
    '只输出一个 JSON 对象，不要 markdown 代码块、不要任何解释文字。结构：',
    '{"complete":true,"completed":"补全后的中文（已完整就填原句）","note":"补全说明或一句点评",' +
    '"levels":[{"tag":"口语","en":"...","scene":"...","note":"..."},{"tag":"标准","en":"...","scene":"...","note":"..."},' +
    '{"tag":"正式","en":"...","scene":"...","note":"..."},{"tag":"地道","en":"...","scene":"...","note":"..."}],' +
    '"keywords":[{"zh":"...","en":"..."}]}'
  ].join('\n');

  function parseJson(text) {
    if (!text) return null;
    var s = String(text).trim();
    s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    var a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
  }

  var LEVEL_COLOR = { '口语': '#C4577A', '标准': '#2E6BB0', '正式': '#3F5F8F', '地道': '#7A5EA8' };

  function renderLLM(data, cfg, ms) {
    var html = '';
    if (data.complete === false) {
      html += '<div class="tr-fix"><span class="tr-fix-tag">已补成完整句</span>' +
        '<div class="tr-fix-text">' + esc(data.completed || '') + '</div>' +
        (data.note ? '<div class="tr-fix-note">' + esc(data.note) + '</div>' : '') + '</div>';
    } else if (data.note) {
      html += '<div class="tr-fix-note" style="margin:8px 0 2px">' + esc(data.note) + '</div>';
    }
    var lv = data.levels || [];
    if (!lv.length) {
      html += '<div class="tr-empty">模型没有返回分级结果，原始输出：<br>' + esc(JSON.stringify(data)).slice(0, 300) + '</div>';
    } else {
      html += '<div class="tr-sec">多级翻译 · 由模型生成，可逐档选用</div>';
      html += lv.map(function (l, k) {
        var color = LEVEL_COLOR[l.tag] || '#2E6BB0';
        return '<div class="tr-item tr-lv">' +
          '<div class="tr-lv-head"><span class="tr-lv-tag" style="color:' + color + ';border-color:' + color + '33;background:' + color + '12">' +
          esc(l.tag || ('第' + (k + 1) + '档')) + '</span>' +
          (l.scene ? '<span class="tr-lv-scene">' + esc(l.scene) + '</span>' : '') + '</div>' +
          '<div class="tr-en-row"><div class="tr-en">' + esc(l.en || '') + '</div>' + copyBtn(l.en || '') + '</div>' +
          (l.note ? '<div class="tr-note">' + esc(l.note) + '</div>' : '') +
          '</div>';
      }).join('');
    }
    var kw = data.keywords || [];
    if (kw.length) {
      html += '<div class="tr-sec">关键词</div><div class="tr-kws">' + kw.map(function (k) {
        return '<span class="tr-kw"><b>' + esc(k.zh || '') + '</b><i>' + esc(k.en || '') + '</i></span>';
      }).join('') + '</div>';
    }
    $res.innerHTML = html;
    $st.textContent = '模型 ' + (cfg.model || '') + ' · ' + (ms / 1000).toFixed(1) + 's';
  }

  function llmTranslate(q, cfg) {
    var url = cfg.base.replace(/\/+$/, '') + '/chat/completions';
    var body = {
      model: cfg.model,
      temperature: 0.5,
      max_tokens: 900,
      messages: [
        { role: 'system', content: SYS },
        { role: 'user', content: q }
      ]
    };
    var t0 = Date.now();
    $res.innerHTML = '<div class="tr-loading"><span class="ring"></span>模型翻译中…</div>';
    $words.hidden = true;
    $st.textContent = '请求 ' + cfg.model + ' …';
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 30000);
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.key },
      body: JSON.stringify(body),
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (r) {
      return r.text().then(function (t) {
        if (!r.ok) {
          var msg = '';
          try { var e = JSON.parse(t); msg = (e.error && (e.error.message || e.error.code)) || ''; } catch (x) {}
          throw new Error('HTTP ' + r.status + (msg ? ' · ' + msg : ''));
        }
        return t;
      });
    }).then(function (text) {
      clearTimeout(timer);
      var j = JSON.parse(text);
      var content = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
      var data = parseJson(content);
      if (!data) throw new Error('返回格式不是 JSON：' + String(content).slice(0, 120));
      renderLLM(data, cfg, Date.now() - t0);
      renderWords(q);
    }).catch(function (err) {
      clearTimeout(timer);
      var m = String(err && err.message || err);
      var why = /401|403/.test(m) ? 'API Key 无效或无权限（检查 Key 与接口地址）'
        : /429/.test(m) ? '触发限流，稍后再试'
          : /abort/i.test(m) ? '请求超时（30s）'
            : /Failed to fetch|NetworkError/i.test(m) ? '请求失败：网络或跨域被拦（检查接口地址、是否允许浏览器直连）'
              : m;
      $res.innerHTML = '<div class="tr-empty">模型调用失败：' + esc(why) +
        '<br>已切回离线语料与免费机翻。</div>';
      $st.textContent = '模型调用失败 · 已切离线';
      offline(q);
    });
  }

  /* ── 离线兜底 ─────────────────────────── */
  function offline(q) {
    $st.textContent = ZH ? $st.textContent : '正在加载离线语料…';
    ensureCorpus().then(function () {
      var raw = searchCorpus(q, 12);
      var hits = [], seenTag = {};
      raw.forEach(function (h) {
        var tg = sceneOf(h.en).tag;
        if (hits.length < 3 && !seenTag[tg]) { seenTag[tg] = 1; hits.push(h); }
      });
      raw.forEach(function (h) { if (hits.length < 3 && hits.indexOf(h) < 0) hits.push(h); });
      var html = '';
      if (hits.length) {
        html += '<div class="tr-sec">推荐表达 · 按与输入句的相似度排序</div>';
        html += hits.map(function (h) { return card(h, 'corpus'); }).join('');
      } else {
        html += '<div class="tr-empty">语料里没有接近的中文句子。<br>' +
          '可以换个说法再试，或看下面的词条拆解自己拼。</div>';
      }
      $res.innerHTML = html;
      renderWords(q);
      $st.textContent = (hits.length ? '语料命中 ' + hits.length + ' 条' : '语料未命中') + ' · ' + cfgStatus();
      onlineMT(q).then(function (mt) {
        if (!mt || !mt.en) return;
        $res.insertAdjacentHTML('beforeend', '<div class="tr-sec">机器翻译参考</div>' + card({ en: mt.en, match: mt.match }, 'mt'));
      });
    });
  }

  function translate(q) {
    q = (q || '').trim();
    if (!q) { $input.focus(); return; }
    var cfg = loadCfg();
    if (cfg) llmTranslate(q, cfg);
    else offline(q);
  }

  /* ── 开关 / 事件 ──────────────────────── */
  function open() {
    $modal.hidden = false;
    $st.textContent = cfgStatus() + ' · 输入后点翻译';
    setTimeout(function () { $input.focus(); }, 60);
  }
  function close() { $modal.hidden = true; }
  function toggleCfg(force) {
    var show = force === undefined ? $cfgBox.hidden : force;
    $cfgBox.hidden = !show;
    if (show) fillCfgForm();
  }

  $btn.addEventListener('click', open);
  document.getElementById('trX').addEventListener('click', close);
  document.getElementById('trBg').addEventListener('click', close);
  $go.addEventListener('click', function () { translate($input.value); });
  if ($cfgBtn) $cfgBtn.addEventListener('click', function () { toggleCfg(); });
  if ($preset) $preset.addEventListener('change', function () {
    var p = PRESETS[$preset.value];
    if (p && $preset.value !== 'custom') { $base.value = p.base; $model.value = p.model; }
  });
  var $save = document.getElementById('trSave');
  if ($save) $save.addEventListener('click', function () {
    var o = {
      preset: $preset.value,
      base: ($base.value || '').trim(),
      model: ($model.value || '').trim(),
      key: ($key.value || '').trim()
    };
    if (!o.base || !o.model || !o.key) {
      $st.textContent = '接口地址 / 模型 / Key 三项都要填';
      return;
    }
    saveCfg(o);
    $st.textContent = '已保存 · ' + o.model + '（只存在本机浏览器）';
    toggleCfg(false);
  });
  var $clear = document.getElementById('trClear');
  if ($clear) $clear.addEventListener('click', function () {
    clearCfg();
    fillCfgForm();
    $st.textContent = '已清除 API 配置';
  });

  $input.addEventListener('keydown', function (ev) {
    if (ev.isComposing || ev.keyCode === 229) return;
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') { translate($input.value); ev.preventDefault(); }
    if (ev.key === 'Escape') { close(); }
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === 'Escape' && !$modal.hidden) close();
  });
  $words.addEventListener('click', function (ev) {
    var b = ev.target.closest('button[data-w]');
    if (!b) return;
    close();
    if (window.APP && window.APP.openWord) window.APP.openWord(b.dataset.w);
  });

  /* 复制译文（clipboard 不可用时退回 execCommand） */
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
    return ok;
  }
  function copyText(text, cb) {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () { cb(true); }, function () { cb(fallbackCopy(text)); });
    } else cb(fallbackCopy(text));
  }
  $res.addEventListener('click', function (ev) {
    var b = ev.target.closest('.tr-copy');
    if (!b) return;
    var text = '';
    try { text = decodeURIComponent(b.dataset.copy || ''); } catch (e) {}
    copyText(text, function (ok) {
      b.textContent = ok ? '已复制' : '复制失败';
      b.classList.toggle('ok', ok);
      setTimeout(function () { b.textContent = '复制'; b.classList.remove('ok'); }, 1200);
    });
  });

  window.TRANSLATE = {
    run: translate, search: searchCorpus, open: open, close: close, load: ensureCorpus,
    cfg: function () { return loadCfg(); },
    setCfg: function (o) { saveCfg(o); },
    clearCfg: clearCfg
  };

  /* 自检 / 截图入口：?tr=句子 ；?apitest=1&apiBase=&apiKey=&apiModel= 临时注入配置 */
  var m = /[?&]tr=([^&#]*)/.exec(location.search);
  if (/[?&]apitest=1/.test(location.search)) {
    var g = function (k) { var r = new RegExp('[?&]' + k + '=([^&#]*)').exec(location.search); return r ? decodeURIComponent(r[1]) : ''; };
    var tmp = { base: g('apiBase'), model: g('apiModel') || 'test-model', key: g('apiKey') || 'test-key', preset: 'custom' };
    if (tmp.base) window.__apiTmp = tmp;
    var orig = loadCfg;
    loadCfg = function () { return window.__apiTmp || orig(); };
  }
  if (m) {
    var q = decodeURIComponent(m[1]);
    setTimeout(function () { open(); $input.value = q; translate(q); }, 400);
  }
})();
