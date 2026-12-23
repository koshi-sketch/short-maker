// まとめて作る（1〜100 本）。Electron に依存しない部分：
//   - パターンの「中身の指紋」を作り、同じ・同じに近いものを見分ける（signature / tooClose）
//   - かぶったパターンを、素材の使う場所・並び・BGM をずらして別物にする（makeDistinct）
//   - 書き出した動画のコマを比べ、見た目が似すぎている組を見つける（similarPairs）
//   - まとめての作業フォルダ（batch.json・一覧.csv）の読み書き
//
// 方針（ユーザーと決めたこと）：似ているのはよいが、同じにはしない。違いは中身（映像の使い方・言葉・音）で作る。
// 見えないノイズやメタデータだけを変えるような「判定だけをすり抜ける加工」はしない。
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const TelopFX = require("../shared/telop.js");

const BUCKET = 2; // 素材の使う場所を 2 秒ごとのまとまりで比べる

function norm(s) {
  return TelopFX.plainText(String(s || ""))
    .replace(/\s+/g, "")
    .toLowerCase();
}

function seg(c) {
  const file = (c.media && c.media.file) || "";
  const t = c.media && c.media.type === "image" ? 0 : Math.floor((Number(c.trimStart) || 0) / BUCKET);
  return `${file}@${t}`;
}

/** パターンの中身の指紋 */
function signature(project) {
  const cuts = project.cuts || [];
  const segs = cuts.map(seg);
  return {
    opening: segs[0] || "",
    sequence: segs.join("|"),
    segments: [...new Set(segs)],
    hook: norm(project.hook && project.hook.text),
    telops: cuts.map((c) => norm(c.telopText)).join("|"),
    narration: cuts.map((c) => norm(c.narrationText)).join("|"),
    bgm: (project.bgm && project.bgm.file) || "",
  };
}

function jaccard(a, b) {
  const A = new Set(a);
  const B = new Set(b);
  if (!A.size && !B.size) return 1;
  let n = 0;
  for (const x of A) if (B.has(x)) n++;
  return n / (A.size + B.size - n);
}

/**
 * 同じ、または同じに近いか。
 * - 素材の使い方（並びと場所）がまったく同じ → 同じ
 * - 使う場所が 8 割以上かぶり、しかも 冒頭・言葉（通しタイトル・テロップ・ナレーション）・BGM のうち 2 つ以上が同じ → 同じに近い
 */
function tooClose(a, b) {
  if (a.sequence && a.sequence === b.sequence) return true;
  if (jaccard(a.segments, b.segments) < 0.8) return false;
  let same = 0;
  if (a.opening === b.opening) same++;
  if (a.hook && a.hook === b.hook) same++;
  if (a.telops && a.telops === b.telops) same++;
  if (a.narration && a.narration.replace(/\|/g, "") && a.narration === b.narration) same++;
  if (a.bgm && a.bgm === b.bgm) same++;
  return same >= 2;
}

/**
 * 前に作ったパターン（prevSigs）と同じ・同じに近ければ、中身をずらして別物にする。
 * 1) 動画のカットの使う場所を、まだ使っていない場所へずらす
 * 2) 冒頭がかぶっていれば、冒頭のカットをまだ冒頭に使っていないカットと入れ替える
 * 3) BGM がかぶっていれば、まだあまり使っていない曲に替える
 * materials: [{file, type, duration}]（素材の長さを知るため）, bgmList: [{file}]
 * 返り値: { project, changed: [直したこと], ok: 別物になったか }
 */
function makeDistinct(projectIn, prevSigs, { materials = [], bgmList = [] } = {}) {
  const p = JSON.parse(JSON.stringify(projectIn));
  const changed = [];
  const lenOf = new Map(materials.map((m) => [m.file, Number(m.duration) || 0]));
  const close = () => prevSigs.some((s) => tooClose(signature(p), s));
  if (!close()) return { project: p, changed, ok: true };

  // 1) 使う場所をずらす（前のパターンで使った場所を避ける）
  const usedSegs = new Set(prevSigs.flatMap((s) => s.segments));
  for (const c of p.cuts) {
    if (!c.media || c.media.type === "image") continue;
    const len = lenOf.get(c.media.file) || 0;
    const need = c.durationMode === "manual" ? Number(c.duration) || 2 : 2;
    const max = Math.max(0, len - need);
    if (max < BUCKET) continue;
    for (let k = 1; k * BUCKET <= max + BUCKET; k++) {
      const t = ((Number(c.trimStart) || 0) + k * BUCKET) % (max + 0.001);
      const cand = { ...c, trimStart: Math.round(t * 10) / 10 };
      if (!usedSegs.has(seg(cand))) {
        changed.push(`カット${p.cuts.indexOf(c) + 1}の使う場所を ${c.trimStart}秒 → ${cand.trimStart}秒`);
        c.trimStart = cand.trimStart;
        usedSegs.add(seg(c));
        break;
      }
    }
  }
  if (!close()) return { project: p, changed, ok: true };

  // 2) 冒頭を入れ替える
  const usedOpenings = new Set(prevSigs.map((s) => s.opening));
  if (usedOpenings.has(seg(p.cuts[0]))) {
    const j = p.cuts.findIndex((c, i) => i > 0 && !usedOpenings.has(seg(c)));
    if (j > 0) {
      [p.cuts[0], p.cuts[j]] = [p.cuts[j], p.cuts[0]];
      changed.push(`冒頭をカット${j + 1}と入れ替え`);
    }
  }
  if (!close()) return { project: p, changed, ok: true };

  // 3) BGM を替える（使われた回数の少ない曲）
  if (bgmList.length > 1) {
    const count = new Map(bgmList.map((b) => [b.file, 0]));
    for (const s of prevSigs) if (count.has(s.bgm)) count.set(s.bgm, count.get(s.bgm) + 1);
    const cur = p.bgm && p.bgm.file;
    const next = [...count.entries()].filter(([f]) => f !== cur).sort((a, b) => a[1] - b[1])[0];
    if (next) {
      p.bgm = { ...(p.bgm || { volume: 0.25 }), file: next[0] };
      changed.push(`BGM を「${path.basename(next[0])}」に`);
    }
  }
  return { project: p, changed, ok: !close() };
}

/** プロンプトに渡す、作ったパターンの短い要約（同じものを作らせないため） */
function describeForPrompt(project, materials) {
  const idx = new Map(materials.map((m, i) => [m.file, i]));
  const cuts = (project.cuts || []).map((c) => `素材${idx.has(c.media && c.media.file) ? idx.get(c.media.file) : "?"}@${Math.round(Number(c.trimStart) || 0)}秒`);
  const hook = TelopFX.plainText((project.hook && project.hook.text) || "").replace(/\n/g, " ");
  const bgm = project.bgm && project.bgm.file ? path.basename(project.bgm.file).replace(/\.[^.]+$/, "") : "なし";
  return `並び[${cuts.join(" → ")}] 通しタイトル「${hook}」 BGM「${bgm}」`;
}

// ── 書き出した動画の見た目を比べる ─────────────────────────

const CHECK_AT = [0.5, 0.1, 0.3, 0.5, 0.7, 0.9]; // 先頭 0.5 秒と、長さの割合

/** 動画のいくつかのコマを 9×8 の白黒にして、横に並ぶ点の明るさの差から 64 ビットの指紋（dHash）を作る */
async function frameHashes(ffmpeg, file, duration) {
  const out = [];
  for (let i = 0; i < CHECK_AT.length; i++) {
    const t = i === 0 ? Math.min(CHECK_AT[0], duration / 2) : duration * CHECK_AT[i];
    const buf = await grab(ffmpeg, file, t);
    if (!buf || buf.length < 72) {
      out.push(null);
      continue;
    }
    let bits = "";
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += buf[y * 9 + x] > buf[y * 9 + x + 1] ? "1" : "0";
    out.push(bits);
  }
  return out;
}

function grab(ffmpeg, file, t) {
  return new Promise((resolve) => {
    const args = ["-v", "error", "-ss", String(Math.max(0, t)), "-i", file, "-frames:v", "1", "-vf", "scale=9:8:flags=area,format=gray", "-f", "rawvideo", "-"];
    const p = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "ignore"] });
    const chunks = [];
    p.stdout.on("data", (d) => chunks.push(d));
    p.on("error", () => resolve(null));
    p.on("close", () => resolve(Buffer.concat(chunks)));
  });
}

function hamming(a, b) {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n;
}

/**
 * 見た目が似すぎている組。items: [{no, hashes}]。
 * 冒頭のコマがほぼ同じ（差 4 以下）か、全体の平均の差が 6 以下なら似すぎ（64 ビット中）
 */
function similarPairs(items) {
  const out = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i].hashes, b = items[j].hashes;
      const ds = a.map((h, k) => (h && b[k] ? hamming(h, b[k]) : null)).filter((d) => d !== null);
      if (!ds.length) continue;
      const avg = ds.reduce((s, d) => s + d, 0) / ds.length;
      const head = a[0] && b[0] ? hamming(a[0], b[0]) : 64;
      if (head <= 4 || avg <= 6) out.push({ a: items[i].no, b: items[j].no, avg: Math.round(avg * 10) / 10, head, reason: head <= 4 ? "冒頭がほぼ同じ" : "全体がほぼ同じ" });
    }
  }
  return out;
}

// ── 作業フォルダ ───────────────────────────────────────

function stamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** ファイル名に使えない文字を除いた、短いタイトル */
function safeTitle(s) {
  return (
    TelopFX.plainText(String(s || ""))
      .replace(/[\n\r]+/g, " ")
      .replace(/[\\/:*?"<>|#&'%{}$!@`=+~^]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 24) || "パターン"
  );
}

function outputName(no, title) {
  return `${String(no).padStart(3, "0")}_${safeTitle(title)}.mp4`;
}

function save(dir, state) {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, "batch.json.part");
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, path.join(dir, "batch.json"));
  fs.writeFileSync(path.join(dir, "一覧.csv"), "\ufeff" + csv(state));
}

function load(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, "batch.json"), "utf8"));
}

function csv(state) {
  const q = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
  const rows = [["番号", "ファイル", "タイトル", "状態", "通しタイトル", "構成", "ずらしたところ", "似すぎの相手"]];
  for (const it of state.items) {
    const sims = (state.similar || []).filter((s) => s.a === it.no || s.b === it.no).map((s) => `${s.a === it.no ? s.b : s.a}（${s.reason}）`);
    rows.push([
      it.no,
      it.output ? path.basename(it.output) : "",
      it.title,
      it.status,
      TelopFX.plainText((it.project && it.project.hook && it.project.hook.text) || "").replace(/\n/g, " "),
      it.summary,
      (it.changed || []).join(" / "),
      sims.join(" / "),
    ]);
  }
  return rows.map((r) => r.map(q).join(",")).join("\r\n") + "\r\n";
}

/** output の中の、まだ終わっていない一番新しい「まとめて_」フォルダ（無ければ null） */
function latestUnfinished(outputDir) {
  let dirs = [];
  try {
    dirs = fs.readdirSync(outputDir).filter((n) => n.startsWith("まとめて_")).sort().reverse();
  } catch {
    return null;
  }
  for (const n of dirs) {
    try {
      const st = load(path.join(outputDir, n));
      const left = st.items.filter((it) => it.status !== "完了").length;
      if (left) return { dir: path.join(outputDir, n), left, total: st.items.length, request: st.request };
    } catch {}
  }
  return null;
}

module.exports = { signature, tooClose, jaccard, makeDistinct, describeForPrompt, frameHashes, similarPairs, hamming, stamp, safeTitle, outputName, save, load, csv, latestUnfinished };
