/* global TelopFX */
"use strict";

// ── 状態 ──────────────────────────────────────────────

const STEPS = [
  { key: "cuts", label: "カット" },
  { key: "telop", label: "テロップ文言" },
  { key: "style", label: "テロップの出方" },
  { key: "bgm", label: "BGM" },
  { key: "se", label: "効果音" },
  { key: "narration", label: "ナレーション" },
  { key: "generate", label: "生成" },
  { key: "review", label: "レビューと修正" },
];

const state = {
  step: 0,
  project: null,
  settings: null,
  library: { bgm: [], se: [], dirs: {} },
  voices: [],
  voicevox: { ok: false, version: "", error: "" },
  styleCut: 0, // 3. で選んでいるカット
  showSafeZone: (() => {
    try {
      return localStorage.getItem("showSafeZone") === "1";
    } catch {
      return false;
    }
  })(), // 3. のプレビューに TikTok の UI の目安を出す
  render: null, // 生成中の状態
  undo: [], // 修正前のプロジェクト
  mediaInfo: {}, // file -> { duration }
};

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function newCut() {
  return {
    id: uid(),
    media: null,
    trimStart: 0,
    keepAudio: false,
    audioVolume: 1,
    durationMode: "auto",
    duration: 3,
    telopText: "",
    telopStyle: "typewriter",
    effect: { type: "none", color: "" }, // 画面演出（集中線・キラキラなど）
    narrationText: "",
    voiceId: null,
    se: { file: null, offset: 0 },
  };
}

function newProject() {
  return {
    version: 1,
    cuts: [],
    customStyles: [],
    bgm: { file: null, volume: 0.25 },
    narration: { voiceId: null, speed: 1, volume: 1 },
    seVolume: 0.8,
    hook: { text: "", style: "hookBlack" }, // 通しのフックタイトル（全カットの上に出し続ける見出し）
    lastOutput: null,
    revisions: [],
  };
}

function normalizeProject(p) {
  const base = newProject();
  p = Object.assign(base, p || {});
  p.cuts = (p.cuts || []).map((c) => Object.assign(newCut(), c, { se: Object.assign({ file: null, offset: 0 }, c.se || {}), effect: TelopFX.normalizeEffect(c.effect) }));
  p.bgm = Object.assign({ file: null, volume: 0.25 }, p.bgm || {});
  p.narration = Object.assign({ voiceId: null, speed: 1, volume: 1 }, p.narration || {});
  p.customStyles = p.customStyles || [];
  p.revisions = p.revisions || [];
  p.hook = Object.assign({ text: "", style: "hookBlack" }, p.hook || {});
  return p;
}

let saveTimer = null;
function changed(rerender = false) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api.project.save(state.project).catch((e) => toast("保存できませんでした: " + e.message, true)), 400);
  renderSteps();
  if (rerender) renderPanel();
}

// ── 小さな道具 ────────────────────────────────────────

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "value") el.value = v;
    else if (k === "checked" || k === "disabled" || k === "selected" || k === "muted") el[k] = Boolean(v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

function fileUrl(p) {
  if (!p) return "";
  const parts = String(p).split(/[\\/]/).map((s, i) => (i === 0 && /^[A-Za-z]:$/.test(s) ? s : encodeURIComponent(s)));
  return "file://" + (String(p).startsWith("/") ? "" : "/") + parts.join("/");
}

function basename(p) {
  return String(p || "").split(/[\\/]/).pop();
}

let toastTimer = null;
function toast(msg, isErr = false) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.className = "toast" + (isErr ? " err" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), isErr ? 8000 : 3000);
}

function fmtSec(s) {
  return (Math.round(s * 10) / 10).toFixed(1) + "秒";
}

function styleName(id) {
  if (String(id).startsWith("custom:")) {
    const c = state.project.customStyles.find((s) => "custom:" + s.id === id);
    return c ? c.name : "（削除された出方）";
  }
  const p = TelopFX.presetById(id);
  return p ? p.name : "一文字ずつ";
}

function styleSpec(id) {
  if (String(id).startsWith("custom:")) {
    const c = state.project.customStyles.find((s) => "custom:" + s.id === id);
    if (c) return c.spec;
  }
  const p = TelopFX.presetById(id) || TelopFX.PRESETS[0];
  return p.spec;
}

function voiceName(id) {
  const v = state.voices.find((x) => x.id === Number(id));
  return v ? v.name : id == null ? "未選択" : `ID ${id}`;
}

// 音のプレビュー（同時に 1 つだけ鳴らす）
const player = new Audio();
let playingKey = null;
function playToggle(key, src, btn) {
  if (playingKey === key && !player.paused) {
    player.pause();
    playingKey = null;
    renderPlayButtons();
    return;
  }
  player.src = src;
  player.currentTime = 0;
  player.play().catch((e) => toast("再生できません: " + e.message, true));
  playingKey = key;
  renderPlayButtons();
}
player.addEventListener("ended", () => {
  playingKey = null;
  renderPlayButtons();
});
function playButton(key, getSrc) {
  const b = h("button", { class: "small icon", "data-play": key, title: "試聴" }, "▶");
  b.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      const src = await getSrc();
      playToggle(key, src, b);
    } catch (err) {
      toast(err.message, true);
    }
  });
  return b;
}
function renderPlayButtons() {
  document.querySelectorAll("[data-play]").forEach((b) => {
    b.textContent = b.dataset.play === playingKey && !player.paused ? "■" : "▶";
  });
}

// 素材のサムネイル
function thumb(media, cls = "thumb", trimStart = 0) {
  const box = h("div", { class: cls });
  if (!media) {
    box.append("素材なし");
    return box;
  }
  if (media.type === "image") box.append(h("img", { src: fileUrl(media.file), alt: "" }));
  else {
    const v = h("video", { src: fileUrl(media.file) + "#t=" + (Number(trimStart) + 0.3), muted: true, preload: "metadata", playsinline: true });
    box.append(v);
  }
  return box;
}

async function mediaDuration(file) {
  if (state.mediaInfo[file]) return state.mediaInfo[file].duration;
  try {
    const info = await api.media.probe(file);
    state.mediaInfo[file] = info;
    return info.duration;
  } catch {
    return 0;
  }
}

// ── 左の手順一覧 ──────────────────────────────────────

function stepStatus(key) {
  const p = state.project;
  const n = p.cuts.length;
  switch (key) {
    case "cuts": {
      if (!n) return { text: "カット数を入れる", warn: true };
      const missing = p.cuts.filter((c) => !c.media).length;
      return missing ? { text: `${n}カット・素材なし ${missing}`, warn: true } : { text: `${n}カット`, done: true };
    }
    case "telop": {
      const k = p.cuts.filter((c) => c.telopText.trim()).length;
      return { text: n ? `${k}/${n} 入力済み` : "", done: n && k === n };
    }
    case "style":
      return { text: n ? `${new Set(p.cuts.map((c) => c.telopStyle)).size}種類` : "", done: n > 0 };
    case "bgm": {
      const b = state.library.bgm.find((x) => x.file === p.bgm.file);
      return { text: p.bgm.file ? (b ? b.name : basename(p.bgm.file)) : "なし", done: Boolean(p.bgm.file) };
    }
    case "se": {
      const k = p.cuts.filter((c) => c.se.file).length;
      return { text: n ? `${k}/${n} カット` : "", done: n && k > 0 };
    }
    case "narration": {
      const k = p.cuts.filter((c) => c.narrationText.trim()).length;
      const warn = k > 0 && p.narration.voiceId == null;
      return { text: warn ? "声を選んでください" : n ? `${k}/${n} カット` : "", warn, done: k > 0 && !warn };
    }
    case "generate":
      return { text: state.render && state.render.running ? "生成中…" : p.lastOutput ? "生成済み" : "", done: Boolean(p.lastOutput) };
    case "review":
      return { text: p.revisions.length ? `修正 ${p.revisions.length}回` : "" };
  }
  return { text: "" };
}

function renderSteps() {
  const nav = document.getElementById("steps");
  nav.replaceChildren(
    ...STEPS.map((s, i) => {
      const st = stepStatus(s.key);
      return h(
        "div",
        { class: `step${i === state.step ? " active" : ""}${st.done ? " done" : ""}`, onclick: () => go(i) },
        h("div", { class: "num" }, st.done && i !== state.step ? "✓" : i + 1),
        h("div", {}, h("div", { class: "label" }, s.label), h("div", { class: "status" + (st.warn ? " warn" : "") }, st.text)),
      );
    }),
  );
  document.getElementById("btn-prev").disabled = state.step === 0;
  const next = document.getElementById("btn-next");
  next.disabled = state.step === STEPS.length - 1;
  next.textContent = state.step === 5 ? "生成へ →" : "次へ →";
}

function go(i) {
  state.step = Math.max(0, Math.min(STEPS.length - 1, i));
  stopPreviews();
  renderSteps();
  renderPanel();
  document.getElementById("panel").scrollTop = 0;
}

// ── 各ステップ ────────────────────────────────────────

function renderPanel() {
  const panel = document.getElementById("panel");
  stopPreviews();
  const key = STEPS[state.step].key;
  const view = { cuts: viewCuts, telop: viewTelop, style: viewStyle, bgm: viewBgm, se: viewSe, narration: viewNarration, generate: viewGenerate, review: viewReview }[key];
  panel.replaceChildren(view());
  renderPlayButtons();
}

function needCuts() {
  return h("div", { class: "hint" }, "先に「1. カット」でカット数を決めてください。");
}

// 1. カット
function viewCuts() {
  const p = state.project;
  const countInput = h("input", { type: "number", min: 1, max: 40, value: p.cuts.length || 5, id: "cut-count" });
  const apply = () => {
    const n = Math.max(1, Math.min(40, parseInt(countInput.value, 10) || 1));
    const removing = p.cuts.slice(n).filter((c) => c.media || c.telopText || c.narrationText);
    if (removing.length && !confirm(`${n + 1}カット目以降の ${p.cuts.length - n} カットを削除します。よろしいですか？`)) return;
    while (p.cuts.length < n) p.cuts.push(newCut());
    p.cuts.length = n;
    changed(true);
  };
  const pickMany = async () => {
    const files = await api.media.pick({ multi: true });
    if (!files.length) return;
    let i = p.cuts.findIndex((c) => !c.media);
    if (i < 0) i = p.cuts.length;
    for (const f of files) {
      if (i >= p.cuts.length) p.cuts.push(newCut());
      p.cuts[i].media = f;
      i++;
    }
    changed(true);
  };

  return h(
    "div",
    {},
    h("h2", {}, "1. カット"),
    h("p", { class: "lead" }, "カットの数を決めて、カットごとに使う動画か写真を選びます。動画は横向きでも、中央を縦長に切り出して使います。"),
    setupGuide(),
    h(
      "div",
      { class: "box row" },
      h("label", { for: "cut-count" }, "カット数"),
      countInput,
      h("button", { class: "primary", onclick: apply, id: "btn-cut-count" }, "この数にする"),
      h("div", { class: "spacer" }),
      h("button", { onclick: pickMany, disabled: !p.cuts.length }, "素材をまとめて選ぶ…"),
      h("button", { class: "ghost", onclick: () => api.library.open("media"), title: (state.library.dirs || {}).media || "" }, "素材フォルダを開く"),
    ),
    p.cuts.length ? h("p", { class: "muted small" }, "「まとめて選ぶ」と、素材のないカットに選んだ順で入ります。") : null,
    p.cuts.map((c, i) => cutRow(c, i)),
  );
}

// はじめての Mac で使うときの準備（AI・VOICEVOX・BGM と効果音）。全部そろうか「もう出さない」を押すと消える
const KEY_PAGES = {
  claude: "https://console.anthropic.com/settings/keys",
  openai: "https://platform.openai.com/api-keys",
  gemini: "https://aistudio.google.com/apikey",
};

function setupGuide() {
  const s = state.settings || {};
  const ai = s.ai || {};
  const lib = state.library || {};
  const aiOk = Boolean(ai.hasKey || (ai.needsBaseUrl && s.compatibleBaseUrl));
  const vvOk = Boolean(state.voicevox && state.voicevox.ok);
  const libOk = Boolean((lib.bgm || []).length || (lib.se || []).length);
  let hidden = false;
  try {
    hidden = localStorage.getItem("setupGuideHidden") === "1";
  } catch {}
  if (hidden || (aiOk && vvOk && libOk)) return null;

  const recheck = async () => {
    try {
      state.settings = await api.settings.get();
    } catch {}
    await Promise.all([loadLibrary(), loadVoices()]);
    renderPanel();
  };
  const item = (ok, title, body) =>
    h("li", { class: ok ? "done" : "" }, h("span", { class: "mark" }, ok ? "✓" : "・"), h("div", {}, h("b", {}, title), h("div", { class: "muted small" }, body)));
  const keyPage = KEY_PAGES[ai.id];

  return h(
    "div",
    { class: "box setup", id: "setup-guide" },
    h("h3", {}, "はじめに：この Mac での準備"),
    h(
      "ul",
      { class: "checklist" },
      item(
        aiOk,
        `AI をつなぐ（いまは ${ai.name || "未選択"}）`,
        aiOk
          ? "つながる準備ができています。"
          : h(
              "span",
              {},
              "右上の「設定」で使う AI を選び、自分の API キーを入れます。Claude・ChatGPT・Gemini のほか、OpenAI 互換の接続先（OpenRouter・Ollama など）も使えます。",
              ai.id === "claude" ? "（ターミナルで ant auth login 済みならキーは空でも使えます）" : "",
              keyPage ? h("span", {}, " ", h("a", { href: keyPage, target: "_blank" }, "キーを作るページ")) : null,
            ),
      ),
      item(
        vvOk,
        "VOICEVOX（ナレーションを使うとき）",
        vvOk
          ? `つながっています（${state.voicevox.version || "VOICEVOX"}）。`
          : h("span", {}, "無料の読み上げアプリです。入れて起動しておくと、ナレーションが作れます。 ", h("a", { href: "https://voicevox.hiroshiba.jp/", target: "_blank" }, "VOICEVOX のページ")),
      ),
      item(
        libOk,
        "BGM・効果音（使うとき）",
        libOk
          ? `BGM ${(lib.bgm || []).length} 曲・効果音 ${(lib.se || []).length} 個`
          : h(
              "span",
              {},
              "ShortMaker フォルダの bgm/ と se/ に mp3 などを入れます。 ",
              h("button", { class: "ghost small", onclick: () => api.library.open("bgm") }, "bgm フォルダ"),
              " ",
              h("button", { class: "ghost small", onclick: () => api.library.open("se") }, "se フォルダ"),
            ),
      ),
    ),
    h(
      "div",
      { class: "row" },
      h("button", { class: "primary", onclick: openSettings }, "設定を開く"),
      h("button", { onclick: recheck, id: "btn-setup-recheck" }, "確かめ直す"),
      h("div", { class: "spacer" }),
      h(
        "button",
        {
          class: "ghost",
          onclick: () => {
            try {
              localStorage.setItem("setupGuideHidden", "1");
            } catch {}
            renderPanel();
          },
        },
        "もう出さない",
      ),
    ),
  );
}

function cutRow(c, i) {
  const p = state.project;
  const pick = async () => {
    const files = await api.media.pick({ multi: false });
    if (!files.length) return;
    c.media = files[0];
    c.trimStart = 0;
    changed(true);
  };
  const durInfo = h("span", { class: "muted small" });
  if (c.media && c.media.type === "video") mediaDuration(c.media.file).then((d) => (durInfo.textContent = d ? `（全長 ${fmtSec(d)}）` : ""));

  const manual = c.durationMode === "manual";
  const fields = h(
    "div",
    { class: "fields" },
    h(
      "div",
      { class: "row" },
      h("span", { class: "filename" }, c.media ? c.media.name : "素材が選ばれていません"),
      h("button", { class: "small", onclick: pick }, c.media ? "変える…" : "素材を選ぶ…"),
      i > 0 ? h("button", { class: "small ghost", title: "前と入れ替え", onclick: () => { [p.cuts[i - 1], p.cuts[i]] = [p.cuts[i], p.cuts[i - 1]]; changed(true); } }, "↑") : null,
      i < p.cuts.length - 1 ? h("button", { class: "small ghost", title: "後と入れ替え", onclick: () => { [p.cuts[i + 1], p.cuts[i]] = [p.cuts[i], p.cuts[i + 1]]; changed(true); } }, "↓") : null,
    ),
    c.media && c.media.type === "video"
      ? h(
          "div",
          { class: "row" },
          h("label", {}, "使い始める位置"),
          h("input", { type: "number", min: 0, step: 0.1, value: c.trimStart, onchange: (e) => { c.trimStart = Math.max(0, parseFloat(e.target.value) || 0); changed(true); } }),
          h("span", { class: "muted" }, "秒"),
          durInfo,
          h("label", { class: "row", style: { gap: "5px", marginLeft: "12px" } },
            h("input", { type: "checkbox", checked: c.keepAudio, onchange: (e) => { c.keepAudio = e.target.checked; changed(true); } }),
            "動画の元の音を使う"),
          c.keepAudio
            ? h("input", { type: "range", min: 0, max: 150, value: Math.round(c.audioVolume * 100), title: "元の音の音量", oninput: (e) => { c.audioVolume = e.target.value / 100; changed(); } })
            : null,
        )
      : null,
    h(
      "div",
      { class: "row" },
      h("label", {}, "長さ"),
      h(
        "select",
        { onchange: (e) => { c.durationMode = e.target.value; changed(true); } },
        h("option", { value: "auto", selected: !manual }, "自動（ナレーションに合わせる）"),
        h("option", { value: "manual", selected: manual }, "秒数を指定"),
      ),
      manual ? [h("input", { type: "number", min: 0.5, step: 0.1, value: c.duration, onchange: (e) => { c.duration = Math.max(0.5, parseFloat(e.target.value) || 3); changed(); } }), h("span", { class: "muted" }, "秒")] : null,
    ),
  );
  return h("div", { class: "cut" }, h("div", { class: "no" }, i + 1, h("small", {}, "カット")), thumb(c.media, "thumb", c.trimStart), fields);
}

// 2. テロップ文言
function viewTelop() {
  const p = state.project;
  return h(
    "div",
    {},
    h("h2", {}, "2. テロップ文言"),
    h("p", { class: "lead" }, "カットごとに、画面に出す文字を入れます。改行するとテロップも改行します。空にするとそのカットはテロップなしです。"),
    h("p", { class: "muted small" }, "飾り（値段や割引を見せるとき）：**259** で強調（色を変えて大きく）、~~3,518円~~ で打ち消し線、[-93%] で赤い札。「3. テロップの出方」の「価格ドン」「セール値札」などで映えます。"),
    hookBox(),
    p.cuts.length ? null : needCuts(),
    p.cuts.map((c, i) =>
      h(
        "div",
        { class: "cut" },
        h("div", { class: "no" }, i + 1),
        thumb(c.media, "thumb", c.trimStart),
        h("div", { class: "fields" },
          h("textarea", { rows: 3, placeholder: `${i + 1}カット目のテロップ`, value: c.telopText, "data-cut": i, oninput: (e) => { c.telopText = e.target.value; changed(); } }),
          h("div", { class: "muted small" }, `出方: ${styleName(c.telopStyle)}`)),
      ),
    ),
  );
}

/** プレビュー用の通しタイトル（無ければ null） */
function hookPreview() {
  const hk = state.project.hook || {};
  if (!String(hk.text || "").trim()) return null;
  const base = styleSpec(hk.style || "hookBlack");
  return { text: hk.text, spec: TelopFX.prepared({ ...base, style: { ...base.style, position: "header" } }) };
}

/** 2. の上：通しのフックタイトル（最初から最後まで画面の上に出す見出し） */
function hookBox() {
  const p = state.project;
  const hookIds = ["hookBlack", "hookYellow", "hookRed"];
  const others = TelopFX.PRESETS.filter((pr) => !hookIds.includes(pr.id));
  const sel = h(
    "select",
    { id: "hook-style", onchange: (e) => { p.hook.style = e.target.value; changed(); } },
    h("optgroup", { label: "見出し向け" }, hookIds.map((id) => h("option", { value: id, selected: p.hook.style === id }, TelopFX.presetById(id).name))),
    h("optgroup", { label: "ほかの出方" }, others.map((pr) => h("option", { value: pr.id, selected: p.hook.style === pr.id }, pr.name))),
    p.customStyles.length
      ? h("optgroup", { label: "作った出方" }, p.customStyles.map((cs) => h("option", { value: "custom:" + cs.id, selected: p.hook.style === "custom:" + cs.id }, cs.name)))
      : null,
  );
  return h(
    "div",
    { class: "box hook" },
    h("h3", {}, "通しタイトル（最初から最後まで、画面のいちばん上に出す見出し）"),
    h("p", { class: "muted small" }, "「乾燥肌の人は絶対見て」のように、最初の 1 秒で何の動画かと続きを見る理由が伝わる言葉に。空ならなし。1 行は全角 9 文字くらいまで。"),
    h(
      "div",
      { class: "row" },
      h("textarea", { rows: 2, id: "hook-text", placeholder: "例：**乾燥肌**の人は（改行）絶対見て", value: p.hook.text, oninput: (e) => { p.hook.text = e.target.value; changed(); } }),
      sel,
    ),
  );
}

// 3. テロップの出方
const previews = [];
let previewRaf = null;
function stopPreviews() {
  previews.length = 0;
  if (previewRaf) cancelAnimationFrame(previewRaf);
  previewRaf = null;
}
function addPreview(canvas, getText, getSpec, getEffect, opts = {}) {
  previews.push({ canvas, getText, getSpec, getEffect, ...opts, t0: performance.now() });
  if (!previewRaf) previewRaf = requestAnimationFrame(tickPreviews);
}
function tickPreviews(now) {
  for (const pv of previews) {
    const c = pv.canvas;
    const ctx = c.getContext("2d");
    ctx.clearRect(0, 0, c.width, c.height);
    const text = pv.getText() || "テロップ";
    const spec = TelopFX.prepared(pv.getSpec());
    const len = TelopFX.previewLength(spec, text);
    const t = ((now - pv.t0) / 1000) % (len + 0.5);
    if (pv.getEffect) TelopFX.drawEffect(ctx, c.width, c.height, pv.getEffect(), t, len, 1);
    const hk = pv.getHook && pv.getHook();
    if (hk) TelopFX.drawFrame(ctx, c.width, c.height, hk.text, hk.spec, 3, 99); // 通しタイトルは出終わった姿で
    if (pv.getText() !== null) TelopFX.drawFrame(ctx, c.width, c.height, text, spec, Math.min(t, len), len);
    if (pv.safe && pv.safe()) TelopFX.drawSafeZone(ctx, c.width, c.height);
  }
  previewRaf = previews.length ? requestAnimationFrame(tickPreviews) : null;
}

function viewStyle() {
  const p = state.project;
  if (!p.cuts.length) return h("div", {}, h("h2", {}, "3. テロップの出方"), needCuts());
  state.styleCut = Math.min(state.styleCut, p.cuts.length - 1);
  const cut = p.cuts[state.styleCut];
  const text = () => cut.telopText.trim() || "テロップ";

  const list = h(
    "div",
    { class: "cutlist" },
    p.cuts.map((c, i) =>
      h(
        "div",
        { class: "item" + (i === state.styleCut ? " active" : ""), onclick: () => { state.styleCut = i; renderPanel(); } },
        h("div", { class: "t" }, `${i + 1}. ${c.telopText.trim().split("\n")[0] || "（テロップなし）"}`),
        h("div", { class: "s" }, styleName(c.telopStyle)),
      ),
    ),
  );

  // 大きいプレビュー（素材の上にテロップ）
  const big = h("canvas", { width: 540, height: 960 });
  const stage = h("div", { class: "preview" });
  if (cut.media) {
    if (cut.media.type === "image") stage.append(h("img", { src: fileUrl(cut.media.file) }));
    else {
      const v = h("video", { src: fileUrl(cut.media.file) + "#t=" + cut.trimStart, muted: true, loop: true, autoplay: true, playsinline: true });
      stage.append(v);
    }
  } else stage.append(h("div", { class: "empty" }, "素材なし"));
  stage.append(big);
  addPreview(big, text, () => TelopFX.specForEffect(styleSpec(cut.telopStyle), cut.effect), () => cut.effect, { getHook: hookPreview, safe: () => state.showSafeZone });
  const safeToggle = h(
    "label",
    { class: "safe-toggle muted small" },
    h("input", {
      type: "checkbox",
      id: "safe-zone",
      checked: state.showSafeZone,
      onchange: (e) => {
        state.showSafeZone = e.target.checked;
        try {
          localStorage.setItem("showSafeZone", state.showSafeZone ? "1" : "0");
        } catch {}
      },
    }),
    " TikTok のボタン・説明文が重なる範囲を表示",
  );

  const choose = (id) => {
    cut.telopStyle = id;
    changed(true);
  };
  const card = (id, name, custom, onDelete) => {
    const cv = h("canvas", { width: 216, height: 384 });
    // 値段向けの出方は、カットにテロップが無いとき見本の文で見せる
    const pr = custom ? null : TelopFX.presetById(id);
    addPreview(cv, () => cut.telopText.trim() || (pr && pr.sample) || "テロップ", () => styleSpec(id));
    return h(
      "div",
      { class: `card${cut.telopStyle === id ? " active" : ""}${custom ? " custom" : ""}`, onclick: () => choose(id), title: name, "data-style": id },
      cv,
      h("div", { class: "name" }, name),
      onDelete ? h("button", { class: "del", title: "この出方を削除", onclick: (e) => { e.stopPropagation(); onDelete(); } }, "✕") : null,
    );
  };

  const instr = h("textarea", { rows: 2, placeholder: "例：文字が上から一文字ずつ落ちてきて、ぽよんと弾む。黄色い文字。", id: "style-instruction" });
  const makeLabel = `${aiShort()} で作る`;
  const makeBtn = h("button", { class: "primary", id: "btn-make-style" }, makeLabel);
  makeBtn.addEventListener("click", async () => {
    const instruction = instr.value.trim();
    if (!instruction) return toast("どんな出方にしたいかを書いてください");
    makeBtn.disabled = true;
    makeBtn.replaceChildren(h("span", { class: "spin" }), " 作成中…");
    try {
      const r = await api.ai.style({ instruction, sampleText: text() });
      const id = uid();
      p.customStyles.push({ id, name: r.name, instruction, spec: r.spec });
      cut.telopStyle = "custom:" + id;
      changed(true);
      toast(`「${r.name}」を作りました`);
    } catch (e) {
      toast(e.message, true);
      makeBtn.disabled = false;
      makeBtn.textContent = makeLabel;
    }
  });

  return h(
    "div",
    {},
    h("h2", {}, "3. テロップの出方"),
    h("p", { class: "lead" }, "左でカットを選んで、出方をクリックします。プレビューはそのカットのテロップ文言で動きます。"),
    h(
      "div",
      { class: "style-layout" },
      list,
      h(
        "div",
        {},
        h(
          "div",
          { class: "stage" },
          h("div", { class: "stage-col" }, stage, safeToggle),
          h(
            "div",
            { class: "grid" },
            TelopFX.PRESETS.map((pr) => card(pr.id, pr.name, false)),
            p.customStyles.map((cs) =>
              card("custom:" + cs.id, cs.name, true, () => {
                if (!confirm(`「${cs.name}」を削除しますか？使っているカットは「一文字ずつ」に戻ります。`)) return;
                p.customStyles = p.customStyles.filter((x) => x !== cs);
                p.cuts.forEach((c) => { if (c.telopStyle === "custom:" + cs.id) c.telopStyle = "typewriter"; });
                changed(true);
              }),
            ),
          ),
        ),
        h(
          "div",
          { class: "row", style: { marginTop: "12px" } },
          h("button", { onclick: () => { p.cuts.forEach((c) => (c.telopStyle = cut.telopStyle)); changed(true); toast("全カットを同じ出方にしました"); } }, `「${styleName(cut.telopStyle)}」を全カットに使う`),
        ),
        h("h3", {}, "画面演出"),
        h("p", { class: "muted small" }, "テロップの下に重ねる演出です。カットごとに 1 つ選べます（色は演出ごとに決まっています）。"),
        h(
          "div",
          { class: "grid effects" },
          TelopFX.EFFECTS.map((ef) => {
            const cv = h("canvas", { width: 216, height: 384 });
            addPreview(cv, () => null, () => styleSpec(cut.telopStyle), () => ({ type: ef.id }));
            return h(
              "div",
              { class: `card${cut.effect.type === ef.id ? " active" : ""}`, title: ef.hint || ef.name, "data-effect": ef.id, onclick: () => { cut.effect = { type: ef.id, color: "" }; changed(true); } },
              cv,
              h("div", { class: "name" }, ef.name),
            );
          }),
        ),
        h(
          "div",
          { class: "row", style: { marginTop: "12px" } },
          h("button", { onclick: () => { p.cuts.forEach((c) => (c.effect = { ...cut.effect })); changed(true); toast("全カットを同じ画面演出にしました"); } }, `「${TelopFX.effectById(cut.effect.type).name}」を全カットに使う`),
        ),
        h("h3", {}, "合うものがないとき：文章で指示する"),
        h("div", { class: "box" }, instr, h("div", { class: "row", style: { marginTop: "8px" } }, makeBtn, h("span", { class: "muted small" }, "作った出方は一覧の最後に追加され、ほかのカットでも使えます。使う AI（Claude・ChatGPT・Gemini など）は右上の「設定」で変えられます。"))),
      ),
    ),
  );
}

// 4. BGM
function libraryButtons(which) {
  return h(
    "div",
    { class: "row" },
    h("button", { class: "small", onclick: () => api.library.open(which) }, "フォルダを開く"),
    h("button", { class: "small", onclick: async () => { await loadLibrary(); renderPanel(); toast("一覧を更新しました"); } }, "一覧を更新"),
    h("span", { class: "muted small" }, state.library.dirs[which] || ""),
  );
}

function viewBgm() {
  const p = state.project;
  const items = state.library.bgm;
  const row = (file, name) =>
    h(
      "div",
      { class: "item" + (p.bgm.file === file ? " active" : ""), onclick: () => { p.bgm.file = file; changed(true); } },
      h("input", { type: "radio", name: "bgm", checked: p.bgm.file === file }),
      h("div", { class: "grow" }, name),
      file ? playButton("bgm:" + file, async () => fileUrl(file)) : null,
    );
  return h(
    "div",
    {},
    h("h2", {}, "4. BGM"),
    h("p", { class: "lead" }, "動画全体に流す曲を選びます。曲が動画より短いと繰り返し、最後は自動でフェードアウトします。ナレーション中は自動で音量が下がります。"),
    libraryButtons("bgm"),
    items.length ? null : h("div", { class: "hint", style: { marginTop: "12px" } }, "BGM がまだありません。「フォルダを開く」で開いたフォルダに、曲のファイル（mp3・wav・m4a など）を入れて「一覧を更新」を押してください。"),
    h("div", { class: "row", style: { margin: "14px 0" } },
      h("label", {}, "BGM の音量"),
      h("input", { type: "range", min: 0, max: 100, value: Math.round(p.bgm.volume * 100), oninput: (e) => { p.bgm.volume = e.target.value / 100; e.target.nextSibling.textContent = e.target.value + "%"; changed(); } }),
      h("span", {}, Math.round(p.bgm.volume * 100) + "%")),
    h("div", { class: "list" }, row(null, "なし"), items.map((b) => row(b.file, b.name))),
  );
}

// 5. 効果音
function viewSe() {
  const p = state.project;
  const items = state.library.se;
  return h(
    "div",
    {},
    h("h2", {}, "5. 効果音"),
    h("p", { class: "lead" }, "カットごとに効果音を選びます。「鳴らす時間」はカットの頭からの秒数です（0 ならカットの切り替わりで鳴ります）。"),
    libraryButtons("se"),
    items.length ? null : h("div", { class: "hint", style: { marginTop: "12px" } }, "効果音がまだありません。「フォルダを開く」で開いたフォルダに音のファイルを入れて「一覧を更新」を押してください。"),
    h("div", { class: "row", style: { margin: "14px 0" } },
      h("label", {}, "効果音の音量"),
      h("input", { type: "range", min: 0, max: 150, value: Math.round(p.seVolume * 100), oninput: (e) => { p.seVolume = e.target.value / 100; e.target.nextSibling.textContent = e.target.value + "%"; changed(); } }),
      h("span", {}, Math.round(p.seVolume * 100) + "%")),
    p.cuts.length ? null : needCuts(),
    p.cuts.map((c, i) =>
      h(
        "div",
        { class: "cut" },
        h("div", { class: "no" }, i + 1),
        thumb(c.media, "thumb", c.trimStart),
        h(
          "div",
          { class: "fields" },
          h("div", { class: "muted" }, c.telopText.trim().split("\n")[0] || "（テロップなし）"),
          h(
            "div",
            { class: "row" },
            h(
              "select",
              { "data-se": i, onchange: (e) => { c.se.file = e.target.value || null; changed(true); } },
              h("option", { value: "" }, "なし"),
              items.map((s) => h("option", { value: s.file, selected: c.se.file === s.file }, s.name)),
              c.se.file && !items.some((s) => s.file === c.se.file) ? h("option", { value: c.se.file, selected: true }, basename(c.se.file) + "（見つかりません）") : null,
            ),
            c.se.file ? playButton("se:" + i, async () => fileUrl(c.se.file)) : null,
            h("label", { style: { marginLeft: "10px" } }, "鳴らす時間"),
            h("input", { type: "number", min: 0, step: 0.1, value: c.se.offset, onchange: (e) => { c.se.offset = Math.max(0, parseFloat(e.target.value) || 0); changed(); } }),
            h("span", { class: "muted" }, "秒"),
          ),
        ),
      ),
    ),
  );
}

// 6. ナレーション
function voiceSelect(value, onChange, withGlobal) {
  const groups = new Map();
  for (const v of state.voices) {
    if (!groups.has(v.speaker)) groups.set(v.speaker, []);
    groups.get(v.speaker).push(v);
  }
  const sel = h(
    "select",
    { onchange: (e) => onChange(e.target.value === "" ? null : Number(e.target.value)) },
    withGlobal ? h("option", { value: "" }, "全体と同じ声") : h("option", { value: "" }, "声を選ぶ…"),
    // value が null のとき Number(null) は 0 になり、ID 0 の声（本物の VOICEVOX にはある）が選ばれて見えてしまうので先に除く
    [...groups.entries()].map(([speaker, vs]) => h("optgroup", { label: speaker }, vs.map((v) => h("option", { value: v.id, selected: value != null && Number(value) === v.id }, v.name)))),
    value != null && !state.voices.some((v) => v.id === Number(value)) ? h("option", { value, selected: true }, `ID ${value}`) : null,
  );
  return sel;
}

function previewVoice(text, speaker) {
  return async () => {
    if (speaker == null) throw new Error("声を選んでください");
    const b64 = await api.voices.preview({ text: text || "こんにちは。この声で読み上げます。", speaker, speed: state.project.narration.speed });
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    return URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
  };
}

function viewNarration() {
  const p = state.project;
  const vv = state.voicevox;
  const status = vv.ok
    ? h("span", { class: "ok-text" }, `● VOICEVOX に接続中（${vv.version}・声 ${state.voices.length} 種類）`)
    : h("span", { class: "err-text" }, "● VOICEVOX につながっていません");
  return h(
    "div",
    {},
    h("h2", {}, "6. ナレーション"),
    h("p", { class: "lead" }, "読み上げる声を選び、カットごとに読み上げる文を入れます。文が空のカットはナレーションなしです。カットの長さが「自動」なら、読み終わる長さに合わせます。"),
    h(
      "div",
      { class: "box" },
      h("div", { class: "row" }, status, h("button", { class: "small", onclick: async () => { await loadVoices(); renderPanel(); } }, "再接続")),
      vv.ok
        ? null
        : h("p", { class: "muted small", style: { marginBottom: 0 } }, "VOICEVOX（無料）をインストールして起動しておくと使えます。", h("a", { href: "https://voicevox.hiroshiba.jp/", target: "_blank" }, "VOICEVOX のサイト"), vv.error ? `（${vv.error}）` : ""),
      h(
        "div",
        { class: "row", style: { marginTop: "12px" } },
        h("label", {}, "声"),
        voiceSelect(p.narration.voiceId, (v) => { p.narration.voiceId = v; changed(true); }, false),
        playButton("voice:global", previewVoice(null, p.narration.voiceId)),
        h("label", { style: { marginLeft: "14px" } }, "速さ"),
        h("input", { type: "range", min: 50, max: 200, value: Math.round(p.narration.speed * 100), oninput: (e) => { p.narration.speed = e.target.value / 100; e.target.nextSibling.textContent = (e.target.value / 100).toFixed(2) + "倍"; changed(); } }),
        h("span", {}, p.narration.speed.toFixed(2) + "倍"),
      ),
    ),
    p.cuts.length
      ? h("div", { class: "row", style: { margin: "14px 0" } },
          h("button", { class: "small", onclick: () => { p.cuts.forEach((c) => { if (!c.narrationText.trim()) c.narrationText = TelopFX.plainText(c.telopText).replace(/\n/g, ""); }); changed(true); } }, "空のカットにテロップ文をコピー"))
      : needCuts(),
    p.cuts.map((c, i) =>
      h(
        "div",
        { class: "cut" },
        h("div", { class: "no" }, i + 1),
        thumb(c.media, "thumb", c.trimStart),
        h(
          "div",
          { class: "fields" },
          h("div", { class: "muted small" }, "テロップ: ", c.telopText.trim().replace(/\n/g, " ") || "（なし）"),
          h("textarea", { rows: 2, placeholder: "読み上げる文（空ならナレーションなし）", value: c.narrationText, "data-narration": i, oninput: (e) => { c.narrationText = e.target.value; changed(); } }),
          h(
            "div",
            { class: "row" },
            h("button", { class: "small", onclick: () => { c.narrationText = TelopFX.plainText(c.telopText).replace(/\n/g, ""); changed(true); } }, "テロップ文をコピー"),
            h("label", { style: { marginLeft: "8px" } }, "このカットの声"),
            voiceSelect(c.voiceId, (v) => { c.voiceId = v; changed(true); }, true),
            playButton("voice:" + i, () => previewVoice(c.narrationText.trim(), c.voiceId ?? p.narration.voiceId)()),
          ),
        ),
      ),
    ),
  );
}

// 7. 生成
function problems() {
  const p = state.project;
  const out = [];
  if (!p.cuts.length) out.push("カットがありません（1. カット）");
  p.cuts.forEach((c, i) => {
    if (!c.media) out.push(`${i + 1}カット目の素材が選ばれていません（1. カット）`);
    if (c.narrationText.trim() && (c.voiceId ?? p.narration.voiceId) == null) out.push(`${i + 1}カット目のナレーションの声が選ばれていません（6. ナレーション）`);
  });
  if (p.cuts.some((c) => c.narrationText.trim()) && !state.voicevox.ok) out.push("ナレーションがありますが、VOICEVOX につながっていません（6. ナレーション）");
  return out;
}

function viewGenerate() {
  const p = state.project;
  const r = state.render;
  const probs = problems();
  const running = r && r.running;
  const btn = h("button", { class: "primary big", id: "btn-generate", disabled: running || probs.length > 0, onclick: () => generate() }, running ? "生成中…" : "動画を生成する");
  return h(
    "div",
    {},
    h("h2", {}, "7. 生成"),
    h("p", { class: "lead" }, "ここまでの設定で動画を作ります。できた動画は ShortMaker フォルダの output に保存され、次の「レビューと修正」で確認できます。"),
    h(
      "div",
      { class: "box" },
      h("div", {}, `カット ${p.cuts.length}・BGM ${p.bgm.file ? basename(p.bgm.file) : "なし"}・効果音 ${p.cuts.filter((c) => c.se.file).length}カット・ナレーション ${p.cuts.filter((c) => c.narrationText.trim()).length}カット`),
      probs.length ? h("ul", { class: "warn-text" }, probs.map((x) => h("li", {}, x))) : null,
    ),
    h("div", { class: "row", style: { margin: "18px 0" } }, btn, running ? h("button", { onclick: cancelGenerate }, "中止") : null),
    r ? h("div", { class: "box", id: "gen-status" }, h("div", { id: "gen-phase" }, r.phase || ""), h("div", { class: "progress", style: { marginTop: "8px" } }, h("div", { id: "gen-bar", style: { width: Math.round((r.progress || 0) * 100) + "%" } })), h("div", { class: "log", id: "gen-log" }, (r.log || []).join("\n")), r.error ? h("div", { class: "err-text", style: { marginTop: "8px", whiteSpace: "pre-wrap" } }, r.error) : null) : null,
  );
}

function updateGenStatus() {
  const r = state.render;
  if (!r) return;
  const phase = document.getElementById("gen-phase");
  if (!phase) return;
  phase.textContent = r.phase || "";
  document.getElementById("gen-bar").style.width = Math.round((r.progress || 0) * 100) + "%";
  const log = document.getElementById("gen-log");
  log.textContent = (r.log || []).join("\n");
  log.scrollTop = log.scrollHeight;
}

/**
 * 1 本書き出す（準備 → テロップのコマ → ffmpeg）。生成（7.）と、まとめて作る の両方で使う。
 * opts: render.plan の { outputDir, outputName }。hooks: { phase, job, progress(0〜1, 画面を更新するか), cancelled }
 */
async function renderProject(project, opts, hooks) {
  hooks.phase("1/3 準備（素材の確認とナレーションの作成）");
  const job = await api.render.plan(project, opts);
  hooks.job && hooks.job(job);
  if (hooks.cancelled()) throw new Error("中止しました");
  hooks.phase("2/3 テロップを描画中");
  await renderTelopFrames(job, (k) => {
    hooks.progress((k / job.frames) * 0.4, k % 15 === 0);
    return hooks.cancelled();
  });
  if (hooks.cancelled()) throw new Error("中止しました");
  hooks.phase("3/3 動画を書き出し中");
  const out = await api.render.compose(job);
  return { out, job };
}

async function generate() {
  if (state.render && state.render.running) return;
  const r = (state.render = { running: true, phase: "準備中…", progress: 0, log: [], job: null, cancelled: false });
  const log = (m) => {
    r.log.push(m);
    updateGenStatus();
  };
  renderSteps();
  if (STEPS[state.step].key === "generate") renderPanel();
  const t0 = performance.now();
  try {
    const { out, job } = await renderProject(state.project, {}, {
      phase: (ph) => {
        r.phase = ph;
        updateGenStatus();
      },
      job: (j) => {
        r.job = j;
        log(`長さ ${fmtSec(j.total)}・${j.frames} フレーム`);
      },
      progress: (v, force) => {
        r.progress = v;
        if (force) updateGenStatus();
      },
      cancelled: () => r.cancelled,
    });
    r.progress = 1;
    log(`できました（${((performance.now() - t0) / 1000).toFixed(0)}秒）: ${out}`);
    state.project.lastOutput = out;
    state.project.lastVoices = [...new Set(job.cuts.filter((c) => c.narration).map((c) => voiceName(state.project.cuts[c.index].voiceId ?? state.project.narration.voiceId).replace(/（.*$/, "")))];
    r.running = false;
    r.phase = "完了";
    changed();
    go(7);
    toast("動画ができました");
  } catch (e) {
    r.running = false;
    r.error = e.message;
    r.phase = "失敗しました";
    renderSteps();
    if (STEPS[state.step].key === "generate") renderPanel();
    else toast("生成に失敗しました: " + e.message, true);
  }
}

function cancelGenerate() {
  const r = state.render;
  if (!r || !r.running) return;
  r.cancelled = true;
  if (r.job) api.render.cancel(r.job.id);
}

/** ジョブに従ってテロップを 1 フレームずつ PNG にして main に渡す */
async function renderTelopFrames(job, onFrame) {
  await document.fonts.ready;
  const canvas = new OffscreenCanvas(job.width, job.height);
  const ctx = canvas.getContext("2d");
  const cuts = job.cuts.map((c) => ({
    ...c,
    spec: TelopFX.prepared(c.telop.spec),
    n: TelopFX.charCount(c.telop.text),
    from: Math.round(c.start * job.fps),
    to: Math.round((c.start + c.duration) * job.fps),
    // しゃべりに合わせて言葉ごとに出す（unit: word）ときの、ナレーションの時刻（カット頭からの秒）
    speech: c.narration && c.narration.marks ? { start: c.narration.at - c.start, marks: c.narration.marks } : null,
  }));
  // 通しのフックタイトル（全カットの上。動画の頭で 1 回だけ出てくる）
  const hook = job.hook && job.hook.text.trim() ? { ...job.hook, spec: TelopFX.prepared(job.hook.spec), n: TelopFX.charCount(job.hook.text) } : null;
  const total = job.frames / job.fps;
  let ci = 0;
  let prevStaticCut = -1; // 直前のフレームが「止まっている」状態だったカット
  for (let k = 0; k < job.frames; k++) {
    while (ci < cuts.length - 1 && k >= cuts[ci].to) ci++;
    const c = cuts[ci];
    const t = (k - c.from) / job.fps;
    const hasText = Boolean(c.telop.text.trim());
    const gt = k / job.fps;
    const isStatic =
      (!hasText || TelopFX.isStatic(c.spec, t, c.duration, c.n)) &&
      TelopFX.effectIsStatic(c.effect, t) &&
      (!hook || TelopFX.isStatic(hook.spec, gt, total, hook.n));
    if (isStatic && prevStaticCut === ci && k > 0) {
      await api.render.link(job.dir, k, k - 1);
    } else {
      ctx.clearRect(0, 0, job.width, job.height);
      TelopFX.drawEffect(ctx, job.width, job.height, c.effect, t, c.duration, c.index + 1); // 画面演出はテロップの下
      if (hook) TelopFX.drawFrame(ctx, job.width, job.height, hook.text, hook.spec, gt, total);
      if (hasText) TelopFX.drawFrame(ctx, job.width, job.height, c.telop.text, c.spec, t, c.duration, { speech: c.speech });
      const blob = await canvas.convertToBlob({ type: "image/png" });
      await api.render.frame(job.dir, k, await blob.arrayBuffer());
    }
    prevStaticCut = isStatic ? ci : -1;
    if (onFrame(k + 1)) return;
  }
}

// 8. レビューと修正
function viewReview() {
  const p = state.project;
  if (!p.lastOutput) return h("div", {}, h("h2", {}, "8. レビューと修正"), h("div", { class: "hint" }, "まだ動画がありません。「7. 生成」で作ってください。"));
  const video = h("video", { src: fileUrl(p.lastOutput) + "?v=" + Date.now(), controls: true, id: "review-video" });
  const instr = h("textarea", { rows: 4, id: "revise-text", placeholder: "例：2カット目のテロップをもっと派手にして、効果音をなしに。BGM はもう少し小さく。最後のカットを 1 秒長く。" });
  const btn = h("button", { class: "primary", id: "btn-revise" }, "修正して作り直す");
  btn.addEventListener("click", async () => {
    const instruction = instr.value.trim();
    if (!instruction) return toast("直したいところを書いてください");
    btn.disabled = true;
    btn.replaceChildren(h("span", { class: "spin" }), ` ${aiShort()} が修正内容を考えています…`);
    try {
      const catalog = { bgm: state.library.bgm, se: state.library.se, voices: state.voices.map((v) => ({ id: v.id, name: v.name })) };
      const r = await api.ai.revise({ project: state.project, instruction, catalog });
      state.undo.push(JSON.parse(JSON.stringify(state.project)));
      const next = normalizeProject(r.project);
      next.revisions = [...state.project.revisions, { instruction, summary: r.summary, at: new Date().toISOString() }];
      next.lastOutput = state.project.lastOutput;
      state.project = next;
      changed();
      toast("設定を直しました。作り直します");
      go(6);
      await generate();
    } catch (e) {
      toast(e.message, true);
      btn.disabled = false;
      btn.textContent = "修正して作り直す";
    }
  });
  const credit = (p.lastVoices || []).length ? h("div", { class: "box small" }, "動画を公開するときは、説明欄などにクレジットを書いてください: ", h("b", {}, p.lastVoices.map((v) => "VOICEVOX:" + v).join(" / "))) : null;

  return h(
    "div",
    {},
    h("h2", {}, "8. レビューと修正"),
    h("p", { class: "lead" }, `できた動画を確認して、直したいところがあれば文章で書いてください。AI（いまは ${aiName()}）が設定を書き換えて作り直します。個別に直したいときは、左の手順に戻って変えてから「7. 生成」でも作り直せます。`),
    h(
      "div",
      { class: "review" },
      h("div", {}, video, h("div", { class: "row", style: { marginTop: "8px" } }, h("button", { class: "small", onclick: () => api.showItem(p.lastOutput) }, "フォルダで表示"), h("span", { class: "muted small" }, basename(p.lastOutput)))),
      h(
        "div",
        {},
        h("h3", { style: { marginTop: 0 } }, "修正の指示"),
        instr,
        h("div", { class: "row", style: { marginTop: "8px" } }, btn, state.undo.length ? h("button", { onclick: () => { const prev = state.undo.pop(); const out = state.project.lastOutput; state.project = normalizeProject(prev); state.project.lastOutput = out; changed(true); toast("1つ前の設定に戻しました（動画は作り直していません）"); } }, "設定を1つ前に戻す") : null),
        credit ? h("div", { style: { marginTop: "16px" } }, credit) : null,
        p.revisions.length ? h("h3", {}, "これまでの修正") : null,
        h("div", { class: "history" }, [...p.revisions].reverse().map((rv) => h("div", { class: "h" }, h("div", { class: "q" }, rv.instruction), h("div", { class: "a" }, rv.summary)))),
      ),
    ),
  );
}

// ── おまかせ（全自動） ────────────────────────────────

// 閉じても入力が消えないように持っておく
const autoDraft = { request: "", paths: [] };

// ── まとめて作る（1〜100 本） ─────────────────────────────
// 同じ素材から本数ぶんのパターンを AI に考えてもらい、順番に書き出す。中身（使う場所・並び・言葉・BGM）が同じにならないよう
// main の batch.js が比べてずらす。書き出したあとはコマを比べて、見た目が似すぎている組を知らせる。止めても続きから再開できる。
const batchDraft = { request: "", paths: [], count: 10 };

async function openBatch() {
  const modal = document.getElementById("modal");
  let run = null; // { dir, state, cancelled }
  const close = () => {
    if (run && run.running) return toast("書き出し中です。止めるときは「止める」を押してください");
    modal.classList.add("hidden");
  };

  const request = h("textarea", {
    rows: 4,
    id: "batch-request",
    value: batchDraft.request,
    placeholder: "例：新作の美容液の紹介。TikTok Shop 向けに 20〜30 秒。最後は「購入はこちら」で締める",
    oninput: (e) => (batchDraft.request = e.target.value),
  });
  const files = h("div", { class: "muted small", style: { marginTop: "6px" } });
  const renderFiles = () => files.replaceChildren(batchDraft.paths.length ? batchDraft.paths.map(basename).join("、") : "まだ選んでいません");
  renderFiles();
  const pick = h("button", { id: "btn-batch-pick" }, "素材を選ぶ…（ファイルかフォルダ）");
  pick.addEventListener("click", async () => {
    try {
      const ps = await api.auto.pick();
      if (ps.length) {
        batchDraft.paths = ps;
        renderFiles();
      }
    } catch (e) {
      toast(e.message, true);
    }
  });
  const count = h("input", { type: "number", id: "batch-count", min: 1, max: 100, value: batchDraft.count, oninput: (e) => (batchDraft.count = Number(e.target.value)) });
  const cutSel = h(
    "select",
    { id: "batch-cuts" },
    h("option", { value: "" }, "おまかせ（3〜10）"),
    Array.from({ length: 10 }, (_, i) => h("option", { value: String(i + 1) }, `${i + 1} カット`)),
  );
  const log = h("div", { class: "log hidden", id: "batch-log" });
  const list = h("div", { class: "batch-list", id: "batch-list" });
  const status = h("div", { class: "muted", id: "batch-status" });
  const startBtn = h("button", { class: "primary", id: "btn-batch-start" }, "作り始める");
  const stopBtn = h("button", { id: "btn-batch-stop", class: "hidden" }, "止める");
  const openBtn = h("button", { id: "btn-batch-open", class: "hidden" }, "フォルダを開く");
  const closeBtn = h("button", { onclick: close }, "閉じる");
  const resumeBox = h("div", { id: "batch-resume" });

  const addLog = (m) => {
    log.classList.remove("hidden");
    log.textContent += m + "\n";
    log.scrollTop = log.scrollHeight;
  };
  const drawList = () => {
    if (!run) return;
    const st = run.state;
    const done = st.items.filter((it) => it.status === "完了").length;
    status.textContent = `${done} / ${st.items.length} 本できました` + (run.current ? `（${run.current}）` : "");
    list.replaceChildren(
      ...st.items.map((it) => {
        const sims = (st.similar || []).filter((x) => x.a === it.no || x.b === it.no);
        return h(
          "div",
          { class: `batch-item ${it.status === "完了" ? "done" : it.status === "失敗" ? "ng" : ""}`, "data-no": it.no },
          h("span", { class: "no" }, String(it.no).padStart(3, "0")),
          h("span", { class: "title" }, it.title),
          h("span", { class: "state" }, it.status),
          sims.length ? h("span", { class: "warn" }, "似すぎ：" + sims.map((x) => (x.a === it.no ? x.b : x.a) + "（" + x.reason + "）").join("、")) : null,
          it.status === "完了" ? h("button", { class: "ghost small", onclick: () => api.showItem(it.output) }, "表示") : null,
        );
      }),
    );
  };
  const setRunning = (on) => {
    run.running = on;
    startBtn.classList.toggle("hidden", on);
    stopBtn.classList.toggle("hidden", !on);
    closeBtn.disabled = on;
    request.disabled = pick.disabled = count.disabled = cutSel.disabled = on;
  };

  // 1 本ずつ書き出す（「完了」以外を順に）。止めたら、そこで終わる
  const renderAll = async () => {
    setRunning(true);
    openBtn.classList.remove("hidden");
    openBtn.onclick = () => api.showItem(run.dir + "/batch.json");
    const st = run.state;
    for (const it of st.items) {
      if (run.cancelled) break;
      if (it.status === "完了") continue;
      it.status = "書き出し中";
      run.current = `${it.no} 本目「${it.title}」`;
      drawList();
      try {
        const { out } = await renderProject(normalizeProject(it.project), { outputDir: run.dir, outputName: basename(it.output) }, {
          phase: (ph) => {
            run.current = `${it.no} 本目「${it.title}」 ${ph}`;
            drawList();
          },
          job: (j) => (run.jobId = j.id),
          progress: () => {},
          cancelled: () => run.cancelled,
        });
        it.status = "完了";
        it.output = out;
      } catch (e) {
        it.status = run.cancelled ? "待ち" : "失敗";
        if (!run.cancelled) addLog(`${it.no} 本目「${it.title}」に失敗しました: ${e.message}`);
      }
      await api.batch.save(run.dir, st);
      drawList();
    }
    run.current = "";
    if (!run.cancelled) {
      run.current = "似すぎていないか確かめています";
      drawList();
      try {
        st.similar = await api.batch.check(run.dir);
        addLog(st.similar.length ? `見た目が似すぎている組が ${st.similar.length} 組あります（一覧の「似すぎ」）。片方は投稿しないか、作り直してください` : "似すぎている組はありませんでした");
      } catch (e) {
        addLog("似すぎの確認に失敗しました: " + e.message);
      }
      run.current = "";
    }
    setRunning(false);
    drawList();
    toast(run.cancelled ? "止めました。続きは「まとめて作る」からいつでも再開できます" : "まとめて作り終わりました");
  };

  startBtn.addEventListener("click", async () => {
    const text = request.value.trim();
    const n = Math.max(1, Math.min(100, Math.floor(Number(count.value) || 0)));
    if (!text) return toast("作りたい動画を書いてください");
    if (!batchDraft.paths.length) return toast("素材を選んでください");
    if (!n) return toast("本数は 1〜100 で入れてください");
    if (!aiReady()) return toast(`${aiName()} のキーを「設定」で入れてください`, true);
    run = { running: true, cancelled: false };
    setRunning(true);
    resumeBox.replaceChildren();
    log.textContent = "";
    const off = api.batch.onLog(addLog);
    try {
      const k = Number(cutSel.value);
      const req = k ? `${text}\n\n（カットは ${k} 個にする）` : text;
      const r = await api.batch.plan({ request: req, paths: batchDraft.paths, customStyles: state.project.customStyles, count: n });
      run.dir = r.dir;
      run.state = r.state;
      drawList();
    } catch (e) {
      off();
      setRunning(false);
      run = null;
      return toast(e.message, true);
    }
    off();
    await renderAll();
  });
  stopBtn.addEventListener("click", () => {
    if (!run) return;
    run.cancelled = true;
    if (run.jobId) api.render.cancel(run.jobId);
    stopBtn.disabled = true;
    stopBtn.textContent = "止めています…";
  });

  // 前回止めたまとめて作るの続き
  try {
    const last = await api.batch.latest();
    if (last) {
      resumeBox.replaceChildren(
        h(
          "div",
          { class: "box" },
          h("div", {}, `前回のまとめて作るが ${last.total} 本中 ${last.left} 本残っています。`),
          h("div", { class: "muted small" }, String(last.request || "").split("\n")[0]),
          h(
            "button",
            {
              id: "btn-batch-resume",
              onclick: async () => {
                run = { running: true, cancelled: false, dir: last.dir, state: await api.batch.load(last.dir) };
                resumeBox.replaceChildren();
                drawList();
                await renderAll();
              },
            },
            "続きから書き出す",
          ),
        ),
      );
    }
  } catch {}

  modal.replaceChildren(
    h(
      "div",
      { class: "dialog wide" },
      h("h2", {}, "まとめて作る（1〜100 本）"),
      h("p", { class: "muted small" }, `同じ素材から、冒頭・並び・使う場所・通しタイトル・テロップ・BGM を変えたパターンを ${aiName()} に考えてもらい、順番に書き出します。中身が同じ・ほぼ同じになったものは自動でずらすか作り直し、書き出したあとは見た目が似すぎていないかも確かめます。`),
      resumeBox,
      h("div", { class: "field" }, h("label", { for: "batch-request" }, "作りたい動画"), request),
      h("div", { class: "field" }, h("label", {}, "素材"), pick, files),
      h("div", { class: "row" }, h("div", { class: "field" }, h("label", { for: "batch-count" }, "本数（1〜100）"), count), h("div", { class: "field" }, h("label", { for: "batch-cuts" }, "カット数"), cutSel)),
      h("p", { class: "muted small" }, "目安：1 本 40 秒ほどで書き出すので、100 本で 1 時間強。AI へは 5 本ずつまとめて頼みます。できた動画は output の「まとめて_日時」フォルダに、番号付きで入ります（一覧.csv 付き）。"),
      status,
      list,
      log,
      h("div", { class: "row", style: { marginTop: "12px" } }, openBtn, h("div", { class: "spacer" }), stopBtn, closeBtn, startBtn),
    ),
  );
  modal.classList.remove("hidden");
}

function openAuto() {
  const modal = document.getElementById("modal");
  let running = false;
  const close = () => {
    if (!running) modal.classList.add("hidden");
  };

  const request = h("textarea", {
    rows: 5,
    id: "auto-request",
    value: autoDraft.request,
    placeholder: "例：新しく買った腕時計の紹介。30秒くらいで、明るくテンポよく。最後は「買ってよかった！」で締める",
    oninput: (e) => (autoDraft.request = e.target.value),
  });
  const files = h("div", { class: "muted small", id: "auto-files", style: { marginTop: "6px" } });
  const renderFiles = () =>
    files.replaceChildren(autoDraft.paths.length ? autoDraft.paths.map(basename).join("、") : "まだ選んでいません");
  renderFiles();
  const pick = h("button", { id: "btn-auto-pick" }, "素材を選ぶ…（ファイルかフォルダ）");
  pick.addEventListener("click", async () => {
    try {
      const ps = await api.auto.pick();
      if (ps.length) {
        autoDraft.paths = ps;
        renderFiles();
      }
    } catch (e) {
      toast(e.message, true);
    }
  });

  const lib = state.library;
  const notes = [
    `素材から取り出した静止画を ${aiName()} に送り、映っているものを見てカット割り・テロップ・ナレーション・BGM・効果音を決めます。`,
    lib.bgm.length || lib.se.length
      ? `bgm・se フォルダの BGM ${lib.bgm.length} 曲・効果音 ${lib.se.length} 個から選びます（曲は名前で雰囲気を判断します）。`
      : "bgm・se フォルダが空なので、BGM と効果音なしで作ります（入れておくと AI が選びます）。",
    state.voicevox.ok ? "ナレーションは VOICEVOX で読み上げます。" : "VOICEVOX につながっていないので、ナレーションなしで作ります。",
    "できた動画は「8. レビューと修正」で確認でき、文章で直せます。今の内容は置き換わります（「設定を1つ前に戻す」で戻せます）。",
  ];

  const cutSel = h(
    "select",
    { id: "auto-cuts", disabled: false },
    h("option", { value: "" }, "おまかせ（3〜10）"),
    Array.from({ length: 10 }, (_, i) => h("option", { value: String(i + 1) }, `${i + 1} カット`)),
  );
  const log = h("div", { class: "log hidden", id: "auto-log" });
  const runBtn = h("button", { class: "primary", id: "btn-auto-run" }, "作る");
  const cancelBtn = h("button", { onclick: close }, "閉じる");
  runBtn.addEventListener("click", async () => {
    const text = request.value.trim();
    if (!text) return toast("作りたい動画を書いてください");
    if (!autoDraft.paths.length) return toast("素材を選んでください");
    const p = state.project;
    if (p.cuts.some((c) => c.media || c.telopText.trim() || c.narrationText.trim()) && !confirm("今の内容を、おまかせで作った内容に置き換えます。よろしいですか？")) return;

    running = true;
    runBtn.disabled = pick.disabled = cancelBtn.disabled = request.disabled = cutSel.disabled = true;
    runBtn.replaceChildren(h("span", { class: "spin" }), " 作っています…");
    log.classList.remove("hidden");
    log.textContent = "";
    const off = api.auto.onLog((m) => {
      log.textContent += m + "\n";
      log.scrollTop = log.scrollHeight;
    });
    try {
      const n = Number(cutSel.value);
      const req = n ? `${text}\n\n（カットは ${n} 個にする）` : text;
      const r = await api.auto.run({ request: req, paths: autoDraft.paths, customStyles: p.customStyles });
      state.undo.push(JSON.parse(JSON.stringify(p)));
      const next = normalizeProject(r.project);
      next.revisions = [{ instruction: "おまかせ: " + req, summary: r.summary, at: new Date().toISOString() }];
      state.project = next;
      state.render = null;
      changed();
      running = false;
      modal.classList.add("hidden");
      toast("構成ができました。動画を作ります");
      go(6);
      await generate();
    } catch (e) {
      running = false;
      runBtn.disabled = pick.disabled = cancelBtn.disabled = request.disabled = cutSel.disabled = false;
      runBtn.textContent = "作る";
      toast(e.message, true);
    } finally {
      off();
    }
  });

  modal.replaceChildren(
    h(
      "div",
      { class: "dialog" },
      h("h2", {}, "おまかせで作る"),
      h("div", { class: "field" }, h("label", { for: "auto-request" }, "作りたい動画"), request),
      h("div", { class: "field" }, h("label", { for: "auto-cuts" }, "カット数"), cutSel),
      h(
        "div",
        { class: "field" },
        h("label", {}, "素材"),
        h("div", { class: "row" }, pick, h("button", { class: "ghost", onclick: () => api.library.open("media") }, "素材フォルダを開く")),
        files,
      ),
      h("ul", { class: "muted small", style: { paddingLeft: "18px", lineHeight: "1.7" } }, notes.map((n) => h("li", {}, n))),
      log,
      h("div", { class: "row", style: { marginTop: "12px" } }, h("div", { class: "spacer" }), cancelBtn, runBtn),
    ),
  );
  modal.classList.remove("hidden");
  request.focus();
}

// ── 設定 ──────────────────────────────────────────────

function aiShort() {
  return (state.settings && state.settings.ai && state.settings.ai.short) || "AI";
}

/** AI を使える状態か（キーがある・接続先の URL がある・Claude はキーなしでも ant auth login で使えることがある） */
function aiReady() {
  const s = state.settings || {};
  const ai = s.ai || {};
  return Boolean(ai.hasKey || (ai.needsBaseUrl && s.compatibleBaseUrl) || ai.keyOptional);
}

function aiName() {
  return (state.settings && state.settings.ai && state.settings.ai.name) || "AI";
}

async function openSettings() {
  // AI が自動で選んだモデルなど、裏で変わった設定も見せるため、開くたびに読み直す
  try {
    state.settings = await api.settings.get();
  } catch {}
  const s = state.settings;
  const modal = document.getElementById("modal");
  const close = () => modal.classList.add("hidden");

  // AI ごとの入力中の値（切り替えても消えないように持っておく）
  const draft = {};
  for (const p of s.providers) draft[p.id] = { key: "", model: p.model || "", models: [], removeKey: false };
  let baseUrl = s.compatibleBaseUrl || "";
  let current = s.aiProvider;

  const providerSel = h("select", { id: "set-ai" }, s.providers.map((p) => h("option", { value: p.id, selected: p.id === current }, p.name)));
  const aiBox = h("div", { id: "set-ai-box" });

  const renderAi = () => {
    const p = s.providers.find((x) => x.id === current);
    const d = draft[p.id];
    const saved = p.hasKey && !d.removeKey;
    const key = h("input", {
      type: "password",
      id: "set-key",
      value: d.key,
      placeholder: saved ? "保存済み（変えるときだけ入力）" : p.keyOptional ? "なくても使えます" : "API キー",
      oninput: (e) => (d.key = e.target.value),
    });
    const listId = "models-" + p.id;
    const model = h("input", {
      type: "text",
      id: "set-model",
      list: listId,
      value: d.model,
      placeholder: p.id === "openai" || p.id === "gemini" ? "空ならおすすめを自動で選ぶ" : "モデル名",
      oninput: (e) => (d.model = e.target.value),
    });
    const datalist = h("datalist", { id: listId }, d.models.map((m) => h("option", { value: m })));
    const listBtn = h("button", { class: "small", id: "btn-list-models" }, "一覧を取得");
    const listMsg = h("div", { class: "muted small", style: { marginTop: "4px" } }, d.models.length ? `${d.models.length} 件。入力欄をクリックすると候補が出ます` : "");
    listBtn.addEventListener("click", async () => {
      listBtn.disabled = true;
      listMsg.textContent = "取得中…";
      try {
        d.models = await api.ai.models({ provider: p.id, apiKey: d.key, baseUrl });
        renderAi();
        toast(d.models.length ? `${p.short} につながりました（モデル ${d.models.length} 件）` : "モデルが見つかりませんでした");
      } catch (e) {
        listMsg.textContent = "";
        listBtn.disabled = false;
        toast(e.message, true);
      }
    });
    const base = p.needsBaseUrl
      ? h("div", { class: "field" }, h("label", {}, "接続先の URL"),
          h("input", { type: "text", id: "set-base", value: baseUrl, placeholder: "例：https://openrouter.ai/api/v1 ／ http://localhost:11434/v1", oninput: (e) => (baseUrl = e.target.value) }))
      : null;
    aiBox.replaceChildren(
      ...(base ? [base] : []),
      h("div", { class: "field" }, h("label", {}, `${p.short} の API キー`), key,
        h("div", { class: "muted small", style: { marginTop: "4px" } }, p.keyHelp, "キーは Mac のキーチェーンで暗号化して保存します。"),
        saved ? h("button", { class: "small", style: { marginTop: "6px" }, onclick: () => { d.removeKey = true; d.key = ""; renderAi(); } }, "保存したキーを削除") : null,
        d.removeKey ? h("div", { class: "muted small", style: { marginTop: "4px" } }, "「保存」を押すとキーを削除します") : null),
      h("div", { class: "field" }, h("label", {}, "モデル"), h("div", { class: "row" }, model, listBtn), datalist, listMsg),
    );
  };
  providerSel.addEventListener("change", () => {
    current = providerSel.value;
    renderAi();
  });
  renderAi();

  const vv = h("input", { type: "text", value: s.voicevoxUrl, id: "set-vv" });
  const lib = h("input", { type: "text", value: s.libraryDir, id: "set-lib", disabled: Boolean(s.portable) });
  const ff = h("input", { type: "text", value: s.ffmpegPath, placeholder: "空なら同梱の ffmpeg を使う", id: "set-ff" });
  modal.replaceChildren(
    h(
      "div",
      { class: "dialog" },
      h("h2", {}, "設定"),
      h("div", { class: "field" }, h("label", {}, "使う AI（テロップの出方づくりと、修正の指示）"), providerSel),
      aiBox,
      h("hr", {}),
      h("div", { class: "field" }, h("label", {}, "VOICEVOX の URL"), vv),
      h(
        "div",
        { class: "field" },
        h("label", {}, "ShortMaker フォルダ（素材・bgm・se・output が入る）"),
        s.portable
          ? [h("div", { class: "row" }, lib), h("div", { class: "muted small" }, "ShortMaker.app と同じフォルダを使っています。アプリとフォルダをまとめて移動・コピーできます。")]
          : h("div", { class: "row" }, lib, h("button", { class: "small", onclick: async () => { const d = await api.library.pickDir(); if (d) lib.value = d; } }, "選ぶ…")),
      ),
      h("div", { class: "field" }, h("label", {}, "ffmpeg の場所（ふつうは空のまま）"), ff),
      h(
        "div",
        { class: "row" },
        h("div", { class: "spacer" }),
        h("button", { onclick: close }, "キャンセル"),
        h("button", {
          class: "primary",
          id: "btn-save-settings",
          onclick: async () => {
            const patch = { voicevoxUrl: vv.value, libraryDir: lib.value, ffmpegPath: ff.value, aiProvider: current, compatibleBaseUrl: baseUrl, apiKeys: {}, models: {} };
            for (const [id, d] of Object.entries(draft)) {
              if (d.key.trim()) patch.apiKeys[id] = d.key.trim();
              else if (d.removeKey) patch.apiKeys[id] = "";
              patch.models[id] = d.model;
            }
            try {
              state.settings = await api.settings.set(patch);
              close();
              await Promise.all([loadLibrary(), loadVoices()]);
              renderSteps();
              renderPanel();
              toast("設定を保存しました");
            } catch (e) {
              toast(e.message, true);
            }
          },
        }, "保存"),
      ),
    ),
  );
  modal.classList.remove("hidden");
}

// ── 読み込み ──────────────────────────────────────────

async function loadLibrary() {
  try {
    state.library = await api.library.list();
  } catch (e) {
    toast("ShortMaker フォルダを読めません: " + e.message, true);
  }
}

async function loadVoices() {
  try {
    const r = await api.voices.list();
    state.voices = r.voices;
    state.voicevox = { ok: true, version: r.version, error: "" };
    if (state.project.narration.voiceId == null && r.voices.length) {
      state.project.narration.voiceId = r.voices[0].id;
      changed();
    }
  } catch (e) {
    state.voices = [];
    state.voicevox = { ok: false, version: "", error: e.message };
  }
}

async function init() {
  state.settings = await api.settings.get();
  state.project = normalizeProject(await api.project.load());
  await Promise.all([loadLibrary(), loadVoices()]);

  document.getElementById("btn-prev").onclick = () => go(state.step - 1);
  document.getElementById("btn-next").onclick = () => go(state.step + 1);
  document.getElementById("btn-settings").onclick = openSettings;
  document.getElementById("btn-auto").onclick = openAuto;
  document.getElementById("btn-batch").onclick = openBatch;
  document.getElementById("btn-new").onclick = () => {
    if (!confirm("今の内容を消して、新しく作り始めますか？（保存していない内容は消えます）")) return;
    const voice = state.project.narration.voiceId;
    state.project = newProject();
    state.project.narration.voiceId = voice;
    state.undo = [];
    state.render = null;
    changed();
    go(0);
  };
  document.getElementById("btn-save").onclick = async () => {
    try {
      const f = await api.project.export(state.project);
      if (f) toast("保存しました: " + f);
    } catch (e) {
      toast(e.message, true);
    }
  };
  document.getElementById("btn-open").onclick = async () => {
    try {
      const p = await api.project.import();
      if (!p) return;
      state.project = normalizeProject(p);
      state.undo = [];
      state.render = null;
      changed();
      go(0);
    } catch (e) {
      toast("開けませんでした: " + e.message, true);
    }
  };
  api.render.onLog((m) => {
    if (state.render) {
      state.render.log.push(m);
      updateGenStatus();
    }
  });
  api.render.onProgress((p) => {
    if (state.render) {
      state.render.progress = 0.4 + p * 0.6;
      updateGenStatus();
    }
  });
  renderSteps();
  renderPanel();
}

init().catch((e) => {
  document.body.textContent = "起動に失敗しました: " + e.message;
});
