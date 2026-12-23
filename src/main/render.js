// 動画の組み立て。Electron に依存しないので、テストでは node から直接使える。
//
// 流れ:
//   1. plan()    素材の長さを調べ、ナレーションを作り、各カットの長さと開始位置を決める（ジョブ）
//   2. 画面側が、ジョブに従ってテロップを 1 フレームずつ PNG にして writeFrame / linkFrame で渡す
//   3. compose() ffmpeg で 素材 + テロップ + ナレーション + 効果音 + BGM を 1 本にする
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn, execFile, execFileSync } = require("child_process");
const TelopFX = require("../shared/telop.js");
const voicevox = require("./voicevox.js");

const W = 1080;
const H = 1920;
const FPS = 30;
const NARRATION_LEAD = 0.25; // カット頭からナレーションが始まるまで
const NARRATION_TAIL = 0.45; // ナレーションが終わってから次のカットまで
// 書き出した動画の音の大きさ。TikTok・Reels・YouTube ショートでよく使われる大きさにそろえる
const TARGET_LUFS = -14;
const PEAK_LIMIT = 0.84; // 音の山の上限（-1.5 dBFS）

const IMAGE_EXT = [".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp", ".bmp", ".gif", ".tif", ".tiff"];

// ── ffmpeg / ffprobe の場所 ─────────────────────────────

function fromPackage(name) {
  try {
    const p = require(name);
    const file = typeof p === "string" ? p : p && p.path;
    // Electron でパッケージ化した場合の asar 対策（今は開発実行だけだが、念のため）
    return file ? file.replace("app.asar", "app.asar.unpacked") : null;
  } catch {
    return null;
  }
}

const versionCache = new Map();
/** `-version` の 1 行目（"ffmpeg version …" など）。動かなければ null。
 *  ffprobe-static の Mac 用 arm64 版は中身が Intel 用で、Rosetta が無いと動かない */
function versionOf(bin) {
  if (!versionCache.has(bin)) {
    let line = null;
    try {
      line = String(execFileSync(bin, ["-version"], { stdio: ["ignore", "pipe", "ignore"], timeout: 15000 })).split("\n")[0];
    } catch {}
    versionCache.set(bin, line);
  }
  return versionCache.get(bin);
}
const canRun = (bin) => versionOf(bin) !== null;

/** 設定・環境変数で指定があればそれを使う。無ければ、同梱 → Homebrew → PATH の順に、動くものを選ぶ */
function pickTool(name, pkg, chosen) {
  if (chosen) return chosen;
  const candidates = [fromPackage(pkg), `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, name].filter(Boolean);
  return candidates.find(canRun) || candidates[0];
}

/** 動く ffprobe が無いとき（Rosetta も Homebrew も無い Mac）は、ffprobe の代わりに ffmpeg を返す。probe() はどちらでも調べられる */
function tools(settings = {}) {
  const ffmpeg = pickTool("ffmpeg", "ffmpeg-static", settings.ffmpegPath || process.env.SHORTMAKER_FFMPEG);
  const chosen = settings.ffprobePath || process.env.SHORTMAKER_FFPROBE;
  let ffprobe = pickTool("ffprobe", "ffprobe-static", chosen);
  if (!chosen && !canRun(ffprobe) && canRun(ffmpeg)) ffprobe = ffmpeg;
  return { ffmpeg, ffprobe };
}

function run(bin, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { maxBuffer: 64 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        err.message += "\n" + String(stderr).slice(-2000);
        reject(err);
      } else resolve({ stdout, stderr });
    });
  });
}

const filterCache = new Map();
/** HDR を SDR に変換するフィルタ（zscale と tonemap）がこの ffmpeg にあるか */
async function canTonemap(ffmpeg) {
  if (!filterCache.has(ffmpeg)) {
    let list = "";
    try {
      list = (await run(ffmpeg, ["-hide_banner", "-filters"])).stdout;
    } catch {}
    filterCache.set(ffmpeg, /\szscale\s/.test(list) && /\stonemap\s/.test(list));
  }
  return filterCache.get(ffmpeg);
}

const encoderCache = new Map();
async function pickVideoEncoder(ffmpeg) {
  if (encoderCache.has(ffmpeg)) return encoderCache.get(ffmpeg);
  let list = "";
  try {
    list = (await run(ffmpeg, ["-hide_banner", "-encoders"])).stdout;
  } catch {}
  let enc;
  if (/\slibx264\s/.test(list)) enc = ["-c:v", "libx264", "-preset", "medium", "-crf", "20"];
  else if (/\sh264_videotoolbox\s/.test(list)) enc = ["-c:v", "h264_videotoolbox", "-b:v", "12M"];
  else enc = ["-c:v", "mpeg4", "-q:v", "3"];
  encoderCache.set(ffmpeg, enc);
  return enc;
}

// ── 素材の情報 ─────────────────────────────────────────

/** 動画・音声の長さなど。bin は ffprobe でも ffmpeg でもよい（tools() の ffprobe をそのまま渡す） */
async function probe(bin, file) {
  if (/^ffmpeg /.test(versionOf(bin) || "")) return probeWithFfmpeg(bin, file);
  const ffprobe = bin;
  const { stdout } = await run(ffprobe, [
    "-v", "error",
    "-show_entries", "format=duration:stream=codec_type,width,height,duration,color_transfer",
    "-of", "json",
    file,
  ]);
  const j = JSON.parse(stdout);
  const streams = j.streams || [];
  const v = streams.find((s) => s.codec_type === "video");
  const a = streams.find((s) => s.codec_type === "audio");
  const dur = parseFloat((j.format && j.format.duration) || (v && v.duration) || (a && a.duration) || "0");
  return {
    duration: isFinite(dur) ? dur : 0,
    hasVideo: Boolean(v),
    hasAudio: Boolean(a),
    width: v ? v.width : 0,
    height: v ? v.height : 0,
    // iPhone の HDR 動画（HLG / PQ）。そのまま SDR にすると白っぽく色あせるので、書き出しで変換する
    hdr: Boolean(v && ["arib-std-b67", "smpte2084"].includes(v.color_transfer)),
  };
}

/** ffprobe の無い Mac 用。`ffmpeg -i` が表示する素材の情報を読む（出力先が無いので終了コードは 1 になる） */
function probeWithFfmpeg(ffmpeg, file) {
  return new Promise((resolve, reject) => {
    execFile(ffmpeg, ["-hide_banner", "-nostdin", "-i", file], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      const text = String(stderr);
      // 2 つ目以降の入力は無いので、最初の Input の中だけを見る
      if (!/^Input #0/m.test(text)) return reject(new Error(`素材を読めませんでした: ${path.basename(file)}\n${text.slice(-2000)}`));
      const lines = text.split("\n");
      const stream = (kind) => lines.find((l) => /^\s*Stream #0:\d+/.test(l) && l.includes(`: ${kind}: `));
      const v = stream("Video");
      const a = stream("Audio");
      const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
      // 「(hvc1 / 0x31637668)」の 0x… を拾わないよう、「, 幅x高さ」の形だけを見る
      const size = v && /, (\d+)x(\d+)\b/.exec(v);
      resolve({
        duration: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0,
        hasVideo: Boolean(v),
        hasAudio: Boolean(a),
        width: size ? Number(size[1]) : 0,
        height: size ? Number(size[2]) : 0,
        // 色の情報は「yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67)」のように出る
        hdr: Boolean(v && /arib-std-b67|smpte2084/.test(v)),
      });
    });
  });
}

function mediaType(file) {
  return IMAGE_EXT.includes(path.extname(file).toLowerCase()) ? "image" : "video";
}

// ── スタイルの解決 ──────────────────────────────────────

function resolveStyle(project, styleId) {
  if (typeof styleId === "string" && styleId.startsWith("custom:")) {
    const c = (project.customStyles || []).find((s) => "custom:" + s.id === styleId);
    if (c) return TelopFX.normalizeSpec(c.spec);
  }
  const p = TelopFX.presetById(styleId) || TelopFX.PRESETS[0];
  return TelopFX.normalizeSpec(p.spec);
}

/** 通しのフックタイトル（全カットの上に出し続ける見出し）。文字が無ければ null。位置はいつも画面のいちばん上 */
function hookOf(project) {
  const hk = project.hook || {};
  const text = String(hk.text || "").replace(/\s+$/, "");
  if (!text.trim()) return null;
  const spec = resolveStyle(project, hk.style || "hookBlack");
  return { text, spec: TelopFX.normalizeSpec({ ...spec, style: { ...spec.style, position: "header" } }) };
}

// ── 1. ジョブを作る ────────────────────────────────────

function workRoot() {
  return path.join(os.tmpdir(), "short-maker-jobs");
}

function cleanupOldJobs() {
  const root = workRoot();
  let entries = [];
  try {
    entries = fs.readdirSync(root);
  } catch {
    return;
  }
  const dayAgo = Date.now() - 24 * 3600 * 1000;
  for (const name of entries) {
    const p = path.join(root, name);
    try {
      if (fs.statSync(p).mtimeMs < dayAgo) fs.rmSync(p, { recursive: true, force: true });
    } catch {}
  }
}

/**
 * project（画面の状態）から、書き出しに必要なものを全部そろえたジョブを作る。
 * settings: { voicevoxUrl, ffmpegPath, ffprobePath, outputDir }
 * log: (message) => void
 */
/** opts: { outputDir, outputName }（まとめて作るときの書き出し先。無ければ output/short_日時.mp4） */
async function plan(project, settings, log = () => {}, opts = {}) {
  cleanupOldJobs();
  const { ffprobe } = tools(settings);
  const id = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14) + "-" + crypto.randomBytes(3).toString("hex");
  const dir = path.join(workRoot(), id);
  fs.mkdirSync(path.join(dir, "telop"), { recursive: true });
  fs.mkdirSync(path.join(dir, "voice"), { recursive: true });

  const cutsIn = project.cuts || [];
  if (!cutsIn.length) throw new Error("カットがありません");
  const narr = project.narration || {};

  const cuts = [];
  let t = 0;
  for (let i = 0; i < cutsIn.length; i++) {
    const c = cutsIn[i];
    const label = `${i + 1}カット目`;
    if (!c.media || !c.media.file) throw new Error(`${label}の素材が選ばれていません`);
    if (!fs.existsSync(c.media.file)) throw new Error(`${label}の素材が見つかりません: ${c.media.file}`);

    const type = mediaType(c.media.file);
    let mediaFile = c.media.file;
    let info = { duration: 0, hasAudio: false, hasVideo: true };
    if (type === "image" && /\.(heic|heif)$/i.test(mediaFile)) {
      // iPhone の写真（HEIC）は ffmpeg で読めないことがあるので、Mac の sips で JPEG にしてから使う
      mediaFile = await heicToJpeg(mediaFile, path.join(dir, `cut${i + 1}.jpg`), label);
    }
    if (type === "video") {
      info = await probe(ffprobe, c.media.file);
      if (!info.hasVideo) throw new Error(`${label}の素材に映像がありません: ${path.basename(c.media.file)}`);
    }

    // ナレーション
    let narration = null;
    const ntext = String(c.narrationText || "").trim();
    if (ntext) {
      const speaker = c.voiceId != null && c.voiceId !== "" ? Number(c.voiceId) : Number(narr.voiceId);
      if (!isFinite(speaker)) throw new Error(`${label}のナレーションの声が選ばれていません（6. ナレーション）`);
      log(`${label}のナレーションを作成中…`);
      const file = path.join(dir, "voice", `cut${i + 1}.wav`);
      let marks = await voicevox.synthesizeToFile(
        settings.voicevoxUrl,
        { text: ntext, speaker, speed: Number(narr.speed) || 1, pitch: Number(narr.pitch) || 0 },
        file,
      );
      const ninfo = await probe(ffprobe, file);
      // モーラの長さが取れなければ（古い VOICEVOX など）、頭と終わりの無音を除いた間を均等に読んだことにする
      const speed = Number(narr.speed) || 1;
      if (!marks) marks = [[0, voicevox.PRE / speed], [1, Math.max(voicevox.PRE / speed, ninfo.duration - voicevox.POST / speed)]];
      narration = { file, duration: ninfo.duration, marks };
    }

    // テロップ
    const spec = resolveStyle(project, c.telopStyle);
    const telopText = String(c.telopText || "").replace(/\s+$/, "");
    const chars = TelopFX.charCount(telopText);

    // 長さ
    let duration;
    if (c.durationMode === "manual" && Number(c.duration) > 0) {
      duration = Math.max(0.5, Number(c.duration));
    } else {
      if (narration) duration = NARRATION_LEAD + narration.duration + NARRATION_TAIL;
      else if (chars) duration = Math.min(6, Math.max(2, 1.2 + chars * 0.13));
      else duration = 3;
      // テロップが読める長さ（出終わってから 0.8 秒、最低 1.5 秒）は確保する
      if (chars) duration = Math.max(duration, 1.5, TelopFX.TELOP_DELAY + TelopFX.entranceEnd(spec, chars) + 0.8);
    }
    // フレーム単位にそろえる（カットの境目と音のずれを防ぐ）
    duration = Math.round(duration * FPS) / FPS;

    let trimStart = Math.max(0, Number(c.trimStart) || 0);
    if (type === "video" && info.duration > 0 && trimStart > info.duration - 0.1) trimStart = Math.max(0, info.duration - 0.1);

    const se =
      c.se && c.se.file
        ? { file: c.se.file, at: t + Math.max(0, Number(c.se.offset) || 0) }
        : null;
    if (se && !fs.existsSync(se.file)) throw new Error(`${label}の効果音が見つかりません: ${se.file}`);

    cuts.push({
      index: i,
      start: t,
      duration,
      media: { file: mediaFile, type, hasAudio: info.hasAudio, duration: info.duration, hdr: Boolean(info.hdr) },
      trimStart,
      keepAudio: Boolean(c.keepAudio) && type === "video" && info.hasAudio,
      audioVolume: clamp(Number(c.audioVolume ?? 1), 0, 2),
      telop: { text: telopText, spec: TelopFX.specForEffect(spec, c.effect) }, // 演出と重なるときは位置をずらす
      effect: TelopFX.normalizeEffect(c.effect),
      narration: narration ? { ...narration, at: t + NARRATION_LEAD } : null,
      se,
    });
    t += duration;
  }

  const total = Math.round(t * FPS) / FPS;
  const bgm =
    project.bgm && project.bgm.file
      ? { file: project.bgm.file, volume: clamp(Number(project.bgm.volume ?? 0.25), 0, 1.5) }
      : null;
  if (bgm && !fs.existsSync(bgm.file)) throw new Error(`BGM が見つかりません: ${bgm.file}`);
  if (bgm) bgm.duration = (await probe(ffprobe, bgm.file)).duration;

  const stamp = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const outName = opts.outputName || `short_${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}_${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}.mp4`;
  const outputDir = opts.outputDir || settings.outputDir || dir;
  fs.mkdirSync(outputDir, { recursive: true });

  const job = {
    id,
    dir,
    width: W,
    height: H,
    fps: FPS,
    total,
    frames: Math.round(total * FPS),
    cuts,
    hook: hookOf(project),
    bgm,
    narrationVolume: clamp(Number(narr.volume ?? 1), 0, 2),
    seVolume: clamp(Number(project.seVolume ?? 0.8), 0, 2),
    output: path.join(outputDir, outName),
  };
  fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify(job, null, 2));
  return job;
}

async function heicToJpeg(src, dst, label) {
  if (process.platform !== "darwin") {
    throw new Error(`${label}: HEIC の写真は Mac でしか変換できません。JPEG にしてから選んでください`);
  }
  try {
    await run("sips", ["-s", "format", "jpeg", src, "--out", dst]);
  } catch (e) {
    throw new Error(`${label}: HEIC の写真を JPEG に変換できませんでした: ${e.message}`);
  }
  return dst;
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, isFinite(v) ? v : lo));
}

// ── 2. テロップのフレームを受け取る ─────────────────────

function frameFile(jobDir, index) {
  return path.join(jobDir, "telop", String(index).padStart(5, "0") + ".png");
}

function writeFrame(jobDir, index, data) {
  fs.writeFileSync(frameFile(jobDir, index), Buffer.from(data));
}

/** 前と同じ見た目のフレームは、ファイルを作り直さずハードリンクする */
function linkFrame(jobDir, index, srcIndex) {
  const dst = frameFile(jobDir, index);
  try {
    fs.linkSync(frameFile(jobDir, srcIndex), dst);
  } catch {
    fs.copyFileSync(frameFile(jobDir, srcIndex), dst);
  }
}

// ── 3. ffmpeg で 1 本にする ────────────────────────────
//
// 音と映像を 2 回に分けて書き出す。1 回でまとめると、ffmpeg 7.0 では
// ループ再生（-stream_loop -1）の BGM と音声フィルタの組み合わせで、まれに処理が止まって
// 戻ってこなくなった（同じコマンドを繰り返すと数回に 1 回）。分けると各回の組み立てが単純になり、
// BGM のループ回数も有限にできる。

const AFMT = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo";

/** 1 回目: ナレーション・効果音・BGM・元の音を混ぜて mix.wav にする */
function buildAudioArgs(job) {
  const args = ["-hide_banner", "-y", "-nostdin"];
  const fc = [];
  const total = job.total.toFixed(3);
  let n = 0;
  const mix = [];

  // 元の音（使うカットだけ入力にし、ほかのカットは無音でつなぐ）
  if (job.cuts.some((c) => c.keepAudio)) {
    const parts = [];
    for (const c of job.cuts) {
      const d = c.duration.toFixed(3);
      if (c.keepAudio) {
        args.push("-ss", c.trimStart.toFixed(3), "-t", d, "-i", c.media.file);
        const idx = n++;
        fc.push(`[${idx}:a]${AFMT},apad,atrim=0:${d},asetpts=PTS-STARTPTS,volume=${c.audioVolume.toFixed(3)}[oa${c.index}]`);
      } else {
        fc.push(`anullsrc=r=48000:cl=stereo,atrim=0:${d},${AFMT}[oa${c.index}]`);
      }
      parts.push(`[oa${c.index}]`);
    }
    fc.push(`${parts.join("")}concat=n=${parts.length}:v=0:a=1[orig]`);
    mix.push("[orig]");
  }

  // ナレーション
  const narr = [];
  for (const c of job.cuts) {
    if (!c.narration) continue;
    args.push("-i", c.narration.file);
    const idx = n++;
    const ms = Math.round(c.narration.at * 1000);
    fc.push(`[${idx}:a]${AFMT},volume=${job.narrationVolume.toFixed(3)},adelay=${ms}:all=1[na${c.index}]`);
    narr.push(`[na${c.index}]`);
  }
  let narrMix = null;
  if (narr.length) {
    // 動画の終わりまで無音で伸ばしておく（BGM を下げる判定に使うので、BGM と同じ長さにそろえる）
    const head = narr.length === 1 ? `${narr[0]}anull,` : `${narr.join("")}amix=inputs=${narr.length}:normalize=0:duration=longest,`;
    fc.push(`${head}apad,atrim=0:${total}[narr]`);
    narrMix = "[narr]";
  }

  // 効果音
  for (const c of job.cuts) {
    if (!c.se) continue;
    args.push("-i", c.se.file);
    const idx = n++;
    const ms = Math.round(c.se.at * 1000);
    fc.push(`[${idx}:a]${AFMT},volume=${job.seVolume.toFixed(3)},adelay=${ms}:all=1[se${c.index}]`);
    mix.push(`[se${c.index}]`);
  }

  // BGM（動画より短ければ、必要な回数だけ繰り返す）
  if (job.bgm) {
    const d = job.bgm.duration || 0;
    const loops = d > 0.5 ? Math.max(0, Math.ceil(job.total / d) - 1) : 0;
    if (loops > 0) args.push("-stream_loop", String(Math.min(loops, 999)));
    args.push("-i", job.bgm.file);
    const idx = n++;
    const fadeOut = Math.max(0, job.total - 1.5).toFixed(3);
    fc.push(
      `[${idx}:a]${AFMT},apad,atrim=0:${total},asetpts=PTS-STARTPTS,volume=${job.bgm.volume.toFixed(3)},` +
        `afade=t=in:d=0.4,afade=t=out:st=${fadeOut}:d=1.5[bgm0]`,
    );
    if (narrMix) {
      // ナレーションが鳴っている間だけ BGM を下げる
      fc.push(`${narrMix}asplit=2[narrA][narrSC]`);
      fc.push(`[bgm0][narrSC]sidechaincompress=threshold=0.02:ratio=8:attack=20:release=350[bgm]`);
      narrMix = "[narrA]";
    } else fc.push(`[bgm0]anull[bgm]`);
    mix.push("[bgm]");
  }
  if (narrMix) mix.push(narrMix);

  if (mix.length) {
    fc.push(`${mix.join("")}amix=inputs=${mix.length}:normalize=0:duration=longest,apad,atrim=0:${total},alimiter=limit=0.95:level=0:latency=1[aout]`);
  } else {
    fc.push(`anullsrc=r=48000:cl=stereo,atrim=0:${total}[aout]`);
  }

  args.push("-filter_complex", fc.join(";\n"), "-map", "[aout]", "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2", "-t", total,
    "-progress", "pipe:1", "-nostats", path.join(job.dir, "mix.wav"));
  return args;
}

/** 音の大きさ（LUFS、全体の平均）を測る。無音なら null */
async function measureLoudness(ffmpeg, file) {
  const { stderr } = await run(ffmpeg, ["-hide_banner", "-nostdin", "-i", file, "-vn", "-af", "loudnorm=print_format=json", "-f", "null", "-"]);
  const m = /\{[^{}]*"input_i"[^{}]*\}/.exec(String(stderr));
  if (!m) return null;
  const i = parseFloat(JSON.parse(m[0]).input_i); // 無音は "-inf"
  return isFinite(i) && i > -70 ? i : null;
}

/**
 * mix.wav 全体の大きさを TARGET_LUFS にそろえる。音量を一律に上げ下げし、はみ出す山だけ alimiter で抑える。
 * そのままだとナレーション中心の動画は -21 LUFS ほどで、ほかのショート動画よりかなり小さく聞こえた
 */
async function normalizeLoudness(ffmpeg, job) {
  const mix = path.join(job.dir, "mix.wav");
  const measured = await measureLoudness(ffmpeg, mix);
  if (measured === null) return null;
  const gain = Math.max(-20, Math.min(20, TARGET_LUFS - measured));
  const out = path.join(job.dir, "mix-loud.wav");
  await run(ffmpeg, ["-hide_banner", "-y", "-nostdin", "-i", mix,
    "-af", `volume=${gain.toFixed(2)}dB,alimiter=limit=${PEAK_LIMIT}:level=0:latency=1`,
    "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2", out]);
  fs.renameSync(out, mix);
  return { measured, gain };
}

const HDR_TO_SDR = "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,";

/** 2 回目: 素材の映像をつなぎ、テロップを重ね、mix.wav を付けて mp4 にする */
function buildVideoArgs(job, videoEncoder, opts = {}) {
  const args = ["-hide_banner", "-y", "-nostdin"];
  const fc = [];
  let n = 0;
  const v = [];
  for (const c of job.cuts) {
    const d = c.duration.toFixed(3);
    if (c.media.type === "image") args.push("-loop", "1", "-framerate", String(job.fps), "-t", d, "-i", c.media.file);
    else args.push("-ss", c.trimStart.toFixed(3), "-t", d, "-i", c.media.file);
    const idx = n++;
    const tone = c.media.hdr && opts.tonemap ? HDR_TO_SDR : "";
    fc.push(
      `[${idx}:v]${tone}scale=${job.width}:${job.height}:force_original_aspect_ratio=increase,` +
        `crop=${job.width}:${job.height},setsar=1,fps=${job.fps},format=yuv420p,` +
        `tpad=stop_mode=clone:stop_duration=${d},trim=duration=${d},setpts=PTS-STARTPTS[v${c.index}]`,
    );
    v.push(`[v${c.index}]`);
  }
  fc.push(`${v.join("")}concat=n=${v.length}:v=1:a=0[base]`);
  args.push("-framerate", String(job.fps), "-start_number", "0", "-i", path.join(job.dir, "telop", "%05d.png"));
  const telop = n++;
  fc.push(`[base][${telop}:v]overlay=0:0:format=auto:eof_action=pass,format=yuv420p[vout]`);
  args.push("-i", path.join(job.dir, "mix.wav"));
  const audio = n++;

  args.push(
    "-filter_complex", fc.join(";\n"),
    "-map", "[vout]",
    "-map", `${audio}:a`,
    ...videoEncoder,
    "-pix_fmt", "yuv420p",
    "-colorspace", "bt709",
    "-color_primaries", "bt709",
    "-color_trc", "bt709",
    "-r", String(job.fps),
    "-c:a", "aac",
    "-b:a", "192k",
    "-movflags", "+faststart",
    "-t", job.total.toFixed(3),
    "-progress", "pipe:1",
    "-nostats",
    job.output,
  );
  return args;
}

const running = new Map();
const STALL_MS = 45000; // これだけ進まなければ止まったとみなす

/** ffmpeg を 1 回走らせる。onProgress(0〜1)。止まったら打ち切って reject */
function runFfmpeg(ffmpeg, args, job, logName, onProgress) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"] });
    running.set(job.id, child);
    let err = "";
    let buf = "";
    let lastMove = Date.now();
    let stalled = false;
    const watchdog = setInterval(() => {
      if (Date.now() - lastMove > STALL_MS) {
        stalled = true;
        child.kill("SIGKILL");
      }
    }, 2000);
    child.stdout.on("data", (d) => {
      lastMove = Date.now();
      buf += d;
      let k;
      while ((k = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, k);
        buf = buf.slice(k + 1);
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
        if (m) onProgress(Math.min(1, Number(m[1]) / 1e6 / job.total));
      }
    });
    child.stderr.on("data", (d) => {
      err += d;
      if (err.length > 20000) err = err.slice(-20000);
    });
    child.on("error", (e) => {
      clearInterval(watchdog);
      running.delete(job.id);
      reject(new Error(`ffmpeg を起動できません（${ffmpeg}）: ${e.message}`));
    });
    child.on("close", (code, signal) => {
      clearInterval(watchdog);
      running.delete(job.id);
      fs.writeFileSync(path.join(job.dir, logName), err);
      if (code === 0) return resolve();
      const e = stalled
        ? Object.assign(new Error("ffmpeg の処理が止まったので打ち切りました"), { stalled: true })
        : signal
          ? Object.assign(new Error("書き出しを中止しました"), { cancelled: true })
          : new Error("ffmpeg が失敗しました:\n" + err.split("\n").slice(-15).join("\n"));
      reject(e);
    });
  });
}

/** 止まったときは 1 回だけやり直す（中止やエラーはやり直さない） */
async function runWithRetry(ffmpeg, args, job, logName, onProgress) {
  try {
    await runFfmpeg(ffmpeg, args, job, logName, onProgress);
  } catch (e) {
    if (!e.stalled) throw e;
    await runFfmpeg(ffmpeg, args, job, logName, onProgress);
  }
}

/** 書き出し。onProgress(0〜1) */
async function compose(job, settings, onProgress = () => {}) {
  const { ffmpeg } = tools(settings);
  const missing = [];
  for (let i = 0; i < job.frames; i++) if (!fs.existsSync(frameFile(job.dir, i))) missing.push(i);
  if (missing.length) throw new Error(`テロップの画像が ${missing.length} 枚足りません（最初: ${missing[0]}）`);

  const audioArgs = buildAudioArgs(job);
  const videoArgs = buildVideoArgs(job, await pickVideoEncoder(ffmpeg), { tonemap: await canTonemap(ffmpeg) });
  fs.writeFileSync(path.join(job.dir, "ffmpeg-args.json"), JSON.stringify({ audio: audioArgs, video: videoArgs }, null, 1));

  await runWithRetry(ffmpeg, audioArgs, job, "ffmpeg-audio.log", (p) => onProgress(p * 0.08));
  const loudness = await normalizeLoudness(ffmpeg, job);
  fs.writeFileSync(path.join(job.dir, "loudness.json"), JSON.stringify({ target: TARGET_LUFS, ...loudness }));
  onProgress(0.1);
  await runWithRetry(ffmpeg, videoArgs, job, "ffmpeg-video.log", (p) => onProgress(0.1 + p * 0.9));
  onProgress(1);
  return job.output;
}

function cancel(jobId) {
  const c = running.get(jobId);
  if (c) c.kill("SIGTERM");
}

module.exports = {
  W,
  H,
  FPS,
  tools,
  probe,
  measureLoudness,
  TARGET_LUFS,
  mediaType,
  plan,
  writeFrame,
  linkFrame,
  frameFile,
  buildAudioArgs,
  buildVideoArgs,
  compose,
  cancel,
  resolveStyle,
  heicToJpeg,
  IMAGE_EXT,
};
