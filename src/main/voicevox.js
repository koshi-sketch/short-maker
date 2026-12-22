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

const PRE = 0.05; // 読み始める前の無音（秒）
const POST = 0.1; // 読み終わったあとの無音（秒）

/**
 * 読み上げのどこまでを何秒で読むか。[[読んだモーラの割合 0〜1, WAV の頭からの秒], …]。
 * VOICEVOX の audio_query のモーラごとの長さ（子音 + 母音）と、文節の間の息つぎを足していく。速さ（speedScale）で割る。
 * テロップを言葉ごとに出すとき（unit: word）に、しゃべりに合わせるために使う。モーラが無ければ null
 */
function speechMarks(query) {
  const phrases = (query && query.accent_phrases) || [];
  const speed = Number(query.speedScale) || 1;
  const moras = [];
  for (const ph of phrases) {
    for (const m of ph.moras || []) moras.push((Number(m.consonant_length) || 0) + (Number(m.vowel_length) || 0));
    if (ph.pause_mora) moras.push({ pause: (Number(ph.pause_mora.vowel_length) || 0) + (Number(ph.pause_mora.consonant_length) || 0) });
  }
  const count = moras.filter((m) => typeof m === "number").length;
  if (!count) return null;
  let t = (Number(query.prePhonemeLength) || 0) / speed;
  let n = 0;
  const marks = [[0, round(t)]];
  for (const m of moras) {
    if (typeof m === "number") {
      t += m / speed;
      n++;
      marks.push([round(n / count, 4), round(t)]);
    } else {
      t += m.pause / speed;
      marks.push([round(n / count, 4), round(t)]); // 息つぎの間は割合が進まない
    }
  }
  return marks;
}

function round(v, d = 3) {
  const k = 10 ** d;
  return Math.round(v * k) / k;
}

/** text を speaker の声で読み上げた WAV を返す */
async function synthesize(url, opts) {
  return (await synthesizeWithMarks(url, opts)).wav;
}

/** WAV と、読み上げの時刻（speechMarks） */
async function synthesizeWithMarks(url, { text, speaker, speed = 1, pitch = 0, volume = 1 }) {
  const b = base(url);
  const q = await request(`${b}/audio_query?text=${encodeURIComponent(text)}&speaker=${speaker}`, { method: "POST" });
  const query = await q.json();
  query.speedScale = speed;
  query.pitchScale = pitch;
  query.volumeScale = volume;
  query.prePhonemeLength = PRE;
  query.postPhonemeLength = POST;
  const s = await request(`${b}/synthesis?speaker=${speaker}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(query),
  });
  return { wav: Buffer.from(await s.arrayBuffer()), marks: speechMarks(query) };
}

/** WAV をファイルに書き、読み上げの時刻（speechMarks、無ければ null）を返す */
async function synthesizeToFile(url, opts, outFile) {
  const { wav, marks } = await synthesizeWithMarks(url, opts);
  fs.writeFileSync(outFile, wav);
  return marks;
}

module.exports = { listVoices, version, synthesize, synthesizeToFile, speechMarks, PRE, POST };
