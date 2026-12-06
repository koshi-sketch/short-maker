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
      check(job) {
        assert.strictEqual(job.cuts[1].duration, 2.5);
        assert.ok(job.cuts[0].narration && job.cuts[0].narration.duration > 1);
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

  try {
    for (const [name, project] of Object.entries(scenarios)) {
      const job = await render.plan(project, { voicevoxUrl: vv.url, outputDir: path.join(out, "smoke") });
      if (project.check) project.check(job);
      execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=black@0.0:s=1080x1920,format=rgba",
        "-frames:v", "1", render.frameFile(job.dir, 0)]);
      for (let i = 1; i < job.frames; i++) render.linkFrame(job.dir, i, 0);
      let last = 0;
      const file = await render.compose(job, {}, (p) => (last = p));
      assert.strictEqual(last, 1);
      const info = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", file]));
      const v = info.streams.find((s) => s.codec_type === "video");
      assert.strictEqual(v.width, 1080);
      assert.strictEqual(v.height, 1920);
      assert.ok(info.streams.some((s) => s.codec_type === "audio"), "音声トラックがある");
      const dur = parseFloat(info.format.duration);
      assert.ok(Math.abs(dur - job.total) < 0.1, `長さ ${dur} != ${job.total}`);
      console.log(`OK ${name}: ${job.cuts.map((c) => c.duration.toFixed(2)).join("+")} = ${dur.toFixed(2)}s`);
      fs.rmSync(file);
    }
  } finally {
    await vv.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
