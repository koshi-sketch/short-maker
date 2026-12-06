// おまかせ（全自動）の下ごしらえ。Electron に依存しないので、テストでは node から直接使える。
//   collect()  選ばれたファイル・フォルダから、動画と写真を集める
//   describe() 長さなどを調べ、AI に見せる小さな静止画（JPEG）を取り出す
// AI への依頼と、返答からプロジェクトを組み立てるのは ai/tasks.js の autoPlan。
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const render = require("./render.js");

const VIDEO_EXT = [".mp4", ".mov", ".m4v", ".avi", ".mkv", ".webm"];
const MAX_MEDIA = 30; // 1 回で渡せる素材の数
const IMAGE_BUDGET = 40; // AI に見せる静止画の合計の上限（多いほど時間と料金がかかる）
const MAX_PER_VIDEO = 6;
const THUMB = 512; // 静止画の長い辺（px）
const PARALLEL = 4;

function isMedia(file) {
  const ext = path.extname(file).toLowerCase();
  return VIDEO_EXT.includes(ext) || render.IMAGE_EXT.includes(ext);
}

/** ファイルとフォルダの一覧から、動画と写真のパスを集める（フォルダは中を名前順に、2 段下まで） */
function collect(paths) {
  const out = [];
  const seen = new Set();
  const add = (f) => {
    if (!seen.has(f) && isMedia(f)) {
      seen.add(f);
      out.push(f);
    }
  };
  const walk = (dir, depth) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, "ja", { numeric: true }));
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 2) walk(full, depth + 1);
      } else add(full);
    }
  };
  for (const p of paths || []) {
    let st;
    try {
      st = fs.statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(p, 0);
    else add(p);
  }
  if (out.length > MAX_MEDIA) throw new Error(`素材が多すぎます（${out.length} 個）。${MAX_MEDIA} 個までにしてください`);
  return out;
}

function run(bin, args) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.message += "\n" + String(stderr).slice(-1000);
        reject(err);
      } else resolve(stdout);
    });
  });
}

/** 1 コマを小さな JPEG にして base64 で返す。t が null なら写真 */
async function grab(ffmpeg, src, t, out) {
  const args = ["-hide_banner", "-loglevel", "error", "-y"];
  if (t != null) args.push("-ss", t.toFixed(2));
  args.push("-i", src, "-frames:v", "1", "-vf", `scale=w=${THUMB}:h=${THUMB}:force_original_aspect_ratio=decrease`, "-q:v", "5", out);
  await run(ffmpeg, args);
  return fs.readFileSync(out).toString("base64");
}

/** 同時にいくつまで動かすかを決めて、順に片付ける */
async function pool(jobs, n) {
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) await jobs[next++]();
  };
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, worker));
}

/**
 * files: collect() の結果, settings: { ffmpegPath, ffprobePath }
 * 返り値: [{ index, file, name, type, duration, hasAudio, thumbs: [{ t, base64 }] }]
 */
async function describe(files, settings = {}, log = () => {}) {
  const { ffmpeg, ffprobe } = render.tools(settings);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shortmaker-auto-"));
  try {
    const per = Math.max(1, Math.min(MAX_PER_VIDEO, Math.floor(IMAGE_BUDGET / Math.max(1, files.length))));
    const materials = [];
    const jobs = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const m = { index: i, file, name: path.basename(file), type: render.mediaType(file), duration: 0, hasAudio: false, thumbs: [] };
      materials.push(m);
      log(`素材を調べています（${i + 1}/${files.length}）${m.name}`);
      if (m.type === "video") {
        const info = await render.probe(ffprobe, file);
        if (!info.hasVideo) throw new Error(`映像のないファイルです: ${m.name}`);
        m.duration = info.duration;
        m.hasAudio = info.hasAudio;
        const n = m.duration < 2 ? 1 : per;
        for (let k = 0; k < n; k++) {
          const t = (m.duration * (k + 0.5)) / n;
          jobs.push(async () => m.thumbs.push({ t, base64: await grab(ffmpeg, file, t, path.join(dir, `${i}-${k}.jpg`)) }));
        }
      } else {
        jobs.push(async () => {
          let src = file;
          if (/\.(heic|heif)$/i.test(file)) {
            src = path.join(dir, `${i}.jpg`);
            await render.heicToJpeg(file, src, m.name);
          }
          m.thumbs.push({ t: 0, base64: await grab(ffmpeg, src, null, path.join(dir, `${i}-0.jpg`)) });
        });
      }
    }
    log(`静止画を取り出しています（${jobs.length} 枚）`);
    // 1 枚取り出せなくても止めない（その素材は長さなどの情報だけで AI が判断する）
    await pool(jobs.map((job) => () => job().catch((e) => log(`静止画を取り出せませんでした: ${String(e.message).split("\n")[0]}`))), PARALLEL);
    for (const m of materials) m.thumbs.sort((a, b) => a.t - b.t);
    return materials;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { collect, describe, VIDEO_EXT, MAX_MEDIA };
