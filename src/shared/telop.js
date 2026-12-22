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
  // 書体：gothic（ゴシック）/ mincho（明朝。高級感）/ maru（丸ゴシック。かわいい）。Mac はヒラギノ、無ければ近いものへ
  var FONTS = {
    gothic: FONT_FAMILY,
    mincho: '"Hiragino Mincho ProN", "Noto Serif CJK JP", "Noto Serif JP", "Yu Mincho", serif',
    maru: '"Hiragino Maru Gothic ProN", "Hiragino Maru Gothic Pro", "M PLUS Rounded 1c", "Kosugi Maru", ' + FONT_FAMILY.replace(/, sans-serif$/, "") + ", sans-serif",
  };
  var FONT_NAMES = ["gothic", "mincho", "maru"];
  var BOX_SHAPES = ["rect", "bubble"];
  var UNITS = ["line", "char", "word"]; // word：言葉ごと（しゃべりに合わせて 1 語ずつ）
  var WORD_MODES = ["pop", "karaoke"]; // pop：言葉が順に出てくる / karaoke：全部出しておき、今しゃべっている言葉だけ色を変える
  var BASE_FONT_PX = 96;
  var TELOP_DELAY = 0.1; // カットが始まってからテロップが動き出すまで（秒）

  var EASINGS = ["linear", "easeOut", "easeInOut", "back", "elastic", "bounce"];
  var EMPHASIS = ["none", "shake", "pulse", "float", "blink"];
  var EXITS = ["none", "fade", "slideDown", "zoomOut"];
  var POSITIONS = ["bottom", "center", "top", "header"]; // header は画面のいちばん上（通しのフックタイトル向け）

  var DEFAULT_SPEC = {
    unit: "line",
    stagger: 0.06, // char：文字の間隔（秒）。word：ナレーションが無いときの言葉の間隔（秒）
    wordMode: "pop",
    duration: 0.45,
    easing: "easeOut",
    from: { opacity: 0, x: 0, y: 0, scale: 1, rotate: 0, blur: 0 },
    emphasis: { type: "none", amount: 0 },
    exit: { type: "none", duration: 0.25 },
    box: {
      enabled: false, color: "#000000", opacity: 0.6, grow: false, radius: 0.18, borderColor: "#ffffff", borderWidth: 0,
      shape: "rect", // bubble なら下に吹き出しのしっぽ
      skew: 0, // 帯を斜めにする角度（度）
    },
    style: {
      color: "#ffffff",
      color2: "", // 下に向かって変わる色（空ならグラデーションなし）
      strokeColor: "#000000",
      strokeWidth: 10,
      outerStrokeColor: "#000000", // フチの外側のもう 1 本のフチ（二重フチ）
      outerStrokeWidth: 0,
      fontScale: 1,
      font: "gothic",
      position: "bottom",
      shadow: true,
      activeColor: "#ffe14d", // word の karaoke で、今しゃべっている言葉の色
      activeScale: 1.12,
      glowColor: "#00e5ff", // 光る文字（ネオン）。glowSize が 0 なら光らない
      glowSize: 0,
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
    },    // ── バラエティ・SNS でよく見る定番 ──
    {
      id: "aori",
      name: "あおり",
      sample: "まさかの**結果**に…!?",
      spec: spec({
        unit: "line",
        duration: 0.3,
        easing: "easeOut",
        from: { opacity: 0, scale: 2.4 },
        emphasis: { type: "shake", amount: 10 },
        style: {
          color: "#ffffff", strokeColor: "#e60012", strokeWidth: 10, outerStrokeColor: "#ffffff", outerStrokeWidth: 7,
          fontScale: 1.2, position: "center", accentColor: "#ffe14d", accentScale: 1.3,
        },
      }),
    },
    {
      id: "comment",
      name: "コメントフォロー",
      sample: "え、**めっちゃ軽い**！",
      spec: spec({
        unit: "char",
        stagger: 0.03,
        duration: 0.2,
        easing: "back",
        from: { opacity: 0, scale: 0.4 },
        style: {
          color: "#ffffff", strokeColor: "#ff4f9a", strokeWidth: 9, fontScale: 0.75, position: "bottom",
          accentColor: "#fff35c", accentScale: 1.15,
        },
      }),
    },
    {
      id: "neon",
      name: "ネオン",
      sample: "**NEW** ARRIVAL",
      spec: spec({
        unit: "char",
        stagger: 0.05,
        duration: 0.25,
        easing: "linear",
        from: { opacity: 0 },
        emphasis: { type: "pulse", amount: 8 },
        style: {
          color: "#ffffff", strokeColor: "#00c8ff", strokeWidth: 3, shadow: false, glowColor: "#00e5ff", glowSize: 26,
          fontScale: 1, position: "center", accentColor: "#ff6fe8", accentScale: 1.1,
        },
      }),
    },
    {
      id: "gold",
      name: "高級感ゴールド",
      sample: "**至高**の一本",
      spec: spec({
        unit: "line",
        duration: 1,
        easing: "easeOut",
        from: { opacity: 0, blur: 18, scale: 1.08 },
        style: {
          color: "#fff4c2", color2: "#c8961e", strokeColor: "#2b1d00", strokeWidth: 4, font: "mincho",
          fontScale: 1.1, position: "center", accentColor: "#ffe08a", accentScale: 1.3,
        },
      }),
    },
    {
      id: "ranking",
      name: "ランキング",
      sample: "[第1位] 神コスパ\n**美容液**",
      spec: spec({
        unit: "line",
        duration: 0.4,
        easing: "back",
        from: { opacity: 0, x: 300 },
        style: {
          color: "#ffffff", strokeColor: "#1a1a1a", strokeWidth: 9, fontScale: 1, position: "top",
          accentColor: "#ffd23f", accentScale: 1.35, badgeColor: "#c9961a",
        },
      }),
    },
    {
      id: "review",
      name: "口コミ吹き出し",
      sample: "**★★★★★**\n毎日使ってます！",
      spec: spec({
        unit: "line",
        duration: 0.4,
        easing: "back",
        from: { opacity: 0, scale: 0.5, y: 30 },
        box: { enabled: true, color: "#ffffff", opacity: 0.96, radius: 0.4, shape: "bubble" },
        style: {
          color: "#333333", strokeWidth: 0, shadow: false, fontScale: 0.8, position: "center",
          accentColor: "#ffb400", accentScale: 1.1,
        },
      }),
    },
    {
      id: "timeSale",
      name: "タイムセール帯",
      sample: "タイムセール **本日限り**",
      spec: spec({
        unit: "line",
        duration: 0.3,
        easing: "easeOut",
        from: { opacity: 0, x: -500 },
        emphasis: { type: "blink" },
        box: { enabled: true, color: "#e60012", opacity: 1, radius: 0.04, skew: -14, borderColor: "#ffe14d", borderWidth: 5 },
        style: {
          color: "#ffffff", strokeWidth: 0, shadow: false, fontScale: 0.9, position: "top",
          accentColor: "#ffe14d", accentScale: 1.15,
        },
      }),
    },
    {
      id: "kawaii",
      name: "かわいい",
      sample: "ぷるぷる**うるツヤ**肌",
      spec: spec({
        unit: "char",
        stagger: 0.05,
        duration: 0.45,
        easing: "elastic",
        from: { opacity: 0, scale: 0.2 },
        emphasis: { type: "float", amount: 8 },
        style: {
          color: "#ff6fae", strokeColor: "#ffffff", strokeWidth: 10, outerStrokeColor: "#ff9ccb", outerStrokeWidth: 4,
          font: "maru", fontScale: 0.95, position: "bottom", accentColor: "#ff3d8b", accentScale: 1.2,
        },
      }),
    },
    {
      id: "kaisetsu",
      name: "解説帯",
      sample: "**ポイント**　汗に強い処方",
      spec: spec({
        unit: "line",
        duration: 0.35,
        easing: "easeOut",
        from: { opacity: 0, x: -60 },
        box: { enabled: true, color: "#0b2a5b", opacity: 0.92, grow: true, radius: 0.06, borderColor: "#4fc3ff", borderWidth: 3 },
        style: {
          color: "#ffffff", strokeWidth: 0, shadow: false, fontScale: 0.75, position: "bottom",
          accentColor: "#ffe14d", accentScale: 1,
        },
      }),
    },    // ── TikTok の字幕の定番（2026） ──
    {
      id: "wordPop",
      name: "ワードポップ",
      sample: "今日は**これ**を\n紹介します！",
      spec: spec({
        unit: "word",
        wordMode: "pop",
        stagger: 0.3,
        duration: 0.22,
        easing: "back",
        from: { opacity: 0, scale: 0.4, y: 18 },
        style: { color: "#ffffff", strokeColor: "#000000", strokeWidth: 11, fontScale: 1.05, position: "bottom", accentColor: "#ffe14d", accentScale: 1.1 },
      }),
    },
    {
      id: "karaoke",
      name: "カラオケ字幕",
      sample: "今日は**これ**を\n紹介します！",
      spec: spec({
        unit: "word",
        wordMode: "karaoke",
        stagger: 0.3,
        duration: 0.25,
        easing: "easeOut",
        from: { opacity: 0, y: 30 },
        style: {
          color: "#ffffff", strokeColor: "#000000", strokeWidth: 11, fontScale: 1, position: "bottom",
          activeColor: "#ffe14d", activeScale: 1.14, accentColor: "#ffffff", accentScale: 1,
        },
      }),
    },
    {
      id: "keyword",
      name: "キーワード色",
      sample: "毛穴が**消えた**\n洗顔の正体",
      spec: spec({
        unit: "line",
        duration: 0.3,
        easing: "easeOut",
        from: { opacity: 0, y: 24 },
        style: { color: "#ffffff", strokeColor: "#000000", strokeWidth: 11, fontScale: 1, position: "bottom", accentColor: "#ffe14d", accentScale: 1 },
      }),
    },
    {
      id: "simple",
      name: "控えめ字幕",
      sample: "泡立てずに\nそのまま使えます",
      spec: spec({
        unit: "line",
        duration: 0.25,
        easing: "easeOut",
        from: { opacity: 0 },
        style: { color: "#ffffff", strokeColor: "#1a1a1a", strokeWidth: 4, shadow: true, fontScale: 0.72, position: "bottom", accentColor: "#ffe14d", accentScale: 1 },
      }),
    },
    // ── 通しのフックタイトル向け（2. の「通しタイトル」で選ぶ。カットのテロップにも使える） ──
    {
      id: "hookBlack",
      name: "見出し：黒帯",
      sample: "**乾燥肌**の人は\n絶対見て",
      spec: spec({
        unit: "line",
        duration: 0.3,
        easing: "easeOut",
        from: { opacity: 0, y: -40 },
        box: { enabled: true, color: "#000000", opacity: 0.82, radius: 0.12 },
        style: { color: "#ffffff", strokeWidth: 0, shadow: false, fontScale: 0.85, position: "header", accentColor: "#ffe14d", accentScale: 1 },
      }),
    },
    {
      id: "hookYellow",
      name: "見出し：黄色帯",
      sample: "**買ってよかった**\nコスメ3選",
      spec: spec({
        unit: "line",
        duration: 0.3,
        easing: "easeOut",
        from: { opacity: 0, y: -40 },
        box: { enabled: true, color: "#ffe14d", opacity: 1, radius: 0.12 },
        style: { color: "#111111", strokeWidth: 0, shadow: false, fontScale: 0.85, position: "header", accentColor: "#e60012", accentScale: 1 },
      }),
    },
    {
      id: "hookRed",
      name: "見出し：赤フチ",
      sample: "知らないと**損**する\n洗顔のコツ",
      spec: spec({
        unit: "line",
        duration: 0.3,
        easing: "back",
        from: { opacity: 0, scale: 0.6 },
        style: {
          color: "#ffffff", strokeColor: "#e60012", strokeWidth: 10, outerStrokeColor: "#ffffff", outerStrokeWidth: 5,
          fontScale: 0.95, position: "header", accentColor: "#ffe14d", accentScale: 1.1,
        },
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
      unit: pick(s.unit, UNITS, d.unit),
      wordMode: pick(s.wordMode, WORD_MODES, d.wordMode),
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
        shape: pick(b.shape, BOX_SHAPES, d.box.shape),
        skew: num(b.skew, d.box.skew, -30, 30),
      },
      style: {
        color: color(st.color, d.style.color),
        color2: color(st.color2, ""),
        strokeColor: color(st.strokeColor, d.style.strokeColor),
        strokeWidth: num(st.strokeWidth, d.style.strokeWidth, 0, 30),
        outerStrokeColor: color(st.outerStrokeColor, d.style.outerStrokeColor),
        outerStrokeWidth: num(st.outerStrokeWidth, d.style.outerStrokeWidth, 0, 30),
        fontScale: num(st.fontScale, d.style.fontScale, 0.4, 2.5),
        font: pick(st.font, FONT_NAMES, d.style.font),
        position: pick(st.position, POSITIONS, d.style.position),
        shadow: bool(st.shadow, d.style.shadow),
        activeColor: color(st.activeColor, d.style.activeColor),
        activeScale: num(st.activeScale, d.style.activeScale, 1, 1.6),
        glowColor: color(st.glowColor, d.style.glowColor),
        glowSize: num(st.glowSize, d.style.glowSize, 0, 60),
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

  var HANG = "、。，．,.";
  var NO_LINE_START = "、。，．,.！？!?）)」』】〉》ーぁぃぅぇぉっゃゅょァィゥェォッャュョ…";

  /** 幅 maxWidth に収まるところで順に折り返す（行頭に来てはいけない文字は前の行に残す） */
  /** glue[i] が true なら i 文字目の前では折り返さない（**強調** などのまとまりを分けない） */
  function greedyLines(chars, widths, maxWidth, glue) {
    var out = [];
    var line = []; // 文字の番号
    var width = 0;
    function sum(idx) {
      return idx.reduce(function (a, j) { return a + widths[j]; }, 0);
    }
    function stuck(k) {
      return NO_LINE_START.indexOf(chars[k]) >= 0 || Boolean(glue && glue[k]);
    }
    for (var i = 0; i < chars.length; i++) {
      // 空白と句読点（、。）ははみ出しても行末に残す（ぶら下げ）。空白なら次の文字で、空白のあとから折り返す
      if (line.length && width + widths[i] > maxWidth && !/\s/.test(chars[i]) && HANG.indexOf(chars[i]) < 0) {
        var cut = line.length;
        // 空白があれば、いちばん後ろの空白のあとで折り返す（「タイムセー／ル」のように言葉の途中で切らない）
        for (var j = line.length - 1; j > 0; j--) {
          if (/\s/.test(chars[line[j]])) {
            cut = j + 1;
            break;
          }
        }
        // 行頭に来てはいけない文字（「…」「！」など）は、前の文字ごと次の行へ送る
        while (cut > 1 && stuck(cut < line.length ? line[cut] : i)) cut--;
        if (cut === 1 && stuck(cut < line.length ? line[cut] : i)) cut = line.length; // 送れないときはそのまま
        if (cut > 0) {
          out.push(line.slice(0, cut));
          line = line.slice(cut);
          width = sum(line);
        }
      }
      line.push(i);
      width += widths[i];
    }
    out.push(line);
    return out.map(function (l) {
      return l.map(function (j) { return chars[j]; });
    });
  }

  /** はみ出して折り返すときは、同じ行数で収まるいちばん狭い幅で折り返して行の長さをそろえる */
  function balancedLines(chars, widths, maxWidth, glue) {
    var lines = greedyLines(chars, widths, maxWidth, glue);
    // 「名作スマートウォッ／チ」のように 1 文字だけ残る行を作らない。
    // 空白で区切った文は、空白のところで折り返した結果をそのまま使う（そろえると言葉の途中で切れるため）
    var spaced = chars.some(function (ch, i) { return i > 0 && /\s/.test(ch); });
    if (lines.length > 1 && !spaced) {
      var n = lines.length;
      var total = widths.reduce(function (a, b) { return a + b; }, 0);
      for (var w = total / n; w < maxWidth; w += total / n / 24) {
        var even = greedyLines(chars, widths, w, glue);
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
        if (kind !== "n") run++;
        Array.from(str).forEach(function (ch) {
          out.push({ ch: ch, kind: kind, run: kind === "n" ? 0 : run });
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

  function fontOf(px, s) {
    var f = s ? s.style.font : "gothic";
    return (f === "mincho" ? "700 " : "800 ") + px + "px " + FONTS[f];
  }

  function measureItems(ctx, items, px, s) {
    return items.map(function (it, i) {
      var sc = it.kind === "a" ? s.style.accentScale : KIND_SCALE[it.kind];
      var gpx = px * sc;
      ctx.font = fontOf(gpx, s);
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

  // ── 言葉の区切り ──────────────────────────────────────
  // 空白があれば空白で、無ければ日本語の単語の区切り（Intl.Segmenter）で分け、助詞（ひらがな 2 文字まで）と記号は前の言葉につける。
  // 「今日は / テストの / 日」のような文節に近いまとまりになる。**強調** などの飾りのまとまりは分けない。段落の頭は必ず新しい言葉。
  var segmenter = null;
  try {
    if (typeof Intl !== "undefined" && Intl.Segmenter) segmenter = new Intl.Segmenter("ja", { granularity: "word" });
  } catch (e) {}

  // 前の言葉につける助詞・助動詞など（「これ」「それ」のような言葉はつけない）
  var PARTICLES = /^(は|が|を|に|で|と|も|の|へ|や|か|ね|よ|な|わ|ぞ|さ|し|て|た|だ|ば|から|まで|より|って|けど|ので|のに|です|ます|でした|ました|ません|ない|たい|てる|ている|ちゃう|じゃん|かな|よね|かも|だけ|しか|ほど|くらい|ぐらい|など|こと|もの)$/;

  function segmentPara(str) {
    var out = []; // 各文字が新しい言葉の頭か
    var chars = Array.from(str);
    var i;
    if (/\S\s+\S/.test(str)) {
      for (i = 0; i < chars.length; i++) out.push(i === 0 || (/\s/.test(chars[i - 1]) && !/\s/.test(chars[i])));
      return out;
    }
    var segs = [];
    if (segmenter) {
      var it = segmenter.segment(str);
      var arr = typeof it[Symbol.iterator] === "function" ? Array.from(it) : [];
      arr.forEach(function (sg) { segs.push({ text: sg.segment, word: sg.isWordLike !== false }); });
    } else {
      for (i = 0; i < chars.length; i += 3) segs.push({ text: chars.slice(i, i + 3).join(""), word: true });
    }
    var KANJI = /[\u4e00-\u9fff\u3005]/;
    var KATA = /[\u30a0-\u30ff]/;
    segs.forEach(function (sg, k) {
      var n = Array.from(sg.text).length;
      var prev = k > 0 ? Array.from(segs[k - 1].text).pop() : "";
      var first = Array.from(sg.text)[0] || "";
      // 漢字どうし・カタカナどうしが続く（「美容」+「液」）、「ん」で始まる（「すごい」+「んです」）なら前とつなげる
      var joined = (KANJI.test(prev) && KANJI.test(first)) || (KATA.test(prev) && KATA.test(first)) || first === "ん";
      var particle = PARTICLES.test(sg.text) || joined;
      var symbol = !sg.word || /^[\s\u3000-\u303f\uff01-\uff0f\uff1a-\uff20!-\/:-@\[-`{-~…ー〜♡♥★☆]+$/.test(sg.text);
      var head = k === 0 || !(particle || symbol);
      for (var j = 0; j < n; j++) out.push(j === 0 && head);
    });
    return out;
  }

  /** 文字ごとの言葉の番号（改行を除いた並び） */
  function wordIndexes(paras) {
    var idx = [];
    var w = -1;
    paras.forEach(function (items) {
      var heads = segmentPara(items.map(function (it) { return it.ch; }).join(""));
      items.forEach(function (it, i) {
        var sameRun = i > 0 && it.run > 0 && it.run === items[i - 1].run;
        var runHead = it.run > 0 && !sameRun; // **強調** などの飾りの頭は、必ず新しい言葉
        if (i === 0 || runHead || (heads[i] && !sameRun)) w++;
        idx.push(w);
      });
    });
    return idx;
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
        var glue = ms.map(function (m, i) { return i > 0 && m.it.run > 0 && m.it.run === ms[i - 1].it.run; });
        var ls = balancedLines(ms.map(function (m) { return m.it.ch; }), ms.map(function (m) { return m.w; }), maxWidth, glue);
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
    var pos = s.style.position;
    var centerY = pos === "header" ? H * 0.12 : pos === "top" ? H * 0.22 : pos === "center" ? H * 0.5 : H * 0.72;
    if (pos === "header") centerY = Math.max(centerY, totalH / 2 + H * 0.065); // 上の端（TikTok のタブ）にかからない
    // 大きい文字が画面の外に出ないように
    centerY = Math.min(H - totalH / 2 - H * 0.04, Math.max(totalH / 2 + H * 0.04, centerY));
    var top = centerY - totalH / 2;
    var chars = [];
    var blockW = 0;
    var y0 = top;
    lines.forEach(function (line, li) {
      var lw = line.reduce(function (a, m) { return a + m.w; }, 0);
      // 行末の空白は幅に入れない（折り返した行が左に寄らないように）
      for (var t = line.length - 1; t > 0 && /\s/.test(line[t].it.ch); t--) lw -= line[t].w;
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
    // 言葉の区切り（unit が word のときに使う）。g.word と、言葉ごとの中心・何文字目から始まるか
    var words = [];
    var wi = wordIndexes(paras);
    chars.forEach(function (g, i) {
      g.word = wi[i] || 0;
      var w = words[g.word] || (words[g.word] = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, first: i });
      w.x0 = Math.min(w.x0, g.x - g.w / 2);
      w.x1 = Math.max(w.x1, g.x + g.w / 2);
      w.y0 = Math.min(w.y0, g.y - g.px / 2);
      w.y1 = Math.max(w.y1, g.y + g.px / 2);
    });
    words.forEach(function (w) {
      w.x = (w.x0 + w.x1) / 2;
      w.y = (w.y0 + w.y1) / 2;
      w.frac = chars.length ? w.first / chars.length : 0;
    });
    var pad = px * 0.35;
    return {
      px: px,
      chars: chars,
      words: words,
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
    var n = s.unit === "char" ? Math.max(0, charCount - 1) : s.unit === "word" ? Math.max(0, Math.ceil(charCount / 3) - 1) : 0;
    // 帯（伸びない場合）は 0.15 秒でフェードインするので、それより早く止まったとは見なさない
    return Math.max(boxLead(s) + n * s.stagger + s.duration, s.box.enabled ? 0.16 : 0);
  }

  /** カット内の時刻 t（カット頭からの秒）で、前のフレームと見た目が変わらないか */
  function isStatic(s, t, cutDuration, charCount) {
    var lt = t - TELOP_DELAY;
    if (lt < 0) return true; // まだ何も出ていない
    var end = entranceEnd(s, charCount);
    if (lt < end) return false;
    if (s.unit === "word") return false; // しゃべりに合わせて動くので、毎コマ描く
    if (s.emphasis.type === "blink") return false;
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
    ctx.font = fontOf(px, s);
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
    if (st.glowSize > 0) {
      // 光る文字：光の色の影を 2 回重ねて、まわりをぼんやり光らせる
      ctx.shadowColor = st.glowColor;
      ctx.shadowBlur = st.glowSize * k * 1.6;
      ctx.shadowOffsetY = 0;
      ctx.fillStyle = st.glowColor;
      ctx.fillText(g.ch, 0, 0);
      ctx.fillText(g.ch, 0, 0);
      ctx.shadowColor = "transparent";
    } else if (st.shadow) {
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
    if (g.active) ctx.fillStyle = st.activeColor;
    else if (g.kind === "a") ctx.fillStyle = st.accentColor;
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

  /** 帯の形。tail > 0 なら下の真ん中に吹き出しのしっぽ（帯が伸びる間はしっぽを出さない） */
  function boxPath(ctx, x, y, w, h, r, tail) {
    r = Math.min(r, h / 2, w / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    if (tail > 0 && w > tail * 3) {
      var mx = x + w / 2;
      ctx.lineTo(mx + tail * 0.6, y + h);
      ctx.lineTo(mx, y + h + tail);
      ctx.lineTo(mx - tail * 0.6, y + h);
    }
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /**
   * テロップを1フレーム描く。
   * ctx: W×H の 2D コンテキスト（呼ぶ側でクリアしておく）
   * t: カット頭からの秒, cutDuration: カットの長さ（退場アニメーションに使う）
   */
  /**
   * 言葉ごとの出る時刻（テロップが動き出してからの秒）と、karaoke で色が付いている間の終わり。
   * speech（{ start: カット頭からナレーションが始まる秒, marks: [[読んだ割合 0〜1, ナレーションの頭からの秒], …] }）があれば、
   * 言葉の前までの文字の割合を、読み上げの割合に当てて時刻を決める（漢字と読みの長さの違いはならされる）。無ければ stagger 秒ごと。
   */
  function wordTimes(L, s, lead, speech) {
    var n = L.words.length;
    var starts = [];
    var ends = [];
    var marks = speech && speech.marks && speech.marks.length > 1 ? speech.marks : null;
    function at(f) {
      for (var i = 1; i < marks.length; i++) {
        if (f <= marks[i][0]) {
          var a = marks[i - 1], b = marks[i];
          var q = b[0] > a[0] ? (f - a[0]) / (b[0] - a[0]) : 0;
          return a[1] + (b[1] - a[1]) * q;
        }
      }
      return marks[marks.length - 1][1];
    }
    for (var w = 0; w < n; w++) {
      starts.push(marks ? Math.max(0, speech.start + at(L.words[w].frac) - 0.06 - TELOP_DELAY - lead) : w * s.stagger);
    }
    var speechEnd = marks ? speech.start + marks[marks.length - 1][1] - TELOP_DELAY - lead : n * s.stagger;
    for (w = 0; w < n; w++) ends.push(w + 1 < n ? starts[w + 1] : Math.max(starts[w] + 0.2, speechEnd));
    return { starts: starts, ends: ends };
  }

  function drawFrame(ctx, W, H, text, specIn, t, cutDuration, opts) {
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
    var emX = 0, emY = 0, emScale = 1, emAlpha = 1;
    var since = lt - end;
    if (since > 0 && s.emphasis.type === "blink") emAlpha = Math.floor(since * 3.2) % 2 ? 0.25 : 1; // 点滅（1 秒に 1.6 回）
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
    exitAlpha *= emAlpha;
    ctx.globalAlpha = exitAlpha;

    // 帯
    if (s.box.enabled) {
      var bp = s.box.grow ? Math.min(1, Math.max(0, lt / Math.max(lead, 0.01))) : Math.min(1, lt / 0.15);
      var bw = L.box.w * (s.box.grow ? ease("easeOut", bp) : 1);
      ctx.save();
      if (s.box.skew) {
        // 斜めの帯：帯の中心を軸に横へずらす（文字はまっすぐのまま）
        var tk = Math.tan((s.box.skew * Math.PI) / 180);
        var bcy = L.box.y + L.box.h / 2;
        ctx.transform(1, 0, -tk, 1, tk * bcy, 0);
      }
      ctx.fillStyle = hexToRgba(s.box.color, s.box.opacity * (s.box.grow ? 1 : bp));
      boxPath(ctx, L.box.x, L.box.y, bw, L.box.h, L.px * s.box.radius * 1.5, s.box.shape === "bubble" ? L.px * 0.4 : 0);
      ctx.fill();
      if (s.box.borderWidth > 0) {
        ctx.lineWidth = s.box.borderWidth * unitScale;
        ctx.strokeStyle = hexToRgba(s.box.borderColor, s.box.grow ? 1 : bp);
        ctx.stroke();
      }
      ctx.restore();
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

    if (textT >= 0 && s.unit === "word" && L.words.length) {
      var WT = wordTimes(L, s, lead, opts && opts.speech);
      var karaoke = s.wordMode === "karaoke";
      var stAll = karaoke ? stateAt(textT) : null;
      if (karaoke && stAll.raw <= 0 && s.from.opacity <= 0) {
        // まだ何も出ていない
      } else {
        L.words.forEach(function (w, wi) {
          var active = karaoke && textT >= WT.starts[wi] && textT < WT.ends[wi];
          var stw = karaoke ? stAll : stateAt(textT - WT.starts[wi]);
          if (stw.raw <= 0 && s.from.opacity <= 0) return;
          ctx.save();
          applyFrom(stw, karaoke ? L.cx : w.x, karaoke ? L.cy : w.y);
          if (karaoke) ctx.translate(w.x - L.cx, w.y - L.cy);
          if (active) {
            // 今しゃべっている言葉：少し大きく、activeColor で
            var pop = 1 + (s.style.activeScale - 1) * Math.min(1, (textT - WT.starts[wi]) / 0.08);
            ctx.scale(pop, pop);
          }
          for (var ci = w.first; ci < L.chars.length && L.chars[ci].word === wi; ci++) {
            var g = L.chars[ci];
            g.active = active;
            ctx.save();
            ctx.translate(g.x - w.x, g.y - w.y);
            drawGlyph(ctx, g, s);
            ctx.restore();
          }
          ctx.restore();
        });
      }
    } else if (textT >= 0) {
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

  // ── 画面演出（カットごとに 1 つ。テロップの下、映像の上に重ねる） ─────────────

  var EFFECTS = [
    { id: "none", name: "なし" },
    { id: "shuchu", name: "集中線", color: "#000000", hint: "驚き・注目。画面の外から真ん中へ向かう線" },
    { id: "kirakira", name: "キラキラ", color: "#fff6c8", hint: "きれい・新品・高級感。星がまたたく" },
    { id: "confetti", name: "紙吹雪", color: "", hint: "お祝い・発表・ランキング 1 位。色とりどりの紙が降る" },
    { id: "hearts", name: "ハート", color: "#ff5c8a", hint: "かわいい・好き。ハートがふわっと上がる" },
    { id: "flash", name: "フラッシュ", color: "#ffffff", hint: "切り替わりの一瞬。カットの頭で白く光る" },
    { id: "spotlight", name: "スポットライト", color: "#000000", hint: "商品に注目。まわりを暗くする" },
    { id: "gaan", name: "ガーン縦線", color: "#2b2bd9", hint: "がっかり・ショック。上から青い縦線" },
    { id: "speed", name: "スピード線", color: "#ffffff", hint: "勢い・速さ。横に流れる線" },
    // TikTok の画面のボタンを指す締めの呼びかけ（位置は TikTok の画面に合わせてある。「目安線」で確かめられる）
    { id: "ctaBuy", name: "購入はこちら↙︎", color: "#fe2c55", hint: "商品紹介の締め。左下の商品リンク（カート）へ矢印と、真ん中に「チェックしてみてね♡」" },
    { id: "ctaSave", name: "保存してね", color: "#ffc300", hint: "役立ち情報の締め。右の保存ボタンへ矢印" },
    { id: "ctaProfile", name: "続きはプロフで", color: "#25f4ee", hint: "続きもの・ほかの動画への誘導。右上のアイコンへ矢印" },
  ];

  // TikTok の画面で、ボタンや説明文が重なるところ（1080×1920 に対する割合。アプリの版や機種で少し変わる）
  var TIKTOK_UI = {
    top: 0.065, // 上の「フォロー中 / おすすめ」
    railX: 0.86, // 右の列（アイコン・いいね・コメント・保存・シェア）
    railTop: 0.44,
    railBottom: 0.86,
    avatarY: 0.5,
    saveY: 0.72,
    bottom: 0.79, // 下の名前・説明文・商品リンク
    cartX: 0.14, // 商品リンク（カート）のあたり
    cartY: 0.805,
  };

  /** プレビューにだけ重ねる、TikTok の画面で隠れるところの目安 */
  function drawSafeZone(ctx, W, H) {
    var u = W / 1080;
    ctx.save();
    ctx.fillStyle = "rgba(255, 40, 90, 0.22)";
    ctx.strokeStyle = "rgba(255, 90, 130, 0.9)";
    ctx.lineWidth = 2 * u;
    ctx.setLineDash([10 * u, 8 * u]);
    var rects = [
      [0, 0, W, H * TIKTOK_UI.top],
      [W * TIKTOK_UI.railX, H * TIKTOK_UI.railTop, W * (1 - TIKTOK_UI.railX), H * (TIKTOK_UI.railBottom - TIKTOK_UI.railTop)],
      [0, H * TIKTOK_UI.bottom, W, H * (1 - TIKTOK_UI.bottom)],
    ];
    rects.forEach(function (r) {
      ctx.fillRect(r[0], r[1], r[2], r[3]);
      ctx.strokeRect(r[0], r[1], r[2], r[3]);
    });
    ctx.setLineDash([]);
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 " + Math.round(30 * u) + "px " + FONT_FAMILY;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText("TikTok の説明文・商品リンク", 20 * u, H * TIKTOK_UI.bottom + 14 * u);
    ctx.save();
    ctx.translate(W * TIKTOK_UI.railX + 44 * u, H * TIKTOK_UI.railTop + 20 * u);
    ctx.rotate(Math.PI / 2);
    ctx.fillText("いいね・保存などのボタン", 0, 0);
    ctx.restore();
    ctx.restore();
  }

  /** 太い矢印（白いフチつき）。(x0,y0) から (x1,y1) へ */
  function drawArrow(ctx, x0, y0, x1, y1, w, fill) {
    var a = Math.atan2(y1 - y0, x1 - x0);
    var len = Math.hypot(x1 - x0, y1 - y0);
    var head = w * 2.6;
    ctx.save();
    ctx.translate(x0, y0);
    ctx.rotate(a);
    ctx.beginPath();
    ctx.moveTo(0, -w / 2);
    ctx.lineTo(len - head, -w / 2);
    ctx.lineTo(len - head, -w * 1.5);
    ctx.lineTo(len, 0);
    ctx.lineTo(len - head, w * 1.5);
    ctx.lineTo(len - head, w / 2);
    ctx.lineTo(0, w / 2);
    ctx.closePath();
    ctx.lineJoin = "round";
    ctx.lineWidth = w * 0.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.restore();
  }

  /** フチつきの文字（演出の中の文字） */
  function fxText(ctx, text, x, y, px, o) {
    ctx.save();
    ctx.font = (o.font === "mincho" ? "700 " : "800 ") + px + "px " + FONTS[o.font || "gothic"];
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    if (o.stroke) {
      ctx.lineWidth = o.strokeWidth || px * 0.2;
      ctx.strokeStyle = o.stroke;
      ctx.strokeText(text, x, y);
    }
    ctx.fillStyle = o.fill;
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  /** 角の丸い札に文字。幅は文字に合わせる */
  function fxPill(ctx, text, x, y, px, bg, fg) {
    ctx.save();
    ctx.font = "800 " + px + "px " + FONT_FAMILY;
    var tw = ctx.measureText(text).width;
    var w = tw + px * 1.1, h = px * 1.6;
    ctx.shadowColor = "rgba(0,0,0,0.35)";
    ctx.shadowBlur = px * 0.3;
    ctx.shadowOffsetY = px * 0.08;
    ctx.fillStyle = bg;
    boxPath(ctx, x - w / 2, y - h / 2, w, h, h / 2, 0);
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.fillStyle = fg;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x, y + px * 0.03);
    ctx.restore();
    return w;
  }

  /** 出てくるときに弾ませる（0.35 秒） */
  function popIn(t) {
    return ease("back", Math.min(1, Math.max(0, t / 0.35)));
  }
  var EFFECT_IDS = EFFECTS.map(function (e) { return e.id; });

  function effectById(id) {
    for (var i = 0; i < EFFECTS.length; i++) if (EFFECTS[i].id === id) return EFFECTS[i];
    return EFFECTS[0];
  }

  /** {type, color} に丸める（color が空なら演出ごとの色） */
  function normalizeEffect(e) {
    if (typeof e === "string") e = { type: e };
    e = e && typeof e === "object" ? e : {};
    return { type: pick(e.type, EFFECT_IDS, "none"), color: color(e.color, "") };
  }

  // 同じカットなら毎回同じ並びになる乱数（書き出しとプレビューで同じ見た目にする）
  function rng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  var CONFETTI = ["#ff4d6d", "#ffd23f", "#3ec1ff", "#7cf29c", "#b98bff", "#ffffff"];

  function heartPath(ctx, x, y, s) {
    ctx.beginPath();
    ctx.moveTo(x, y + s * 0.3);
    ctx.bezierCurveTo(x, y, x - s * 0.5, y - s * 0.05, x - s * 0.5, y + s * 0.3);
    ctx.bezierCurveTo(x - s * 0.5, y + s * 0.6, x, y + s * 0.75, x, y + s);
    ctx.bezierCurveTo(x, y + s * 0.75, x + s * 0.5, y + s * 0.6, x + s * 0.5, y + s * 0.3);
    ctx.bezierCurveTo(x + s * 0.5, y - s * 0.05, x, y, x, y + s * 0.3);
    ctx.closePath();
  }

  function sparkle(ctx, x, y, r) {
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.quadraticCurveTo(x, y, x + r * 0.28, y);
    ctx.quadraticCurveTo(x, y, x, y + r);
    ctx.quadraticCurveTo(x, y, x - r * 0.28, y);
    ctx.quadraticCurveTo(x, y, x, y - r);
    ctx.moveTo(x - r * 0.7, y);
    ctx.quadraticCurveTo(x, y, x, y - r * 0.2);
    ctx.quadraticCurveTo(x, y, x + r * 0.7, y);
    ctx.quadraticCurveTo(x, y, x, y + r * 0.2);
    ctx.quadraticCurveTo(x, y, x - r * 0.7, y);
    ctx.fill();
  }

  /**
   * 画面演出を 1 フレーム描く（テロップより先に描く）。
   * effect: {type, color}, t: カット頭からの秒, d: カットの長さ, seed: カットごとに変える数
   */
  function drawEffect(ctx, W, H, effectIn, t, d, seed) {
    var e = normalizeEffect(effectIn);
    if (e.type === "none") return;
    var col = e.color || effectById(e.type).color;
    var u = W / 1080;
    var R = rng((seed || 1) * 7919 + 17);
    var i, n;
    ctx.save();
    switch (e.type) {
      case "shuchu": {
        // 線の並びは 1 秒に 12 回だけ変える（ちらちら動いて見える）
        var R2 = rng((seed || 1) * 31 + Math.floor(t * 12) * 101);
        var cx = W / 2, cy = H * 0.46;
        var far = Math.hypot(W, H) * 0.7;
        n = 110;
        ctx.fillStyle = hexToRgba(col, 0.85);
        for (i = 0; i < n; i++) {
          var a = (i / n) * Math.PI * 2 + (R2() - 0.5) * 0.05;
          var r0 = Math.min(W, H) * (0.38 + R2() * 0.22);
          var half = (0.004 + R2() * 0.01) * 1.0;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0 * 1.35);
          ctx.lineTo(cx + Math.cos(a - half) * far, cy + Math.sin(a - half) * far);
          ctx.lineTo(cx + Math.cos(a + half) * far, cy + Math.sin(a + half) * far);
          ctx.closePath();
          ctx.fill();
        }
        break;
      }
      case "kirakira": {
        n = 24;
        ctx.fillStyle = col;
        ctx.shadowColor = col;
        ctx.shadowBlur = 18 * u;
        for (i = 0; i < n; i++) {
          var x = R() * W, y = R() * H, size = (28 + R() * 46) * u, ph = R(), sp = 0.8 + R() * 0.9;
          var tw = Math.sin(2 * Math.PI * (t * sp + ph));
          if (tw <= 0) continue;
          ctx.globalAlpha = Math.min(1, tw * 1.3);
          sparkle(ctx, x, y, size * (0.4 + 0.6 * tw));
        }
        break;
      }
      case "confetti": {
        n = 80;
        for (i = 0; i < n; i++) {
          var x0 = R() * W, v = (0.22 + R() * 0.3) * H, off = R() * H * 1.3, rs = (R() - 0.5) * 12, sw = R() * Math.PI * 2;
          var yy = ((off + v * t) % (H * 1.3)) - H * 0.15;
          var xx = x0 + Math.sin(t * 2 + sw) * 30 * u;
          ctx.save();
          ctx.translate(xx, yy);
          ctx.rotate(rs * t + sw);
          ctx.scale(1, Math.cos(t * 5 + sw)); // くるくる回って見えるように
          ctx.fillStyle = e.color || CONFETTI[Math.floor(R() * CONFETTI.length)];
          ctx.fillRect(-15 * u, -8 * u, 30 * u, 16 * u);
          ctx.restore();
        }
        break;
      }
      case "hearts": {
        n = 14;
        ctx.fillStyle = col;
        for (i = 0; i < n; i++) {
          var hx = R() * W, hv = (0.12 + R() * 0.12) * H, hoff = R() * H * 1.2, hs = (40 + R() * 60) * u, hp = R() * 6;
          var hy = H * 1.05 - ((hoff + hv * t) % (H * 1.2));
          var fade = Math.max(0, Math.min(1, (hy / H) * 2.2));
          ctx.globalAlpha = 0.85 * fade;
          heartPath(ctx, hx + Math.sin(t * 1.6 + hp) * 26 * u, hy, hs);
          ctx.fill();
        }
        break;
      }
      case "flash": {
        var fa = Math.max(0, 1 - t / 0.35);
        if (fa > 0) {
          ctx.fillStyle = hexToRgba(col, 0.9 * fa);
          ctx.fillRect(0, 0, W, H);
        }
        break;
      }
      case "spotlight": {
        var sa = Math.min(1, t / 0.35);
        var g = ctx.createRadialGradient(W / 2, H * 0.48, W * 0.25, W / 2, H * 0.48, W * 0.85);
        g.addColorStop(0, hexToRgba(col, 0));
        g.addColorStop(1, hexToRgba(col, 0.72 * sa));
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
        break;
      }
      case "gaan": {
        var gs = Math.min(1, t / 0.3);
        var gg = ctx.createLinearGradient(0, 0, 0, H * 0.5);
        gg.addColorStop(0, hexToRgba(col, 0.55 * gs));
        gg.addColorStop(1, hexToRgba(col, 0));
        ctx.fillStyle = gg;
        ctx.fillRect(0, 0, W, H * 0.5);
        ctx.fillStyle = hexToRgba(col, 0.8);
        n = 34;
        for (i = 0; i < n; i++) {
          var gx = (i + 0.5) * (W / n) + (R() - 0.5) * 10 * u;
          var len = H * (0.12 + R() * 0.3) * gs;
          ctx.fillRect(gx, 0, (3 + R() * 4) * u, len);
        }
        break;
      }
      case "ctaBuy": {
        // 「購入はこちらから」の札と、左下の商品リンク（カート）へ向かう矢印。真ん中に「チェックしてみてね♡」
        var pb = popIn(t);
        var bob = Math.sin(t * 7) * 14 * u; // 矢印を矢印の向きにぴょこぴょこ動かす
        ctx.save();
        ctx.translate(W * 0.38, H * 0.655);
        ctx.scale(pb, pb);
        fxPill(ctx, "購入はこちらから", 0, 0, 58 * u, col, "#ffffff");
        ctx.restore();
        if (t > 0.15) {
          var ax0 = W * 0.31, ay0 = H * 0.69, ax1 = W * TIKTOK_UI.cartX + 10 * u, ay1 = H * (TIKTOK_UI.cartY - 0.035);
          var dl = Math.hypot(ax1 - ax0, ay1 - ay0);
          var dx = ((ax1 - ax0) / dl) * bob, dy = ((ay1 - ay0) / dl) * bob;
          ctx.globalAlpha = Math.min(1, (t - 0.15) / 0.2);
          drawArrow(ctx, ax0 + dx, ay0 + dy, ax1 + dx, ay1 + dy, 26 * u, col);
          ctx.globalAlpha = 1;
        }
        if (t > 0.3) {
          var pc = popIn(t - 0.3);
          var beat = 1 + 0.06 * Math.max(0, Math.sin(t * 6)); // ドキドキ
          ctx.save();
          ctx.translate(W / 2, H * 0.47);
          ctx.scale(pc * beat, pc * beat);
          fxText(ctx, "チェックしてみてね♡", 0, 0, 76 * u, { font: "maru", fill: "#ff4f9a", stroke: "#ffffff", strokeWidth: 22 * u });
          ctx.restore();
        }
        break;
      }
      case "ctaSave":
      case "ctaProfile": {
        var save = e.type === "ctaSave";
        var label = save ? "保存してね" : "続きはプロフで";
        var ty = H * (save ? TIKTOK_UI.saveY - 0.075 : TIKTOK_UI.avatarY - 0.07);
        var tipY = H * (save ? TIKTOK_UI.saveY : TIKTOK_UI.avatarY);
        var pp = popIn(t);
        ctx.save();
        ctx.translate(W * 0.6, ty);
        ctx.scale(pp, pp);
        fxPill(ctx, label, 0, 0, 58 * u, col, save ? "#1a1a1a" : "#111111");
        ctx.restore();
        if (t > 0.15) {
          var bx0 = W * 0.7, by0 = ty + 52 * u, bx1 = W * (TIKTOK_UI.railX + 0.005), by1 = tipY;
          var bl2 = Math.hypot(bx1 - bx0, by1 - by0);
          var bb = Math.sin(t * 7) * 12 * u;
          ctx.globalAlpha = Math.min(1, (t - 0.15) / 0.2);
          drawArrow(ctx, bx0 + ((bx1 - bx0) / bl2) * bb, by0 + ((by1 - by0) / bl2) * bb, bx1 + ((bx1 - bx0) / bl2) * bb, by1 + ((by1 - by0) / bl2) * bb, 24 * u, col);
          ctx.globalAlpha = 1;
        }
        break;
      }
      case "speed": {
        n = 40;
        for (i = 0; i < n; i++) {
          var sy = R() * H, sl = (160 + R() * 420) * u, sv = (1.6 + R() * 2.4) * W, so = R() * W * 2;
          var sx = W + sl - ((so + sv * t) % (W * 2 + sl * 2));
          ctx.globalAlpha = 0.35 + R() * 0.45;
          ctx.fillStyle = col;
          ctx.fillRect(sx, sy, sl, (2 + R() * 5) * u);
        }
        break;
      }
    }
    ctx.restore();
  }

  /**
   * 演出と重ならないようにテロップの位置を変えた出方。「購入はこちら↙︎」は左下へ矢印を出すので、下のテロップは上へ寄せる
   */
  function specForEffect(specIn, effectIn) {
    var s = normalizeSpec(specIn);
    var type = normalizeEffect(effectIn).type;
    if (type === "ctaBuy" && (s.style.position === "bottom" || s.style.position === "center")) {
      var o = JSON.parse(JSON.stringify(s));
      o.style.position = "top";
      return normalizeSpec(o);
    }
    return s;
  }

  /** 画面演出が、カット内の時刻 t で前のフレームと見た目が変わらないか */
  function effectIsStatic(effectIn, t) {
    var type = normalizeEffect(effectIn).type;
    if (type === "none") return true;
    if (type === "flash" || type === "spotlight" || type === "gaan") return t > 0.4; // 出終わったら止まる
    return false;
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
    FONT_NAMES: FONT_NAMES,
    EFFECTS: EFFECTS,
    EFFECT_IDS: EFFECT_IDS,
    effectById: effectById,
    normalizeEffect: normalizeEffect,
    drawEffect: drawEffect,
    drawSafeZone: drawSafeZone,
    TIKTOK_UI: TIKTOK_UI,
    effectIsStatic: effectIsStatic,
    specForEffect: specForEffect,
    layout: layout, // テスト用（折り返しの確認）
    BOX_SHAPES: BOX_SHAPES,
    TELOP_DELAY: TELOP_DELAY,
    normalizeSpec: normalizeSpec,
    prepared: prepared,
    presetById: presetById,
    entranceEnd: entranceEnd,
    isStatic: isStatic,
    UNITS: UNITS,
    WORD_MODES: WORD_MODES,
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
