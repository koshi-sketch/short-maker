// どの AI を使うかの切り替え口。テロップの出方づくりと修正指示（tasks.js）は、ここの askJSON だけを使う。
const claude = require("./claude.js");
const openai = require("./openai.js");
const gemini = require("./gemini.js");
const { AiError } = require("./errors.js");

const PROVIDERS = [
  { id: "claude", name: "Claude（Anthropic）", short: "Claude", defaultModel: claude.DEFAULT_MODEL, keyOptional: true,
    keyHelp: "ターミナルで ant auth login を済ませてあれば空のままで使えます。キーは console.anthropic.com で作れます。" },
  { id: "openai", name: "ChatGPT（OpenAI）", short: "ChatGPT", defaultModel: "",
    keyHelp: "platform.openai.com の API キーを入れます。ChatGPT（アプリ）の有料プランとは別の、API の支払い設定が必要です。" },
  { id: "gemini", name: "Gemini（Google）", short: "Gemini", defaultModel: "",
    keyHelp: "Google AI Studio（aistudio.google.com）で API キーを作って入れます。" },
  { id: "compatible", name: "その他（OpenAI 互換）", short: "AI", defaultModel: "", keyOptional: true, needsBaseUrl: true,
    keyHelp: "OpenRouter・Ollama・LM Studio など、OpenAI と同じ形の API を持つ接続先。Ollama なら URL は http://localhost:11434/v1 で、キーは空のまま。" },
];

function provider(id) {
  return PROVIDERS.find((p) => p.id === id) || PROVIDERS[0];
}

async function listModels(cfg) {
  switch (cfg.provider) {
    case "openai":
      return openai.listOpenAI(cfg);
    case "gemini":
      return gemini.listGemini(cfg);
    case "compatible":
      return openai.listCompatible(cfg);
    default:
      return claude.listModels(cfg);
  }
}

/**
 * cfg: { provider, apiKey, model, baseUrl }。model が空なら一覧から自動で選ぶ（onModelPicked で保存できる）
 * 返り値は JSON として読んだオブジェクト
 */
async function askJSON(cfg, req, onModelPicked = () => {}) {
  cfg = { ...cfg };
  if (!cfg.model && (cfg.provider === "openai" || cfg.provider === "gemini")) {
    const ids = await listModels(cfg);
    cfg.model = cfg.provider === "openai" ? openai.pickOpenAIModel(ids) : gemini.pickGeminiModel(ids);
    if (!cfg.model) throw new AiError(`${provider(cfg.provider).name} で使えるモデルが見つかりません。「設定」でモデルを選んでください`);
    onModelPicked(cfg.model);
  }
  let text;
  switch (cfg.provider) {
    case "openai":
      text = await openai.askOpenAI(cfg, req);
      break;
    case "gemini":
      text = await gemini.askGemini(cfg, req);
      break;
    case "compatible":
      text = await openai.askCompatible(cfg, req);
      break;
    default:
      text = await claude.askJSON(cfg, req);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new AiError(`${provider(cfg.provider).short} の返答を読み取れませんでした。もう一度試してください`);
  }
}

module.exports = { PROVIDERS, provider, listModels, askJSON, AiError };
