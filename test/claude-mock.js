// Claude を呼ぶ部分を、偽の API サーバーで確かめる（本物の API キーは使わない）。
// リクエストの形（モデル、構造化出力、フォールバック）と、返答の当て方を確認する。
const http = require("http");
const assert = require("assert");

function startMock(replyFor) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const json = JSON.parse(body || "{}");
      requests.push({ url: req.url, headers: req.headers, body: json });
      const out = replyFor(json);
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: json.model,
          content: [{ type: "text", text: JSON.stringify(out) }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 10 },
        }),
      );
    });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, requests, url: `http://127.0.0.1:${server.address().port}` })));
}

(async () => {
  const TelopFX = require("../src/shared/telop.js");
  let mode = "style";
  const m = await startMock(() =>
    mode === "style"
      ? { name: "回転しながら", spec: { ...TelopFX.PRESETS[3].spec, from: { ...TelopFX.PRESETS[3].spec.from, rotate: 9999 }, style: { ...TelopFX.PRESETS[3].spec.style, color: "red" } } }
      : {
          summary: "・2カット目のテロップを大きくしました",
          cuts: [
            { index: 0, telopText: "ひとつめ", telopStyle: "pop", narrationText: "いち", voiceId: null, se: "ポン", seOffset: 0.3, durationMode: "auto", duration: 3, keepAudio: false, audioVolume: 1, trimStart: 0 },
            { index: 1, telopText: "ふたつめ!", telopStyle: "new:big", narrationText: "に", voiceId: 3, se: "存在しない音", seOffset: 0, durationMode: "manual", duration: 999, keepAudio: true, audioVolume: 1, trimStart: 2 },
          ],
          bgm: null,
          bgmVolume: 0.2,
          voiceId: 1,
          narrationSpeed: 1.2,
          seVolume: 0.7,
          newStyles: [{ key: "big", name: "でっかく", spec: { ...TelopFX.PRESETS[1].spec, style: { ...TelopFX.PRESETS[1].spec.style, fontScale: 1.8 } } }],
        },
  );
  process.env.ANTHROPIC_BASE_URL = m.url;
  const claude = require("../src/main/claude.js");
  try {
    const s = await claude.makeTelopStyle("sk-test", { instruction: "くるっと回って出る", sampleText: "テスト" });
    assert.strictEqual(s.name, "回転しながら");
    assert.strictEqual(s.spec.from.rotate, 720, "回転角が丸められる");
    assert.strictEqual(s.spec.style.color, "#ffffff", "不正な色は標準に戻る");
    const r0 = m.requests[0];
    assert.match(r0.url, /^\/v1\/messages/);
    assert.strictEqual(r0.body.model, "claude-opus-5-5");
    assert.strictEqual(r0.body.fallbacks, "default");
    assert.match(r0.headers["anthropic-beta"], /server-side-fallback-2026-07-01/);
    assert.strictEqual(r0.body.output_config.format.type, "json_schema");
    assert.strictEqual(r0.body.output_config.effort, "medium");
    // 保存した API キーが使われる（この SDK は Authorization: Bearer で送る）
    assert.ok((r0.headers["x-api-key"] || r0.headers.authorization || "").includes("sk-test"));

    mode = "revise";
    const project = {
      cuts: [
        { media: { file: "/a.mp4", type: "video", name: "a.mp4" }, telopText: "1", telopStyle: "fade", narrationText: "", se: { file: null, offset: 0 } },
        { media: { file: "/b.jpg", type: "image", name: "b.jpg" }, telopText: "2", telopStyle: "fade", narrationText: "", se: { file: "/se/pon.wav", offset: 0 } },
      ],
      customStyles: [],
      bgm: { file: "/bgm/x.mp3", volume: 0.25 },
      narration: { voiceId: 2, speed: 1 },
      seVolume: 0.8,
    };
    const catalog = {
      bgm: [{ name: "x", file: "/bgm/x.mp3" }],
      se: [{ name: "ポン", file: "/se/pon.wav" }],
      voices: [{ id: 1, name: "A" }, { id: 2, name: "B" }, { id: 3, name: "C" }],
    };
    const r = await claude.revise(null, { project, instruction: "2カット目を大きく", catalog });
    const p = r.project;
    assert.match(r.summary, /大きく/);
    assert.strictEqual(project.cuts[0].telopText, "1", "元のプロジェクトは変えない");
    assert.strictEqual(p.cuts[0].telopStyle, "pop");
    assert.deepStrictEqual(p.cuts[0].se, { file: "/se/pon.wav", offset: 0.3 });
    assert.strictEqual(p.cuts[1].se.file, "/se/pon.wav", "一覧にない効果音名は無視して今の値のまま");
    assert.strictEqual(p.customStyles.length, 1);
    assert.strictEqual(p.cuts[1].telopStyle, "custom:" + p.customStyles[0].id);
    assert.strictEqual(p.cuts[1].duration, 60, "長さは上限で丸める");
    assert.strictEqual(p.cuts[1].voiceId, 3);
    assert.strictEqual(p.bgm.file, null);
    assert.strictEqual(p.narration.voiceId, 1);
    assert.strictEqual(p.narration.speed, 1.2);
    const r1 = m.requests[1];
    // キーを保存していないときは、環境変数（または ant auth login）の資格情報を SDK が使う
    assert.ok((r1.headers["x-api-key"] || r1.headers.authorization || "").includes("sk-env-dummy"));
    console.log("OK: Claude の呼び出しと修正の当て方");
  } finally {
    m.server.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
