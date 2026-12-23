// AI を呼ぶ部分を、偽の API サーバーで確かめる（本物の API キーは使わない）。
// Claude / ChatGPT / Gemini / OpenAI 互換 のそれぞれで、リクエストの形・うまくいかないときの切り替え・
// モデルの自動選択・エラーの日本語化・返答の当て方を確認する。
const http = require("http");
const assert = require("assert");

const TelopFX = require("../src/shared/telop.js");

const STYLE_REPLY = {
  name: "回転しながら",
  spec: { ...TelopFX.PRESETS[3].spec, from: { ...TelopFX.PRESETS[3].spec.from, rotate: 9999 }, style: { ...TelopFX.PRESETS[3].spec.style, color: "red" } },
};
const REVISE_REPLY = {
  summary: "・2カット目のテロップを大きくしました",
  cuts: [
    { index: 0, telopText: "ひとつめ", telopStyle: "pop", narrationText: "いち", voiceId: null, se: "ポン", seOffset: 0.3, durationMode: "auto", duration: 3, keepAudio: false, audioVolume: 1, trimStart: 0 },
    { index: 1, telopText: "ふたつめ!", telopStyle: "new:big", effect: "shuchu", narrationText: "に", voiceId: 3, se: "存在しない音", seOffset: 0, durationMode: "manual", duration: 999, keepAudio: true, audioVolume: 1, trimStart: 2 },
  ],
  hookText: "直した**見出し**\\n2行目",
  hookStyle: "hookYellow",
  bgm: null,
  bgmVolume: 0.2,
  voiceId: 1,
  narrationSpeed: 1.2,
  seVolume: 0.7,
  newStyles: [{ key: "big", name: "でっかく", spec: { ...TelopFX.PRESETS[1].spec, style: { ...TelopFX.PRESETS[1].spec.style, fontScale: 1.8 } } }],
};

// おまかせ（全自動）の返答。素材は 0: 横の動画（6 秒・音あり）, 1: 縦の動画（1.5 秒・音なし）, 2: 写真
const AUTO_REPLY = {
  summary: "・横の動画で始めて、写真で締めました",
  cuts: [
    { material: 0, trimStart: 1, telopText: "はじまり", telopStyle: "pop", narrationText: "はじめます", voiceId: null, se: "ポン", seOffset: 0.2, durationMode: "auto", duration: 3, keepAudio: true, audioVolume: 0.5 },
    { material: 0, trimStart: 99, telopText: "つづき", telopStyle: "new:big", narrationText: "", voiceId: 3, se: null, seOffset: 0, durationMode: "auto", duration: 2, keepAudio: false, audioVolume: 1 },
    { material: 9, trimStart: 0, telopText: "無い素材", telopStyle: "pop", narrationText: "", voiceId: null, se: null, seOffset: 0, durationMode: "manual", duration: 2, keepAudio: false, audioVolume: 1 },
    { material: 1, trimStart: 0, telopText: "縦", telopStyle: "fade", narrationText: "", voiceId: null, se: null, seOffset: 0, durationMode: "manual", duration: 1.5, keepAudio: true, audioVolume: 1 },
    { material: 2, trimStart: 5, telopText: "写真", telopStyle: "fade", narrationText: "写真です", voiceId: 99, se: null, seOffset: 0, durationMode: "auto", duration: 3, keepAudio: true, audioVolume: 1 },
  ],
  bgm: "x",
  bgmVolume: 0.2,
  voiceId: 2,
  narrationSpeed: 1.1,
  seVolume: 0.7,
  newStyles: [{ key: "big", name: "でっかく", spec: { ...TelopFX.PRESETS[1].spec, style: { ...TelopFX.PRESETS[1].spec.style, fontScale: 1.8 } } }],
};

// どれを返すかは、送られてきたスキーマの中身で決める（"material": は画像の base64 には現れない。
// スキーマが文章の中に入るときは \"material\": になる）
function replyFor(bodyText) {
  if (/\\?"material\\?":/.test(bodyText)) return AUTO_REPLY;
  return /newStyles/.test(bodyText) ? REVISE_REPLY : STYLE_REPLY;
}

function startMock() {
  const requests = [];
  const flags = { geminiRejectSchema: false, openaiRejectSchema: false };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : null;
      const u = new URL(req.url, "http://x");
      requests.push({ method: req.method, path: u.pathname, query: u.searchParams, headers: req.headers, body });
      const json = (status, obj) => {
        res.statusCode = status;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(obj));
      };
      const auth = req.headers.authorization || "";

      // ── Anthropic ──
      if (u.pathname === "/v1/messages") {
        // 本物と同じく、大きなスキーマ（修正指示・おまかせ）は構造化出力で断る。断られたら、スキーマを指示に書いて形の指定なしで頼み直す
        if (body.output_config && body.output_config.format && JSON.stringify(body.output_config.format.schema).length > 3900) {
          return json(400, { type: "error", error: { type: "invalid_request_error", message: "The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools." } });
        }
        return json(200, {
          id: "msg_test", type: "message", role: "assistant", model: body.model,
          content: [{ type: "text", text: JSON.stringify(replyFor(raw)) }],
          stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 },
        });
      }
      if (u.pathname === "/v1/models") {
        return json(200, { data: [{ type: "model", id: "claude-opus-5-5", display_name: "Claude Opus 5.5", created_at: "2026-01-01T00:00:00Z" }], has_more: false, first_id: "claude-opus-5-5", last_id: "claude-opus-5-5" });
      }

      // ── OpenAI ──
      if (u.pathname.startsWith("/openai/v1/")) {
        if (auth !== "Bearer sk-openai") return json(401, { error: { message: "Incorrect API key provided", type: "invalid_request_error" } });
        if (u.pathname === "/openai/v1/models") {
          return json(200, { object: "list", data: ["gpt-5.5", "gpt-6", "gpt-6-mini", "gpt-6-pro", "gpt-6-2026-03-01", "gpt-6-chat-latest", "o4-mini", "text-embedding-3-large", "dall-e-3"].map((id) => ({ id, object: "model" })) });
        }
        if (u.pathname === "/openai/v1/responses") {
          if (flags.openaiRejectSchema && body.text.format.type === "json_schema") return json(400, { error: { message: "json_schema is not supported with this model" } });
          return json(200, {
            id: "resp_test", object: "response", status: "completed", model: body.model,
            output: [
              { type: "reasoning", id: "rs_1", summary: [] },
              { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: JSON.stringify(replyFor(raw)), annotations: [] }] },
            ],
          });
        }
      }

      // ── Gemini ──
      if (u.pathname.startsWith("/gemini/v1beta/")) {
        if (req.headers["x-goog-api-key"] !== "gm-key") return json(400, { error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } });
        if (u.pathname === "/gemini/v1beta/models") {
          const page1 = ["gemini-3.5-pro", "gemini-3.5-flash", "gemini-3.8-flash-lite", "text-embedding-004"];
          const page2 = ["gemini-3.8-flash", "gemini-3.8-pro-preview", "gemini-2.0-flash-001", "imagen-4"];
          const second = u.searchParams.get("pageToken") === "p2";
          const ids = second ? page2 : page1;
          return json(200, {
            models: ids.map((id) => ({ name: "models/" + id, supportedGenerationMethods: /embedding|imagen/.test(id) ? ["embedContent", "predict"] : ["generateContent", "countTokens"] })),
            ...(second ? {} : { nextPageToken: "p2" }),
          });
        }
        if (/^\/gemini\/v1beta\/models\/[^/]+:generateContent$/.test(u.pathname)) {
          if (flags.geminiRejectSchema && body.generationConfig.responseJsonSchema) return json(400, { error: { code: 400, message: "Invalid JSON payload received.", status: "INVALID_ARGUMENT" } });
          return json(200, {
            candidates: [{ content: { role: "model", parts: [{ text: "考え中…", thought: true }, { text: JSON.stringify(replyFor(raw)) }] }, finishReason: "STOP" }],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 },
          });
        }
      }

      // ── OpenAI 互換（Ollama などを想定。キーなし、構造化出力には対応していない） ──
      if (u.pathname === "/compat/v1/models") return json(200, { object: "list", data: [{ id: "qwen3:14b" }, { id: "llama4:8b" }] });
      if (u.pathname === "/compat/v1/chat/completions") {
        if (body.response_format && body.response_format.type === "json_schema") return json(400, { error: { message: "response_format json_schema not supported" } });
        return json(200, {
          id: "chatcmpl-1", object: "chat.completion", model: body.model,
          choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "はい、こちらです。\n```json\n" + JSON.stringify(replyFor(raw)) + "\n```" } }],
        });
      }

      json(404, { error: { message: "not found: " + u.pathname } });
    });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, requests, flags, url: `http://127.0.0.1:${server.address().port}` })));
}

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

function checkStyle(s, who) {
  assert.strictEqual(s.name, "回転しながら", who);
  assert.strictEqual(s.spec.from.rotate, 720, `${who}: 回転角が丸められる`);
  assert.strictEqual(s.spec.style.color, "#ffffff", `${who}: 不正な色は標準に戻る`);
}

function checkRevision(r, who) {
  const p = r.project;
  assert.match(r.summary, /大きく/, who);
  assert.strictEqual(project.cuts[0].telopText, "1", `${who}: 元のプロジェクトは変えない`);
  assert.strictEqual(p.cuts[0].telopStyle, "pop", who);
  assert.deepStrictEqual(p.cuts[0].se, { file: "/se/pon.wav", offset: 0.3 }, who);
  assert.strictEqual(p.cuts[1].se.file, "/se/pon.wav", `${who}: 一覧にない効果音名は無視して今の値のまま`);
  assert.strictEqual(p.customStyles.length, 1, who);
  assert.strictEqual(p.cuts[1].telopStyle, "custom:" + p.customStyles[0].id, who);
  assert.deepStrictEqual(p.cuts[1].effect, { type: "shuchu", color: "" }, `${who}: 画面演出`);
  assert.deepStrictEqual(p.hook, { text: "直した**見出し**\n2行目", style: "hookYellow" }, `${who}: 通しタイトル（\\n は改行に）`);
  assert.strictEqual(p.cuts[0].effect, undefined, `${who}: 返ってこなければ今のまま`);
  assert.strictEqual(p.cuts[1].duration, 60, `${who}: 長さは上限で丸める`);
  assert.strictEqual(p.cuts[1].voiceId, 3, who);
  assert.strictEqual(p.bgm.file, null, who);
  assert.strictEqual(p.narration.voiceId, 1, who);
  assert.strictEqual(p.narration.speed, 1.2, who);
}

async function rejects(promise, re, who) {
  try {
    await promise;
  } catch (e) {
    assert.match(e.message, re, who);
    return;
  }
  assert.fail(`${who}: エラーになるはず`);
}

(async () => {
  const m = await startMock();
  process.env.ANTHROPIC_BASE_URL = m.url;
  process.env.ANTHROPIC_API_KEY = "sk-env-dummy"; // キーを保存していないときに SDK が使う資格情報の代わり
  process.env.SHORTMAKER_OPENAI_BASE = m.url + "/openai/v1";
  process.env.SHORTMAKER_GEMINI_BASE = m.url + "/gemini/v1beta";
  const tasks = require("../src/main/ai/tasks.js");
  const ai = require("../src/main/ai/index.js");
  const since = () => {
    const start = m.requests.length;
    return () => m.requests.slice(start);
  };
  try {
    // ── Claude ──
    {
      let reqs = since();
      checkStyle(await tasks.makeTelopStyle({ provider: "claude", apiKey: "sk-test", model: "claude-opus-5-5" }, { instruction: "くるっと回って出る", sampleText: "テスト" }), "Claude");
      const r0 = reqs()[0];
      assert.strictEqual(r0.path, "/v1/messages");
      assert.strictEqual(r0.body.model, "claude-opus-5-5");
      assert.strictEqual(r0.body.fallbacks, "default");
      assert.match(r0.headers["anthropic-beta"], /server-side-fallback-2026-07-01/);
      assert.strictEqual(r0.body.output_config.format.type, "json_schema");
      assert.strictEqual(r0.body.output_config.effort, "medium");
      // 保存した API キーが使われる（この SDK は Authorization: Bearer で送る）
      assert.ok((r0.headers["x-api-key"] || r0.headers.authorization || "").includes("sk-test"));

      reqs = since();
      checkRevision(await tasks.revise({ provider: "claude", apiKey: null, model: "" }, { project, instruction: "2カット目を大きく", catalog }), "Claude");
      const r1 = reqs()[0];
      assert.strictEqual(r1.body.model, "claude-opus-5-5", "モデルが空なら標準のモデル");
      // キーを保存していないときは、環境変数（または ant auth login）の資格情報を SDK が使う
      assert.ok((r1.headers["x-api-key"] || r1.headers.authorization || "").includes("sk-env-dummy"));
      assert.deepStrictEqual(await ai.listModels({ provider: "claude", apiKey: "sk-test" }), ["claude-opus-5-5"]);
      console.log("OK: Claude");
    }

    // ── ChatGPT（OpenAI） ──
    {
      let reqs = since();
      const picked = [];
      checkStyle(await tasks.makeTelopStyle({ provider: "openai", apiKey: "sk-openai", model: "" }, { instruction: "くるっと", sampleText: "テスト" }, (id) => picked.push(id)), "ChatGPT");
      assert.deepStrictEqual(picked, ["gpt-6"], "モデルが空なら一覧から mini・pro・日付付きなどを避けて最新を選ぶ");
      const [list, call] = reqs();
      assert.strictEqual(list.path, "/openai/v1/models");
      assert.strictEqual(call.path, "/openai/v1/responses");
      assert.strictEqual(call.headers.authorization, "Bearer sk-openai");
      assert.strictEqual(call.body.model, "gpt-6");
      assert.strictEqual(typeof call.body.instructions, "string");
      assert.strictEqual(typeof call.body.input, "string");
      assert.deepStrictEqual(Object.keys(call.body.text.format).sort(), ["name", "schema", "strict", "type"]);
      assert.strictEqual(call.body.text.format.type, "json_schema");
      assert.strictEqual(call.body.text.format.name, "telop_style");
      assert.strictEqual(call.body.text.format.strict, true);

      // 構造化出力に対応していないモデルなら JSON モードで試し直す
      m.flags.openaiRejectSchema = true;
      reqs = since();
      checkRevision(await tasks.revise({ provider: "openai", apiKey: "sk-openai", model: "gpt-5.5" }, { project, instruction: "2カット目を大きく", catalog }), "ChatGPT");
      const [a, b] = reqs();
      assert.strictEqual(a.body.text.format.type, "json_schema");
      assert.strictEqual(b.body.text.format.type, "json_object");
      assert.match(b.body.instructions, /JSON スキーマ/);
      m.flags.openaiRejectSchema = false;

      await rejects(tasks.makeTelopStyle({ provider: "openai", apiKey: "sk-wrong", model: "gpt-6" }, { instruction: "x", sampleText: "x" }), /API キーが正しくありません/, "ChatGPT のキー違い");
      await rejects(tasks.makeTelopStyle({ provider: "openai", apiKey: null, model: "gpt-6" }, { instruction: "x", sampleText: "x" }), /API キーが設定されていません/, "ChatGPT のキーなし");
      console.log("OK: ChatGPT");
    }

    // ── Gemini ──
    {
      let reqs = since();
      const picked = [];
      checkStyle(await tasks.makeTelopStyle({ provider: "gemini", apiKey: "gm-key", model: "" }, { instruction: "くるっと", sampleText: "テスト" }, (id) => picked.push(id)), "Gemini");
      assert.deepStrictEqual(picked, ["gemini-3.8-flash"], "2 ページ目まで見て、試験版・lite・番号付きを避けた最新の flash");
      const got = reqs();
      assert.deepStrictEqual(got.map((r) => r.path), ["/gemini/v1beta/models", "/gemini/v1beta/models", "/gemini/v1beta/models/gemini-3.8-flash:generateContent"]);
      assert.strictEqual(got[1].query.get("pageToken"), "p2");
      const call = got[2];
      assert.strictEqual(call.headers["x-goog-api-key"], "gm-key");
      assert.ok(!/gm-key/.test(call.path + call.query.toString()), "キーは URL に入れない");
      assert.strictEqual(call.body.generationConfig.responseMimeType, "application/json");
      assert.strictEqual(call.body.generationConfig.responseJsonSchema.type, "object");
      assert.ok(call.body.systemInstruction.parts[0].text.length > 50);
      assert.strictEqual(call.body.contents[0].role, "user");

      // スキーマを受け付けないときは、JSON 指定だけで試し直す
      m.flags.geminiRejectSchema = true;
      reqs = since();
      checkRevision(await tasks.revise({ provider: "gemini", apiKey: "gm-key", model: "models/gemini-3.5-pro" }, { project, instruction: "2カット目を大きく", catalog }), "Gemini");
      const [a, b] = reqs();
      assert.strictEqual(a.path, "/gemini/v1beta/models/gemini-3.5-pro:generateContent", "models/ が付いていても二重にしない");
      assert.ok(a.body.generationConfig.responseJsonSchema);
      assert.ok(!b.body.generationConfig.responseJsonSchema);
      assert.match(b.body.systemInstruction.parts[0].text, /JSON スキーマ/);
      m.flags.geminiRejectSchema = false;

      const ids = await ai.listModels({ provider: "gemini", apiKey: "gm-key" });
      assert.ok(ids.includes("gemini-3.5-pro") && !ids.includes("text-embedding-004") && !ids.includes("imagen-4"), "文章を作れるモデルだけ");
      await rejects(ai.listModels({ provider: "gemini", apiKey: "wrong" }), /Gemini がリクエストを受け付けませんでした（400）: .*API key not valid/, "Gemini のキー違い");
      console.log("OK: Gemini");
    }

    // ── OpenAI 互換 ──
    {
      const cfg = { provider: "compatible", apiKey: null, model: "qwen3:14b", baseUrl: m.url + "/compat/v1/" };
      const reqs = since();
      checkStyle(await tasks.makeTelopStyle(cfg, { instruction: "くるっと", sampleText: "テスト" }), "互換");
      const [a, b] = reqs();
      assert.strictEqual(a.path, "/compat/v1/chat/completions", "URL 末尾の / は取る");
      assert.strictEqual(a.body.response_format.type, "json_schema");
      assert.strictEqual(b.body.response_format.type, "json_object", "構造化出力に対応していなければ JSON モード");
      assert.match(b.body.messages[0].content, /JSON スキーマ/);
      assert.strictEqual(a.headers.authorization, undefined, "キーが空なら送らない");
      checkRevision(await tasks.revise(cfg, { project, instruction: "2カット目を大きく", catalog }), "互換");
      assert.deepStrictEqual(await ai.listModels(cfg), ["llama4:8b", "qwen3:14b"]);
      await rejects(tasks.makeTelopStyle({ ...cfg, baseUrl: "" }, { instruction: "x", sampleText: "x" }), /接続先 URL が設定されていません/, "互換の URL なし");
      await rejects(tasks.makeTelopStyle({ ...cfg, baseUrl: "http://127.0.0.1:1/v1" }, { instruction: "x", sampleText: "x" }), /につながりません/, "互換の接続先なし");
      console.log("OK: OpenAI 互換");
    }

    // ── おまかせ（全自動）：素材集め → 静止画 → 4 種類の AI に画像付きで頼む → プロジェクトを組み立てる ──
    {
      const fs = require("fs");
      const os = require("os");
      const path = require("path");
      const auto = require("../src/main/auto.js");
      const f = require("./fixtures.js").make(path.join(__dirname, ".out"));

      // フォルダを選んだら、中の動画・写真を名前順に（隠しファイル・動画でも写真でもないものは除く。サブフォルダも見る）
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shortmaker-collect-"));
      fs.mkdirSync(path.join(dir, "sub"));
      for (const [src, name] of [[f.landscape, "a2.mp4"], [f.photo, "a10.jpg"], [f.photo, "sub/c.JPG"], [f.photo, ".hidden.jpg"], [f.bgm, "music.mp3"]]) fs.copyFileSync(src, path.join(dir, name));
      fs.writeFileSync(path.join(dir, "memo.txt"), "x");
      assert.deepStrictEqual(auto.collect([dir, f.photo, path.join(dir, "a2.mp4")]).map((p) => path.relative(dir, p)), ["a2.mp4", "a10.jpg", "sub/c.JPG", path.relative(dir, f.photo)]);
      fs.rmSync(dir, { recursive: true, force: true });

      const materials = await auto.describe([f.landscape, f.portrait, f.photo]);
      assert.deepStrictEqual(materials.map((x) => x.thumbs.length), [6, 1, 1], "長い動画は 6 枚、2 秒未満の動画と写真は 1 枚");
      assert.deepStrictEqual(materials.map((x) => x.hasAudio), [true, false, false]);
      assert.ok(materials[0].thumbs.every((t, i, a) => i === 0 || a[i - 1].t < t.t), "時間順");
      const jpeg = (b64) => { const b = Buffer.from(b64, "base64"); return b[0] === 0xff && b[1] === 0xd8; };
      assert.ok(materials.every((x) => x.thumbs.every((t) => jpeg(t.base64))), "静止画は JPEG");
      const landDur = materials[0].duration;

      const oldStyle = { id: "old", name: "前の出方", spec: TelopFX.PRESETS[2].spec };
      const args = { request: "テスト用の紹介動画", materials, catalog, customStyles: [oldStyle] };
      const checkAuto = (r, who) => {
        const p = r.project;
        assert.match(r.summary, /写真で締め/, who);
        assert.strictEqual(p.cuts.length, 4, `${who}: 無い素材を指したカットは捨てる`);
        assert.deepStrictEqual(p.cuts.map((c) => c.media.file), [f.landscape, f.landscape, f.portrait, f.photo], who);
        const [c0, c1, c2, c3] = p.cuts;
        assert.strictEqual(c0.trimStart, 1, who);
        assert.strictEqual(c0.keepAudio, true, who);
        assert.strictEqual(c0.audioVolume, 0.5, who);
        assert.deepStrictEqual(c0.se, { file: "/se/pon.wav", offset: 0.2 }, who);
        assert.strictEqual(c0.durationMode, "auto", who);
        assert.strictEqual(c1.durationMode, "manual", `${who}: ナレーションが無いカットは秒数指定`);
        assert.ok(Math.abs(c1.trimStart - (landDur - 2)) < 0.01, `${who}: カットの長さが素材に収まるよう開始位置を丸める（${c1.trimStart}）`);
        assert.strictEqual(c1.voiceId, 3, who);
        assert.strictEqual(c2.keepAudio, false, `${who}: 音の無い素材は元の音を使わない`);
        assert.strictEqual(c3.trimStart, 0, `${who}: 写真は 0 から`);
        assert.strictEqual(c3.keepAudio, false, who);
        assert.strictEqual(c3.voiceId, null, `${who}: 一覧に無い声は使わない`);
        assert.deepStrictEqual(p.customStyles.map((s) => s.name), ["前の出方", "でっかく"], `${who}: 前からの出方も引き継ぐ`);
        assert.strictEqual(c1.telopStyle, "custom:" + p.customStyles[1].id, who);
        assert.deepStrictEqual(p.bgm, { file: "/bgm/x.mp3", volume: 0.2 }, who);
        assert.strictEqual(p.narration.voiceId, 2, who);
        assert.strictEqual(p.narration.speed, 1.1, who);
      };
      const lastText = (s) => assert.match(s, /## 作りたい動画\nテスト用の紹介動画/);

      let reqs = since();
      checkAuto(await tasks.autoPlan({ provider: "claude", apiKey: "sk-test", model: "claude-opus-5-5" }, args), "おまかせ Claude");
      // スキーマが大きすぎると断られたら、スキーマを指示に書いて、形の指定なしで頼み直す（画像はそのまま）
      const [rejected, retried] = reqs();
      assert.strictEqual(rejected.body.output_config.format.type, "json_schema");
      assert.strictEqual(retried.body.output_config.format, undefined, "頼み直しは形の指定なし");
      assert.match(retried.body.system, /返答は次の JSON スキーマに合う JSON だけ/);
      assert.deepStrictEqual(retried.body.messages, rejected.body.messages);
      const cc = reqs()[0].body.messages[0].content;
      assert.strictEqual(cc.filter((b) => b.type === "image").length, 8);
      assert.match(cc[0].text, /^素材 0（0\.\d秒あたり）$/);
      assert.strictEqual(cc[1].source.media_type, "image/jpeg");
      assert.ok(jpeg(cc[1].source.data));
      lastText(cc[cc.length - 1].text);

      reqs = since();
      checkAuto(await tasks.autoPlan({ provider: "openai", apiKey: "sk-openai", model: "gpt-6" }, args), "おまかせ ChatGPT");
      const ob = reqs()[0].body;
      assert.strictEqual(ob.text.format.name, "auto_plan");
      const oc = ob.input[0].content;
      const oi = oc.filter((b) => b.type === "input_image");
      assert.strictEqual(oi.length, 8);
      assert.ok(oi[0].image_url.startsWith("data:image/jpeg;base64,") && oi[0].detail === "low");
      lastText(oc[oc.length - 1].text);

      reqs = since();
      checkAuto(await tasks.autoPlan({ provider: "gemini", apiKey: "gm-key", model: "gemini-3.8-flash" }, args), "おまかせ Gemini");
      const gp = reqs()[0].body.contents[0].parts;
      assert.strictEqual(gp.filter((x) => x.inlineData).length, 8);
      assert.strictEqual(gp[1].inlineData.mimeType, "image/jpeg");
      lastText(gp[gp.length - 1].text);

      reqs = since();
      checkAuto(await tasks.autoPlan({ provider: "compatible", apiKey: null, model: "qwen3:14b", baseUrl: m.url + "/compat/v1" }, args), "おまかせ 互換");
      const [, xb] = reqs();
      const xc = xb.body.messages[1].content;
      assert.strictEqual(xc.filter((b) => b.type === "image_url").length, 8, "JSON モードで試し直すときも画像を付ける");
      lastText(xc[xc.length - 1].text);

      // VOICEVOX につながっていなければ、ナレーションなし・秒数指定で作る
      reqs = since();
      const quiet = await tasks.autoPlan({ provider: "claude", apiKey: "sk-test", model: "claude-opus-5-5" }, { ...args, catalog: { ...catalog, voices: [] } });
      assert.ok(quiet.project.cuts.every((c) => c.narrationText === "" && c.durationMode === "manual" && c.voiceId === null));
      assert.strictEqual(quiet.project.narration.voiceId, null);
      assert.match(reqs()[0].body.system, /VOICEVOX につながっていない/);

      // 使える素材を 1 つも指さなかったら、わかるエラーにする
      assert.throws(() => tasks.buildAutoProject({ cuts: [{ material: 7 }] }, materials, catalog, []), /カットを作れませんでした/);
      console.log("OK: おまかせ（素材集め・静止画・4 種類の AI・組み立て）");
    }

    // ── 返答の取り出し・モデル選び ──
    {
      const { extractJSON, pickOpenAIModel } = require("../src/main/ai/openai.js");
      const { pickGeminiModel } = require("../src/main/ai/gemini.js");
      assert.strictEqual(extractJSON('前置き {"a":1} あと'), '{"a":1}');
      assert.strictEqual(extractJSON('```json\n{"a":1}\n```'), '{"a":1}');
      assert.strictEqual(pickOpenAIModel(["gpt-5", "gpt-5.5", "gpt-10"]), "gpt-10", "番号は数として比べる");
      assert.strictEqual(pickOpenAIModel(["o4-mini", "whisper-1"]), null);
      assert.strictEqual(pickGeminiModel(["gemini-3.5-pro"]), "gemini-3.5-pro", "flash が無ければ pro");
      console.log("OK: 返答の取り出し・モデル選び");
    }
    console.log("OK: AI の呼び出し（4 種類）");
  } finally {
    m.server.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
