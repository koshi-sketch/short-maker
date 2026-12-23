// Electron のメインプロセス。画面（renderer）からの依頼を受けて、ファイル・VOICEVOX・AI（Claude / ChatGPT / Gemini など）・ffmpeg を扱う。
const fs = require("fs");
const path = require("path");
const { app, BrowserWindow, ipcMain, dialog, shell } = require("electron");
const config = require("./config.js");
const library = require("./library.js");
const voicevox = require("./voicevox.js");
const ai = require("./ai/index.js");
const tasks = require("./ai/tasks.js");
const render = require("./render.js");
const auto = require("./auto.js");
const batch = require("./batch.js");

app.setName("ShortMaker");
// テストでは別の保存先を使う（本番の設定やプロジェクトを汚さない）
if (process.env.SHORTMAKER_USER_DATA) app.setPath("userData", process.env.SHORTMAKER_USER_DATA);

let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
    title: "ShortMaker",
    backgroundColor: "#15161a",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
  // 画面内のリンクはブラウザで開く
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
}

app.whenReady().then(() => {
  const libraryDir = config.getPublic().libraryDir;
  library.ensureDirs(libraryDir);
  followMovedLibrary(libraryDir);
  createWindow();
  if (config.translocated()) warnTranslocated(libraryDir);
});
app.on("window-all-closed", () => app.quit());

/** ShortMaker フォルダごと移動・コピーしたとき、前回のプロジェクトにある素材・BGM・効果音のパスを新しい場所に付け替える */
function followMovedLibrary(now) {
  const before = config.swapLastLibraryDir(now);
  if (!before || before === now) return;
  let project;
  try {
    project = JSON.parse(fs.readFileSync(projectFile(), "utf8"));
  } catch {
    return;
  }
  const moved = library.relocate(project, before, now);
  if (JSON.stringify(moved) !== JSON.stringify(project)) fs.writeFileSync(projectFile(), JSON.stringify(moved, null, 1));
}

/** ダウンロードしたアプリを初めて開くと、macOS がアプリだけを仮の場所に移して起動することがあり、同じフォルダの bgm などが見えない */
function warnTranslocated(libraryDir) {
  dialog.showMessageBox(win, {
    type: "warning",
    message: "ShortMaker フォルダの bgm・se・素材・output を使えません",
    detail:
      "ダウンロードしたアプリを初めて開いたときの macOS の保護機能で、アプリだけが仮の場所から開かれています。\n\n" +
      "直し方：ShortMaker を終了して、Finder で ShortMaker.app をいったんデスクトップに移し、元の ShortMaker フォルダに戻してから開き直してください。\n\n" +
      `いまは代わりに ${libraryDir} を使っています。`,
  });
}

// ── 小さな道具 ─────────────────────────────────────────

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return { ok: true, value: await fn(...args) };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function settings() {
  const s = config.getPublic();
  return { ...s, outputDir: path.join(s.libraryDir, "output") };
}

/** 動画・写真を入れておくフォルダ（素材を選ぶ画面が最初に開く） */
function mediaDir() {
  return path.join(config.getPublic().libraryDir, library.SUBDIRS.media);
}

function projectFile() {
  return path.join(app.getPath("userData"), "project.json");
}

// ── 設定・ライブラリ ───────────────────────────────────

handle("settings:get", () => config.getPublic());
handle("settings:set", (patch) => {
  const s = config.setPublic(patch || {});
  library.ensureDirs(s.libraryDir);
  return s;
});
handle("library:list", () => library.list(config.getPublic().libraryDir));
handle("library:open", (which) => {
  const dirs = library.list(config.getPublic().libraryDir).dirs;
  return shell.openPath(dirs[which] || dirs.root);
});
handle("library:pickDir", async () => {
  const r = await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory"] });
  return r.canceled ? null : r.filePaths[0];
});

// ── 素材 ───────────────────────────────────────────────

handle("media:pick", async (opts = {}) => {
  const r = await dialog.showOpenDialog(win, {
    title: "素材を選ぶ",
    defaultPath: mediaDir(),
    properties: ["openFile", ...(opts.multi ? ["multiSelections"] : [])],
    filters: [
      { name: "動画・写真", extensions: ["mp4", "mov", "m4v", "avi", "mkv", "webm", ...render.IMAGE_EXT.map((e) => e.slice(1))] },
      { name: "すべてのファイル", extensions: ["*"] },
    ],
  });
  if (r.canceled) return [];
  return r.filePaths.map((file) => ({ file, name: path.basename(file), type: render.mediaType(file) }));
});

handle("media:probe", async (file) => {
  if (render.mediaType(file) === "image") return { duration: 0, hasAudio: false, hasVideo: true };
  return render.probe(render.tools(settings()).ffprobe, file);
});

handle("file:exists", (file) => Boolean(file) && fs.existsSync(file));
handle("shell:showItem", (file) => shell.showItemInFolder(file));

// ── VOICEVOX ──────────────────────────────────────────

handle("voices:list", async () => {
  const url = config.getPublic().voicevoxUrl;
  const [ver, voices] = await Promise.all([voicevox.version(url), voicevox.listVoices(url)]);
  return { version: ver, voices };
});

handle("voices:preview", async ({ text, speaker, speed }) => {
  const wav = await voicevox.synthesize(config.getPublic().voicevoxUrl, { text, speaker: Number(speaker), speed: Number(speed) || 1 });
  return wav.toString("base64");
});

// ── AI（テロップの出方づくり・修正指示） ───────────────

// モデル名が空のとき、AI 側の一覧から自動で選んだものを覚えておく
function rememberModel(provider) {
  return (model) => config.setModel(provider, model);
}

handle("ai:style", (args) => {
  const cfg = config.getAiConfig();
  return tasks.makeTelopStyle(cfg, args, rememberModel(cfg.provider));
});
handle("ai:revise", (args) => {
  const cfg = config.getAiConfig();
  return tasks.revise(cfg, args, rememberModel(cfg.provider));
});
// おまかせ（全自動）。素材はファイルでもフォルダでも選べる
handle("auto:pick", async () => {
  const r = await dialog.showOpenDialog(win, {
    title: "素材を選ぶ（ファイルかフォルダ。複数選べます）",
    defaultPath: mediaDir(),
    properties: ["openFile", "openDirectory", "multiSelections"],
    filters: [
      { name: "動画・写真", extensions: [...auto.VIDEO_EXT, ...render.IMAGE_EXT].map((e) => e.slice(1)) },
      { name: "すべてのファイル", extensions: ["*"] },
    ],
  });
  return r.canceled ? [] : r.filePaths;
});
handle("ai:auto", async ({ request, paths, customStyles }) => {
  const log = (m) => send("auto:log", m);
  if (!String(request || "").trim()) throw new Error("作りたい動画を書いてください");
  const files = auto.collect(paths);
  if (!files.length) throw new Error("選んだ中に動画・写真が見つかりませんでした");
  const materials = await auto.describe(files, settings(), log);
  const lib = library.list(config.getPublic().libraryDir);
  let voices = [];
  try {
    voices = (await voicevox.listVoices(config.getPublic().voicevoxUrl)).map((v) => ({ id: v.id, name: v.name }));
  } catch {
    log("VOICEVOX につながらないので、ナレーションなしで作ります");
  }
  const cfg = config.getAiConfig();
  const shots = materials.reduce((n, m) => n + m.thumbs.length, 0);
  log(`${ai.provider(cfg.provider).short} が構成を考えています（素材 ${materials.length} 個・静止画 ${shots} 枚）…`);
  return tasks.autoPlan(cfg, { request, materials, catalog: { bgm: lib.bgm, se: lib.se, voices }, customStyles }, rememberModel(cfg.provider));
});

// ── まとめて作る（1〜100 本） ──────────────────────────
// 1) batch:plan … 素材を調べ、AI にパターンを考えてもらい、output/まとめて_日時/ に batch.json を作る
// 2) 画面側が 1 本ずつ書き出し、batch:save で状態を残す（止めても batch:latest から続きを再開できる）
// 3) batch:check … 書き出した動画のコマを比べて、見た目が似すぎている組を探す
handle("batch:plan", async ({ request, paths, customStyles, count }) => {
  const log = (m) => send("batch:log", m);
  if (!String(request || "").trim()) throw new Error("作りたい動画を書いてください");
  const files = auto.collect(paths);
  if (!files.length) throw new Error("選んだ中に動画・写真が見つかりませんでした");
  const materials = await auto.describe(files, settings(), log);
  const lib = library.list(config.getPublic().libraryDir);
  let voices = [];
  try {
    voices = (await voicevox.listVoices(config.getPublic().voicevoxUrl)).map((v) => ({ id: v.id, name: v.name }));
  } catch {
    log("VOICEVOX につながらないので、ナレーションなしで作ります");
  }
  const cfg = config.getAiConfig();
  log(`${ai.provider(cfg.provider).short} にパターンを考えてもらいます（素材 ${materials.length} 個・${count} 本）`);
  const plans = await tasks.batchPlan(cfg, { request, materials, catalog: { bgm: lib.bgm, se: lib.se, voices }, customStyles, count }, rememberModel(cfg.provider), log);
  const dir = path.join(settings().outputDir, "まとめて_" + batch.stamp());
  const state = {
    request,
    count: plans.length,
    createdAt: new Date().toISOString(),
    items: plans.map((pl, i) => ({ no: i + 1, ...pl, status: "待ち", output: path.join(dir, batch.outputName(i + 1, pl.title)) })),
    similar: [],
  };
  batch.save(dir, state);
  log(`${plans.length} 本の構成ができました。順番に書き出します（${dir}）`);
  return { dir, state };
});
handle("batch:save", (dir, state) => batch.save(dir, state));
handle("batch:load", (dir) => batch.load(dir));
handle("batch:latest", () => batch.latestUnfinished(settings().outputDir));
handle("batch:check", async (dir) => {
  const state = batch.load(dir);
  const { ffprobe, ffmpeg } = render.tools(settings());
  const items = [];
  for (const it of state.items) {
    if (it.status !== "完了" || !fs.existsSync(it.output)) continue;
    const info = await render.probe(ffprobe, it.output);
    items.push({ no: it.no, hashes: await batch.frameHashes(ffmpeg, it.output, info.duration) });
  }
  state.similar = batch.similarPairs(items);
  batch.save(dir, state);
  return state.similar;
});

// 設定画面の「一覧を取得」。保存前に入力したキーや URL でも試せるようにする
handle("ai:models", ({ provider, apiKey, baseUrl } = {}) => {
  const cfg = config.getAiConfig(provider);
  if (typeof apiKey === "string" && apiKey.trim()) cfg.apiKey = apiKey.trim();
  if (typeof baseUrl === "string" && baseUrl.trim()) cfg.baseUrl = baseUrl.trim();
  return ai.listModels(cfg);
});

// ── プロジェクトの保存 ─────────────────────────────────

handle("project:load", () => {
  try {
    return JSON.parse(fs.readFileSync(projectFile(), "utf8"));
  } catch {
    return null;
  }
});
handle("project:save", (project) => {
  fs.mkdirSync(path.dirname(projectFile()), { recursive: true });
  const tmp = projectFile() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(project, null, 1));
  fs.renameSync(tmp, projectFile());
  return true;
});
handle("project:export", async (project) => {
  const r = await dialog.showSaveDialog(win, {
    title: "プロジェクトを書き出す",
    defaultPath: path.join(settings().libraryDir, "project.shortmaker.json"),
    filters: [{ name: "ShortMaker プロジェクト", extensions: ["json"] }],
  });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, JSON.stringify(project, null, 1));
  return r.filePath;
});
handle("project:import", async () => {
  const r = await dialog.showOpenDialog(win, {
    title: "プロジェクトを開く",
    properties: ["openFile"],
    filters: [{ name: "ShortMaker プロジェクト", extensions: ["json"] }],
  });
  if (r.canceled) return null;
  return JSON.parse(fs.readFileSync(r.filePaths[0], "utf8"));
});

// ── 書き出し ───────────────────────────────────────────

handle("render:plan", (project, opts) => render.plan(project, settings(), (m) => send("render:log", m), opts || {}));
handle("render:frame", (jobDir, index, data) => render.writeFrame(jobDir, index, data));
handle("render:link", (jobDir, index, src) => render.linkFrame(jobDir, index, src));
handle("render:compose", (job) => render.compose(job, settings(), (p) => send("render:progress", p)));
handle("render:cancel", (jobId) => render.cancel(jobId));
