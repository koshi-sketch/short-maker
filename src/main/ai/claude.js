// Claude（Anthropic）。公式 SDK で呼ぶ。
// API キーを保存していなければ、SDK が ANTHROPIC_API_KEY や `ant auth login` の資格情報を探す。
const Anthropic = require("@anthropic-ai/sdk");
const { AiError } = require("./errors.js");
const { extractJSON } = require("./openai.js");

const AnthropicClient = Anthropic.default || Anthropic;
const DEFAULT_MODEL = "claude-opus-5-5";

function client(apiKey) {
  return apiKey ? new AnthropicClient({ apiKey }) : new AnthropicClient();
}

/** 画像があれば、ラベルの文と画像を交互に並べ、最後に本文を置く */
function userContent(user, images) {
  if (!images || !images.length) return user;
  return [
    ...images.flatMap((img) => [
      { type: "text", text: img.label },
      { type: "image", source: { type: "base64", media_type: img.mime, data: img.base64 } },
    ]),
    { type: "text", text: user },
  ];
}

/**
 * まず構造化出力（JSON スキーマで形を決める）で頼む。スキーマが大きすぎる・受け付けられないと断られたら
 * （「The compiled grammar is too large」など）、スキーマを指示の文に書いて、形の指定なしでもう一度頼む
 */
async function askJSON(cfg, { system, user, schema, images }) {
  const base = {
    model: cfg.model || DEFAULT_MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    messages: [{ role: "user", content: userContent(user, images) }],
  };
  let res;
  let structured = true;
  try {
    res = await client(cfg.apiKey).beta.messages.create({
      ...base,
      output_config: { effort: "medium", format: { type: "json_schema", schema } },
      system,
    });
  } catch (e) {
    if (!isSchemaRejected(e)) throw new AiError(explain(e));
    structured = false;
    try {
      res = await client(cfg.apiKey).beta.messages.create({
        ...base,
        output_config: { effort: "medium" },
        system: `${system}\n\n返答は次の JSON スキーマに合う JSON だけにしてください（説明文やコードブロックは付けない）:\n${JSON.stringify(schema)}`,
      });
    } catch (e2) {
      throw new AiError(explain(e2));
    }
  }
  if (res.stop_reason === "refusal") throw new AiError("Claude がこの指示には応じられないと判断しました。言い方を変えて試してください");
  if (res.stop_reason === "max_tokens") throw new AiError("Claude の返答が途中で切れました。もう一度試してください");
  const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return structured ? text : extractJSON(text);
}

/** 構造化出力のスキーマが断られた 400 か（ほかの 400 は、言い直しても通らないのでそのまま伝える） */
function isSchemaRejected(e) {
  const A = AnthropicClient;
  if (!(e instanceof A.BadRequestError)) return false;
  return /grammar|schema|output_config|format|strict/i.test(String(e.message || ""));
}

function explain(e) {
  const A = AnthropicClient;
  if (e instanceof A.AuthenticationError) return "Claude の API キーが正しくありません（設定で確認してください）";
  if (e instanceof A.PermissionDeniedError) return "この API キーでは Claude を使えません（権限がありません）";
  if (e instanceof A.NotFoundError) return "Claude のモデルが見つかりません。設定のモデル名を確認してください";
  if (e instanceof A.RateLimitError) return "Claude の利用上限に達しました。少し待ってから試してください";
  if (e instanceof A.BadRequestError) return "Claude へのリクエストが受け付けられませんでした: " + e.message;
  if (e instanceof A.APIConnectionError) return "Claude につながりません。ネットワークを確認してください";
  if (e instanceof A.APIError) return `Claude でエラーが起きました（${e.status}）: ${e.message}`;
  if (/authentication|api key|apiKey/i.test(String(e && e.message))) {
    return "Claude の API キーが設定されていません。「設定」で入れるか、ターミナルで ant auth login を実行してください";
  }
  return String((e && e.message) || e);
}

async function listModels(cfg) {
  try {
    const out = [];
    for await (const m of client(cfg.apiKey).models.list()) out.push(m.id);
    return out;
  } catch (e) {
    throw new AiError(explain(e));
  }
}

module.exports = { askJSON, listModels, DEFAULT_MODEL };
