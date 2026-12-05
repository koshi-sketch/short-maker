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
  library.ensureDirs(config.getPublic().libraryDir);
  createWindow();
});
app.on("window-all-closed", () => app.quit());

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

handle("render:plan", (project) => render.plan(project, settings(), (m) => send("render:log", m)));
handle("render:frame", (jobDir, index, data) => render.writeFrame(jobDir, index, data));
handle("render:link", (jobDir, index, src) => render.linkFrame(jobDir, index, src));
handle("render:compose", (job) => render.compose(job, settings(), (p) => send("render:progress", p)));
handle("render:cancel", (jobId) => render.cancel(jobId));
