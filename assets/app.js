/* 词网 · 三维词族网络
 * 数据: window.DICT (words / edges / sem / pos / hubs)
 * 渲染: three.js r149 (vendored)
 *
 * 三种视图:
 *   overview 总览星图 —— 全库语义聚类星云
 *   query    查询模式 —— 焦点词 + 按相关度向外发散
 *   detail   细查模式 —— 中心星射线连派生词（内圈），近义词再往外一圈
 */
(function () {
  'use strict';
  window.__err = [];
  window.addEventListener('error', function (e) {
    window.__err.push(String(e.message || e.error));
    document.title = 'ERR ' + (e.message || e.error);
  });

  var D = window.DICT;
  if (!D) { document.getElementById('loading').innerHTML = '<p>词库未加载</p>'; return; }

  var W = D.words, N = W.length, EDGES = D.edges, SEM = D.sem, P3 = D.pos;
  var MAXQ = 76, MAXD = 30, MAXS = 22;
  var NOFX = /(^|[?&])nofx=1/.test(location.search);   // 截图/自检用：跳过入场动画

  /* ── 索引 ─────────────────────────────── */
  var idxOf = new Map();
  W.forEach(function (e, i) { idxOf.set(e.w, i); });
  var adj = new Array(N);
  for (var i = 0; i < N; i++) adj[i] = [];
  EDGES.forEach(function (t) { adj[t[0]].push([t[1], t[2]]); adj[t[1]].push([t[0], t[2]]); });
  var famMap = new Map();
  W.forEach(function (e, i) {
    var a = famMap.get(e.fam); if (!a) { a = []; famMap.set(e.fam, a); } a.push(i);
  });
  var glossOf = W.map(function (e) {
    return e.s.map(function (s) { return s[1].join(' '); }).join(' ') + ' ' + e.w;
  });

  /* ── 配色（浅底下要够深才看得见）────────── */
  var COL = {
    center: 0x2E6BB0,
    der: 0xE0728F,
    root: 0x7FA8D6,
    sem: 0x8FB6E0,
    rootNode: 0xA98BC8,
    lineDer: 0xDE5C86,
    lineRoot: 0x5E8FC4,
    lineSem: 0x74A0D2,
    lvl: [0x9FC0E6, 0x86B3E3, 0x6398D3]
  };

  /* ── DOM ──────────────────────────────── */
  var stage = document.getElementById('stage');
  var $q = document.getElementById('q'), $sg = document.getElementById('suggest');
  var $panel = document.getElementById('panel'), $meta = document.getElementById('metaCount');
  var $tip = document.getElementById('tip'), $tipW = document.getElementById('tipW'), $tipM = document.getElementById('tipM');
  var $loading = document.getElementById('loading'), $chips = document.getElementById('chips');
  var $pWord = document.getElementById('pWord'), $pPh = document.getElementById('pPh');
  var $pPos = document.getElementById('pPos'), $pSenses = document.getElementById('pSenses');
  var $pFam = document.getElementById('pFam'), $pFamCount = document.getElementById('pFamCount');
  var $modeBadge = document.getElementById('pMode');
  var $undo = document.getElementById('pUndo'), $exit = document.getElementById('pExit');
  var $pRel = document.getElementById('pRel'), $pRelCount = document.getElementById('pRelCount');
  var $pRelList = document.getElementById('pRelList');
  var $modal = document.getElementById('modal');
  var $mmWord = document.getElementById('mmWord'), $mmPh = document.getElementById('mmPh');
  var $mmLvl = document.getElementById('mmLvl'), $mmPos = document.getElementById('mmPos');
  var $mmSenses = document.getElementById('mmSenses'), $mmForms = document.getElementById('mmForms');
  var $mmEgs = document.getElementById('mmEgs'), $mmFam = document.getElementById('mmFam');
  var LVL_NAME = { 1: '四级核心', 2: '高中基础', 3: '初中基础', 4: '派生扩展' };
  var FORM_LABEL = { p: '过去式', d: '过去分词', i: '现在分词', '3': '第三人称单数', s: '复数', r: '比较级', t: '最高级' };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  $meta.textContent = N.toLocaleString();

  /* ── 三维基础 ─────────────────────────── */
  var renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  stage.appendChild(renderer.domElement);

  var scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xEDF5FD, 95, 235);
  var camera = new THREE.PerspectiveCamera(48, window.innerWidth / window.innerHeight, 0.1, 900);
  var raycaster = new THREE.Raycaster();
  raycaster.params.Points.threshold = 1.6;
  var pointer = new THREE.Vector2(-10, -10);

  function radialTexture(stops, size) {
    var s = size || 128, c = document.createElement('canvas'); c.width = c.height = s;
    var g = c.getContext('2d');
    var rg = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    stops.forEach(function (st) { rg.addColorStop(st[0], st[1]); });
    g.fillStyle = rg; g.beginPath(); g.arc(s / 2, s / 2, s / 2, 0, 6.2832); g.fill();
    return new THREE.CanvasTexture(c);
  }

  var glowTex = radialTexture([[0, 'rgba(255,255,255,1)'], [0.62, 'rgba(255,255,255,1)'],
    [0.74, 'rgba(255,255,255,0.62)'], [0.88, 'rgba(255,255,255,0.14)'], [1, 'rgba(255,255,255,0)']]);
  var dotTex = radialTexture([[0, 'rgba(255,255,255,1)'], [0.62, 'rgba(255,255,255,0.95)'],
    [0.86, 'rgba(255,255,255,0.35)'], [1, 'rgba(255,255,255,0)']], 64);

  /* ── 文本精灵 ─────────────────────────── */
  var labelTexCache = new Map();
  function labelSprite(text, color, size) {
    var key = text + '|' + color + '|' + size;
    var hit = labelTexCache.get(key);
    if (hit) {
      var sp0 = new THREE.Sprite(new THREE.SpriteMaterial({
        map: hit.tex, transparent: true, depthWrite: false, depthTest: false
      }));
      sp0.scale.set(hit.w, hit.h, 1);
      sp0.renderOrder = 5;
      return sp0;
    }
    var dpr = 2, fs = 34;
    var c = document.createElement('canvas');
    var ctx = c.getContext('2d');
    ctx.font = '600 ' + fs + "px Georgia, 'Times New Roman', serif";
    var w = Math.ceil(ctx.measureText(text).width) + 28;
    c.width = Math.round(w * dpr); c.height = Math.round(fs * 1.75 * dpr);
    ctx = c.getContext('2d'); ctx.scale(dpr, dpr);
    var padY = 3.5, bh = fs + padY * 2, rx = 9, bx = 6, by = (fs * 1.75 - bh) / 2, bw = w - 12;
    ctx.beginPath();
    ctx.moveTo(bx + rx, by); ctx.lineTo(bx + bw - rx, by);
    ctx.quadraticCurveTo(bx + bw, by, bx + bw, by + rx);
    ctx.lineTo(bx + bw, by + bh - rx);
    ctx.quadraticCurveTo(bx + bw, by + bh, bx + bw - rx, by + bh);
    ctx.lineTo(bx + rx, by + bh);
    ctx.quadraticCurveTo(bx, by + bh, bx, by + bh - rx);
    ctx.lineTo(bx, by + rx);
    ctx.quadraticCurveTo(bx, by, bx + rx, by);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255,255,255,0.78)'; ctx.fill();
    ctx.font = '600 ' + fs + "px Georgia, 'Times New Roman', serif";
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = color;
    ctx.fillText(text, w / 2, fs * 1.75 / 2);
    var tex = new THREE.CanvasTexture(c);
    tex.minFilter = THREE.LinearFilter;
    var sw = size * w / (fs * 1.75), sh = size;
    labelTexCache.set(key, { tex: tex, w: sw, h: sh });
    var sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: tex, transparent: true, depthWrite: false, depthTest: false
    }));
    sp.scale.set(sw, sh, 1);
    sp.renderOrder = 5;
    return sp;
  }

  function nodeSprite(color, scale, opacity) {
    var mat = new THREE.SpriteMaterial({
      map: glowTex, color: color, transparent: true,
      opacity: opacity == null ? 1 : opacity, depthWrite: false
    });
    var sp = new THREE.Sprite(mat);
    sp.scale.set(scale, scale, 1);
    sp.renderOrder = 2;
    return sp;
  }

  /* ── 粗线（四边形带），LineSegments 的 linewidth 在 WebGL 里无效 ── */
  function makeRibbons(max) {
    var geo = new THREE.BufferGeometry();
    var pos = new Float32Array(max * 4 * 3);
    var col = new Float32Array(max * 4 * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    var idx = new Uint16Array(max * 6);
    for (var k = 0; k < max; k++) {
      var b = k * 4;
      idx[k * 6] = b; idx[k * 6 + 1] = b + 1; idx[k * 6 + 2] = b + 2;
      idx[k * 6 + 3] = b + 1; idx[k * 6 + 4] = b + 3; idx[k * 6 + 5] = b + 2;
    }
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.setDrawRange(0, 0);
    var mat = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, opacity: 0.96,
      depthWrite: false, side: THREE.DoubleSide
    });
    var mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 1;
    mesh.userData.max = max;
    return mesh;
  }

  var ribbon = makeRibbons(420);

  var _pa = new THREE.Vector3(), _pb = new THREE.Vector3(), _dir = new THREE.Vector3(),
    _side = new THREE.Vector3(), _view = new THREE.Vector3(), _c = new THREE.Color();

  function updateRibbons(list, camPos, alpha) {
    var geo = ribbon.geometry;
    var pos = geo.attributes.position.array, col = geo.attributes.color.array;
    var n = Math.min(list.length, ribbon.userData.max);
    for (var k = 0; k < n; k++) {
      var s = list[k];
      var a = s.a.sprite ? s.a.sprite.position : s.a;
      var b = s.b.sprite ? s.b.sprite.position : s.b;
      _pa.copy(a); _pb.copy(b);
      _dir.subVectors(_pb, _pa);
      _view.copy(camPos).sub(_pa);
      _side.crossVectors(_dir, _view);
      var L = _side.length();
      if (L < 1e-6) _side.set(1, 0, 0); else _side.multiplyScalar(1 / L);
      _side.multiplyScalar(s.w * 0.5);
      var o = k * 12;
      pos[o] = _pa.x - _side.x; pos[o + 1] = _pa.y - _side.y; pos[o + 2] = _pa.z - _side.z;
      pos[o + 3] = _pa.x + _side.x; pos[o + 4] = _pa.y + _side.y; pos[o + 5] = _pa.z + _side.z;
      pos[o + 6] = _pb.x - _side.x; pos[o + 7] = _pb.y - _side.y; pos[o + 8] = _pb.z - _side.z;
      pos[o + 9] = _pb.x + _side.x; pos[o + 10] = _pb.y + _side.y; pos[o + 11] = _pb.z + _side.z;
      _c.setHex(s.c);
      for (var v = 0; v < 4; v++) {
        col[o + v * 3] = _c.r; col[o + v * 3 + 1] = _c.g; col[o + v * 3 + 2] = _c.b;
      }
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.setDrawRange(0, n * 6);
    ribbon.material.opacity = 0.96 * (alpha == null ? 1 : alpha);
  }

  /* ── 总览星图 ─────────────────────────── */
  var overview = new THREE.Group();
  scene.add(overview);
  var overviewPoints = [];
  var overviewLabels = new THREE.Group();
  overview.add(overviewLabels);

  (function buildOverview() {
    var PAL = [0x6FA3DC, 0x8FB6E6, 0xA9BDEE, 0xC3B3E0, 0xE5A9BC, 0x8FC9DE, 0xA8C8E8, 0xBBCBEA];
    var buckets = [[], [], []];
    W.forEach(function (e, i) { buckets[Math.min(2, Math.max(0, e.l - 1))].push(i); });
    buckets.forEach(function (list, li) {
      var geo = new THREE.BufferGeometry();
      var arr = new Float32Array(list.length * 3);
      var col = new Float32Array(list.length * 3);
      var c = new THREE.Color();
      list.forEach(function (i, k) {
        arr[k * 3] = P3[i][0]; arr[k * 3 + 1] = P3[i][1]; arr[k * 3 + 2] = P3[i][2];
        c.setHex(PAL[(W[i].c || 0) % 8]);
        col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
      });
      geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      var mat = new THREE.PointsMaterial({
        size: li === 0 ? 2.1 : 1.7, map: dotTex, vertexColors: true, transparent: true,
        opacity: li === 0 ? 0.95 : 0.82, sizeAttenuation: true, depthWrite: false,
        alphaTest: 0.03, fog: true
      });
      var pts = new THREE.Points(geo, mat);
      pts.userData.level = li;
      overview.add(pts);
      overviewPoints.push(pts);
    });
    (D.hubs || []).forEach(function (i) {
      var e = W[i], p = P3[i];
      var lb = labelSprite(e.w, '#3F5470', 1.6);
      lb.position.set(p[0], p[1] + 2.8, p[2]);
      lb.material.opacity = 0.85;
      overviewLabels.add(lb);
    });
  })();

  /* ── 图结构 ───────────────────────────── */
  var graph = new THREE.Group();
  scene.add(graph);
  graph.add(ribbon);
  var nodes = [];            // {j, sprite, tag, s, base, hover}
  var labels = [];           // {sp, node, dy}
  var segs = [];             // {a, b, w, c}
  var nodeByJ = new Map();

  function clearGraph() {
    for (var i = graph.children.length - 1; i >= 0; i--) {
      var o = graph.children[i];
      if (o === ribbon) continue;
      o.traverse(function (c) {
        if (c.geometry) c.geometry.dispose();
        if (c.material && c.material !== ribbon.material) c.material.dispose();
      });
      graph.remove(o);
    }
    nodes = []; labels = []; segs = []; nodeByJ = new Map();
  }

  function addNode(j, pos, color, size, tag, score) {
    var sp = nodeSprite(color, size, tag === 'center' ? 1 : 0.96);
    sp.position.copy(pos).multiplyScalar(0.6);
    sp.userData = { j: j, target: pos.clone(), tag: tag, base: size, cur: size };
    graph.add(sp);
    var n = { j: j, sprite: sp, tag: tag, s: score == null ? 0 : score, base: size, hover: false };
    nodes.push(n);
    nodeByJ.set(j, n);
    return n;
  }

  function addLabel(node, dy, size, color) {
    var sp = labelSprite(W[node.j].w, color, size);
    sp.material.opacity = 0;
    var p = node.sprite.userData.target;
    var L0 = Math.max(0.001, p.length());
    sp.position.copy(p).multiplyScalar((L0 + 2.1) / L0);
    graph.add(sp);
    labels.push({ sp: sp, node: node, dy: dy });
  }

  function addSeg(a, b, w, color) { segs.push({ a: a, b: b, w: w, c: color }); }

  /* ── 相关度（查询模式）───────────────── */
  function hash(n) { var x = Math.sin(n * 12.9898) * 43758.5453; return x - Math.floor(x); }

  function rankNeighbors(i) {
    var map = new Map();
    function put(j, s, tag) {
      var cur = map.get(j);
      if (!cur || cur.s < s) map.set(j, { j: j, s: s, tag: tag });
    }
    adj[i].forEach(function (p) {
      put(p[0], p[1] === 0 ? 1.0 : (p[1] === 1 ? 0.93 : 0.88), p[1] === 0 ? 'der' : 'root');
    });
    var fam = famMap.get(W[i].fam) || [];
    if (fam.length > 1) fam.forEach(function (j) { if (j !== i) put(j, 0.8, 'fam'); });

    var sem = SEM[i] || [];
    var smax = sem.length ? Math.max(0.2, sem[0][1]) : 1;
    sem.forEach(function (p) { put(p[0], 0.22 + 0.52 * (p[1] / smax), 'sem'); });

    var seeds = [];
    map.forEach(function (o) { seeds.push(o); });
    seeds.sort(function (a, b) { return b.s - a.s; });
    seeds.slice(0, 7).forEach(function (o) {
      var l = SEM[o.j] || [];
      var lm = l.length ? Math.max(0.2, l[0][1]) : 1;
      l.slice(0, 9).forEach(function (p) {
        if (p[0] === i) return;
        put(p[0], Math.min(0.62, 0.1 + 0.55 * (p[1] / lm) * Math.min(1, o.s)), 'sem');
      });
    });

    var w = W[i].w, L = w.length;
    for (var j = 0; j < N; j++) {
      if (j === i) continue;
      var v = W[j].w, m = Math.min(L, v.length), cp = 0;
      while (cp < m && w.charCodeAt(cp) === v.charCodeAt(cp)) cp++;
      var cs = 0;
      while (cs < m && w.charCodeAt(L - 1 - cs) === v.charCodeAt(v.length - 1 - cs)) cs++;
      if (cp >= 4) put(j, 0.15 + Math.min(0.14, (cp - 3) * 0.04), 'orth');
      else if (cs >= 4) put(j, 0.13 + Math.min(0.08, (cs - 3) * 0.03), 'orth');
      else if (Math.abs(L - v.length) <= 1 && (w.indexOf(v) === 0 || v.indexOf(w) === 0)) put(j, 0.3, 'orth');
    }
    if (map.size < 14 && L >= 3) {
      var head = w.slice(0, 3);
      for (var q = 0; q < N && map.size < 40; q++) {
        var vq = W[q].w;
        if (q === i || vq.length < 3 || vq.slice(0, 3) !== head) continue;
        put(q, 0.09, 'orth');
      }
    }
    var out = [];
    map.forEach(function (o) { out.push(o); });
    out.sort(function (a, b) { return b.s - a.s; });
    return out;
  }

  /* ── 建图：查询模式 ───────────────────── */
  function buildQuery(i) {
    var list = rankNeighbors(i);
    var deriv = list.filter(function (o) { return o.tag !== 'sem' && o.tag !== 'orth'; });
    var rest = list.filter(function (o) { return o.tag === 'sem' || o.tag === 'orth'; });
    var shown = deriv.slice(0, 40).concat(rest.slice(0, MAXQ - Math.min(40, deriv.length)));
    if (shown.length > MAXQ) shown.length = MAXQ;

    var center = addNode(i, new THREE.Vector3(0, 0, 0), COL.center, 4.9, 'center', 2);
    var n = shown.length + 1;
    shown.forEach(function (o, k) {
      var t = n > 1 ? k / (n - 1) : 0;
      var rad = 11 + 17 * Math.pow(t, 0.55);
      var az = k * 2.39996 + hash(i + 7) * 6.28;
      var el = Math.asin(2 * hash(k * 3.7 + i) - 1) * 1.05;
      var pos = new THREE.Vector3(
        Math.cos(az) * Math.cos(el) * rad,
        Math.sin(el) * rad * 0.82,
        Math.sin(az) * Math.cos(el) * rad
      );
      var color = o.tag === 'der' ? COL.der : (o.tag === 'root' || o.tag === 'fam' ? COL.root : COL.sem);
      var size = 1.15 + 1.35 * Math.min(1, Math.max(0, o.s || 0));
      var nd = addNode(o.j, pos, color, size, o.tag, o.s);
      if (k < 13) {
        var col = o.tag === 'der' ? '#B4547A' : (o.tag === 'root' || o.tag === 'fam' ? '#4A7AA8' : '#63799A');
        addLabel(nd, pos.y >= 0 ? 1.6 : -1.8, 1.12, col);
      }
    });

    // 中心 → 派生词 / 同族（粗线）；中心 → 近义词（细线）
    nodes.forEach(function (a) {
      if (a === center) return;
      if (a.tag === 'der') addSeg(center, a, 0.26, COL.lineDer);
      else if (a.tag === 'root') addSeg(center, a, 0.2, COL.lineRoot);
      else if (a.tag === 'fam') addSeg(center, a, 0.16, 0x8A7FBF);
    });
    var semDrawn = 0;
    for (var q = 1; q < nodes.length && semDrawn < 20; q++) {
      if (nodes[q].tag === 'sem' || nodes[q].tag === 'orth') {
        addSeg(center, nodes[q], 0.13, COL.lineSem);
        semDrawn++;
      }
    }

  }

  /* ── 建图：细查模式（星射线 + 外圈近义）── */
  function buildDetail(i) {
    var center = addNode(i, new THREE.Vector3(0, 0, 0), COL.center, 5.2, 'center', 2);

    var der = [];
    adj[i].forEach(function (p) { der.push({ j: p[0], kind: p[1], s: p[1] === 0 ? 1 : 0.9 }); });
    (famMap.get(W[i].fam) || []).forEach(function (j) {
      if (j === i || der.some(function (d) { return d.j === j; })) return;
      der.push({ j: j, kind: 2, s: 0.7 });
    });
    der.sort(function (a, b) { return b.s - a.s; });
    der = der.slice(0, MAXD);

    var seen = new Set([i]);
    der.forEach(function (d) { seen.add(d.j); });
    var syn = [];
    (SEM[i] || []).forEach(function (p) { if (!seen.has(p[0])) { syn.push(p[0]); seen.add(p[0]); } });
    syn = syn.slice(0, MAXS);

    var R1 = 10.5, R2 = 21.5;
    function shell(k, n, R, phase, flat) {
      var y = 1 - 2 * (k + 0.5) / Math.max(1, n);
      var r = Math.sqrt(Math.max(0, 1 - y * y));
      var th = k * 2.39996 + phase;
      return new THREE.Vector3(Math.cos(th) * r * R, y * R * (flat || 0.9), Math.sin(th) * r * R);
    }
    der.forEach(function (d, k) {
      var pos = shell(k, der.length, R1, 0.4, 0.95);
      var color = d.kind === 0 ? COL.der : (d.kind === 1 ? 0xD96F8E : COL.rootNode);
      var nd = addNode(d.j, pos, color, d.kind === 2 ? 2.0 : 2.4, 'der', d.s);
      if (k < 18) addLabel(nd, pos.y >= 0 ? 1.8 : -2.0, 1.18, d.kind === 0 ? '#B4547A' : '#8A6FA8');
      var w = d.kind === 0 ? 0.3 : (d.kind === 1 ? 0.27 : (d.kind === 2 ? 0.16 : 0.21));
      addSeg(center, nd, w, d.kind === 0 ? COL.lineDer : (d.kind === 1 ? 0xC94F76 : 0x9A87CF));
    });
    syn.forEach(function (j, k) {
      var pos = shell(k, syn.length, R2, 1.9, 0.85);
      var nd = addNode(j, pos, COL.sem, 1.45, 'sem', 0.5);
      if (k < 10) addLabel(nd, pos.y >= 0 ? 1.4 : -1.6, 0.98, '#63799A');
    });

    return { der: der.length, syn: syn.length };
  }

  /* ── 状态 / 历史 ──────────────────────── */
  var state = {
    mode: 'overview', word: -1, theta: 0.62, phi: 1.18, dist: 100,
    idle: 0, drag: false, hx: 0, hy: 0, hover: -1, spin: 0, fade: 1
  };
  var history = [];

  function setMode(m) {
    state.mode = m;
    overview.visible = (m === 'overview');
    graph.visible = (m !== 'overview');
    $panel.hidden = (m === 'overview');
    $chips.style.opacity = m === 'overview' ? '1' : '0';
    $chips.style.pointerEvents = m === 'overview' ? 'auto' : 'none';
    if ($modeBadge) {
      $modeBadge.textContent = m === 'detail' ? '细查模式' : (m === 'query' ? '查询模式' : '');
      $modeBadge.hidden = m === 'overview';
    }
    if ($exit) $exit.hidden = m !== 'detail';
    if ($undo) $undo.disabled = history.length === 0;
  }

  function navigate(mode, word, opts) {
    opts = opts || {};
    if (opts.push !== false && state.word !== -1 && (state.mode !== mode || state.word !== word)) {
      history.push({ mode: state.mode, word: state.word });
      if (history.length > 60) history.shift();
    }
    state.word = word;
    state.mode = mode;
    state.hover = -1;
    clearGraph();
    var extra = null;
    if (mode === 'detail') extra = buildDetail(word);
    else if (mode === 'query') buildQuery(word);
    setMode(mode);
    state.dist = mode === 'detail' ? 48 : 62;
    state.spin = NOFX ? 0 : 1;
    state.fade = NOFX ? 1 : 0;
    graph.rotation.y = NOFX ? 0 : -1.25;
    if (NOFX) nodes.forEach(function (n) { n.sprite.position.copy(n.sprite.userData.target); });
    updatePanel(word, extra);
    if (!opts.silent) $q.value = W[word].w;
    try {
      window.history.replaceState(null, '', '#' + encodeURIComponent(W[word].w) + (mode === 'detail' ? '!' : ''));
    } catch (e) {}
    document.body.setAttribute('data-diag',
      mode + ':' + W[word].w + ' nodes=' + nodes.length + ' segs=' + segs.length +
      (extra ? ' der=' + extra.der + ' syn=' + extra.syn : ''));
  }

  function goOverview(push) {
    if (push !== false && state.word !== -1) {
      history.push({ mode: state.mode, word: state.word });
      if (history.length > 60) history.shift();
    }
    state.word = -1;
    clearGraph();
    setMode('overview');
    state.dist = 100;
    if ($undo) $undo.disabled = history.length === 0;
    try { window.history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    document.body.setAttribute('data-diag', 'overview');
  }

  function undo() {
    if (!history.length) return;
    var prev = history.pop();
    state.word = -1;
    if (prev.mode === 'overview') goOverview(false);
    else navigate(prev.mode, prev.word, { push: false });
    if ($undo) $undo.disabled = history.length === 0;
  }

  /* ── 面板 ─────────────────────────────── */
  function updatePanel(i, extra) {
    var e = W[i];
    $pWord.textContent = e.w;
    $pPh.textContent = e.p ? '/' + e.p + '/' : '';
    $pPos.innerHTML = e.pos.map(function (p) { return '<b>' + p + '</b>'; }).join('');
    $pSenses.innerHTML = e.s.slice(0, 4).map(function (s) {
      return '<p>' + (s[0] ? '<em>' + s[0] + '.</em>' : '') + s[1].slice(0, 6).join(' / ') + '</p>';
    }).join('');
    var fam = (famMap.get(e.fam) || []).slice().sort(function (a, b) { return W[a].f - W[b].f; });
    $pFamCount.textContent = fam.length > 1 ? fam.length : '—';
    $pFam.innerHTML = fam.slice(0, 18).map(function (j) {
      return '<button data-detail="' + j + '"' + (j === i ? ' class="on"' : '') + '>' + W[j].w + '</button>';
    }).join('');
    if ($pRelList) {
      var rel = (SEM[i] || []).slice(0, 8);
      if ($pRelCount) $pRelCount.textContent = state.mode === 'detail' && extra ? extra.syn : (SEM[i] || []).length;
      $pRelList.innerHTML = rel.map(function (p) {
        return '<button data-detail="' + p[0] + '">' + W[p[0]].w + '</button>';
      }).join('');
    }
  }

  /* ── 词条弹窗（点中心大点 / 看释义·例句）── */
  function openModal(i) {
    if (i == null || i < 0) return;
    var e = W[i];
    $mmWord.textContent = e.w;
    $mmPh.textContent = e.p ? '/' + e.p + '/' : '';
    $mmLvl.textContent = LVL_NAME[e.l] || '';
    $mmPos.innerHTML = e.pos.map(function (p) { return '<b>' + p + '</b>'; }).join('');
    $mmSenses.innerHTML = (e.s || []).map(function (s) {
      return '<p>' + (s[0] ? '<em>' + s[0] + '.</em>' : '') + esc(s[1].join(' / ')) + '</p>';
    }).join('') || '<p class="mm-empty">暂无释义</p>';
    var forms = e.ex || {};
    var keys = Object.keys(forms).filter(function (k) { return FORM_LABEL[k]; });
    $mmForms.innerHTML = keys.length ? keys.map(function (k) {
      return '<span><i>' + FORM_LABEL[k] + '</i><em>' + esc(forms[k]) + '</em></span>';
    }).join('') : '<span class="mm-empty">该词无词形变化</span>';
    var egs = e.eg || [];
    $mmEgs.innerHTML = egs.length ? egs.map(function (p) {
      return '<div class="mm-eg"><div class="mm-en">' + esc(p[0]) + '</div>' +
        '<div class="mm-zh">' + esc(p[1]) + '</div></div>';
    }).join('') : '<div class="mm-empty">这个词还没有配例句（语料未覆盖）</div>';
    var fam = (famMap.get(e.fam) || []).slice().sort(function (a, b) { return W[a].f - W[b].f; });
    $mmFam.innerHTML = fam.length > 1 ? fam.slice(0, 16).map(function (j) {
      return '<button data-i="' + j + '">' + W[j].w + '</button>';
    }).join('') : '<span class="mm-empty">该词暂无同族词</span>';
    $modal.hidden = false;
  }
  function closeModal() { $modal.hidden = true; }

  /* ── 搜索 ─────────────────────────────── */
  var suggestList = [], selIdx = -1;
  function search(q) {
    q = q.trim().toLowerCase();
    if (!q) return [];
    var cjk = /[\u4e00-\u9fff]/.test(q);
    var out = [];
    if (cjk) {
      for (var i = 0; i < N && out.length < 8; i++) if (glossOf[i].indexOf(q) >= 0) out.push(i);
    } else {
      for (var i = 0; i < N; i++) if (W[i].w.indexOf(q) === 0) out.push(i);
      if (out.length < 6) {
        for (var i = 0; i < N && out.length < 10; i++) if (W[i].w.indexOf(q) > 0) out.push(i);
      }
    }
    return out.slice(0, 7);
  }
  /* 编辑距离 ≤2 的近似匹配（拼错时也能找到） */
  function lev(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur[0] = i;
      var best = cur[0];
      for (j = 1; j <= b.length; j++) {
        var cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        if (cur[j] < best) best = cur[j];
      }
      if (best > max) return max + 1;
      var t = prev; prev = cur; cur = t;
    }
    return prev[b.length];
  }

  function fuzzySearch(q, n) {
    q = q.trim().toLowerCase();
    if (!/^[a-z]+$/.test(q) || q.length < 3) return [];
    var max = q.length <= 5 ? 1 : 2, out = [];
    for (var i = 0; i < N; i++) {
      var w = W[i].w;
      if (Math.abs(w.length - q.length) > max) continue;
      if (w.charCodeAt(0) !== q.charCodeAt(0)) continue;
      var d = lev(w, q, max);
      if (d <= max) out.push([d, W[i].f, i]);
    }
    out.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    return out.slice(0, n).map(function (x) { return x[2]; });
  }

  var outsideSet = null;
  function outsideHas(q) {
    if (!window.OUTSIDE) return false;
    if (!outsideSet) outsideSet = new Set(window.OUTSIDE);
    return outsideSet.has(q);
  }

  function renderSuggest(list, head) {
    suggestList = list; selIdx = list.length ? 0 : -1;
    var headHtml = head ? '<li class="empty">' + esc(head) + '</li>' : '';
    if (!list.length) {
      $sg.innerHTML = headHtml || '<li class="empty">没有找到相关词，换个拼写或输入中文试试</li>';
      $sg.hidden = false; return;
    }
    $sg.innerHTML = headHtml + list.map(function (i, k) {
      var e = W[i];
      var g = e.s.length ? e.s[0][1].slice(0, 3).join(' / ') : '';
      return '<li data-i="' + i + '"' + (k === 0 ? ' class="sel"' : '') + '>' +
        '<b>' + e.w + '</b><i>' + e.pos.join(' ') + '</i><span>' + g + '</span></li>';
    }).join('');
    $sg.hidden = false;
  }
  function closeSuggest() { $sg.hidden = true; suggestList = []; selIdx = -1; }

  $q.addEventListener('input', function () {
    var v = $q.value.trim();
    if (!v) { closeSuggest(); return; }
    var low = v.toLowerCase(), outside = outsideHas(low);
    var list = search(v);
    if (list.length) {
      renderSuggest(list, outside ? '「' + low + '」不在四级词库里（六级/考研词），下面是相近的词：' : '');
      return;
    }
    var fz = fuzzySearch(v, 5);
    var head = (outside ? '「' + low + '」不在四级词库里（六级/考研词）。' : '');
    if (fz.length) renderSuggest(fz, head + '没有完全匹配，这几个拼写最接近：');
    else renderSuggest([], head || '没有找到相关词，换个拼写或输入中文试试');
  });
  $q.addEventListener('keydown', function (ev) {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === 'Enter') {
      var pick = selIdx >= 0 && suggestList[selIdx] != null ? suggestList[selIdx] : (suggestList[0] != null ? suggestList[0] : null);
      if (pick == null) pick = idxOf.get($q.value.trim().toLowerCase());
      if (pick != null) { navigate('query', pick); closeSuggest(); $q.blur(); }
      ev.preventDefault();
    } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      if (!suggestList.length) return;
      ev.preventDefault();
      selIdx = (selIdx + (ev.key === 'ArrowDown' ? 1 : suggestList.length - 1)) % suggestList.length;
      Array.prototype.forEach.call($sg.children, function (li, k) { li.className = k === selIdx ? 'sel' : ''; });
    } else if (ev.key === 'Escape') { closeSuggest(); $q.blur(); }
  });
  $sg.addEventListener('mousedown', function (ev) {
    var li = ev.target.closest('li[data-i]');
    if (li) { navigate('query', +li.dataset.i); closeSuggest(); }
  });

  $panel.addEventListener('click', function (ev) {
    var b = ev.target.closest('button[data-detail]');
    if (b) navigate('detail', +b.dataset.detail);
  });
  document.getElementById('pRestart').addEventListener('click', function () { goOverview(true); });
  document.getElementById('pInfo').addEventListener('click', function () { if (state.word >= 0) openModal(state.word); });
  document.getElementById('modalBg').addEventListener('click', closeModal);
  document.getElementById('modalX').addEventListener('click', closeModal);
  $mmFam.addEventListener('click', function (ev) {
    var b = ev.target.closest('button[data-i]');
    if (!b) return;
    closeModal();
    navigate('detail', +b.dataset.i);
  });
  document.getElementById('btnOverview').addEventListener('click', function () { goOverview(true); });
  document.getElementById('btnRandom').addEventListener('click', function () {
    var pool = [];
    for (var i = 0; i < N; i++) if (W[i].fc > 2) pool.push(i);
    navigate('query', pool[Math.floor(Math.random() * pool.length)]);
  });
  document.getElementById('btnReset').addEventListener('click', function () {
    state.theta = 0.62; state.phi = 1.18;
    state.dist = state.mode === 'detail' ? 48 : (state.mode === 'query' ? 62 : 100);
  });
  document.getElementById('btnUndo').addEventListener('click', undo);
  if ($undo) $undo.addEventListener('click', undo);
  if ($exit) $exit.addEventListener('click', function () {
    if (state.word >= 0) navigate('query', state.word);
  });
  /* 焦点在输入框 / 输入法组合中时，全局快捷键一律让路 */
  function isTyping(ev) {
    if (ev.isComposing || ev.keyCode === 229) return true;
    var t = ev.target;
    if (!t) return false;
    var tag = (t.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable === true;
  }

  document.addEventListener('keydown', function (ev) {
    if (isTyping(ev)) return;
    if (ev.key === '/' && document.activeElement !== $q) { $q.focus(); ev.preventDefault(); }
    if (ev.key === 'Backspace' || (ev.altKey && ev.key === 'ArrowLeft')) {
      undo(); ev.preventDefault();
    }
    if (ev.key === 'Escape') {
      if (!$modal.hidden) { closeModal(); return; }
      if (state.mode === 'detail') navigate('query', state.word);
      else if (state.mode === 'query') goOverview(true);
    }
  });

  /* ── 指针 ─────────────────────────────── */
  function toPointer(ev) {
    var r = renderer.domElement.getBoundingClientRect();
    pointer.x = ((ev.clientX - r.left) / r.width) * 2 - 1;
    pointer.y = -((ev.clientY - r.top) / r.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
  }
  function pickFocus(ev) {
    toPointer(ev);
    var arr = nodes.map(function (n) { return n.sprite; });   // 含中心大点，点它打开词条弹窗
    var hits = raycaster.intersectObjects(arr, false);
    return hits.length ? hits[0].object.userData.j : -1;
  }
  function pickOverview(ev) {
    toPointer(ev);
    var hits = raycaster.intersectObjects(overviewPoints, false);
    if (!hits.length) return -1;
    var h = hits[0], li = h.object.userData.level, list = [];
    W.forEach(function (e, i) { if (Math.min(2, Math.max(0, e.l - 1)) === li) list.push(i); });
    return list[h.index] != null ? list[h.index] : -1;
  }
  function showTip(ev, i) {
    if (i == null || i < 0) { $tip.hidden = true; return; }
    var e = W[i];
    $tipW.textContent = e.w;
    $tipM.textContent = e.s.length ? e.s[0][1].slice(0, 4).join(' / ') : '';
    $tip.hidden = false;
    var x = ev.clientX + 16, y = ev.clientY + 14;
    var w = $tip.offsetWidth, h = $tip.offsetHeight;
    if (x + w > window.innerWidth - 12) x = ev.clientX - w - 16;
    if (y + h > window.innerHeight - 12) y = ev.clientY - h - 14;
    $tip.style.left = x + 'px'; $tip.style.top = y + 'px';
  }

  var moved = 0;
  renderer.domElement.addEventListener('pointerdown', function (ev) {
    state.drag = true; moved = 0;
    state.hx = ev.clientX; state.hy = ev.clientY;
    stage.classList.add('dragging');
    if (renderer.domElement.setPointerCapture) renderer.domElement.setPointerCapture(ev.pointerId);
  });
  renderer.domElement.addEventListener('pointermove', function (ev) {
    if (state.drag) {
      var dx = ev.clientX - state.hx, dy = ev.clientY - state.hy;
      state.hx = ev.clientX; state.hy = ev.clientY;
      moved += Math.abs(dx) + Math.abs(dy);
      state.theta -= dx * 0.0052;
      state.phi = Math.max(0.18, Math.min(2.96, state.phi - dy * 0.0044));
      state.idle = 0;
      return;
    }
    if (state.mode === 'overview') {
      var oi = pickOverview(ev);
      state.hover = oi;
      stage.style.cursor = oi >= 0 ? 'pointer' : 'grab';
      showTip(ev, oi);
      return;
    }
    var i = pickFocus(ev);
    if (i !== state.hover) {
      state.hover = i;
      stage.style.cursor = i >= 0 ? 'pointer' : 'grab';
      nodes.forEach(function (n) { n.hover = (n.j === i); });
    }
    showTip(ev, i);
  });
  renderer.domElement.addEventListener('pointerup', function (ev) {
    state.drag = false; stage.classList.remove('dragging');
    if (moved > 6) return;
    var i = state.mode === 'overview' ? pickOverview(ev) : pickFocus(ev);
    if (i < 0) return;
    if (state.mode !== 'overview' && i === state.word) { openModal(i); return; }
    navigate(state.mode === 'overview' ? 'query' : 'detail', i);
  });
  renderer.domElement.addEventListener('pointerleave', function () {
    $tip.hidden = true; state.drag = false; stage.classList.remove('dragging');
    state.hover = -1;
    nodes.forEach(function (n) { n.hover = false; });
  });
  renderer.domElement.addEventListener('wheel', function (ev) {
    ev.preventDefault();
    var f = 1 + Math.max(-0.4, Math.min(0.4, ev.deltaY * 0.0016));
    state.dist = Math.max(18, Math.min(260, state.dist * f));
  }, { passive: false });

  window.addEventListener('resize', function () {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  /* 示例词 */
  ['care', 'nation', 'view', 'form', 'happy', 'use'].forEach(function (w) {
    var i = idxOf.get(w); if (i == null) return;
    var b = document.createElement('button');
    b.textContent = w;
    b.addEventListener('click', function () { navigate('query', i); });
    $chips.appendChild(b);
  });

  /* ── 主循环 ───────────────────────────── */
  var last = performance.now();
  var camPos = new THREE.Vector3(0, 0, 100);
  var camLocal = new THREE.Vector3();
  var _wp = new THREE.Vector3(), _pp = new THREE.Vector3();

  function easeOut(x) { return 1 - Math.pow(1 - x, 3); }

  function tick(now) {
    requestAnimationFrame(tick);
    var dt = Math.min(0.05, (now - last) / 1000); last = now;
    state.idle += dt;

    if (!state.drag) {
      state.theta += dt * 0.075 * Math.min(1, state.idle);
      state.phi += Math.sin(state.idle * 0.28) * dt * 0.02;
    }

    var target = state.mode === 'overview' ? 100 : (state.mode === 'detail' ? 48 : 62);
    state.dist += (target - state.dist) * Math.min(1, dt * 2.4);
    var d = state.dist;
    camera.position.set(
      Math.cos(state.theta) * Math.sin(state.phi) * d,
      Math.cos(state.phi) * d,
      Math.sin(state.theta) * Math.sin(state.phi) * d
    );
    camera.lookAt(0, 0, 0);   // 旋转中心 = 焦点词（不去偏移，否则转起来不是绕着大点）
    camPos.copy(camera.position);

    if (state.mode === 'overview') {
      overview.rotation.y += dt * 0.045;
      overview.position.y = -4;
      ribbon.visible = false;
    } else {
      if (state.spin > 0) {
        state.spin = Math.max(0, state.spin - dt * 2.6);
        graph.rotation.y = -1.25 * state.spin * state.spin;
      } else {
        graph.rotation.y += (0 - graph.rotation.y) * 0.08;
      }
      state.fade = Math.min(1, state.fade + dt * 3.2);
      var fa = easeOut(state.fade);

      for (var k = 0; k < nodes.length; k++) {
        var nd = nodes[k], sp = nd.sprite;
        sp.position.lerp(sp.userData.target, Math.min(1, dt * 4.6));
        var want = nd.base * (nd.hover ? 1.42 : 1);
        sp.userData.cur += (want - sp.userData.cur) * Math.min(1, dt * 12);
        sp.scale.set(sp.userData.cur, sp.userData.cur, 1);
        sp.material.opacity = (nd.tag === 'center' ? 1 : 0.96) * fa;
      }
      for (var q = 0; q < labels.length; q++) {
        var L = labels[q], p = L.node.sprite.position;
        var Ln = Math.max(0.001, p.length());
        L.sp.position.copy(p).multiplyScalar((Ln + 2.1) / Ln);
        // 离画面中心太近的标签会被中心节点压住，直接隐去
        L.sp.getWorldPosition(_wp);
        _pp.copy(_wp).project(camera);
        var dcen = Math.sqrt(_pp.x * _pp.x + _pp.y * _pp.y);
        L.sp.material.opacity = (dcen < 0.15 ? 0 : 0.92) * fa;
      }
      graph.updateMatrixWorld();
      camLocal.copy(camera.position);
      graph.worldToLocal(camLocal);
      updateRibbons(segs, camLocal, fa);
    }
    renderer.render(scene, camera);
  }

  /* ── 启动 ─────────────────────────────── */
  setMode('overview');
  document.body.setAttribute('data-diag', 'overview');
  var hashWord = decodeURIComponent((location.hash || '').replace('#', ''));
  var isDetail = /!$/.test(hashWord);
  hashWord = hashWord.replace(/!$/, '').toLowerCase();
  if (hashWord && idxOf.get(hashWord) != null) {
    navigate(isDetail ? 'detail' : 'query', idxOf.get(hashWord), { push: false, silent: true });
    $q.value = W[idxOf.get(hashWord)].w;
  }
  var qparam = /[?&]q=([^&#]*)/.exec(location.search);
  if (qparam) {
    $q.value = decodeURIComponent(qparam[1]);
    $q.dispatchEvent(new Event('input', { bubbles: true }));
  }
  if (/[?&]modal=1/.test(location.search) && state.word >= 0) {
    setTimeout(function () { openModal(state.word); }, 300);
  }

  $loading.classList.add('done');
  setTimeout(function () { $loading.style.display = 'none'; }, 600);
  requestAnimationFrame(tick);

  window.APP = {
    openWord: function (w) { var i = idxOf.get(String(w).toLowerCase()); if (i != null) { closeModal(); navigate('detail', i); } },
    openEntry: openModal
  };

  window.__test = {
    nav: function (mode, word) { navigate(mode, typeof word === 'string' ? idxOf.get(word) : word); },
    undo: undo, overview: function () { goOverview(true); },
    modal: function (i) { openModal(i == null ? state.word : i); }, closeModal: closeModal,
    hover: function (w) { var i = idxOf.get(w); nodes.forEach(function (n) { n.hover = (n.j === i); }); },
    state: function () { return { mode: state.mode, word: state.word, nodes: nodes.length, segs: segs.length, hist: history.length }; }
  };

  window.__diag = {
    words: N, edges: EDGES.length, mode: function () { return state.mode; },
    nodes: function () { return nodes.length; }, segs: function () { return segs.length; },
    history: function () { return history.length; },
    three: THREE.REVISION
  };

  /* 自带冒烟测试：index.html?selftest=1 把结果写进 body[data-test] */
  if (/selftest=1/.test(location.search)) {
    var tlog = [];
    function snap(tag) { tlog.push(tag + '=' + JSON.stringify(window.__test.state())); }
    setTimeout(function () {
      snap('init');
      window.__test.nav('detail', 'viewer'); snap('detail');
      window.__test.nav('query', 'review'); snap('query');
      window.__test.undo(); snap('undo');
      document.getElementById('pExit').click(); snap('exit');
      window.__test.undo(); snap('undo2');
      window.__test.nav('detail', 'form'); window.__test.hover('formal'); snap('hover');
      var cv = document.querySelector('#stage canvas');
      if (cv) {
        var rc = cv.getBoundingClientRect();
        var opt = { clientX: rc.left + rc.width / 2, clientY: rc.top + rc.height / 2, bubbles: true, pointerId: 1 };
        cv.dispatchEvent(new PointerEvent('pointerdown', opt));
        cv.dispatchEvent(new PointerEvent('pointerup', opt));
      }
      tlog.push('modalAfterCenterClick=' + (document.getElementById('modal').hidden ? 'hidden' : 'open'));
      document.getElementById('modalX').click();
      tlog.push('modalAfterClose=' + (document.getElementById('modal').hidden ? 'hidden' : 'open'));
      // 拼写纠错：输入 contaxt 应该给出 contact 之类
      var $qTest = document.getElementById('q');
      $qTest.value = 'contaxt';
      $qTest.dispatchEvent(new Event('input', { bubbles: true }));
      var sug = document.getElementById('suggest');
      var first = sug.querySelector('li[data-i] b');
      tlog.push('fuzzy=' + sug.querySelectorAll('li[data-i]').length + ' first=' + (first ? first.textContent : '-'));
      $qTest.value = ''; closeSuggest();

      // 输入框里按 Backspace 不能被全局 undo 抢走
      if (window.TRANSLATE) window.TRANSLATE.open();
      var ta = document.getElementById('trInput');
      ta.focus();
      var histBefore = window.__test.state().hist;
      var bev = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true });
      ta.dispatchEvent(bev);
      tlog.push('backspacePrevented=' + bev.defaultPrevented +
        ' histSame=' + (window.__test.state().hist === histBefore));
      if (window.TRANSLATE) window.TRANSLATE.close();

      function finish() {
        document.body.setAttribute('data-test', tlog.join(' | '));
        document.title = 'SELFTEST-OK';
      }
      // 语料是按需加载的：先 load() 再搜
      if (window.TRANSLATE) {
        window.TRANSLATE.load().then(function () {
          var tr = window.TRANSLATE.search('我想喝一杯咖啡', 3);
          tlog.push('translate hits=' + tr.length + ' top="' + (tr[0] ? tr[0].en : '') + '"');
          finish();
        });
      } else finish();
    }, 600);
  }
})();
