// Claude を使う 2 か所:
//   1. テロップの出方を文章で指示 → 出方のスペック（telop.js の形式）を作る
//   2. できた動画への修正指示 → プロジェクトの設定をどう変えるかを返す
// どちらも構造化出力（JSON スキーマ）で受け取り、値は telop.js の normalizeSpec などで丸めてから使う。
const Anthropic = require("@anthropic-ai/sdk");
const TelopFX = require("../shared/telop.js");

const AnthropicClient = Anthropic.default || Anthropic;

function client(apiKey) {
  return apiKey ? new AnthropicClient({ apiKey }) : new AnthropicClient();
}

// ── スキーマ ───────────────────────────────────────────

const NUM = { type: "number" };
const STR = { type: "string" };
const BOOL = { type: "boolean" };

function obj(properties) {
  return { type: "object", additionalProperties: false, required: Object.keys(properties), properties };
}

const SPEC_SCHEMA = obj({
  unit: { type: "string", enum: ["line", "char"] },
  stagger: NUM,
  duration: NUM,
  easing: { type: "string", enum: TelopFX.EASINGS },
  from: obj({ opacity: NUM, x: NUM, y: NUM, scale: NUM, rotate: NUM, blur: NUM }),
  emphasis: obj({ type: { type: "string", enum: TelopFX.EMPHASIS }, amount: NUM }),
  exit: obj({ type: { type: "string", enum: TelopFX.EXITS }, duration: NUM }),
  box: obj({ enabled: BOOL, color: STR, opacity: NUM, grow: BOOL }),
  style: obj({
    color: STR,
    strokeColor: STR,
    strokeWidth: NUM,
    fontScale: NUM,
    position: { type: "string", enum: TelopFX.POSITIONS },
    shadow: BOOL,
  }),
});

const SPEC_GUIDE = `テロップの出方は次の JSON で表す（画面は 1080×1920 の縦動画、座標の単位は px）。
- unit: "line" ならテロップ全体がまとめて動く。"char" なら一文字ずつ順に動く
- stagger: unit が "char" のとき、次の文字が動き出すまでの秒（0〜0.5）
- duration: 1 単位（全体または一文字）の登場にかける秒（0.01〜3）。0.01 にすると瞬間的に出る
- easing: 動きの緩急。linear / easeOut（なめらかに止まる）/ easeInOut / back（少し行き過ぎて戻る）/ elastic（びよんと弾む）/ bounce（床で跳ねる）
- from: 登場前の状態。ここから通常の状態へ動く
  - opacity: 0〜1（0 なら透明から現れる）
  - x, y: 通常の位置からのずれ（px。y はプラスで下）。例: 下から出すなら y=80、左から出すなら x=-300
  - scale: 大きさの倍率（1 が通常。0.3 なら小さい所から、2 なら大きい所から）
  - rotate: 回転角度（度）
  - blur: ぼかしの強さ（px、0〜60）
- emphasis: 登場し終えた後の動き。none / shake（揺れて止まる。amount は揺れ幅 px）/ pulse（ゆっくり脈打つ。amount 10〜30 程度）/ float（ふわふわ上下。amount は振れ幅 px）
- exit: カットの終わりの消え方。none / fade / slideDown / zoomOut。duration は消えるのにかける秒
- box: 文字の後ろの帯。enabled、color（#rrggbb）、opacity（0〜1）、grow（true なら帯が左から伸びてから文字が出る）
- style: color（文字色 #rrggbb）、strokeColor（フチの色）、strokeWidth（フチの太さ 0〜30、0 でフチなし）、fontScale（文字の大きさ 0.4〜2.5、1 が標準）、position（bottom / center / top）、shadow（影）`;

// ── 共通の呼び出し ─────────────────────────────────────

async function ask(apiKey, { system, user, schema, model }) {
  let res;
  try {
    res = await client(apiKey).beta.messages.create({
      model: model || "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema } },
      system,
      messages: [{ role: "user", content: user }],
    });
  } catch (e) {
    throw new Error(explain(e));
  }
  if (res.stop_reason === "refusal") {
    throw new Error("Claude がこの指示には応じられないと判断しました。言い方を変えて試してください");
  }
  if (res.stop_reason === "max_tokens") throw new Error("Claude の返答が途中で切れました。もう一度試してください");
  const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Claude の返答を読み取れませんでした。もう一度試してください");
  }
}

function explain(e) {
  const A = AnthropicClient;
  if (e instanceof A.AuthenticationError) return "Claude の API キーが正しくありません（設定で確認してください）";
  if (e instanceof A.PermissionDeniedError) return "この API キーでは Claude を使えません（権限がありません）";
  if (e instanceof A.RateLimitError) return "Claude の利用上限に達しました。少し待ってから試してください";
  if (e instanceof A.BadRequestError) return "Claude へのリクエストが受け付けられませんでした: " + e.message;
  if (e instanceof A.APIConnectionError) return "Claude につながりません。ネットワークを確認してください";
  if (e instanceof A.APIError) return `Claude でエラーが起きました（${e.status}）: ${e.message}`;
  if (/authentication|api key|apiKey/i.test(String(e && e.message))) {
    return "Claude の API キーが設定されていません。右上の「設定」で入れるか、ターミナルで ant auth login を実行してください";
  }
  return String((e && e.message) || e);
}

// ── 1. テロップの出方を作る ─────────────────────────────

async function makeTelopStyle(apiKey, { instruction, sampleText, model }) {
  const schema = obj({ name: STR, spec: SPEC_SCHEMA });
  const system = `あなたはショート動画のテロップのモーションデザイナーです。
ユーザーの指示に合うテロップの出方を 1 つ作ります。

${SPEC_GUIDE}

参考に、用意済みの出方の例を示す:
${TelopFX.PRESETS.map((p) => `- ${p.name}: ${JSON.stringify(p.spec)}`).join("\n")}

name は、その出方を一覧で見分けるための短い日本語の名前（12 文字以内）にする。
指示にない項目は、見やすく自然な値にする（白い文字に黒いフチ、下寄せが標準）。`;
  const user = `テロップの例文: 「${sampleText || "テロップ"}」\n\n出方の指示: ${instruction}`;
  const out = await ask(apiKey, { system, user, schema, model });
  return { name: String(out.name || "カスタム").slice(0, 20), spec: TelopFX.normalizeSpec(out.spec) };
}

// ── 2. 修正指示をプロジェクトに反映する ──────────────────

const NULLABLE_STR = { anyOf: [STR, { type: "null" }] };
const NULLABLE_INT = { anyOf: [{ type: "integer" }, { type: "null" }] };

const REVISION_SCHEMA = obj({
  summary: STR,
  cuts: {
    type: "array",
    items: obj({
      index: { type: "integer" },
      telopText: STR,
      telopStyle: STR,
      narrationText: STR,
      voiceId: NULLABLE_INT,
      se: NULLABLE_STR,
      seOffset: NUM,
      durationMode: { type: "string", enum: ["auto", "manual"] },
      duration: NUM,
      keepAudio: BOOL,
      audioVolume: NUM,
      trimStart: NUM,
    }),
  },
  bgm: NULLABLE_STR,
  bgmVolume: NUM,
  voiceId: NULLABLE_INT,
  narrationSpeed: NUM,
  seVolume: NUM,
  newStyles: {
    type: "array",
    items: obj({ key: STR, name: STR, spec: SPEC_SCHEMA }),
  },
});

/**
 * project: 画面の状態, catalog: { bgm:[{name,file}], se:[{name,file}], voices:[{id,name}] }
 * 返り値: { summary, project（変更後） }
 */
async function revise(apiKey, { project, instruction, catalog, model }) {
  const bgmByFile = new Map((catalog.bgm || []).map((b) => [b.file, b.name]));
  const seByFile = new Map((catalog.se || []).map((s) => [s.file, s.name]));
  const styles = [
    ...TelopFX.PRESETS.map((p) => ({ id: p.id, name: p.name })),
    ...(project.customStyles || []).map((c) => ({ id: "custom:" + c.id, name: c.name })),
  ];

  const current = {
    cuts: project.cuts.map((c, i) => ({
      index: i,
      media: c.media ? `${c.media.type === "image" ? "写真" : "動画"}「${c.media.name || ""}」` : "未選択",
      telopText: c.telopText || "",
      telopStyle: c.telopStyle,
      narrationText: c.narrationText || "",
      voiceId: c.voiceId ?? null,
      se: c.se && c.se.file ? seByFile.get(c.se.file) || null : null,
      seOffset: (c.se && c.se.offset) || 0,
      durationMode: c.durationMode || "auto",
      duration: c.duration || 3,
      keepAudio: Boolean(c.keepAudio),
      audioVolume: c.audioVolume ?? 1,
      trimStart: c.trimStart || 0,
    })),
    bgm: project.bgm && project.bgm.file ? bgmByFile.get(project.bgm.file) || null : null,
    bgmVolume: (project.bgm && project.bgm.volume) ?? 0.25,
    voiceId: project.narration && project.narration.voiceId != null ? project.narration.voiceId : null,
    narrationSpeed: (project.narration && project.narration.speed) || 1,
    seVolume: project.seVolume ?? 0.8,
  };

  const system = `あなたはショート動画の編集アシスタントです。
ユーザーは縦型ショート動画をカットごとの設定から自動で作っています。できた動画を見たユーザーの修正指示に従って、設定を書き換えてください。

返す JSON のルール:
- cuts はすべてのカットを、今と同じ順番・同じ数で返す（カットの追加・削除・並べ替えはできない）。変えない項目は今の値のまま返す
- telopStyle は「使えるテロップの出方」の id のどれか。用意された出方で足りないときだけ newStyles に新しい出方を作り、telopStyle に "new:<key>" と書く
- se・bgm は「使える効果音」「使える BGM」の名前のどれか、または null（なし）。一覧にない名前は書かない
- voiceId は「使える声」の id。カットの voiceId が null なら全体の声（voiceId）を使う
- durationMode が "auto" ならカットの長さはナレーションに合わせて自動で決まる。秒数を指定したいときは "manual" と duration（秒）
- seOffset はカットの頭から効果音を鳴らすまでの秒
- bgmVolume・seVolume・audioVolume は音量（1 が等倍。BGM は 0.1〜0.4 くらいが普通）。narrationSpeed は読み上げの速さ（0.5〜2、1 が標準）
- trimStart は動画のどこから使うか（秒）、keepAudio は動画の元の音を使うか
- summary には、何をどう変えたかを日本語で短く箇条書きにする。指示のうち、この設定ではできないこと（映像そのものの加工など）があれば、それも書く

${SPEC_GUIDE}`;

  const user = `## 今の設定
${JSON.stringify(current, null, 1)}

## 使えるテロップの出方
${styles.map((s) => `- ${s.id}: ${s.name}`).join("\n")}

## 使える BGM
${(catalog.bgm || []).map((b) => `- ${b.name}`).join("\n") || "（なし）"}

## 使える効果音
${(catalog.se || []).map((s) => `- ${s.name}`).join("\n") || "（なし）"}

## 使える声
${(catalog.voices || []).map((v) => `- ${v.id}: ${v.name}`).join("\n") || "（VOICEVOX につながっていないため不明。voiceId は今の値のまま）"}

## 修正指示
${instruction}`;

  const out = await ask(apiKey, { system, user, schema: REVISION_SCHEMA, model });
  return { summary: String(out.summary || ""), project: applyRevision(project, out, catalog) };
}

/** Claude の返答を、値を確かめながらプロジェクトに当てる（元の project は変えない） */
function applyRevision(project, out, catalog) {
  const p = JSON.parse(JSON.stringify(project));
  const bgmByName = new Map((catalog.bgm || []).map((b) => [b.name, b.file]));
  const seByName = new Map((catalog.se || []).map((s) => [s.name, s.file]));
  const voiceIds = new Set((catalog.voices || []).map((v) => v.id));
  const validVoice = (v) => v === null || voiceIds.size === 0 || voiceIds.has(v);
  const num = (v, def, lo, hi) => (typeof v === "number" && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def);

  // 新しい出方
  const keyToId = new Map();
  p.customStyles = p.customStyles || [];
  for (const ns of out.newStyles || []) {
    const id = "ai" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    p.customStyles.push({ id, name: String(ns.name || "AI の出方").slice(0, 20), instruction: "(修正指示から作成)", spec: TelopFX.normalizeSpec(ns.spec) });
    keyToId.set(String(ns.key), "custom:" + id);
  }
  const styleIds = new Set([...TelopFX.PRESETS.map((s) => s.id), ...p.customStyles.map((c) => "custom:" + c.id)]);

  for (const oc of out.cuts || []) {
    const c = p.cuts[oc.index];
    if (!c) continue;
    if (typeof oc.telopText === "string") c.telopText = oc.telopText;
    let st = oc.telopStyle;
    if (typeof st === "string" && st.startsWith("new:")) st = keyToId.get(st.slice(4)) || c.telopStyle;
    if (styleIds.has(st)) c.telopStyle = st;
    if (typeof oc.narrationText === "string") c.narrationText = oc.narrationText;
    if (validVoice(oc.voiceId)) c.voiceId = oc.voiceId;
    if (oc.se === null) c.se = { file: null, offset: 0 };
    else if (seByName.has(oc.se)) c.se = { file: seByName.get(oc.se), offset: num(oc.seOffset, 0, 0, 30) };
    if (c.se && c.se.file) c.se.offset = num(oc.seOffset, c.se.offset || 0, 0, 30);
    if (oc.durationMode === "auto" || oc.durationMode === "manual") c.durationMode = oc.durationMode;
    c.duration = num(oc.duration, c.duration || 3, 0.5, 60);
    if (typeof oc.keepAudio === "boolean") c.keepAudio = oc.keepAudio;
    c.audioVolume = num(oc.audioVolume, c.audioVolume ?? 1, 0, 2);
    c.trimStart = num(oc.trimStart, c.trimStart || 0, 0, 36000);
  }

  p.bgm = p.bgm || { file: null, volume: 0.25 };
  if (out.bgm === null) p.bgm.file = null;
  else if (bgmByName.has(out.bgm)) p.bgm.file = bgmByName.get(out.bgm);
  p.bgm.volume = num(out.bgmVolume, p.bgm.volume ?? 0.25, 0, 1.5);
  p.narration = p.narration || {};
  if (out.voiceId !== null && validVoice(out.voiceId)) p.narration.voiceId = out.voiceId;
  p.narration.speed = num(out.narrationSpeed, p.narration.speed || 1, 0.5, 2);
  p.seVolume = num(out.seVolume, p.seVolume ?? 0.8, 0, 2);
  return p;
}

module.exports = { makeTelopStyle, revise, applyRevision, SPEC_SCHEMA, REVISION_SCHEMA };
