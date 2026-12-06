// VOICEVOX エンジンとのやりとり。VOICEVOX アプリを起動しておくと http://127.0.0.1:50021 で待ち受けている。
const fs = require("fs");

function base(url) {
  return String(url || "http://127.0.0.1:50021").replace(/\/+$/, "");
}

async function request(url, opts = {}, timeoutMs = 60000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...opts, signal: ac.signal });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`VOICEVOX が ${res.status} を返しました ${body.slice(0, 200)}`);
    }
    return res;
  } catch (e) {
    if (e.name === "AbortError") throw new Error("VOICEVOX から応答がありません（時間切れ）");
    if (e.cause && (e.cause.code === "ECONNREFUSED" || e.cause.code === "ENOTFOUND")) {
      throw new Error("VOICEVOX につながりません。VOICEVOX アプリを起動してください");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** 声の一覧。[{ id, name, speaker, style }] */
async function listVoices(url) {
  const res = await request(base(url) + "/speakers", {}, 8000);
  const speakers = await res.json();
  const out = [];
  for (const sp of speakers) {
    for (const st of sp.styles || []) {
      // 歌唱用（sing・frame_decode など）は除く。VOICEVOX 0.26 から話し声の type は streaming_talk
      if (st.type && !/talk/.test(st.type)) continue;
      out.push({ id: st.id, name: `${sp.name}（${st.name}）`, speaker: sp.name, style: st.name });
    }
  }
  return out;
}

async function version(url) {
  const res = await request(base(url) + "/version", {}, 4000);
  return (await res.text()).replace(/"/g, "");
}

/** text を speaker の声で読み上げた WAV を返す */
async function synthesize(url, { text, speaker, speed = 1, pitch = 0, volume = 1 }) {
  const b = base(url);
  const q = await request(`${b}/audio_query?text=${encodeURIComponent(text)}&speaker=${speaker}`, { method: "POST" });
  const query = await q.json();
  query.speedScale = speed;
  query.pitchScale = pitch;
  query.volumeScale = volume;
  query.prePhonemeLength = 0.05;
  query.postPhonemeLength = 0.1;
  const s = await request(`${b}/synthesis?speaker=${speaker}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(query),
  });
  return Buffer.from(await s.arrayBuffer());
}

async function synthesizeToFile(url, opts, outFile) {
  const wav = await synthesize(url, opts);
  fs.writeFileSync(outFile, wav);
  return outFile;
}

module.exports = { listVoices, version, synthesize, synthesizeToFile };
