// アプリを実際に起動して、1〜8 の手順を画面から操作して確かめる。
// VOICEVOX と Claude は偽のサーバー、ファイル選択ダイアログは差し替える。
// Linux では xvfb-run の下で動かす: xvfb-run -a node test/run-e2e.js
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const assert = require("assert");
const { execFileSync } = require("child_process");
const { _electron: electron } = require("playwright");
const fixtures = require("./fixtures.js");
const mockVV = require("./mock-voicevox.js");
const render = require("../src/main/render.js");
const TelopFX = require("../src/shared/telop.js");

const OUT = path.join(__dirname, ".out");
const SHOTS = path.join(OUT, "shots");

function mockClaude() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const j = JSON.parse(body || "{}");
      requests.push(j);
      const isRevise = /修正指示/.test(JSON.stringify(j.messages));
      const out = isRevise
        ? {
            summary: "・2カット目の出方を「大きく出て縮む」にしました\n・BGM を小さくしました",
            cuts: JSON.parse(/## 今の設定\n([\s\S]*?)\n\n## 使える/.exec(j.messages[0].content)[1]).cuts.map((c) => ({
              ...c,
              media: undefined,
              telopStyle: c.index === 1 ? "zoomOut" : c.telopStyle,
            })).map(({ media, ...c }) => c),
            bgm: "テスト曲",
            bgmVolume: 0.1,
            voiceId: 1,
            narrationSpeed: 1,
            seVolume: 0.8,
            newStyles: [],
          }
        : { name: "回って登場", spec: { ...TelopFX.PRESETS[3].spec, from: { ...TelopFX.PRESETS[3].spec.from, rotate: -180 }, style: { ...TelopFX.PRESETS[3].spec.style, color: "#ffe14d" } } };
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: j.model, content: [{ type: "text", text: JSON.stringify(out) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
    });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, requests, url: `http://127.0.0.1:${server.address().port}` })));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const f = fixtures.make(OUT);
  for (const old of fs.readdirSync(path.join(f.library, "output"))) fs.rmSync(path.join(f.library, "output", old));
  const vv = await mockVV.start();
  const cl = await mockClaude();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "shortmaker-e2e-"));
  fs.writeFileSync(path.join(userData, "config.json"), JSON.stringify({ voicevoxUrl: vv.url, libraryDir: f.library, apiKeyPlain: "sk-test" }));

  const app = await electron.launch({
    executablePath: require("electron"),
    args: ["--no-sandbox", path.join(__dirname, "..")],
    env: { ...process.env, SHORTMAKER_USER_DATA: userData, ANTHROPIC_BASE_URL: cl.url },
  });
  const errors = [];
  let page = null;
  try {
    await app.evaluate(({ dialog }, files) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
    }, [f.landscape, f.portrait, f.photo]);
    page = await app.firstWindow();
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.setViewportSize({ width: 1320, height: 860 });
    const shot = (name) => page.screenshot({ path: path.join(SHOTS, name + ".png") });

    // 1. カット
    await page.waitForSelector("#cut-count");
    await page.fill("#cut-count", "3");
    await page.click("#btn-cut-count");
    await page.click("text=素材をまとめて選ぶ…");
    await page.waitForSelector(".cut .filename:has-text('photo.jpg')");
    await page.waitForTimeout(500);
    await shot("1-cuts");

    // 2. テロップ文言
    await page.click("#btn-next");
    const texts = ["今日は\nテストの日", "縦の動画も入る", "写真にもテロップ！"];
    for (let i = 0; i < 3; i++) await page.fill(`textarea[data-cut="${i}"]`, texts[i]);
    await shot("2-telop");

    // 3. テロップの出方（プリセットと、Claude で作るカスタム）
    await page.click("#btn-next");
    await page.click('.card[data-style="pop"]');
    await page.click(".cutlist .item >> nth=1");
    await page.click('.card[data-style="charBounce"]');
    await page.click(".cutlist .item >> nth=2");
    await page.fill("#style-instruction", "くるっと回って黄色で出る");
    await page.click("#btn-make-style");
    await page.waitForSelector(".card.custom .name:has-text('回って登場')");
    await page.waitForTimeout(700);
    await shot("3-style");

    // 4. BGM
    await page.click("#btn-next");
    await page.click(".list .item:has-text('テスト曲')");
    await shot("4-bgm");

    // 5. 効果音
    await page.click("#btn-next");
    await page.selectOption('select[data-se="0"]', { label: "ポン" });
    await page.selectOption('select[data-se="1"]', { label: "シャキーン" });
    await shot("5-se");

    // 6. ナレーション
    await page.click("#btn-next");
    await page.waitForSelector("text=VOICEVOX に接続中");
    await page.fill('textarea[data-narration="0"]', "今日はテストの日です");
    await page.fill('textarea[data-narration="2"]', "写真にもテロップが入ります");
    await shot("6-narration");

    // 7. 生成 → 8. レビュー
    await page.click("#btn-next");
    await shot("7-generate");
    await page.click("#btn-generate");
    await page.waitForSelector("#review-video", { timeout: Number(process.env.E2E_TIMEOUT || 180000) });
    await page.waitForTimeout(800);
    await shot("8-review");

    const p1 = JSON.parse(fs.readFileSync(path.join(userData, "project.json"), "utf8"));
    assert.ok(p1.lastOutput && fs.existsSync(p1.lastOutput), "動画ができている");
    assert.strictEqual(p1.cuts[2].telopStyle.startsWith("custom:"), true);
    checkVideo(p1.lastOutput, "first");

    // 8. 修正指示 → Claude → 作り直し
    await page.fill("#revise-text", "2カット目をもっと派手に。BGM を小さく");
    const before = p1.lastOutput;
    await page.click("#btn-revise");
    await page.waitForFunction((b) => {
      const v = document.querySelector("#review-video");
      return v && !decodeURIComponent(v.src).includes(b.split("/").pop());
    }, before, { timeout: 180000 });
    await page.waitForSelector(".history .h");
    await page.waitForTimeout(800);
    await shot("8-review-revised");
    const p2 = JSON.parse(fs.readFileSync(path.join(userData, "project.json"), "utf8"));
    assert.strictEqual(p2.cuts[1].telopStyle, "zoomOut");
    assert.strictEqual(p2.bgm.volume, 0.1);
    assert.strictEqual(p2.revisions.length, 1);
    assert.notStrictEqual(p2.lastOutput, before);
    checkVideo(p2.lastOutput, "revised");
    assert.strictEqual(cl.requests.length, 2);
    assert.deepStrictEqual(errors, [], "画面にエラーが出ていない");
    console.log("OK: e2e", p2.lastOutput);
  } catch (e) {
    if (page) {
      await page.screenshot({ path: path.join(SHOTS, "failed.png") }).catch(() => {});
      const status = await page.locator("#gen-status").innerText().catch(() => "");
      if (status) console.error("generate status:\n" + status);
    }
    throw e;
  } finally {
    await app.close().catch(() => {});
    await vv.close();
    cl.server.close();
    if (errors.length) console.error("console errors:", errors);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

function checkVideo(file, tag) {
  const { ffmpeg, ffprobe } = render.tools();
  const info = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", file]));
  const v = info.streams.find((s) => s.codec_type === "video");
  assert.strictEqual(v.width, 1080);
  assert.strictEqual(v.height, 1920);
  assert.ok(info.streams.some((s) => s.codec_type === "audio"));
  // 確認用に、各カットの途中のコマを並べた画像を作る
  execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-i", file, "-vf", "fps=2,scale=270:480,tile=8x2", "-frames:v", "1", path.join(SHOTS, `frames-${tag}.png`)]);
  console.log(tag, "duration", parseFloat(info.format.duration).toFixed(2));
}
