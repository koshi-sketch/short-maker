// テスト用の偽 VOICEVOX。本物と同じ URL で、文字数に応じた長さのビープ音を返す。
const http = require("http");

const SPEAKERS = [
  { name: "テスト話者A", speaker_uuid: "a", styles: [{ name: "ノーマル", id: 1, type: "talk" }, { name: "あまあま", id: 2, type: "talk" }] },
  { name: "テスト話者B", speaker_uuid: "b", styles: [{ name: "ノーマル", id: 3, type: "talk" }, { name: "ハミング", id: 99, type: "frame_decode" }] },
  // VOICEVOX 0.26 からの話し声の type。本物と同じく ID 0 の声も置く
  { name: "テスト話者C", speaker_uuid: "c", styles: [{ name: "ノーマル", id: 4, type: "streaming_talk" }, { name: "ささやき", id: 0, type: "streaming_talk" }, { name: "うた", id: 98, type: "sing" }] },
];

function wav(seconds, freq) {
  const rate = 24000;
  const n = Math.max(1, Math.round(seconds * rate));
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / 600, (n - i) / 600);
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * 9000 * env), 44 + i * 2);
  }
  return buf;
}

function start(port = 0) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams) });
      if (url.pathname === "/version") return res.end('"0.0.0-mock"');
      if (url.pathname === "/speakers") {
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify(SPEAKERS));
      }
      if (url.pathname === "/audio_query" && req.method === "POST") {
        res.setHeader("Content-Type", "application/json");
        // 本物と同じ形：文字ごとに 1 モーラ（0.12 秒）。「、」「。」で区切って、区切りに息つぎを入れる
        const text = url.searchParams.get("text") || "";
        const phrases = text.split(/[、。！？!?]/).filter(Boolean).map((part, i, arr) => ({
          moras: Array.from(part).map((ch) => ({ text: ch, consonant_length: 0.04, vowel_length: 0.08 })),
          pause_mora: i < arr.length - 1 ? { text: "、", vowel_length: 0.2 } : null,
        }));
        return res.end(JSON.stringify({ text, speedScale: 1, accent_phrases: phrases }));
      }
      if (url.pathname === "/synthesis" && req.method === "POST") {
        const q = JSON.parse(body || "{}");
        const chars = Array.from(q.text || "").length;
        const secs = (0.12 * chars) / (q.speedScale || 1) + 0.15;
        res.setHeader("Content-Type", "audio/wav");
        return res.end(wav(secs, 300 + Number(url.searchParams.get("speaker")) * 40));
      }
      res.statusCode = 404;
      res.end("not found");
    });
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const { port: p } = server.address();
      resolve({ url: `http://127.0.0.1:${p}`, calls, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

module.exports = { start };

if (require.main === module) {
  start(Number(process.argv[2]) || 50021).then((s) => console.log("mock VOICEVOX:", s.url));
}
