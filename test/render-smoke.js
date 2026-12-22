// Electron を使わずに、書き出し（plan → compose）だけを確かめる。
// 音の組み合わせ（元の音・ナレーション・効果音・BGM のあり/なし）ごとに ffmpeg が通るかを見る。
// テロップは透明の PNG で代用する（テロップの描画そのものは run-e2e.js で確かめる）。
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { execFileSync } = require("child_process");
const render = require("../src/main/render.js");
const mock = require("./mock-voicevox.js");
const fixtures = require("./fixtures.js");

(async () => {
  const out = path.join(__dirname, ".out");
  fs.mkdirSync(out, { recursive: true });
  const f = fixtures.make(out);
  const vv = await mock.start();
  const { ffmpeg, ffprobe } = render.tools();

  // テロップの折り返し：はみ出すときは行の長さをそろえ、1 文字だけの行を作らない（全角 96px・英数字 48px とみなす）
  const TelopFX = require("../src/shared/telop.js");
  const ctx = { measureText: (ch) => ({ width: /[ -~]/.test(ch) ? 48 : 96 }) };
  const wrap = (text) => TelopFX.wrapLines(ctx, text, 1080 * 0.86).map((l) => l.join(""));
  assert.strictEqual(TelopFX.LINE_CHARS, 9);
  assert.deepStrictEqual(wrap("名作スマートウォッチ"), ["名作スマー", "トウォッチ"]);
  assert.deepStrictEqual(wrap("軽くて最高の着け心地"), ["軽くて最高", "の着け心地"]);
  assert.deepStrictEqual(wrap("レトロで洗練された"), ["レトロで洗練された"], "収まる行はそのまま");
  assert.deepStrictEqual(wrap("見やすい！\n電子ペーパー画面"), ["見やすい！", "電子ペーパー画面"], "改行はそのまま");
  assert.deepStrictEqual(wrap("これはとても長いテロップの例です。"), ["これはとても長い", "テロップの例です。"], "句点は行頭に来ない");
  console.log("OK テロップの折り返し");

  // 文言の飾り（**強調** / ~~打ち消し~~ / [バッジ]）は記号を除いた文字で数える。閉じていない記号はそのまま
  assert.strictEqual(TelopFX.plainText("~~3,518円~~ [-93%]\n**259**円"), "3,518円 -93%\n259円");
  assert.strictEqual(TelopFX.charCount("**259**円"), 4);
  assert.strictEqual(TelopFX.plainText("**閉じてない [も]"), "**閉じてない も");
  const sale = TelopFX.presetById("saleTag").spec;
  assert.strictEqual(sale.box.borderWidth, 6);
  assert.strictEqual(TelopFX.normalizeSpec({ style: { color2: "red", accentScale: 9 } }).style.color2, "", "色でない値はグラデーションなし");
  assert.strictEqual(TelopFX.normalizeSpec({ style: { accentScale: 9 } }).style.accentScale, 2.5);
  assert.strictEqual(TelopFX.PRESETS.length, 31);
  assert.deepStrictEqual(TelopFX.normalizeSpec({ style: { font: "comic" }, box: { shape: "star", skew: 99 } }).box, { ...TelopFX.DEFAULT_SPEC.box, skew: 30 });
  assert.strictEqual(TelopFX.normalizeSpec({ style: { font: "maru" } }).style.font, "maru");
  assert.ok(!TelopFX.isStatic(TelopFX.presetById("timeSale").spec, 3, 5, 6), "点滅は止まらない");
  console.log("OK テロップの飾り");

  // 折り返し：空白・強調のまとまり・行頭に来ない文字を考えて切る（大きさの違う文字は行ごとの x が戻る所を改行とみなす）
  const mctx = { font: "", measureText(ch) { const px = +/([\d.]+)px/.exec(this.font)[1]; return { width: /[ -~]/.test(ch) ? px / 2 : px }; } };
  const rows = (id, text) => {
    const pr = TelopFX.presetById(id);
    const L = TelopFX.layout(mctx, 540, 960, text || pr.sample, TelopFX.prepared(pr.spec));
    const out = [[]];
    L.chars.forEach((g, i) => { if (i && g.x < L.chars[i - 1].x) out.push([]); out[out.length - 1].push(g.ch); });
    return out.map((r) => r.join("").trim());
  };
  assert.deepStrictEqual(rows("aori"), ["まさかの", "結果に…!?"], "「結果」を分けず、「…!?」を行頭に置かない");
  assert.deepStrictEqual(rows("timeSale", "タイムセール **本日限り**"), ["タイムセール", "本日限り"], "空白のところで折り返す");
  console.log("OK テロップの折り返し（飾りあり）");

  // 画面演出：値の丸めと、止まっている扱いになるか
  assert.deepStrictEqual(TelopFX.normalizeEffect("kirakira"), { type: "kirakira", color: "" });
  assert.deepStrictEqual(TelopFX.normalizeEffect({ type: "bomb", color: "#FF0000" }), { type: "none", color: "#ff0000" });
  assert.ok(TelopFX.effectIsStatic({ type: "none" }, 1));
  assert.ok(!TelopFX.effectIsStatic({ type: "shuchu" }, 3), "集中線は動き続ける");
  assert.ok(!TelopFX.effectIsStatic({ type: "flash" }, 0.1) && TelopFX.effectIsStatic({ type: "flash" }, 1), "フラッシュは光り終わったら止まる");
  console.log("OK 画面演出");

  // 言葉の区切り（unit: word）：文節に近いまとまり。**強調** は 1 つ、空白があれば空白で
  const words = (text) => {
    const L = TelopFX.layout(mctx, 1080, 1920, text, TelopFX.prepared({ unit: "word" }));
    const out = [];
    L.chars.forEach((g) => (out[g.word] = (out[g.word] || "") + g.ch));
    return out.map((w) => w.trim());
  };
  assert.deepStrictEqual(words("今日は**これ**を\n紹介します！"), ["今日は", "これを", "紹介します！"]);
  assert.deepStrictEqual(words("Big sale today"), ["Big", "sale", "today"]);
  assert.ok(TelopFX.presetById("karaoke").spec.unit === "word" && TelopFX.presetById("karaoke").spec.wordMode === "karaoke");
  assert.ok(!TelopFX.isStatic(TelopFX.presetById("wordPop").spec, 5, 6, 10), "言葉ごとの字幕は毎コマ描く");
  // 読み上げの時刻（VOICEVOX の audio_query から）
  const marks = require("../src/main/voicevox.js").speechMarks({
    speedScale: 2,
    prePhonemeLength: 0.1,
    accent_phrases: [
      { moras: [{ consonant_length: 0.1, vowel_length: 0.1 }, { vowel_length: 0.2 }], pause_mora: { vowel_length: 0.4 } },
      { moras: [{ vowel_length: 0.2 }, { vowel_length: 0.2 }] },
    ],
  });
  assert.deepStrictEqual(marks, [[0, 0.05], [0.25, 0.15], [0.5, 0.25], [0.5, 0.45], [0.75, 0.55], [1, 0.65]]);
  assert.strictEqual(require("../src/main/voicevox.js").speechMarks({ accent_phrases: [] }), null);
  assert.ok(TelopFX.EFFECT_IDS.includes("ctaBuy") && !TelopFX.effectIsStatic({ type: "ctaBuy" }, 3), "購入はこちら（矢印が動き続ける）");
  assert.strictEqual(TelopFX.specForEffect(TelopFX.presetById("fade").spec, { type: "ctaBuy" }).style.position, "top", "購入はこちら の矢印とテロップを重ねない");
  assert.strictEqual(TelopFX.specForEffect(TelopFX.presetById("fade").spec, { type: "kirakira" }).style.position, "bottom");
  console.log("OK 言葉ごとの字幕・読み上げの時刻・通しタイトル・CTA");

  // ffprobe の無い Mac では ffmpeg で素材を調べる。ffprobe と同じ結果になるか（HDR の判定も）
  const hlg = path.join(out, "hlg.mp4");
  if (!fs.existsSync(hlg))
    execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=1",
      "-c:v", "libx264", "-pix_fmt", "yuv420p10le", "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc", hlg]);
  for (const file of [f.landscape, f.portrait, hlg, f.bgm, f.se1]) {
    const a = await render.probe(ffprobe, file);
    const b = await render.probe(ffmpeg, file);
    // mp3 は ffmpeg の版で前後の無音の扱いが違い、0.05 秒ほどずれる（同梱 6.0 と Homebrew 9.0）
    assert.ok(Math.abs(a.duration - b.duration) < 0.1, `${path.basename(file)} の長さ ${a.duration} / ${b.duration}`);
    for (const k of ["hasVideo", "hasAudio", "width", "height", "hdr"]) assert.strictEqual(b[k], a[k], `${path.basename(file)} の ${k}`);
  }
  assert.strictEqual((await render.probe(ffmpeg, hlg)).hdr, true);
  await assert.rejects(render.probe(ffmpeg, path.join(out, "無いファイル.mp4")), /読めませんでした/);
  console.log("OK ffmpeg だけで素材を調べる（ffprobe と同じ結果）");

  // ShortMaker フォルダ：素材 フォルダができるか。フォルダごと移動したとき、プロジェクトのパスを新しい場所に付け替えるか
  const library = require("../src/main/library.js");
  const oldLib = path.join(out, "移動前");
  const newLib = path.join(out, "移動後");
  for (const d of [oldLib, newLib]) fs.rmSync(d, { recursive: true, force: true });
  library.ensureDirs(newLib);
  for (const d of ["素材", "bgm", "se", "output"]) assert.ok(fs.statSync(path.join(newLib, d)).isDirectory(), d);
  fs.writeFileSync(path.join(newLib, "素材", "a.mp4"), "");
  fs.writeFileSync(path.join(newLib, "bgm", "曲.mp3"), "");
  const before = {
    cuts: [{ media: { file: path.join(oldLib, "素材", "a.mp4") } }, { media: { file: f.photo } }, { media: { file: path.join(oldLib, "素材", "無い.mp4") } }],
    bgm: { file: path.join(oldLib, "bgm", "曲.mp3"), volume: 0.3 },
  };
  const after = library.relocate(before, oldLib, newLib);
  assert.strictEqual(after.cuts[0].media.file, path.join(newLib, "素材", "a.mp4"));
  assert.strictEqual(after.cuts[1].media.file, f.photo, "フォルダの外のものはそのまま");
  assert.strictEqual(after.cuts[2].media.file, before.cuts[2].media.file, "移動先に無いものはそのまま");
  assert.deepStrictEqual(after.bgm, { file: path.join(newLib, "bgm", "曲.mp3"), volume: 0.3 });
  console.log("OK ShortMaker フォルダ（素材フォルダ・移動したときのパスの付け替え）");

  // 声の一覧：talk と streaming_talk（VOICEVOX 0.26〜）は入れ、歌唱用は除く
  const voiceIds = (await require("../src/main/voicevox.js").listVoices(vv.url)).map((v) => v.id);
  assert.deepStrictEqual(voiceIds, [1, 2, 3, 4, 0]);
  console.log("OK 声の一覧:", voiceIds.join(", "));

  const scenarios = {
    "全部入り（元の音あり）": {
      cuts: [
        { media: { file: f.landscape }, trimStart: 1, keepAudio: true, telopText: "横の動画", telopStyle: "pop",
          narrationText: "これは横向きの動画です", se: { file: f.se1, offset: 0 } },
        { media: { file: f.portrait }, telopText: "短い縦動画は最後のコマで止まる", telopStyle: "typewriter",
          durationMode: "manual", duration: 2.5, se: { file: f.se2, offset: 0.2 } },
        { media: { file: f.photo }, telopText: "写真", telopStyle: "band", narrationText: "写真も使えます", voiceId: 3 },
      ],
      bgm: { file: f.bgm, volume: 0.3 },
      narration: { voiceId: 1, speed: 1.1 },
      hook: { text: "**全部入り**の\nテスト", style: "hookYellow" },
      check(job) {
        assert.strictEqual(job.cuts[1].duration, 2.5);
        assert.ok(job.cuts[0].narration && job.cuts[0].narration.duration > 1);
        // しゃべりの時刻：VOICEVOX のモーラから。割合も時刻も増えていき、最後は読み終わり（速さ 1.1 で割る）
        const m = job.cuts[0].narration.marks;
        assert.ok(m && m.length > 5, "読み上げの時刻がある");
        for (let i = 1; i < m.length; i++) assert.ok(m[i][0] >= m[i - 1][0] && m[i][1] >= m[i - 1][1], "割合と時刻は増えていく");
        assert.strictEqual(m[m.length - 1][0], 1);
        assert.ok(Math.abs(m[m.length - 1][1] - (0.05 + 11 * 0.12) / 1.1) < 0.01, `読み終わりの時刻 ${m[m.length - 1][1]}`);
        // 通しタイトルは、いつも画面のいちばん上
        assert.strictEqual(job.hook.text, "**全部入り**の\nテスト");
        assert.strictEqual(job.hook.spec.style.position, "header");
        assert.ok(job.cuts[0].keepAudio);
      },
    },
    "元の音なし・ナレーション・効果音・BGM": {
      cuts: [
        { media: { file: f.landscape }, telopText: "一", narrationText: "いち", se: { file: f.se1 } },
        { media: { file: f.photo }, telopText: "二", narrationText: "に", se: { file: f.se2 } },
      ],
      bgm: { file: f.bgm, volume: 0.3 },
      narration: { voiceId: 1 },
    },
    "ナレーションだけ（BGM なし）": {
      cuts: [{ media: { file: f.photo }, telopText: "", narrationText: "ナレーションだけです" }],
      narration: { voiceId: 2 },
    },
    "音なし": {
      cuts: [{ media: { file: f.portrait }, telopText: "無音" }, { media: { file: f.photo }, telopText: "" }],
    },
    "BGM だけ": {
      cuts: [{ media: { file: f.portrait }, telopText: "BGM" }],
      bgm: { file: f.bgm, volume: 0.5 },
    },
  };
  // ffprobe の無い Mac と同じく、ffmpeg で素材を調べて書き出す
  scenarios["ffprobe なし（ffmpeg で調べる）"] = { ...scenarios["全部入り（元の音あり）"], settings: { ffprobePath: ffmpeg } };

  try {
    for (const [name, project] of Object.entries(scenarios)) {
      const job = await render.plan(project, { ...project.settings, voicevoxUrl: vv.url, outputDir: path.join(out, "smoke") });
      if (project.check) project.check(job);
      execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=black@0.0:s=1080x1920,format=rgba",
        "-frames:v", "1", render.frameFile(job.dir, 0)]);
      for (let i = 1; i < job.frames; i++) render.linkFrame(job.dir, i, 0);
      let last = 0;
      const file = await render.compose(job, {}, (p) => (last = p));
      assert.strictEqual(last, 1);
      const info = await render.probe(ffprobe, file);
      assert.strictEqual(info.width, 1080);
      assert.strictEqual(info.height, 1920);
      assert.ok(info.hasAudio, "音声トラックがある");
      const dur = info.duration;
      // 音の大きさは TARGET_LUFS（-14）にそろう。無音の動画はそのまま
      const lufs = await render.measureLoudness(ffmpeg, file);
      if (name === "音なし") assert.strictEqual(lufs, null);
      else assert.ok(Math.abs(lufs - render.TARGET_LUFS) < 1.5, `音の大きさ ${lufs} LUFS`);
      assert.ok(Math.abs(dur - job.total) < 0.1, `長さ ${dur} != ${job.total}`);
      console.log(`OK ${name}: ${job.cuts.map((c) => c.duration.toFixed(2)).join("+")} = ${dur.toFixed(2)}s${lufs === null ? "（無音）" : `・${lufs.toFixed(1)} LUFS`}`);
      fs.rmSync(file);
    }
  } finally {
    await vv.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
