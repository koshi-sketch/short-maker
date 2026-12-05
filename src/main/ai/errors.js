// AI 接続まわりの共通部品（エラーと HTTP）。
class AiError extends Error {}

/** HTTP の状態コードを、画面に出す日本語の説明にする */
function httpMessage(provider, status, body) {
  const detail = String(body || "").slice(0, 300);
  if (status === 401) return `${provider} の API キーが正しくありません（設定で確認してください）`;
  if (status === 403) return `この API キーでは ${provider} のこのモデルを使えません: ${detail}`;
  if (status === 404) return `${provider} のモデルか URL が見つかりません。設定のモデル名・URL を確認してください`;
  if (status === 429) return `${provider} の利用上限に達しました（残高や無料枠も確認してください）。少し待ってから試してください`;
  if (status >= 500) return `${provider} 側でエラーが起きました（${status}）。少し待ってから試してください`;
  return `${provider} がリクエストを受け付けませんでした（${status}）: ${detail}`;
}

/** fetch して JSON を返す。失敗は AiError にする（status を付けて投げる） */
async function postJSON(provider, url, headers, body, timeoutMs = 180000) {
  return requestJSON(provider, url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }, timeoutMs);
}

async function getJSON(provider, url, headers, timeoutMs = 20000) {
  return requestJSON(provider, url, { method: "GET", headers }, timeoutMs);
}

async function requestJSON(provider, url, opts, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, { ...opts, signal: ac.signal });
  } catch (e) {
    if (e.name === "AbortError") throw new AiError(`${provider} から応答がありません（時間切れ）`);
    throw new AiError(`${provider} につながりません（${(e.cause && e.cause.code) || e.message}）。URL やネットワークを確認してください`);
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  if (!res.ok) throw Object.assign(new AiError(httpMessage(provider, res.status, text)), { status: res.status, body: text });
  try {
    return JSON.parse(text);
  } catch {
    throw new AiError(`${provider} の返答を読み取れませんでした`);
  }
}

module.exports = { AiError, postJSON, getJSON, httpMessage };
