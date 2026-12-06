// ChatGPT（OpenAI）と、OpenAI 互換の接続先（OpenRouter、Ollama、LM Studio など）。
// OpenAI 本体は Responses API（新しいモデルはこちらでしか使えないものがある）、
// 互換の接続先は対応の広い Chat Completions を使う。
const { AiError, postJSON, getJSON } = require("./errors.js");

const OPENAI_BASE = process.env.SHORTMAKER_OPENAI_BASE || "https://api.openai.com/v1";

function trimBase(url) {
  return String(url || "").replace(/\/+$/, "");
}

function authHeaders(apiKey) {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

// ── OpenAI（Responses API） ─────────────────────────────

function dataUrl(img) {
  return `data:${img.mime};base64,${img.base64}`;
}

/** Responses API の input。画像があれば、ラベルの文と画像を交互に並べ、最後に本文を置く */
function responsesInput(user, images) {
  if (!images || !images.length) return user;
  return [{
    role: "user",
    content: [
      ...images.flatMap((img) => [{ type: "input_text", text: img.label }, { type: "input_image", image_url: dataUrl(img), detail: "low" }]),
      { type: "input_text", text: user },
    ],
  }];
}

async function askOpenAI(cfg, { system, user, schema, schemaName, images }) {
  if (!cfg.apiKey) throw new AiError("ChatGPT（OpenAI）の API キーが設定されていません。「設定」で入れてください");
  if (!cfg.model) throw new AiError("ChatGPT（OpenAI）のモデルが選ばれていません。「設定」で選んでください");
  const url = `${OPENAI_BASE}/responses`;
  const input = responsesInput(user, images);
  let res;
  try {
    res = await postJSON("ChatGPT", url, authHeaders(cfg.apiKey), {
      model: cfg.model,
      instructions: system,
      input,
      text: { format: { type: "json_schema", name: schemaName || "result", schema, strict: true } },
    });
  } catch (e) {
    if (e.status !== 400) throw e;
    // 構造化出力に対応していないモデルのときは、JSON モードと文章での説明で試す
    res = await postJSON("ChatGPT", url, authHeaders(cfg.apiKey), {
      model: cfg.model,
      instructions: schemaHint(system, schema),
      input,
      text: { format: { type: "json_object" } },
    });
  }
  if (res.status === "incomplete") {
    const why = res.incomplete_details && res.incomplete_details.reason;
    throw new AiError(why === "content_filter" ? "ChatGPT がこの指示には応じられないと判断しました" : "ChatGPT の返答が途中で切れました。もう一度試してください");
  }
  let text = "";
  for (const item of res.output || []) {
    if (item.type !== "message") continue;
    for (const c of item.content || []) {
      if (c.type === "refusal") throw new AiError("ChatGPT がこの指示には応じられないと判断しました: " + (c.refusal || ""));
      if (c.type === "output_text") text += c.text;
    }
  }
  if (!text && typeof res.output_text === "string") text = res.output_text;
  return text;
}

// ── OpenAI 互換（Chat Completions） ─────────────────────

async function askCompatible(cfg, { system, user, schema, schemaName, images }) {
  const base = trimBase(cfg.baseUrl);
  if (!base) throw new AiError("OpenAI 互換の接続先 URL が設定されていません。「設定」で入れてください");
  if (!cfg.model) throw new AiError("OpenAI 互換の接続先のモデルが選ばれていません。「設定」で選んでください");
  // 画像があれば、ラベルの文と画像を交互に並べ、最後に本文を置く（画像を読めるモデルが必要）
  const userContent = images && images.length
    ? [...images.flatMap((img) => [{ type: "text", text: img.label }, { type: "image_url", image_url: { url: dataUrl(img) } }]), { type: "text", text: user }]
    : user;
  const messages = [
    { role: "system", content: system },
    { role: "user", content: userContent },
  ];
  // 構造化出力 → JSON モード → 指示だけ、の順に試す（接続先によって対応がまちまちなため）
  const formats = [
    { type: "json_schema", json_schema: { name: schemaName || "result", schema, strict: true } },
    { type: "json_object" },
    null,
  ];
  let lastErr;
  for (const fmt of formats) {
    const body = { model: cfg.model, messages: fmt && fmt.type === "json_schema" ? messages : withSchemaHint(messages, schema) };
    if (fmt) body.response_format = fmt;
    try {
      const res = await postJSON("AI（OpenAI 互換）", `${base}/chat/completions`, authHeaders(cfg.apiKey), body);
      const choice = (res.choices || [])[0] || {};
      const msg = choice.message || {};
      if (msg.refusal) throw new AiError("AI がこの指示には応じられないと判断しました: " + msg.refusal);
      if (choice.finish_reason === "length") throw new AiError("AI の返答が途中で切れました。もう一度試してください");
      return extractJSON(typeof msg.content === "string" ? msg.content : "");
    } catch (e) {
      lastErr = e;
      // 形式に対応していない（400 / 422）ときだけ、次の方式で試す
      if (!(e.status === 400 || e.status === 422)) throw e;
    }
  }
  throw lastErr;
}

function schemaHint(system, schema) {
  return `${system}\n\n返答は次の JSON スキーマに合う JSON だけにしてください（説明文やコードブロックは付けない）:\n${JSON.stringify(schema)}`;
}

function withSchemaHint(messages, schema) {
  return [{ role: "system", content: schemaHint(messages[0].content, schema) }, messages[1]];
}

/** 前後に説明文やコードブロックが付いていても、JSON の部分だけを取り出す */
function extractJSON(text) {
  const s = String(text || "").trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(s);
  if (fence) return fence[1].trim();
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  return a >= 0 && b > a ? s.slice(a, b + 1) : s;
}

// ── モデル一覧 ─────────────────────────────────────────

async function listOpenAI(cfg) {
  if (!cfg.apiKey) throw new AiError("先に ChatGPT（OpenAI）の API キーを入れてください");
  const res = await getJSON("ChatGPT", `${OPENAI_BASE}/models`, authHeaders(cfg.apiKey));
  return (res.data || []).map((m) => m.id).filter((id) => /^(gpt|o\d|chatgpt)/.test(id)).sort();
}

async function listCompatible(cfg) {
  const base = trimBase(cfg.baseUrl);
  if (!base) throw new AiError("先に接続先の URL を入れてください");
  const res = await getJSON("AI（OpenAI 互換）", `${base}/models`, authHeaders(cfg.apiKey));
  return (res.data || []).map((m) => m.id).sort();
}

/** 一覧から、ふだん使いに向くモデルを選ぶ（いちばん新しい番号の、mini などが付かない GPT） */
function pickOpenAIModel(ids) {
  const skip = /(mini|nano|pro|audio|realtime|search|transcribe|tts|image|codex|oss|instruct|preview|chat-latest|\d{4}-\d{2}-\d{2})/;
  const cands = ids.filter((id) => /^gpt-\d/.test(id) && !skip.test(id));
  cands.sort((a, b) => versionOf(b) - versionOf(a));
  return cands[0] || null;
}

function versionOf(id) {
  const m = /(\d+(?:\.\d+)?)/.exec(id);
  return m ? parseFloat(m[1]) : 0;
}

module.exports = { askOpenAI, askCompatible, listOpenAI, listCompatible, pickOpenAIModel, extractJSON };
