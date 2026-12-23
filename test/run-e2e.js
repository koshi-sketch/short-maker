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

// 偽の AI サーバー。Claude（/v1/messages）と Gemini（/gemini/v1beta/...）の両方に答える
function mockAI() {
  const requests = [];
  const reply = (userText) => {
    // まとめて作る：頼まれた本数だけ。1 本目と 2 本目は同じ場所（0〜2 秒）を使うので、アプリがずらして別物にする
    const mb = /ちょうど (\d+) 本/.exec(userText);
    if (mb) {
      const cutOf = (material, trimStart, telopText, effect = "none") => ({
        material, trimStart, telopText, telopStyle: "fade", effect, narrationText: "", voiceId: null, se: null, seOffset: 0,
        durationMode: "manual", duration: 1.5, keepAudio: false, audioVolume: 1,
      });
      return {
        variants: Array.from({ length: Number(mb[1]) }, (_, i) => ({
          title: `パターン${i + 1}`, summary: "・テスト", hookText: `見出し${i + 1}`, hookStyle: "hookBlack",
          bgm: i % 2 ? "テスト曲" : null, bgmVolume: 0.2, voiceId: null, narrationSpeed: 1, seVolume: 0.8, newStyles: [],
          cuts: [cutOf(0, i === 1 ? 0.5 : i * 1.5, `パターン${i + 1}`, i === 2 ? "ctaBuy" : "none"), cutOf(2, 0, "")],
        })),
      };
    }
    // おまかせ：素材 0（横の動画）で始めて、素材 2（写真）で締める
    if (/## 作りたい動画/.test(userText)) {
      return {
        summary: "・おまかせ：横の動画で始めて、写真で締めました",
        cuts: [
          { material: 0, trimStart: 2, telopText: "おまかせで\n作りました", telopStyle: "pop", narrationText: "おまかせで作りました", voiceId: null, se: "ポン", seOffset: 0, durationMode: "auto", duration: 3, keepAudio: false, audioVolume: 1 },
          { material: 2, trimStart: 0, telopText: "写真で締め", telopStyle: "new:shine", effect: "confetti", narrationText: "", voiceId: null, se: null, seOffset: 0, durationMode: "manual", duration: 2, keepAudio: false, audioVolume: 1 },
        ],
        hookText: "おまかせの\nテスト",
        hookStyle: "hookRed",
        bgm: "テスト曲",
        bgmVolume: 0.2,
        voiceId: 2,
        narrationSpeed: 1,
        seVolume: 0.8,
        newStyles: [{ key: "shine", name: "きらっと", spec: TelopFX.PRESETS[1].spec }],
      };
    }
    const isRevise = /修正指示/.test(userText);
    return isRevise
      ? {
          summary: "・2カット目の出方を「大きく出て縮む」にしました\n・BGM を小さくしました",
          cuts: JSON.parse(/## 今の設定\n([\s\S]*?)\n\n## 使える/.exec(userText)[1]).cuts.map(({ media, ...c }) => ({
            ...c,
            telopStyle: c.index === 1 ? "zoomOut" : c.telopStyle,
          })),
          bgm: "テスト曲",
          bgmVolume: 0.1,
          voiceId: 1,
          narrationSpeed: 1,
          seVolume: 0.8,
          newStyles: [],
        }
      : { name: "回って登場", spec: { ...TelopFX.PRESETS[3].spec, from: { ...TelopFX.PRESETS[3].spec.from, rotate: -180 }, style: { ...TelopFX.PRESETS[3].spec.style, color: "#ffe14d" } } };
  };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const j = body ? JSON.parse(body) : {};
      const u = new URL(req.url, "http://x");
      res.setHeader("Content-Type", "application/json");
      if (u.pathname === "/v1/messages") {
        // 画像付き（おまかせ）のときは content が配列になる
        const content = j.messages[0].content;
        const blocks = Array.isArray(content) ? content : [{ type: "text", text: content }];
        const images = blocks.filter((b) => b.type === "image").length;
        requests.push({ provider: "claude", model: j.model, ...(images ? { images } : {}) });
        const out = reply(blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n"));
        return res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: j.model, content: [{ type: "text", text: JSON.stringify(out) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
      }
      if (u.pathname === "/gemini/v1beta/models") {
        return res.end(JSON.stringify({ models: ["gemini-3.5-pro", "gemini-3.8-flash", "gemini-3.8-flash-lite"].map((id) => ({ name: "models/" + id, supportedGenerationMethods: ["generateContent"] })) }));
      }
      const g = /^\/gemini\/v1beta\/models\/([^/:]+):generateContent$/.exec(u.pathname);
      if (g) {
        requests.push({ provider: "gemini", model: g[1], key: req.headers["x-goog-api-key"] });
        const out = reply(j.contents[0].parts.map((p) => p.text || "").join("\n"));
        return res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(out) }] }, finishReason: "STOP" }] }));
      }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, requests, url: `http://127.0.0.1:${server.address().port}` })));
}

async function openSettings(page) {
  await page.click("#btn-settings");
  await page.waitForSelector("#set-ai");
}

async function saveSettings(page) {
  await page.click("#btn-save-settings");
  await page.waitForSelector("#modal.hidden", { state: "attached" });
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const f = fixtures.make(OUT);
  for (const old of fs.readdirSync(path.join(f.library, "output"))) fs.rmSync(path.join(f.library, "output", old));
  const vv = await mockVV.start();
  const cl = await mockAI();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "shortmaker-e2e-"));
  // 最初の版の保存形式（apiKeyPlain）のまま。Claude のキーとして引き継がれるかも確かめる
  // SHORTMAKER_APP に npm run dist で作ったアプリの実行ファイル（…/ShortMaker.app/Contents/MacOS/ShortMaker）を入れると、そちらを確かめる。
  // そのときはアプリをテスト用の ShortMaker フォルダ（f.library）の中に複製して起動し、設定の場所より同じフォルダが使われるかも見る
  const packaged = process.env.SHORTMAKER_APP;
  let executablePath = require("electron");
  let configLibrary = f.library;
  const appCopy = path.join(f.library, "ShortMaker.app");
  fs.rmSync(appCopy, { recursive: true, force: true });
  if (packaged) {
    execFileSync("cp", ["-cR", path.resolve(packaged, "..", "..", ".."), appCopy]); // APFS の複製なのですぐ終わる
    executablePath = path.join(appCopy, "Contents", "MacOS", "ShortMaker");
    configLibrary = path.join(userData, "使わない場所");
  }
  fs.writeFileSync(path.join(userData, "config.json"), JSON.stringify({ voicevoxUrl: vv.url, libraryDir: configLibrary, apiKeyPlain: "sk-test" }));

  const app = await electron.launch({
    executablePath,
    // --use-mock-keychain: 本物のキーチェーンを使わない（書き出したアプリは署名が違うので、使うと macOS の確認が出て止まる）
    args: ["--no-sandbox", "--use-mock-keychain", ...(packaged ? [] : [path.join(__dirname, "..")])],
    env: { ...process.env, SHORTMAKER_USER_DATA: userData, ANTHROPIC_BASE_URL: cl.url, SHORTMAKER_GEMINI_BASE: cl.url + "/gemini/v1beta" },
  });
  const errors = [];
  let page = null;
  try {
    await app.evaluate(({ dialog }, files) => {
      globalThis.dialogDefaultPaths = [];
      dialog.showOpenDialog = async (win, opts) => {
        globalThis.dialogDefaultPaths.push((opts || win || {}).defaultPath);
        return { canceled: false, filePaths: files };
      };
    }, [f.landscape, f.portrait, f.photo]);
    page = await app.firstWindow();
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.setViewportSize({ width: 1320, height: 860 });
    const shot = (name) => page.screenshot({ path: path.join(SHOTS, name + ".png") });

    // 1. カット
    await page.waitForSelector("#cut-count");
    // AI のキー・VOICEVOX・BGM と効果音がそろっているので、「はじめに」の準備の案内は出ない
    assert.strictEqual(await page.locator("#setup-guide").count(), 0, "準備がそろっていれば案内を出さない");
    await page.fill("#cut-count", "3");
    await page.click("#btn-cut-count");
    await page.click("text=素材をまとめて選ぶ…");
    await page.waitForSelector(".cut .filename:has-text('photo.jpg')");
    assert.ok(fs.statSync(path.join(f.library, "素材")).isDirectory(), "素材フォルダができている");
    assert.deepStrictEqual(await app.evaluate(() => globalThis.dialogDefaultPaths), [path.join(f.library, "素材")], "素材を選ぶ画面は 素材 フォルダから開く");
    await page.waitForTimeout(500);
    await shot("1-cuts");

    // 2. テロップ文言
    await page.click("#btn-next");
    const texts = ["~~3,518円~~ [-93%]\n**259**円", "縦の動画も入る", "写真にもテロップ！"];
    for (let i = 0; i < 3; i++) await page.fill(`textarea[data-cut="${i}"]`, texts[i]);
    // 通しタイトル（全カットの上に出し続ける見出し）
    await page.fill("#hook-text", "**テスト**の人は\n絶対見て");
    await page.selectOption("#hook-style", "hookYellow");
    await shot("2-telop");

    // 設定：AI を Gemini に切り替える（Claude のキーは前の形式から引き継がれている）
    await openSettings(page);
    assert.strictEqual(await page.inputValue("#set-lib"), f.library);
    assert.strictEqual(await page.isDisabled("#set-lib"), Boolean(packaged), "アプリと同じフォルダを使っているときは変えられない");
    assert.strictEqual(await page.inputValue("#set-ai"), "claude");
    assert.ok(await page.isVisible("text=保存したキーを削除"), "前の形式のキーが Claude のキーとして引き継がれている");
    await page.selectOption("#set-ai", "gemini");
    await page.waitForSelector("text=Google AI Studio");
    await page.fill("#set-key", "gm-key");
    await page.click("#btn-list-models");
    await page.waitForSelector("text=Gemini につながりました（モデル 3 件）");
    assert.strictEqual(await page.inputValue("#set-model"), "", "モデルは空のまま（おすすめを自動で選ぶ）");
    await page.waitForTimeout(300);
    await shot("0-settings-gemini");
    await saveSettings(page);

    // 3. テロップの出方（プリセットと、Gemini で作るカスタム）
    await page.click("#btn-next");
    assert.strictEqual((await page.innerText("#btn-make-style")).trim(), "Gemini で作る");
    await page.click('.card[data-style="karaoke"]'); // しゃべりに合わせて今の言葉だけ黄色（強調・打ち消し・バッジも入った文で）
    await page.click(".cutlist .item >> nth=1");
    await page.click('.card[data-style="timeSale"]'); // 斜めの帯・点滅
    await page.click('.card[data-style="charBounce"]');
    await page.click('.card[data-effect="kirakira"]'); // 画面演出
    await page.click(".cutlist .item >> nth=2");
    await page.click('.card[data-effect="ctaBuy"]'); // 購入はこちら↙︎ と チェックしてみてね♡
    await page.check("#safe-zone"); // TikTok のボタンが重なる範囲
    await page.waitForTimeout(600);
    await shot("3-style-safezone");
    await page.uncheck("#safe-zone");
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
    // 声を選んでいないカットは「全体と同じ声」と出る（ID 0 の声があっても、それが選ばれて見えない）
    const cutVoices = await page.$$eval("select", (ss) =>
      ss.filter((s) => s.options[0] && s.options[0].text === "全体と同じ声").map((s) => s.value));
    assert.ok(cutVoices.length > 0 && cutVoices.every((v) => v === ""), "カットの声: " + JSON.stringify(cutVoices));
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
    assert.strictEqual(path.dirname(p1.lastOutput), path.join(f.library, "output"));
    if (packaged) assert.ok(!fs.existsSync(configLibrary), "設定に残っている別の場所は使わない");
    assert.strictEqual(p1.cuts[2].telopStyle.startsWith("custom:"), true);
    await checkVideo(p1.lastOutput, "first");

    // Gemini で作った出方の結果と、自動で選んだモデルが保存されていること
    assert.deepStrictEqual(cl.requests, [{ provider: "gemini", model: "gemini-3.8-flash", key: "gm-key" }]);
    const cfg1 = JSON.parse(fs.readFileSync(path.join(userData, "config.json"), "utf8"));
    assert.strictEqual(cfg1.aiProvider, "gemini");
    assert.strictEqual(cfg1.models.gemini, "gemini-3.8-flash");
    assert.ok(cfg1.apiKeys.claude && cfg1.apiKeys.gemini && !cfg1.apiKeyPlain, "キーが AI ごとに保存されている");
    assert.ok(!JSON.stringify(cfg1).includes("gm-key") || cfg1.apiKeys.gemini.plain === "gm-key", "暗号化できる環境ならキーは平文で残らない");

    // 設定：Claude に戻す（Gemini のキーは消えない）
    await openSettings(page);
    assert.strictEqual(await page.inputValue("#set-ai"), "gemini");
    assert.strictEqual(await page.inputValue("#set-model"), "gemini-3.8-flash");
    await page.selectOption("#set-ai", "claude");
    await saveSettings(page);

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
    await checkVideo(p2.lastOutput, "revised");
    assert.deepStrictEqual(cl.requests.map((r) => r.provider), ["gemini", "claude"]);
    assert.strictEqual(cl.requests[1].model, "claude-opus-5-5");

    // おまかせ（全自動）：作りたい動画と素材 → AI が構成 → 生成 → レビュー
    await page.click("#btn-auto");
    await page.fill("#auto-request", "テスト用の短い紹介動画。明るく");
    await page.selectOption("#auto-cuts", "2");
    await page.click("#btn-auto-pick");
    await page.waitForSelector("#auto-files:has-text('photo.jpg')");
    await shot("9-auto");
    page.once("dialog", (d) => d.accept()); // 今の内容を置き換えてよいかの確認
    await page.click("#btn-auto-run");
    await page.waitForFunction((b) => {
      const v = document.querySelector("#review-video");
      return v && !decodeURIComponent(v.src).includes(b.split("/").pop());
    }, p2.lastOutput, { timeout: 180000 });
    await page.waitForSelector(".history .h:has-text('おまかせ')");
    await page.waitForTimeout(800);
    await shot("9-auto-review");
    const p3 = JSON.parse(fs.readFileSync(path.join(userData, "project.json"), "utf8"));
    assert.deepStrictEqual(p3.cuts.map((c) => c.media.file), [f.landscape, f.photo]);
    assert.strictEqual(p3.cuts[0].trimStart, 2);
    assert.strictEqual(p3.cuts[0].telopText, "おまかせで\n作りました");
    assert.strictEqual(p3.cuts[0].se.file, f.se1);
    assert.strictEqual(p3.cuts[1].durationMode, "manual");
    assert.strictEqual(p3.cuts[1].effect.type, "confetti", "おまかせで画面演出も選べる");
    assert.deepStrictEqual(p3.hook, { text: "おまかせの\nテスト", style: "hookRed" }, "おまかせで通しタイトルも作る");
    assert.strictEqual(p3.bgm.file, f.bgm);
    assert.strictEqual(p3.narration.voiceId, 2);
    assert.deepStrictEqual(p3.customStyles.map((s) => s.name), ["回って登場", "きらっと"], "前に作った出方も引き継ぐ");
    assert.strictEqual(p3.cuts[1].telopStyle, "custom:" + p3.customStyles[1].id);
    assert.strictEqual(p3.revisions.length, 1);
    assert.match(p3.revisions[0].instruction, /^おまかせ: テスト用/);
    assert.match(p3.revisions[0].instruction, /カットは 2 個にする/, "カット数の指定を AI への依頼に入れる");
    await checkVideo(p3.lastOutput, "auto");
    assert.deepStrictEqual(cl.requests[2], { provider: "claude", model: "claude-opus-5-5", images: 8 }, "素材の静止画を付けて頼んでいる");

    // まとめて作る：3 本。同じになりかけた 2 本目はずらし、順番に書き出して、似すぎていないか確かめる
    await page.click("#btn-batch");
    await page.fill("#batch-request", "まとめてのテスト");
    await page.fill("#batch-count", "3");
    await page.click("#btn-batch-pick");
    await page.click("#btn-batch-start");
    await page.waitForSelector("#batch-log:has-text('似すぎ')", { timeout: 300000 });
    await page.waitForSelector("#batch-status:has-text('3 / 3 本できました')");
    await page.waitForTimeout(500);
    await shot("10-batch");
    const outDir = path.join(f.library, "output");
    const bdirs = fs.readdirSync(outDir).filter((n) => n.startsWith("まとめて_"));
    assert.strictEqual(bdirs.length, 1, "まとめて_日時 フォルダができる");
    const bdir = path.join(outDir, bdirs[0]);
    const bst = JSON.parse(fs.readFileSync(path.join(bdir, "batch.json"), "utf8"));
    assert.deepStrictEqual(bst.items.map((it) => [it.no, it.status, path.basename(it.output)]), [
      [1, "完了", "001_パターン1.mp4"],
      [2, "完了", "002_パターン2.mp4"],
      [3, "完了", "003_パターン3.mp4"],
    ]);
    assert.ok(bst.items[1].changed.length, "1 本目と同じ場所を使った 2 本目はずらした: " + JSON.stringify(bst.items[1].changed));
    assert.ok(Array.isArray(bst.similar), "似すぎの確認をした");
    assert.ok(fs.readFileSync(path.join(bdir, "一覧.csv"), "utf8").includes("パターン3"));
    for (const it of bst.items) await checkVideo(it.output, "batch " + it.no);
    assert.strictEqual(await page.locator("#btn-batch-resume").count(), 0, "全部できたので「続きから」は出ない");
    await page.click("#modal button:has-text('閉じる')");

    assert.deepStrictEqual(errors, [], "画面にエラーが出ていない");
    console.log("OK: e2e", p3.lastOutput);
  } catch (e) {
    if (page) {
      await page.screenshot({ path: path.join(SHOTS, "failed.png") }).catch(() => {});
      const status = await page.locator("#gen-status").innerText().catch(() => "");
      if (status) console.error("generate status:\n" + status);
    }
    throw e;
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(appCopy, { recursive: true, force: true });
    await vv.close();
    cl.server.close();
    if (errors.length) console.error("console errors:", errors);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

async function checkVideo(file, tag) {
  const { ffmpeg, ffprobe } = render.tools();
  const info = await render.probe(ffprobe, file);
  assert.strictEqual(info.width, 1080);
  assert.strictEqual(info.height, 1920);
  assert.ok(info.hasAudio);
  // 確認用に、各カットの途中のコマを並べた画像を作る
  execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-i", file, "-vf", "fps=2,scale=270:480,tile=8x2", "-frames:v", "1", path.join(SHOTS, `frames-${tag}.png`)]);
  console.log(tag, "duration", info.duration.toFixed(2));
}
