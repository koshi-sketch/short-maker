/*
 * テロップの出方（アニメーション）を表す設定と、その描画。
 *
 * プリセット10種類も、Claude が文章の指示から作るカスタムの出方も、同じ「スペック」で表す。
 * スペックは数値と選択肢だけのデータなので、Claude の出力を normalizeSpec に通せば
 * 範囲外の値やおかしな値は丸められ、描画が壊れることはない。
 *
 * 画面（renderer）でも書き出し（renderer で PNG を作り main が ffmpeg に渡す）でも
 * 同じ drawFrame を使うので、プレビューと仕上がりは一致する。
 * main プロセスからは normalizeSpec と PRESETS だけを使う（require できるよう UMD にしてある）。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.TelopFX = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var FONT_FAMILY =
    '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Noto Sans CJK JP", "Yu Gothic", sans-serif';
  var BASE_FONT_PX = 96;
  var TELOP_DELAY = 0.1; // カットが始まってからテロップが動き出すまで（秒）

  var EASINGS = ["linear", "easeOut", "easeInOut", "back", "elastic", "bounce"];
  var EMPHASIS = ["none", "shake", "pulse", "float"];
  var EXITS = ["none", "fade", "slideDown", "zoomOut"];
  var POSITIONS = ["bottom", "center", "top"];

  var DEFAULT_SPEC = {
    unit: "line",
    stagger: 0.06,
    duration: 0.45,
    easing: "easeOut",
    from: { opacity: 0, x: 0, y: 0, scale: 1, rotate: 0, blur: 0 },
    emphasis: { type: "none", amount: 0 },
    exit: { type: "none", duration: 0.25 },
    box: { enabled: false, color: "#000000", opacity: 0.6, grow: false, radius: 0.18, borderColor: "#ffffff", borderWidth: 0 },
    style: {
      color: "#ffffff",
      color2: "", // 下に向かって変わる色（空ならグラデーションなし）
      strokeColor: "#000000",
      strokeWidth: 10,
      outerStrokeColor: "#000000", // フチの外側のもう 1 本のフチ（二重フチ）
      outerStrokeWidth: 0,
      fontScale: 1,
      position: "bottom",
      shadow: true,
      // 文言の中の飾り：**強調** / ~~打ち消し~~ / [バッジ]
      accentColor: "#ffe14d",
      accentScale: 1.4,
      subColor: "", // 打ち消しの文字色（空なら color と同じ）
      badgeColor: "#e60012",
    },
  };

  function spec(over) {
    return normalizeSpec(over);
  }

  var PRESETS = [
    {
      id: "typewriter",
      name: "一文字ずつ",
      spec: spec({ unit: "char", stagger: 0.08, duration: 0.01, easing: "linear", from: { opacity: 0 } }),
    },
    {
      id: "fade",
      name: "フェードイン",
      spec: spec({ unit: "line", duration: 0.5, easing: "easeOut", from: { opacity: 0 } }),
    },
    {
      id: "slideUp",
      name: "下からスライド",
      spec: spec({ unit: "line", duration: 0.45, easing: "easeOut", from: { opacity: 0, y: 70 } }),
    },
    {
      id: "pop",
      name: "ポップ",
      spec: spec({ unit: "line", duration: 0.45, easing: "back", from: { opacity: 0, scale: 0.3 } }),
    },
    {
      id: "charBounce",
      name: "一文字ずつ跳ねる",
      spec: spec({
        unit: "char",
        stagger: 0.05,
        duration: 0.4,
        easing: "back",
        from: { opacity: 0, y: 60, scale: 0.5 },
      }),
    },
    {
      id: "zoomOut",
      name: "大きく出て縮む",
      spec: spec({ unit: "line", duration: 0.45, easing: "easeOut", from: { opacity: 0, scale: 2.2 } }),
    },
    {
      id: "slideLeft",
      name: "左からスライド",
      spec: spec({ unit: "line", duration: 0.45, easing: "easeOut", from: { opacity: 0, x: -260 } }),
    },
    {
      id: "blurIn",
      name: "ぼかしから",
      spec: spec({ unit: "line", duration: 0.6, easing: "easeOut", from: { opacity: 0, blur: 24, scale: 1.1 } }),
    },
    {
      id: "impact",
      name: "ドン（揺れ）",
      spec: spec({
        unit: "line",
        duration: 0.2,
        easing: "easeOut",
        from: { opacity: 0, scale: 1.6 },
        emphasis: { type: "shake", amount: 14 },
        style: { color: "#ffe14d" },
      }),
    },
    {
      id: "band",
      name: "帯つき",
      spec: spec({
        unit: "line",
        duration: 0.35,
        easing: "easeOut",
        from: { opacity: 0, x: -40 },
        box: { enabled: true, color: "#111111", opacity: 0.75, grow: true },
        style: { strokeWidth: 0, shadow: false },
      }),
    },
    // ── TikTok Shop 風（値段・割引の訴求）。sample は一覧のプレビューで、カットにテロップが無いときに出す文 ──
    {
      id: "priceBoom",
      name: "価格ドン",
      sample: "**259**円",
      spec: spec({
        unit: "line",
        duration: 0.35,
        easing: "back",
        from: { opacity: 0, scale: 0.2 },
        emphasis: { type: "shake", amount: 12 },
        style: {
          color: "#ff2a1f", color2: "#c00000", strokeColor: "#ffe14d", strokeWidth: 9,
          outerStrokeColor: "#3a0000", outerStrokeWidth: 5, fontScale: 1.9, position: "center",
          accentColor: "#ff2a1f", accentScale: 1.35,
        },
      }),
    },
    {
      id: "saleTag",
      name: "セール値札",
      sample: "~~3,518円~~ [-93%]\n**259**円",
      spec: spec({
        unit: "line",
        duration: 0.4,
        easing: "back",
        from: { opacity: 0, scale: 0.6, rotate: -6 },
        box: { enabled: true, color: "#ffffff", opacity: 1, radius: 0.15, borderColor: "#e60012", borderWidth: 6 },
        style: {
          color: "#e60012", strokeWidth: 0, shadow: false, fontScale: 1.1, position: "top",
          accentColor: "#e60012", accentScale: 1.6, subColor: "#333333", badgeColor: "#e60012",
        },
      }),
    },
    {
      id: "headCard",
      name: "白い見出し札",
      sample: "[TikTok限定]\n**秋冬**の新作パーカー",
      spec: spec({
        unit: "line",
        duration: 0.4,
        easing: "easeOut",
        from: { opacity: 0, y: -60 },
        box: { enabled: true, color: "#ffffff", opacity: 0.95, radius: 0.12 },
        style: {
          color: "#1a1a1a", strokeWidth: 0, shadow: false, fontScale: 0.8, position: "top",
          accentColor: "#e60012", accentScale: 1.15, badgeColor: "#e60012",
        },
      }),
    },
    {
      id: "tsukkomi",
      name: "ツッコミ",
      sample: "え？**200円**で\nこんなに入ってるの！",
      spec: spec({
        unit: "char",
        stagger: 0.04,
        duration: 0.35,
        easing: "back",
        from: { opacity: 0, y: -40, scale: 0.6 },
        style: {
          color: "#6a2cd6", strokeColor: "#ffffff", strokeWidth: 12, outerStrokeColor: "#4a1aa0", outerStrokeWidth: 3,
          fontScale: 0.9, position: "top", accentColor: "#e60012", accentScale: 1.2,
        },
      }),
    },
    {
      id: "coupon",
      name: "クーポン帯",
      sample: "クーポン適用後 **594**円",
      spec: spec({
        unit: "line",
        duration: 0.35,
        easing: "easeOut",
        from: { opacity: 0, x: -40 },
        emphasis: { type: "pulse", amount: 12 },
        box: { enabled: true, color: "#ffe14d", opacity: 1, grow: true, radius: 0.5 },
        style: { color: "#e60012", strokeWidth: 0, shadow: false, fontScale: 0.85, position: "bottom", accentColor: "#e60012", accentScale: 1.5 },
      }),
    },
  ];

  // ── 値の検証と丸め ─────────────────────────────────────

  function num(v, def, min, max) {
    var n = typeof v === "number" ? v : parseFloat(v);
    if (!isFinite(n)) n = def;
    return Math.min(max, Math.max(min, n));
  }
  function pick(v, list, def) {
    return list.indexOf(v) >= 0 ? v : def;
  }
  function color(v, def) {
    return typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : def;
  }
  function bool(v, def) {
    return typeof v === "boolean" ? v : def;
  }

  function normalizeSpec(s) {
    s = s && typeof s === "object" ? s : {};
    var d = DEFAULT_SPEC;
    var f = s.from || {};
    var e = s.emphasis || {};
    var x = s.exit || {};
    var b = s.box || {};
    var st = s.style || {};
    return {
      unit: pick(s.unit, ["line", "char"], d.unit),
      stagger: num(s.stagger, d.stagger, 0, 0.5),
      duration: num(s.duration, d.duration, 0.01, 3),
      easing: pick(s.easing, EASINGS, d.easing),
      from: {
        opacity: num(f.opacity, d.from.opacity, 0, 1),
        x: num(f.x, d.from.x, -1200, 1200),
        y: num(f.y, d.from.y, -1200, 1200),
        scale: num(f.scale, d.from.scale, 0, 5),
        rotate: num(f.rotate, d.from.rotate, -720, 720),
        blur: num(f.blur, d.from.blur, 0, 60),
      },
      emphasis: {
        type: pick(e.type, EMPHASIS, d.emphasis.type),
        amount: num(e.amount, d.emphasis.amount, 0, 60),
      },
      exit: {
        type: pick(x.type, EXITS, d.exit.type),
        duration: num(x.duration, d.exit.duration, 0.05, 1.5),
      },
      box: {
        enabled: bool(b.enabled, d.box.enabled),
        color: color(b.color, d.box.color),
        opacity: num(b.opacity, d.box.opacity, 0, 1),
        grow: bool(b.grow, d.box.grow),
        radius: num(b.radius, d.box.radius, 0, 1),
        borderColor: color(b.borderColor, d.box.borderColor),
        borderWidth: num(b.borderWidth, d.box.borderWidth, 0, 20),
      },
      style: {
        color: color(st.color, d.style.color),
        color2: color(st.color2, ""),
        strokeColor: color(st.strokeColor, d.style.strokeColor),
        strokeWidth: num(st.strokeWidth, d.style.strokeWidth, 0, 30),
        outerStrokeColor: color(st.outerStrokeColor, d.style.outerStrokeColor),
        outerStrokeWidth: num(st.outerStrokeWidth, d.style.outerStrokeWidth, 0, 30),
        fontScale: num(st.fontScale, d.style.fontScale, 0.4, 2.5),
        position: pick(st.position, POSITIONS, d.style.position),
        shadow: bool(st.shadow, d.style.shadow),
        accentColor: color(st.accentColor, d.style.accentColor),
        accentScale: num(st.accentScale, d.style.accentScale, 1, 2.5),
        subColor: color(st.subColor, ""),
        badgeColor: color(st.badgeColor, d.style.badgeColor),
      },
    };
  }

  function presetById(id) {
    for (var i = 0; i < PRESETS.length; i++) if (PRESETS[i].id === id) return PRESETS[i];
    return null;
  }

  // ── イージング ────────────────────────────────────────

  function ease(name, p) {
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    switch (name) {
      case "linear":
        return p;
      case "easeInOut":
        return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
      case "back": {
        var c1 = 1.70158, c3 = c1 + 1;
        return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
      }
      case "elastic": {
        var c4 = (2 * Math.PI) / 3;
        return Math.pow(2, -10 * p) * Math.sin((p * 10 - 0.75) * c4) + 1;
      }
      case "bounce": {
        var n1 = 7.5625, d1 = 2.75;
        if (p < 1 / d1) return n1 * p * p;
        if (p < 2 / d1) return n1 * (p -= 1.5 / d1) * p + 0.75;
        if (p < 2.5 / d1) return n1 * (p -= 2.25 / d1) * p + 0.9375;
        return n1 * (p -= 2.625 / d1) * p + 0.984375;
      }
      default: // easeOut
        return 1 - Math.pow(1 - p, 3);
    }
  }

  // ── レイアウト ────────────────────────────────────────

  var NO_LINE_START = "、。，．,.！？!?）)」』】〉》ーぁぃぅぇぉっゃゅょァィゥェォッャュョ…";

  /** 幅 maxWidth に収まるところで順に折り返す（行頭に来てはいけない文字は前の行に残す） */
  function greedyLines(chars, widths, maxWidth) {
    var out = [];
    var line = [];
    var width = 0;
    for (var i = 0; i < chars.length; i++) {
      var ch = chars[i];
      if (line.length && width + widths[i] > maxWidth && NO_LINE_START.indexOf(ch) < 0) {
        out.push(line);
        line = [];
        width = 0;
      }
      line.push(ch);
      width += widths[i];
    }
    out.push(line);
    return out;
  }

  /** はみ出して折り返すときは、同じ行数で収まるいちばん狭い幅で折り返して行の長さをそろえる */
  function balancedLines(chars, widths, maxWidth) {
    var lines = greedyLines(chars, widths, maxWidth);
    // 「名作スマートウォッ／チ」のように 1 文字だけ残る行を作らない
    if (lines.length > 1) {
      var n = lines.length;
      var total = widths.reduce(function (a, b) { return a + b; }, 0);
      for (var w = total / n; w < maxWidth; w += total / n / 24) {
        var even = greedyLines(chars, widths, w);
        if (even.length <= n) {
          lines = even;
          break;
        }
      }
    }
    return lines;
  }

  function wrapLines(ctx, text, maxWidth) {
    var out = [];
    String(text).split(/\r?\n/).forEach(function (para) {
      var chars = Array.from(para);
      var widths = chars.map(function (ch) {
        return ctx.measureText(ch).width;
      });
      out.push.apply(out, balancedLines(chars, widths, maxWidth));
    });
    return out;
  }

  // ── 文言の中の飾り ──────────────────────────────────────
  // **強調**（accentColor・accentScale 倍）/ ~~打ち消し~~（小さく・打ち消し線。元の値段など）/ [バッジ]（badgeColor の札に白文字。割引率など）
  // 閉じていない記号はそのまま文字として出す。

  var MARK_RE = /\*\*([^*\n]+?)\*\*|~~([^~\n]+?)~~|\[([^\[\]\n]+?)\]/g;
  var KIND_SCALE = { n: 1, s: 0.6, b: 0.7 };

  /** 飾りの記号を取り除いた文字（ナレーションへのコピーや文字数に使う） */
  function plainText(text) {
    return String(text || "").replace(MARK_RE, function (m, a, st, b) {
      return a || st || b;
    });
  }

  /** 段落ごとの [{ch, kind, run}]。kind: n 通常 / a 強調 / s 打ち消し / b バッジ。run はバッジのまとまりの番号 */
  function parseRich(text) {
    var run = 0;
    return String(text).split(/\r?\n/).map(function (para) {
      var out = [];
      var last = 0;
      var m;
      MARK_RE.lastIndex = 0;
      function push(str, kind) {
        if (kind === "b") run++;
        Array.from(str).forEach(function (ch) {
          out.push({ ch: ch, kind: kind, run: kind === "b" ? run : 0 });
        });
      }
      while ((m = MARK_RE.exec(para))) {
        if (m.index > last) push(para.slice(last, m.index), "n");
        if (m[1]) push(m[1], "a");
        else if (m[2]) push(m[2], "s");
        else push(m[3], "b");
        last = MARK_RE.lastIndex;
      }
      if (last < para.length) push(para.slice(last), "n");
      return out;
    });
  }

  function fontOf(px) {
    return "800 " + px + "px " + FONT_FAMILY;
  }

  function measureItems(ctx, items, px, s) {
    return items.map(function (it, i) {
      var sc = it.kind === "a" ? s.style.accentScale : KIND_SCALE[it.kind];
      var gpx = px * sc;
      ctx.font = fontOf(gpx);
      var w = ctx.measureText(it.ch).width;
      var lpad = 0, rpad = 0;
      if (it.kind === "b") {
        // バッジは前後に余白（内側の余白 + 隣の文字とのすき間）
        var inner = gpx * 0.32, gap = px * 0.12;
        if (i === 0 || items[i - 1].run !== it.run) lpad = inner + gap;
        if (i === items.length - 1 || items[i + 1].run !== it.run) rpad = inner + gap;
      }
      return { it: it, px: gpx, scale: sc, gw: w, lpad: lpad, rpad: rpad, w: w + lpad + rpad };
    });
  }

  function layout(ctx, W, H, text, s) {
    var px = BASE_FONT_PX * s.style.fontScale * (W / 1080);
    var maxWidth = W * 0.86;
    var paras = parseRich(text);
    var lines, measured;
    for (var tries = 0; tries < 12; tries++) {
      lines = [];
      paras.forEach(function (items) {
        var ms = measureItems(ctx, items, px, s);
        var ls = balancedLines(ms.map(function (m) { return m.it.ch; }), ms.map(function (m) { return m.w; }), maxWidth);
        // balancedLines は文字の並びを分けるだけなので、何文字目までがどの行かで測った結果を割り当て直す
        var k = 0;
        ls.forEach(function (l) {
          lines.push(ms.slice(k, k + l.length));
          k += l.length;
        });
      });
      measured = lines;
      var tall = lines.reduce(function (a, l) { return a + lineScale(l); }, 0);
      if ((lines.length <= 3 && tall <= 4.2) || px < 36 * (W / 1080)) break;
      px *= 0.9;
    }
    lines = measured;
    var lineHs = lines.map(function (l) { return px * lineScale(l) * 1.28; });
    var totalH = lineHs.reduce(function (a, b) { return a + b; }, 0);
    var centerY = s.style.position === "top" ? H * 0.2 : s.style.position === "center" ? H * 0.5 : H * 0.74;
    // 大きい文字が画面の外に出ないように
    centerY = Math.min(H - totalH / 2 - H * 0.04, Math.max(totalH / 2 + H * 0.04, centerY));
    var top = centerY - totalH / 2;
    var chars = [];
    var blockW = 0;
    var y0 = top;
    lines.forEach(function (line, li) {
      var lw = line.reduce(function (a, m) { return a + m.w; }, 0);
      blockW = Math.max(blockW, lw);
      var x = (W - lw) / 2;
      var lh = lineHs[li];
      // 大きさの違う文字は下をそろえる（「259円」の「円」が小さくても下の線がそろう）
      var base = y0 + lh * 0.5 + px * lineScale(line) * 0.38;
      var runStart = null;
      line.forEach(function (m, ci) {
        var cx = x + m.lpad + m.gw / 2;
        var g = { ch: m.it.ch, kind: m.it.kind, px: m.px, x: cx, y: base - m.px * 0.38, w: m.gw };
        if (m.it.kind === "b") {
          if (runStart === null || line[ci - 1].it.run !== m.it.run) runStart = { g: g, x0: x + m.lpad - m.px * 0.32 };
          if (ci === line.length - 1 || line[ci + 1].it.run !== m.it.run) {
            var x1 = x + m.lpad + m.gw + m.px * 0.32;
            var bh = m.px * 1.3;
            runStart.g.badge = { x: runStart.x0 - runStart.g.x, y: -bh / 2, w: x1 - runStart.x0, h: bh };
            runStart = null;
          }
        }
        chars.push(g);
        x += m.w;
      });
      y0 += lh;
    });
    var pad = px * 0.35;
    return {
      px: px,
      chars: chars,
      box: {
        x: (W - blockW) / 2 - pad,
        y: top - pad * 0.4,
        w: blockW + pad * 2,
        h: totalH + pad * 0.8,
      },
      cx: W / 2,
      cy: centerY,
    };
  }

  function lineScale(line) {
    return line.reduce(function (a, m) { return Math.max(a, m.scale); }, 0.6);
  }

  // ── タイミング ────────────────────────────────────────

  function boxLead(s) {
    return s.box.enabled && s.box.grow ? 0.22 : 0;
  }

  /** 登場アニメーションが終わる時刻（テロップが動き出してからの秒） */
  function entranceEnd(s, charCount) {
    var n = s.unit === "char" ? Math.max(0, charCount - 1) : 0;
    // 帯（伸びない場合）は 0.15 秒でフェードインするので、それより早く止まったとは見なさない
    return Math.max(boxLead(s) + n * s.stagger + s.duration, s.box.enabled ? 0.16 : 0);
  }

  /** カット内の時刻 t（カット頭からの秒）で、前のフレームと見た目が変わらないか */
  function isStatic(s, t, cutDuration, charCount) {
    var lt = t - TELOP_DELAY;
    if (lt < 0) return true; // まだ何も出ていない
    var end = entranceEnd(s, charCount);
    if (lt < end) return false;
    if (s.emphasis.type === "pulse" || s.emphasis.type === "float") return s.emphasis.amount === 0;
    if (s.emphasis.type === "shake" && lt < end + 0.8) return false;
    if (s.exit.type !== "none" && t > cutDuration - s.exit.duration) return false;
    return true;
  }

  // ── 描画 ──────────────────────────────────────────────

  function drawGlyph(ctx, g, s) {
    var px = g.px;
    var k = px / BASE_FONT_PX;
    var st = s.style;
    ctx.font = fontOf(px);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (g.badge) {
      // バッジの札（まとまりの最初の文字が受け持つ）
      ctx.fillStyle = st.badgeColor;
      roundRect(ctx, g.badge.x, g.badge.y, g.badge.w, g.badge.h, g.badge.h * 0.22);
      ctx.fill();
    }
    if (g.kind === "b") {
      ctx.fillStyle = "#ffffff";
      ctx.fillText(g.ch, 0, 0);
      return;
    }
    if (st.shadow) {
      ctx.shadowColor = "rgba(0,0,0,0.55)";
      ctx.shadowBlur = px * 0.18;
      ctx.shadowOffsetY = px * 0.05;
    }
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;
    if (st.outerStrokeWidth > 0) {
      ctx.lineWidth = (st.strokeWidth + st.outerStrokeWidth) * 2 * k;
      ctx.strokeStyle = st.outerStrokeColor;
      ctx.strokeText(g.ch, 0, 0);
      ctx.shadowColor = "transparent";
    }
    if (st.strokeWidth > 0) {
      ctx.lineWidth = st.strokeWidth * 2 * k;
      ctx.strokeStyle = st.strokeColor;
      ctx.strokeText(g.ch, 0, 0);
      ctx.shadowColor = "transparent";
    }
    if (g.kind === "a") ctx.fillStyle = st.accentColor;
    else if (g.kind === "s") ctx.fillStyle = st.subColor || st.color;
    else if (st.color2) {
      var gr = ctx.createLinearGradient(0, -px * 0.45, 0, px * 0.45);
      gr.addColorStop(0, st.color);
      gr.addColorStop(1, st.color2);
      ctx.fillStyle = gr;
    } else ctx.fillStyle = st.color;
    ctx.fillText(g.ch, 0, 0);
    ctx.shadowColor = "transparent";
    if (g.kind === "s") {
      // 打ち消し線（隣の文字の線とつながるよう、文字の幅いっぱいに引く）
      ctx.fillStyle = st.badgeColor;
      ctx.fillRect(-g.w / 2 - 0.5, -px * 0.05, g.w + 1, Math.max(2, px * 0.09));
    }
  }

  function hexToRgba(hex, a) {
    var n = parseInt(hex.slice(1), 16);
    return "rgba(" + ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + a + ")";
  }

  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, h / 2, w / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /**
   * テロップを1フレーム描く。
   * ctx: W×H の 2D コンテキスト（呼ぶ側でクリアしておく）
   * t: カット頭からの秒, cutDuration: カットの長さ（退場アニメーションに使う）
   */
  function drawFrame(ctx, W, H, text, specIn, t, cutDuration) {
    if (!text || !String(text).trim()) return;
    var s = specIn && specIn.__normalized ? specIn : normalizeSpec(specIn);
    var lt = t - TELOP_DELAY;
    if (lt < 0) return;
    var L = layout(ctx, W, H, text, s);
    var unitScale = W / 1080;
    var lead = boxLead(s);
    var end = entranceEnd(s, L.chars.length);

    // 退場
    var exitQ = 0;
    if (s.exit.type !== "none" && cutDuration) {
      var exitStart = cutDuration - s.exit.duration;
      if (t > exitStart) exitQ = Math.min(1, (t - exitStart) / s.exit.duration);
    }
    var exitAlpha = s.exit.type === "none" ? 1 : 1 - exitQ;
    var exitDy = s.exit.type === "slideDown" ? 60 * unitScale * exitQ : 0;
    var exitScale = s.exit.type === "zoomOut" ? 1 - 0.35 * exitQ : 1;

    // 強調（登場後）
    var emX = 0, emY = 0, emScale = 1;
    var since = lt - end;
    if (since > 0 && s.emphasis.amount > 0) {
      var a = s.emphasis.amount * unitScale;
      if (s.emphasis.type === "shake") {
        var decay = Math.exp(-since * 6);
        emX = a * decay * Math.sin(since * 70);
        emY = a * decay * Math.cos(since * 53);
      } else if (s.emphasis.type === "pulse") {
        emScale = 1 + (s.emphasis.amount / 300) * Math.sin(2 * Math.PI * since * 1.4);
      } else if (s.emphasis.type === "float") {
        emY = a * Math.sin(2 * Math.PI * since * 0.7);
      }
    }

    ctx.save();
    // 全体にかかる変形（退場・強調）。中心はテロップの中心
    ctx.translate(L.cx + emX, L.cy + emY + exitDy);
    ctx.scale(exitScale * emScale, exitScale * emScale);
    ctx.translate(-L.cx, -L.cy);
    ctx.globalAlpha = exitAlpha;

    // 帯
    if (s.box.enabled) {
      var bp = s.box.grow ? Math.min(1, Math.max(0, lt / Math.max(lead, 0.01))) : Math.min(1, lt / 0.15);
      var bw = L.box.w * (s.box.grow ? ease("easeOut", bp) : 1);
      ctx.fillStyle = hexToRgba(s.box.color, s.box.opacity * (s.box.grow ? 1 : bp));
      roundRect(ctx, L.box.x, L.box.y, bw, L.box.h, L.px * s.box.radius * 1.5);
      ctx.fill();
      if (s.box.borderWidth > 0) {
        ctx.lineWidth = s.box.borderWidth * unitScale;
        ctx.strokeStyle = hexToRgba(s.box.borderColor, s.box.grow ? 1 : bp);
        ctx.stroke();
      }
    }

    var textT = lt - lead;
    function stateAt(localT) {
      var raw = Math.min(1, Math.max(0, localT / s.duration));
      return { raw: raw, p: ease(s.easing, raw) };
    }
    function applyFrom(st, pivotX, pivotY) {
      var f = s.from;
      var op = f.opacity + (1 - f.opacity) * st.raw;
      var dx = f.x * unitScale * (1 - st.p);
      var dy = f.y * unitScale * (1 - st.p);
      var sc = f.scale + (1 - f.scale) * st.p;
      var rot = (f.rotate * (1 - st.p) * Math.PI) / 180;
      var bl = f.blur * unitScale * (1 - st.raw);
      ctx.translate(pivotX + dx, pivotY + dy);
      if (rot) ctx.rotate(rot);
      ctx.scale(Math.max(sc, 0.0001), Math.max(sc, 0.0001));
      ctx.globalAlpha = op * exitAlpha;
      ctx.filter = bl > 0.3 ? "blur(" + bl.toFixed(1) + "px)" : "none";
    }

    if (textT >= 0) {
      if (s.unit === "line") {
        var st = stateAt(textT);
        if (st.raw > 0 || s.from.opacity > 0) {
          ctx.save();
          applyFrom(st, L.cx, L.cy);
          L.chars.forEach(function (g) {
            ctx.save();
            ctx.translate(g.x - L.cx, g.y - L.cy);
            drawGlyph(ctx, g, s);
            ctx.restore();
          });
          ctx.restore();
        }
      } else {
        L.chars.forEach(function (g, i) {
          var st2 = stateAt(textT - i * s.stagger);
          if (st2.raw <= 0 && s.from.opacity <= 0) return;
          ctx.save();
          applyFrom(st2, g.x, g.y);
          drawGlyph(ctx, g, s);
          ctx.restore();
        });
      }
    }
    ctx.filter = "none";
    ctx.restore();
  }

  /** プレビュー用：アニメーションが一巡する長さ（秒） */
  function previewLength(specIn, text) {
    var s = normalizeSpec(specIn);
    var n = Array.from(plainText(text).replace(/\r?\n/g, "")).length;
    return Math.max(1.6, TELOP_DELAY + entranceEnd(s, n) + 1.2 + (s.exit.type !== "none" ? s.exit.duration : 0));
  }

  function prepared(specIn) {
    var s = normalizeSpec(specIn);
    s.__normalized = true;
    return s;
  }

  return {
    PRESETS: PRESETS,
    DEFAULT_SPEC: normalizeSpec({}),
    EASINGS: EASINGS,
    EMPHASIS: EMPHASIS,
    EXITS: EXITS,
    POSITIONS: POSITIONS,
    TELOP_DELAY: TELOP_DELAY,
    normalizeSpec: normalizeSpec,
    prepared: prepared,
    presetById: presetById,
    entranceEnd: entranceEnd,
    isStatic: isStatic,
    drawFrame: drawFrame,
    wrapLines: wrapLines,
    LINE_CHARS: Math.floor((1080 * 0.86) / BASE_FONT_PX), // 標準の大きさで 1 行に入る全角の文字数
    previewLength: previewLength,
    plainText: plainText,
    charCount: function (text) {
      return Array.from(plainText(text).replace(/\r?\n/g, "")).length;
    },
  };
});
