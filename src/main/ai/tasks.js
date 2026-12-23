// AI を使う 3 か所（どの AI でも同じ）:
//   1. テロップの出方を文章で指示 → 出方のスペック（telop.js の形式）を作る
//   2. できた動画への修正指示 → プロジェクトの設定をどう変えるかを返す
//   3. おまかせ（全自動）：作りたい動画 + 素材の静止画 → プロジェクトをまるごと作る
// どれも JSON スキーマで形を指定して受け取り、値は telop.js の normalizeSpec などで丸めてから使う。
// 実際の呼び出しは ai/index.js の askJSON が、設定で選ばれた AI（Claude / ChatGPT / Gemini / 互換）に振り分ける。
const TelopFX = require("../../shared/telop.js");
const ai = require("./index.js");

// ── スキーマ ───────────────────────────────────────────

const NUM = { type: "number" };
const STR = { type: "string" };
const BOOL = { type: "boolean" };

function obj(properties) {
  return { type: "object", additionalProperties: false, required: Object.keys(properties), properties };
}

const SPEC_SCHEMA = obj({
  unit: { type: "string", enum: TelopFX.UNITS },
  wordMode: { type: "string", enum: TelopFX.WORD_MODES },
  stagger: NUM,
  duration: NUM,
  easing: { type: "string", enum: TelopFX.EASINGS },
  from: obj({ opacity: NUM, x: NUM, y: NUM, scale: NUM, rotate: NUM, blur: NUM }),
  emphasis: obj({ type: { type: "string", enum: TelopFX.EMPHASIS }, amount: NUM }),
  exit: obj({ type: { type: "string", enum: TelopFX.EXITS }, duration: NUM }),
  box: obj({ enabled: BOOL, color: STR, opacity: NUM, grow: BOOL, radius: NUM, borderColor: STR, borderWidth: NUM, shape: { type: "string", enum: TelopFX.BOX_SHAPES }, skew: NUM }),
  style: obj({
    color: STR,
    color2: STR,
    strokeColor: STR,
    strokeWidth: NUM,
    outerStrokeColor: STR,
    outerStrokeWidth: NUM,
    fontScale: NUM,
    font: { type: "string", enum: TelopFX.FONT_NAMES },
    position: { type: "string", enum: TelopFX.POSITIONS },
    shadow: BOOL,
    activeColor: STR,
    activeScale: NUM,
    glowColor: STR,
    glowSize: NUM,
    accentColor: STR,
    accentScale: NUM,
    subColor: STR,
    badgeColor: STR,
  }),
});

const SPEC_GUIDE = `テロップの出方は次の JSON で表す（画面は 1080×1920 の縦動画、座標の単位は px）。
- unit: "line" ならテロップ全体がまとめて動く。"char" なら一文字ずつ順に動く。
  "word" なら言葉ごと（「今日は / これを / 紹介します」）に、ナレーションのしゃべりに合わせて動く（TikTok の字幕の定番）
- wordMode: unit が "word" のとき。"pop" は言葉が順に出てくる。"karaoke" は全部出しておいて、今しゃべっている言葉だけ activeColor で少し大きくする
- stagger: unit が "char" のとき、次の文字が動き出すまでの秒（0〜0.5）。"word" でナレーションが無いときは、次の言葉までの秒
- duration: 1 単位（全体または一文字）の登場にかける秒（0.01〜3）。0.01 にすると瞬間的に出る
- easing: 動きの緩急。linear / easeOut（なめらかに止まる）/ easeInOut / back（少し行き過ぎて戻る）/ elastic（びよんと弾む）/ bounce（床で跳ねる）
- from: 登場前の状態。ここから通常の状態へ動く
  - opacity: 0〜1（0 なら透明から現れる）
  - x, y: 通常の位置からのずれ（px。y はプラスで下）。例: 下から出すなら y=80、左から出すなら x=-300
  - scale: 大きさの倍率（1 が通常。0.3 なら小さい所から、2 なら大きい所から）
  - rotate: 回転角度（度）
  - blur: ぼかしの強さ（px、0〜60）
- emphasis: 登場し終えた後の動き。none / shake（揺れて止まる。amount は揺れ幅 px）/ pulse（ゆっくり脈打つ。amount 10〜30 程度）/ float（ふわふわ上下。amount は振れ幅 px）/ blink（点滅。セールや「残りわずか」向け。amount は使わない）
- exit: カットの終わりの消え方。none / fade / slideDown / zoomOut。duration は消えるのにかける秒
- box: 文字の後ろの帯・札。enabled、color（#rrggbb）、opacity（0〜1）、grow（true なら帯が左から伸びてから文字が出る）、
  radius（角の丸み 0〜1。0.5 以上でほぼ丸い端）、borderColor（枠線の色）、borderWidth（枠線の太さ 0〜20、0 で枠なし）、
  shape（rect / bubble。bubble は下に吹き出しのしっぽが付く。口コミやセリフ向け）、skew（帯を斜めにする角度 -30〜30。セール帯なら -14 くらい）
- style: color（文字色 #rrggbb）、color2（文字の下側の色。上の color から下へ変わるグラデーション。"" ならなし）、
  strokeColor（フチの色）、strokeWidth（フチの太さ 0〜30、0 でフチなし）、outerStrokeColor・outerStrokeWidth（フチのさらに外側のフチ。二重フチ。0 でなし）、
  fontScale（文字の大きさ 0.4〜2.5、1 が標準）、font（gothic: ゴシック / mincho: 明朝。高級感 / maru: 丸ゴシック。かわいい）、
  position（bottom / center / top）、shadow（影）、glowColor・glowSize（光る文字。ネオン風。glowSize 0〜60、0 で光らない）、
  activeColor・activeScale（wordMode が karaoke のとき、今しゃべっている言葉の色と大きさ 1〜1.6）、
  position の header は画面のいちばん上（通しタイトル向け）、
  accentColor・accentScale（**強調** の文字の色と大きさの倍率 1〜2.5）、subColor（~~打ち消し~~ の文字の色。"" なら color と同じ）、badgeColor（[バッジ] の札の色）

テロップの文言の中では次の飾りが使える（値段や割引を見せるとき。TikTok Shop の商品紹介のような見せ方）:
- **259** … 強調。accentColor の色で accentScale 倍の大きさ。値段の数字など
- ~~3,518円~~ … 打ち消し。小さく打ち消し線つき。元の値段など
- [-93%] … バッジ。badgeColor の札に白い文字。割引率や「TikTok限定」など
例: "~~3,518円~~ [-93%]\n**259**円"`;

// ── 1. テロップの出方を作る ─────────────────────────────

/** cfg: { provider, apiKey, model, baseUrl }, onModelPicked: モデルを自動で選んだときに呼ばれる */
async function makeTelopStyle(cfg, { instruction, sampleText }, onModelPicked) {
  const schema = obj({ name: STR, spec: SPEC_SCHEMA });
  const system = `あなたはショート動画のテロップのモーションデザイナーです。
ユーザーの指示に合うテロップの出方を 1 つ作ります。

${SPEC_GUIDE}

参考に、用意済みの出方の例を示す:
${TelopFX.PRESETS.map((p) => `- ${p.name}: ${JSON.stringify(p.spec)}`).join("\n")}

name は、その出方を一覧で見分けるための短い日本語の名前（12 文字以内）にする。
指示にない項目は、見やすく自然な値にする（白い文字に黒いフチ、下寄せが標準）。`;
  const user = `テロップの例文: 「${sampleText || "テロップ"}」\n\n出方の指示: ${instruction}`;
  const out = await ai.askJSON(cfg, { system, user, schema, schemaName: "telop_style" }, onModelPicked);
  return { name: String(out.name || "カスタム").slice(0, 20), spec: TelopFX.normalizeSpec(out.spec) };
}

// ── 2. 修正指示をプロジェクトに反映する ──────────────────

const NULLABLE_STR = { anyOf: [STR, { type: "null" }] };
const EFFECT = { type: "string", enum: TelopFX.EFFECT_IDS };
const EFFECT_GUIDE = `- effect はカットの画面演出（テロップの下に重ねる）。${TelopFX.EFFECTS.map((e) => e.id + (e.hint ? `（${e.name}：${e.hint}）` : "（なし）")).join(" / ")}。
  使いすぎない（全体で 0〜3 か所。山場や強調したいカットだけ）`;
const NULLABLE_INT = { anyOf: [{ type: "integer" }, { type: "null" }] };

const REVISION_SCHEMA = obj({
  summary: STR,
  cuts: {
    type: "array",
    items: obj({
      index: { type: "integer" },
      telopText: STR,
      telopStyle: STR,
      effect: EFFECT,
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
  hookText: STR,
  hookStyle: STR,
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
async function revise(cfg, { project, instruction, catalog }, onModelPicked) {
  const bgmByFile = new Map((catalog.bgm || []).map((b) => [b.file, b.name]));
  const seByFile = new Map((catalog.se || []).map((s) => [s.file, s.name]));
  const styles = [
    ...TelopFX.PRESETS.map((p) => ({ id: p.id, name: p.name + (p.sample ? `（値段・割引向け。文言の例: ${JSON.stringify(p.sample)}）` : "") })),
    ...(project.customStyles || []).map((c) => ({ id: "custom:" + c.id, name: c.name })),
  ];

  const current = {
    cuts: project.cuts.map((c, i) => ({
      index: i,
      media: c.media ? `${c.media.type === "image" ? "写真" : "動画"}「${c.media.name || ""}」` : "未選択",
      telopText: c.telopText || "",
      telopStyle: c.telopStyle,
      effect: (c.effect && c.effect.type) || "none",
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
    hookText: (project.hook && project.hook.text) || "",
    hookStyle: (project.hook && project.hook.style) || "hookBlack",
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
- telopText を書き換えるときは 2 行まで、1 行は全角 ${TelopFX.LINE_CHARS} 文字まで（英数字は 2 文字で全角 1 文字ぶん）。意味の切れ目で \\n を入れて改行する
- telopStyle は「使えるテロップの出方」の id のどれか。用意された出方で足りないときだけ newStyles に新しい出方を作り、telopStyle に "new:<key>" と書く
- hookText は通しタイトル（動画の最初から最後まで画面のいちばん上に出す見出し）。最初の 1 秒で「何の動画か」と「続きを見る理由」が伝わる言葉
  （例：「**乾燥肌**の人は\\n絶対見て」「買ってよかった\\nコスメ3選」）。1 行は全角 9 文字まで・2 行まで。いらなければ空文字。
  hookStyle はその出方の id（ふだんは hookBlack・hookYellow・hookRed のどれか）
- ナレーションがあるカットで TikTok らしくしたいときは、telopStyle に wordPop（しゃべりに合わせて言葉が順に出る）か karaoke（今しゃべっている言葉だけ黄色）が合う。
  そのときテロップはナレーションとほぼ同じ文にする
- 商品紹介の最後のカットは effect に ctaBuy（「購入はこちらから」と左下の商品リンクへの矢印、真ん中に「チェックしてみてね♡」）が合う。そのカットのテロップは空か短く（下や真ん中のテロップは自動で上に寄せる）
- se・bgm は「使える効果音」「使える BGM」の名前のどれか、または null（なし）。一覧にない名前は書かない
- voiceId は「使える声」の id。カットの voiceId が null なら全体の声（voiceId）を使う
- durationMode が "auto" ならカットの長さはナレーションに合わせて自動で決まる。秒数を指定したいときは "manual" と duration（秒）
- seOffset はカットの頭から効果音を鳴らすまでの秒
${EFFECT_GUIDE}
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

  const out = await ai.askJSON(cfg, { system, user, schema: REVISION_SCHEMA, schemaName: "revision" }, onModelPicked);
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
    if (TelopFX.EFFECT_IDS.includes(oc.effect)) c.effect = { type: oc.effect, color: (c.effect && c.effect.type === oc.effect && c.effect.color) || "" };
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

  p.hook = Object.assign({ text: "", style: "hookBlack" }, p.hook || {});
  if (typeof out.hookText === "string") p.hook.text = out.hookText.replace(/\\n/g, "\n").slice(0, 60);
  if (typeof out.hookStyle === "string") {
    let hs = out.hookStyle;
    if (hs.startsWith("new:")) hs = keyToId.get(hs.slice(4)) || p.hook.style;
    if (styleIds.has(hs)) p.hook.style = hs;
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

// ── 3. おまかせ（全自動）：やりたいことと素材から、プロジェクトをまるごと作る ──

const AUTO_SCHEMA = obj({
  summary: STR,
  cuts: {
    type: "array",
    items: obj({
      material: { type: "integer" },
      trimStart: NUM,
      telopText: STR,
      telopStyle: STR,
      effect: EFFECT,
      narrationText: STR,
      voiceId: NULLABLE_INT,
      se: NULLABLE_STR,
      seOffset: NUM,
      durationMode: { type: "string", enum: ["auto", "manual"] },
      duration: NUM,
      keepAudio: BOOL,
      audioVolume: NUM,
    }),
  },
  hookText: STR,
  hookStyle: STR,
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

const MAX_CUTS = 10; // おまかせで作るカットの上限（手で作るときは 40 まで）

/**
 * request: やりたいこと（文章）, materials: auto.js の describe() の結果,
 * catalog: { bgm, se, voices }, customStyles: 今ある自作の出方（新しいプロジェクトでも使えるように引き継ぐ）
 * 返り値: { summary, project }
 */
async function autoPlan(cfg, { request, materials, catalog, customStyles = [] }, onModelPicked) {
  const { system, user, images } = autoPrompt({ request, materials, catalog, customStyles });
  const out = await ai.askJSON(cfg, { system, user, images, schema: AUTO_SCHEMA, schemaName: "auto_plan" }, onModelPicked);
  return { summary: String(out.summary || ""), project: buildAutoProject(out, materials, catalog, customStyles) };
}

/** おまかせ・まとめて作る で共通の、指示・素材一覧・静止画 */
function autoPrompt({ request, materials, catalog, customStyles = [] }) {
  if (!materials || !materials.length) throw new Error("素材がありません");
  const voices = catalog.voices || [];
  const styles = [
    ...TelopFX.PRESETS.map((p) => ({ id: p.id, name: p.name + (p.sample ? `（値段・割引向け。文言の例: ${JSON.stringify(p.sample)}）` : "") })),
    ...customStyles.map((c) => ({ id: "custom:" + c.id, name: c.name })),
  ];

  const system = `あなたはショート動画の編集者です。ユーザーの「作りたい動画」と手元の素材から、縦型ショート動画（1080×1920）の構成をまるごと決めます。
素材ごとに中身がわかる静止画を付けます（動画は何秒あたりのコマかをラベルに書いてある）。映っているものをよく見て、内容に合ったカット割りとテロップにしてください。

返す JSON のルール:
- cuts は動画の頭から順に並べたカット。material は使う素材の番号（素材一覧の番号）。合わない素材は使わなくてよい。長い動画は trimStart を変えて何回使ってもよい
- 長さの指定がなければ、全体で 15〜35 秒、カットは素材と内容に合わせて 3〜10 個にする（カット数の指定があればそれに従う。最大 10）。1 カットは 1.5〜5 秒
- trimStart は動画のどこから使うか（秒）。そのカットの長さ分が素材の中に収まるようにする。写真は 0
- telopText はそのカットのテロップ。短く、2 行まで。1 行は全角 ${TelopFX.LINE_CHARS} 文字まで（英数字は 2 文字で全角 1 文字ぶん。fontScale を大きくした出方ならその分減らす）。
  入りきらないと途中で折り返されて読みにくいので、意味の切れ目で \\n を入れて改行する。要らないカットは空文字
- telopStyle は「使えるテロップの出方」の id。合うものが無いときだけ newStyles に作り、telopStyle に "new:<key>" と書く。全カットばらばらにせず、統一感を出す（強調したいカットだけ変える）
- hookText は通しタイトル（動画の最初から最後まで画面のいちばん上に出す見出し）。最初の 1 秒で「何の動画か」と「続きを見る理由」が伝わる言葉
  （例：「**乾燥肌**の人は\\n絶対見て」「買ってよかった\\nコスメ3選」）。1 行は全角 9 文字まで・2 行まで。いらなければ空文字。
  hookStyle はその出方の id（ふだんは hookBlack・hookYellow・hookRed のどれか）
- ナレーションがあるカットで TikTok らしくしたいときは、telopStyle に wordPop（しゃべりに合わせて言葉が順に出る）か karaoke（今しゃべっている言葉だけ黄色）が合う。
  そのときテロップはナレーションとほぼ同じ文にする
- 商品紹介の最後のカットは effect に ctaBuy（「購入はこちらから」と左下の商品リンクへの矢印、真ん中に「チェックしてみてね♡」）が合う。そのカットのテロップは空か短く（下や真ん中のテロップは自動で上に寄せる）
- narrationText は読み上げる文（話し言葉で、1 カット 1〜2 文）。${voices.length ? "要らないカットは空文字" : "いまは VOICEVOX につながっていないので、すべて空文字にする"}
- durationMode: ナレーションがあるカットは "auto"（読み終わる長さになる）。ないカットは "manual" にして duration（秒）を決める
- keepAudio は、素材の元の音（話し声や環境音）を聞かせたいときだけ true。audioVolume は元の音の音量（1 が等倍）
- bgm は「使える BGM」の名前か null。曲の名前から雰囲気が合うものを選ぶ。bgmVolume はナレーションがあれば 0.15〜0.25、なければ 0.3〜0.5
- se は「使える効果音」の名前か null。使いすぎない（全体で 0〜3 か所）。seOffset はカットの頭から鳴らすまでの秒
${EFFECT_GUIDE}
- voiceId は全体の声（「使える声」の id）。カットの voiceId は、そのカットだけ声を変えたいときだけ入れ、ふだんは null
- narrationSpeed は 0.8〜1.3、seVolume は 0.5〜1
- summary には、どんな構成にしたか（カットごとに、使った素材と狙い）を日本語で短く箇条書きにする。素材だけではできないこと（素材に無い映像など）を頼まれたら、それも書く

${SPEC_GUIDE}`;

  const user = `## 作りたい動画
${request}

## 素材一覧
${materials.map((m) => `- ${m.index}: ${m.type === "image" ? "写真" : `動画 ${m.duration.toFixed(1)}秒・${m.hasAudio ? "音あり" : "音なし"}`}「${m.name}」`).join("\n")}

## 使えるテロップの出方
${styles.map((s) => `- ${s.id}: ${s.name}`).join("\n")}

## 使える BGM
${(catalog.bgm || []).map((b) => `- ${b.name}`).join("\n") || "（なし。bgm は null にする）"}

## 使える効果音
${(catalog.se || []).map((s) => `- ${s.name}`).join("\n") || "（なし。se は null にする）"}

## 使える声
${voices.map((v) => `- ${v.id}: ${v.name}`).join("\n") || "（なし。voiceId は null にする）"}`;

  const images = materials.flatMap((m) =>
    m.thumbs.map((th) => ({
      label: m.type === "image" ? `素材 ${m.index}（写真）` : `素材 ${m.index}（${th.t.toFixed(1)}秒あたり）`,
      mime: "image/jpeg",
      base64: th.base64,
    })),
  );
  return { system, user, images };
}

// ── まとめて作る（1〜100 本） ──────────────────────────────

const BATCH_SIZE = 5; // 1 回の問い合わせで考えてもらう本数
const BATCH_SCHEMA = obj({
  variants: { type: "array", items: obj({ title: STR, ...AUTO_SCHEMA.properties }) },
});

/**
 * 同じ素材から count 本のパターンを考える。BATCH_SIZE 本ずつ頼み、作ったパターンの要約を渡して、かぶらないようにさせる。
 * 返ってきたパターンも中身の指紋（batch.js）で比べ、同じ・同じに近ければ使う場所・並び・BGM をずらし、それでも同じなら捨てて頼み直す。
 * onProgress(message)。返り値: [{ title, summary, project, changed }]（count 本。足りなければその数）
 */
async function batchPlan(cfg, { request, materials, catalog, customStyles = [], count }, onModelPicked, onProgress = () => {}) {
  const batch = require("../batch.js");
  const n = Math.max(1, Math.min(100, Math.floor(Number(count) || 1)));
  const { system, user, images } = autoPrompt({ request, materials, catalog, customStyles });
  const mats = materials.map((m) => ({ file: m.file, type: m.type, duration: m.duration }));
  const out = [];
  const sigs = [];
  let tries = 0;
  const maxTries = Math.ceil(n / BATCH_SIZE) * 2 + 2;
  while (out.length < n && tries < maxTries) {
    tries++;
    const k = Math.min(BATCH_SIZE, n - out.length);
    const recent = out.slice(-30);
    const extra = `

## まとめて作る
- variants に、ちょうど ${k} 本のパターンを入れる。どれも上のルールどおりの 1 本の動画（cuts・hookText・bgm など）
- 同じ素材から、見た人が「別の動画」と感じるくらい違うパターンにする。少なくとも次のうち 3 つ以上を毎回変える：
  冒頭のカット（どの素材のどの場所から始めるか）・カットの並び・同じ素材でも使う場所（trimStart）・通しタイトルの言い回し・テロップとナレーションの文・切り口（悩みから入る／結論から入る／比較／ランキング など）・BGM・長さ
- title は、そのパターンを見分けるための短い名前（全角 12 文字まで。例：「結論先出し」「悩みから入る」）
${recent.length ? `\n## すでに作ったパターン（これらと同じ・ほぼ同じにしない）\n${recent.map((it, i) => `- ${out.length - recent.length + i + 1}. ${it.title}：${batch.describeForPrompt(it.project, mats)}`).join("\n")}` : ""}`;
    onProgress(`パターンを考えています（${out.length + 1}〜${out.length + k} 本目 / ${n} 本）…`);
    const res = await ai.askJSON(cfg, { system, user: user + extra, images, schema: BATCH_SCHEMA, schemaName: "batch_plan" }, onModelPicked);
    for (const v of (res && res.variants) || []) {
      if (out.length >= n) break;
      let project;
      try {
        project = buildAutoProject(v, materials, catalog, customStyles);
      } catch {
        continue; // カットを作れなかったパターンは捨てる
      }
      const d = batch.makeDistinct(project, sigs, { materials: mats, bgmList: catalog.bgm || [] });
      if (!d.ok) {
        onProgress(`「${v.title || "パターン"}」は前に作ったものと同じになるので、作り直します`);
        continue;
      }
      if (d.changed.length) onProgress(`「${v.title || "パターン"}」が前のパターンに近いので、${d.changed.join("・")} に変えました`);
      out.push({ title: String(v.title || `パターン${out.length + 1}`).slice(0, 24), summary: String(v.summary || ""), project: d.project, changed: d.changed });
      sigs.push(batch.signature(d.project));
    }
  }
  if (!out.length) throw new Error("パターンを作れませんでした。作りたい動画を具体的に書いて、もう一度試してください");
  if (out.length < n) onProgress(`素材から別物のパターンを ${out.length} 本までしか作れませんでした（${n} 本の予定）`);
  return out;
}

/** AI の返答から新しいプロジェクトを組み立てる。カットの中身は修正指示と同じ applyRevision で、値を確かめながら当てる */
function buildAutoProject(out, materials, catalog, customStyles) {
  const voices = catalog.voices || [];
  const cutsIn = (out.cuts || []).filter((c) => c && Number.isInteger(c.material) && materials[c.material]).slice(0, MAX_CUTS);
  if (!cutsIn.length) throw new Error("AI がカットを作れませんでした。作りたい動画を具体的に書いて、もう一度試してください");

  const base = {
    version: 1,
    cuts: cutsIn.map((c) => {
      const m = materials[c.material];
      return {
        media: { file: m.file, name: m.name, type: m.type },
        trimStart: 0,
        keepAudio: false,
        audioVolume: 1,
        durationMode: "manual",
        duration: 3,
        telopText: "",
        telopStyle: TelopFX.PRESETS[0].id,
        narrationText: "",
        voiceId: null,
        se: { file: null, offset: 0 },
      };
    }),
    customStyles: JSON.parse(JSON.stringify(customStyles || [])),
    bgm: { file: null, volume: 0.25 },
    narration: { voiceId: voices.length ? voices[0].id : null, speed: 1, volume: 1 },
    seVolume: 0.8,
  };
  const p = applyRevision(base, { ...out, cuts: cutsIn.map((c, index) => ({ ...c, index })) }, catalog);

  p.cuts.forEach((c, i) => {
    const m = materials[cutsIn[i].material];
    if (!voices.length) {
      c.narrationText = "";
      c.voiceId = null;
    }
    // ナレーションの無いカットは、AI が決めた秒数にする
    if (!c.narrationText.trim() && c.durationMode === "auto") c.durationMode = "manual";
    if (m.type === "image") {
      c.trimStart = 0;
      c.keepAudio = false;
    } else {
      // そのカットの長さが素材の中に収まるように（ナレーションに合わせるときは長さが決まっていないので 1 秒ぶん残す）
      const need = c.durationMode === "manual" ? c.duration : 1;
      c.trimStart = Math.min(c.trimStart, Math.max(0, m.duration - need));
      if (!m.hasAudio) c.keepAudio = false;
    }
  });
  if (!voices.length) p.narration.voiceId = null;
  return p;
}

module.exports = { makeTelopStyle, revise, applyRevision, autoPlan, buildAutoProject, batchPlan, SPEC_SCHEMA, REVISION_SCHEMA, AUTO_SCHEMA, BATCH_SCHEMA };
