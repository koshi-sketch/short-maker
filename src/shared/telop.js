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
    box: { enabled: false, color: "#000000", opacity: 0.6, grow: false },
    style: {
      color: "#ffffff",
      strokeColor: "#000000",
      strokeWidth: 10,
      fontScale: 1,
      position: "bottom",
      shadow: true,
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
      },
      style: {
        color: color(st.color, d.style.color),
        strokeColor: color(st.strokeColor, d.style.strokeColor),
        strokeWidth: num(st.strokeWidth, d.style.strokeWidth, 0, 30),
        fontScale: num(st.fontScale, d.style.fontScale, 0.4, 2.5),
        position: pick(st.position, POSITIONS, d.style.position),
        shadow: bool(st.shadow, d.style.shadow),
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

  function wrapLines(ctx, text, maxWidth) {
    var out = [];
    String(text).split(/\r?\n/).forEach(function (para) {
      var chars = Array.from(para);
      var widths = chars.map(function (ch) {
        return ctx.measureText(ch).width;
      });
      var lines = greedyLines(chars, widths, maxWidth);
      // はみ出して折り返すときは、行の長さをそろえる（「名作スマートウォッ／チ」のように 1 文字だけ残る行を作らない）。
      // 同じ行数で収まる、いちばん狭い幅を探す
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
      out.push.apply(out, lines);
    });
    return out;
  }

  function layout(ctx, W, H, text, s) {
    var px = BASE_FONT_PX * s.style.fontScale * (W / 1080);
    var maxWidth = W * 0.86;
    var lines;
    for (var tries = 0; tries < 12; tries++) {
      ctx.font = "800 " + px + "px " + FONT_FAMILY;
      lines = wrapLines(ctx, text, maxWidth);
      if (lines.length <= 3 || px < 36 * (W / 1080)) break;
      px *= 0.9;
    }
    var lineH = px * 1.3;
    var centerY = s.style.position === "top" ? H * 0.2 : s.style.position === "center" ? H * 0.5 : H * 0.74;
    var top = centerY - (lines.length * lineH) / 2;
    var chars = [];
    var blockW = 0;
    lines.forEach(function (line, li) {
      var widths = line.map(function (ch) {
        return ctx.measureText(ch).width;
      });
      var lw = widths.reduce(function (a, b) { return a + b; }, 0);
      blockW = Math.max(blockW, lw);
      var x = (W - lw) / 2;
      var y = top + lineH * (li + 0.5);
      line.forEach(function (ch, ci) {
        chars.push({ ch: ch, x: x + widths[ci] / 2, y: y, w: widths[ci] });
        x += widths[ci];
      });
    });
    var pad = px * 0.35;
    return {
      px: px,
      chars: chars,
      box: {
        x: (W - blockW) / 2 - pad,
        y: top - pad * 0.4,
        w: blockW + pad * 2,
        h: lines.length * lineH + pad * 0.8,
      },
      cx: W / 2,
      cy: centerY,
    };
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

  function drawGlyph(ctx, g, s, px) {
    ctx.font = "800 " + px + "px " + FONT_FAMILY;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (s.style.shadow) {
      ctx.shadowColor = "rgba(0,0,0,0.55)";
      ctx.shadowBlur = px * 0.18;
      ctx.shadowOffsetY = px * 0.05;
    }
    if (s.style.strokeWidth > 0) {
      ctx.lineJoin = "round";
      ctx.miterLimit = 2;
      ctx.lineWidth = s.style.strokeWidth * 2 * (px / BASE_FONT_PX);
      ctx.strokeStyle = s.style.strokeColor;
      ctx.strokeText(g.ch, 0, 0);
      ctx.shadowColor = "transparent";
    }
    ctx.fillStyle = s.style.color;
    ctx.fillText(g.ch, 0, 0);
    ctx.shadowColor = "transparent";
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
      roundRect(ctx, L.box.x, L.box.y, bw, L.box.h, L.px * 0.18);
      ctx.fill();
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
            drawGlyph(ctx, g, s, L.px);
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
          drawGlyph(ctx, g, s, L.px);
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
    var n = Array.from(String(text || "")).length;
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
    charCount: function (text) {
      return Array.from(String(text || "").replace(/\r?\n/g, "")).length;
    },
  };
});
