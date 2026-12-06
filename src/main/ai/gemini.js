// Gemini（Google）。generateContent の REST API を使う。
const { AiError, postJSON, getJSON } = require("./errors.js");
const { extractJSON } = require("./openai.js");

const GEMINI_BASE = process.env.SHORTMAKER_GEMINI_BASE || "https://generativelanguage.googleapis.com/v1beta";

function modelPath(model) {
  const m = String(model || "").replace(/^models\//, "");
  return `models/${encodeURIComponent(m)}`;
}

async function askGemini(cfg, { system, user, schema, images }) {
  if (!cfg.apiKey) throw new AiError("Gemini の API キーが設定されていません。「設定」で入れてください");
  if (!cfg.model) throw new AiError("Gemini のモデルが選ばれていません。「設定」で選んでください");
  const url = `${GEMINI_BASE}/${modelPath(cfg.model)}:generateContent`;
  const headers = { "x-goog-api-key": cfg.apiKey };
  // 画像があれば、ラベルの文と画像を交互に並べ、最後に本文を置く
  const imageParts = (images || []).flatMap((img) => [{ text: img.label }, { inlineData: { mimeType: img.mime, data: img.base64 } }]);
  const base = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [...imageParts, { text: user }] }],
  };
  let res;
  try {
    res = await postJSON("Gemini", url, headers, {
      ...base,
      generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema },
    });
  } catch (e) {
    if (e.status !== 400) throw e;
    // スキーマの書き方が受け付けられなかったときは、JSON 指定と文章での説明だけで試す
    res = await postJSON("Gemini", url, headers, {
      systemInstruction: { parts: [{ text: `${system}\n\n返答は次の JSON スキーマに合う JSON だけにしてください:\n${JSON.stringify(schema)}` }] },
      contents: base.contents,
      generationConfig: { responseMimeType: "application/json" },
    });
  }
  if (res.promptFeedback && res.promptFeedback.blockReason) {
    throw new AiError(`Gemini がこの指示には応じられないと判断しました（${res.promptFeedback.blockReason}）`);
  }
  const cand = (res.candidates || [])[0];
  if (!cand) throw new AiError("Gemini から返答がありませんでした");
  if (cand.finishReason === "MAX_TOKENS") throw new AiError("Gemini の返答が途中で切れました。もう一度試してください");
  if (["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"].includes(cand.finishReason)) {
    throw new AiError(`Gemini がこの指示には応じられないと判断しました（${cand.finishReason}）`);
  }
  const text = ((cand.content && cand.content.parts) || []).filter((p) => !p.thought).map((p) => p.text || "").join("");
  return extractJSON(text);
}

async function listGemini(cfg) {
  if (!cfg.apiKey) throw new AiError("先に Gemini の API キーを入れてください");
  const out = [];
  let token = "";
  for (let page = 0; page < 10; page++) {
    const res = await getJSON("Gemini", `${GEMINI_BASE}/models?pageSize=1000${token ? "&pageToken=" + encodeURIComponent(token) : ""}`, { "x-goog-api-key": cfg.apiKey });
    for (const m of res.models || []) {
      if ((m.supportedGenerationMethods || []).includes("generateContent")) out.push(String(m.name).replace(/^models\//, ""));
    }
    token = res.nextPageToken;
    if (!token) break;
  }
  return out.sort();
}

/**
 * 一覧から、ふだん使いに向くモデルを選ぶ。
 * 無料枠でも使えて速い flash の、いちばん新しい番号を選ぶ（無ければ pro）。試験版は避ける。
 * もっと賢いモデルにしたいときは、設定で pro などを選べる。
 */
function pickGeminiModel(ids) {
  const skip = /(embedding|image|tts|audio|live|vision|aqa|learnlm|lite|nano|robotics|computer|exp|preview|latest|-\d{3}$)/;
  const cands = ids.filter((id) => /^gemini-\d/.test(id) && !skip.test(id));
  const ver = (id) => parseFloat((/gemini-(\d+(?:\.\d+)?)/.exec(id) || [0, 0])[1]);
  const best = (re) => cands.filter((id) => re.test(id)).sort((a, b) => ver(b) - ver(a))[0];
  return best(/-flash\b/) || best(/-pro\b/) || cands.sort((a, b) => ver(b) - ver(a))[0] || null;
}

module.exports = { askGemini, listGemini, pickGeminiModel };
