// まとめて作る（batch.js と tasks.batchPlan）のテスト。AI は呼ばず、ai.askJSON を差し替える。
//   node test/batch-test.js
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const batch = require("../src/main/batch.js");
const render = require("../src/main/render.js");
const ai = require("../src/main/ai/index.js");
const tasks = require("../src/main/ai/tasks.js");

const cut = (file, t, telop = "", type = "video") => ({ media: { file, name: path.basename(file), type }, trimStart: t, telopText: telop, narrationText: "", durationMode: "manual", duration: 2 });
const proj = (cuts, hook = "", bgm = null) => ({ cuts, hook: { text: hook, style: "hookBlack" }, bgm: { file: bgm, volume: 0.2 } });

(async () => {
  // ── 指紋と「同じ・同じに近い」 ──
  const A = proj([cut("/v/a.mp4", 0, "はじめ"), cut("/v/b.mp4", 4, "つぎ"), cut("/v/c.jpg", 0, "", "image")], "**乾燥肌**の人は\n絶対見て", "/bgm/1.mp3");
  const sa = batch.signature(A);
  assert.strictEqual(sa.opening, "/v/a.mp4@0");
  assert.strictEqual(sa.hook, "乾燥肌の人は絶対見て", "飾りの記号と改行は除いて比べる");
  assert.ok(batch.tooClose(sa, batch.signature(JSON.parse(JSON.stringify(A)))), "まったく同じ");
  // 使う場所が 1 秒ずれただけ（同じ 2 秒のまとまり）は同じ
  const A2 = JSON.parse(JSON.stringify(A));
  A2.cuts[1].trimStart = 5;
  assert.ok(batch.tooClose(sa, batch.signature(A2)), "1 秒ずらしただけは同じ");
  // 並びも素材の場所も違えば、通しタイトルと BGM が同じでも別物
  const B = proj([cut("/v/b.mp4", 10, "ちがう"), cut("/v/a.mp4", 6, "べつ"), cut("/v/d.mp4", 0)], "**乾燥肌**の人は\n絶対見て", "/bgm/1.mp3");
  assert.ok(!batch.tooClose(sa, batch.signature(B)), "使う場所が違えば別物");
  // 場所はほぼ同じでも、冒頭・言葉・BGM がすべて違えば別物（並びを入れ替え、テロップと BGM を変えた）
  const C = proj([cut("/v/b.mp4", 4, "結論から"), cut("/v/a.mp4", 0, "理由"), cut("/v/c.jpg", 0, "", "image")], "まず結論", "/bgm/2.mp3");
  assert.ok(!batch.tooClose(sa, batch.signature(C)), "並び・冒頭・言葉・BGM が違えば別物");
  // 場所が同じで、冒頭と BGM だけ同じ（言葉は違う）→ 同じに近い
  const D = proj([cut("/v/a.mp4", 0, "別の言葉"), cut("/v/c.jpg", 0, "", "image"), cut("/v/b.mp4", 4, "もっと別")], "別の見出し", "/bgm/1.mp3");
  assert.ok(batch.tooClose(sa, batch.signature(D)), "場所が同じで冒頭と BGM も同じなら近い");
  console.log("OK 中身の指紋");

  // ── かぶったら、使う場所・冒頭・BGM をずらして別物にする ──
  const materials = [
    { file: "/v/a.mp4", type: "video", duration: 20 },
    { file: "/v/b.mp4", type: "video", duration: 20 },
    { file: "/v/c.jpg", type: "image", duration: 0 },
  ];
  const bgmList = [{ file: "/bgm/1.mp3" }, { file: "/bgm/2.mp3" }];
  const d1 = batch.makeDistinct(A, [sa], { materials, bgmList });
  assert.ok(d1.ok && d1.changed.length, "同じものはずらして別物にする: " + JSON.stringify(d1.changed));
  assert.ok(!batch.tooClose(batch.signature(d1.project), sa));
  assert.ok(d1.project.cuts.every((c) => c.media.type === "image" || c.trimStart <= 18), "素材の長さの中に収める");
  assert.strictEqual(A.cuts[0].trimStart, 0, "元のプロジェクトは変えない");
  // 写真だけで BGM も 1 曲しかない → ずらせないので別物にできない
  const P = proj([cut("/v/c.jpg", 0, "", "image")], "", "/bgm/1.mp3");
  const d2 = batch.makeDistinct(P, [batch.signature(P)], { materials, bgmList: [{ file: "/bgm/1.mp3" }] });
  assert.ok(!d2.ok, "ずらせないときは ok: false（作り直してもらう）");
  console.log("OK かぶりのずらし");

  // ── tasks.batchPlan：5 本ずつ頼み、前に作ったパターンを伝え、かぶりはずらすか捨てる ──
  const calls = [];
  const orig = ai.askJSON;
  const variant = (title, mat, t, hook, bgm) => ({
    title, summary: `・${title}`, hookText: hook, hookStyle: "hookBlack", bgm, bgmVolume: 0.2, voiceId: null, narrationSpeed: 1, seVolume: 0.8, newStyles: [],
    cuts: [
      { material: mat, trimStart: t, telopText: title, telopStyle: "fade", effect: "none", narrationText: "", voiceId: null, se: null, seOffset: 0, durationMode: "manual", duration: 2, keepAudio: false, audioVolume: 1 },
      { material: 2, trimStart: 0, telopText: "", telopStyle: "fade", effect: "none", narrationText: "", voiceId: null, se: null, seOffset: 0, durationMode: "manual", duration: 2, keepAudio: false, audioVolume: 1 },
    ],
  });
  ai.askJSON = async (cfg, req) => {
    calls.push(req);
    const k = Number(/ちょうど (\d+) 本/.exec(req.user)[1]);
    assert.strictEqual(req.schemaName, "batch_plan");
    if (calls.length === 1) {
      // 1 回目：4 本目は 1 本目とまったく同じ（ずらして別物にする）、5 本目は写真だけで 3 本目と同じ（ずらせないので捨てる）
      return {
        variants: [
          variant("結論先出し", 0, 0, "結論から言うと", "曲1"),
          variant("悩みから", 1, 6, "乾燥肌の人へ", "曲2"),
          { ...variant("写真で", 2, 0, "写真で見せる", "曲1"), cuts: [variant("写真で", 2, 0, "", "曲1").cuts[1]] },
          variant("結論先出し", 0, 0, "結論から言うと", "曲1"),
          { ...variant("写真で", 2, 0, "写真で見せる", "曲1"), cuts: [variant("写真で", 2, 0, "", "曲1").cuts[1]] },
        ].slice(0, k),
      };
    }
    return { variants: Array.from({ length: k }, (_, i) => variant(`追加${calls.length}-${i}`, i % 2, 2 + i * 4 + calls.length * 2, `見出し${calls.length}-${i}`, i % 2 ? "曲1" : "曲2")) };
  };
  const logs = [];
  const mats = [
    { index: 0, file: "/v/a.mp4", name: "a.mp4", type: "video", duration: 20, hasAudio: false, thumbs: [] },
    { index: 1, file: "/v/b.mp4", name: "b.mp4", type: "video", duration: 20, hasAudio: false, thumbs: [] },
    { index: 2, file: "/v/c.jpg", name: "c.jpg", type: "image", duration: 0, hasAudio: false, thumbs: [] },
  ];
  const catalog = { bgm: [{ name: "曲1", file: "/bgm/1.mp3" }, { name: "曲2", file: "/bgm/2.mp3" }], se: [], voices: [] };
  const plans = await tasks.batchPlan({ provider: "claude" }, { request: "テスト", materials: mats, catalog, count: 7 }, () => {}, (m) => logs.push(m));
  ai.askJSON = orig;
  assert.strictEqual(plans.length, 7, "7 本そろう");
  assert.strictEqual(calls.length, 2, "5 本 + 残り（捨てた 1 本の分を含めて）");
  assert.ok(/ちょうど 5 本/.test(calls[0].user) && /ちょうど 3 本/.test(calls[1].user), "残りの本数だけ頼む");
  assert.ok(/すでに作ったパターン/.test(calls[1].user) && /結論先出し：並び\[素材0@0秒/.test(calls[1].user), "前に作ったパターンを伝える");
  assert.ok(logs.some((m) => /同じになるので、作り直します/.test(m)), "ずらせないものは捨てる");
  assert.ok(logs.some((m) => /前のパターンに近いので/.test(m)) && plans[3].changed.length, "近いものはずらす");
  const sigs = plans.map((p) => batch.signature(p.project));
  for (let i = 0; i < sigs.length; i++) for (let j = i + 1; j < sigs.length; j++) assert.ok(!batch.tooClose(sigs[i], sigs[j]), `${i + 1} 本目と ${j + 1} 本目が同じ`);
  console.log("OK パターンの計画（5 本ずつ・かぶり回避）");

  // ── 書き出した動画の見た目を比べる ──
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "batch-"));
  const { ffmpeg } = render.tools({});
  const make = (name, src) => {
    const out = path.join(tmp, name);
    execFileSync(ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", src, "-t", "2", "-pix_fmt", "yuv420p", out]);
    return out;
  };
  const v1 = make("1.mp4", "testsrc2=size=270x480:rate=30");
  const v2 = make("2.mp4", "testsrc2=size=270x480:rate=30"); // 中身が同じ
  const v3 = make("3.mp4", "mandelbrot=size=270x480:rate=30"); // まったく別
  const items = [];
  for (const [no, f] of [[1, v1], [2, v2], [3, v3]]) items.push({ no, hashes: await batch.frameHashes(ffmpeg, f, 2) });
  assert.ok(items.every((it) => it.hashes.every((h) => h && h.length === 64)), "64 ビットの指紋");
  const pairs = batch.similarPairs(items);
  assert.deepStrictEqual(pairs.map((p) => [p.a, p.b]), [[1, 2]], "同じ映像の組だけを似すぎとする: " + JSON.stringify(pairs));
  console.log("OK 書き出した動画の見た目の比較");

  // ── 作業フォルダ（batch.json・一覧.csv・続きから） ──
  const out = path.join(tmp, "output");
  const dir = path.join(out, "まとめて_20261223_120000");
  const st = {
    request: "テスト\n2 行目",
    items: [
      { no: 1, title: "結論先出し", summary: "・a", status: "完了", output: path.join(dir, batch.outputName(1, "結論/先出し?")), project: A, changed: [] },
      { no: 2, title: "悩み", summary: "・b", status: "待ち", output: path.join(dir, batch.outputName(2, "悩み")), project: B, changed: ["BGM を「2」に"] },
    ],
    similar: [{ a: 1, b: 2, reason: "冒頭がほぼ同じ" }],
  };
  batch.save(dir, st);
  assert.strictEqual(path.basename(st.items[0].output), "001_結論先出し.mp4", "ファイル名に使えない文字は除く");
  assert.deepStrictEqual(batch.load(dir), st);
  const csvText = fs.readFileSync(path.join(dir, "一覧.csv"), "utf8");
  assert.ok(csvText.startsWith("\ufeff\"番号\""), "Excel でも文字化けしないよう BOM を付ける");
  assert.ok(/"2（冒頭がほぼ同じ）"/.test(csvText) && /"乾燥肌の人は 絶対見て"/.test(csvText));
  const last = batch.latestUnfinished(out);
  assert.deepStrictEqual({ ...last, request: last.request }, { dir, left: 1, total: 2, request: st.request }, "終わっていないものから続きを再開できる");
  st.items[1].status = "完了";
  batch.save(dir, st);
  assert.strictEqual(batch.latestUnfinished(out), null, "全部終わっていれば無し");
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("OK 作業フォルダ");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
