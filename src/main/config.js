// 設定の読み書き。保存先は Electron の userData（Mac なら ~/Library/Application Support/short-maker）。
// AI の API キーは safeStorage（Mac ではキーチェーン）で暗号化して、AI ごとに保存する。
const fs = require("fs");
const path = require("path");
const os = require("os");
const { app, safeStorage } = require("electron");
const { PROVIDERS } = require("./ai/index.js");

const DEFAULTS = {
  voicevoxUrl: "http://127.0.0.1:50021",
  libraryDir: path.join(os.homedir(), "Documents", "ShortMaker"),
  ffmpegPath: "",
  ffprobePath: "",
  aiProvider: "claude",
  compatibleBaseUrl: "",
};

let portableCache;
/**
 * ShortMaker.app が bgm・se の入ったフォルダの中にあれば、そのフォルダを使う（アプリとフォルダをまとめて移動・コピーできる）。
 * 開発中（npm start）は使わない
 */
function portableDir() {
  if (portableCache === undefined) {
    portableCache = null;
    // …/ShortMaker/ShortMaker.app/Contents/MacOS/ShortMaker → …/ShortMaker
    const bundle = path.resolve(process.execPath, "..", "..", "..");
    if (app.isPackaged && process.platform === "darwin" && bundle.endsWith(".app")) {
      const dir = path.dirname(bundle);
      const isDir = (d) => {
        try {
          return fs.statSync(d).isDirectory();
        } catch {
          return false;
        }
      };
      if (isDir(path.join(dir, "bgm")) && isDir(path.join(dir, "se"))) portableCache = dir;
    }
  }
  return portableCache;
}

/** ダウンロードしたアプリを初めて開いたとき、macOS が仮の場所（App Translocation）から起動することがある。そのときは同じフォルダが見えない */
function translocated() {
  return app.isPackaged && process.execPath.includes("/AppTranslocation/");
}

function file() {
  return path.join(app.getPath("userData"), "config.json");
}

function readRaw() {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(file(), "utf8"));
  } catch {}
  // 最初の版（Claude だけ）の保存形式からの引き継ぎ
  raw.apiKeys = raw.apiKeys || {};
  raw.models = raw.models || {};
  if (raw.apiKeyEnc || raw.apiKeyPlain) {
    raw.apiKeys.claude = raw.apiKeyEnc ? { enc: raw.apiKeyEnc } : { plain: raw.apiKeyPlain };
    delete raw.apiKeyEnc;
    delete raw.apiKeyPlain;
  }
  if (raw.claudeModel) {
    raw.models.claude = raw.models.claude || raw.claudeModel;
    delete raw.claudeModel;
  }
  return raw;
}

function writeRaw(obj) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(obj, null, 2));
}

/** 画面に返してよい設定（API キーそのものは返さない） */
function getPublic() {
  const raw = readRaw();
  const out = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (typeof raw[k] === "string" && raw[k]) out[k] = raw[k];
  const portable = portableDir();
  if (portable) out.libraryDir = portable;
  out.portable = Boolean(portable);
  out.providers = PROVIDERS.map((p) => ({
    id: p.id,
    name: p.name,
    short: p.short,
    keyHelp: p.keyHelp,
    keyOptional: Boolean(p.keyOptional),
    needsBaseUrl: Boolean(p.needsBaseUrl),
    model: raw.models[p.id] || p.defaultModel || "",
    hasKey: Boolean(raw.apiKeys[p.id]),
  }));
  out.ai = out.providers.find((p) => p.id === out.aiProvider) || out.providers[0];
  return out;
}

function encode(key) {
  return safeStorage.isEncryptionAvailable() ? { enc: safeStorage.encryptString(key).toString("base64") } : { plain: key };
}

function decode(entry) {
  if (!entry) return null;
  try {
    if (entry.enc) return safeStorage.decryptString(Buffer.from(entry.enc, "base64"));
  } catch {
    return null;
  }
  return entry.plain || null;
}

/**
 * patch: { voicevoxUrl, libraryDir, ffmpegPath, aiProvider, compatibleBaseUrl,
 *          apiKeys: { [provider]: "キー" | "" }（"" で削除）, models: { [provider]: "モデル名" } }
 */
function setPublic(patch) {
  const raw = readRaw();
  for (const k of Object.keys(DEFAULTS)) {
    if (k === "libraryDir" && portableDir()) continue; // アプリと同じフォルダを使っているときは変えない
    if (typeof patch[k] === "string") raw[k] = patch[k].trim();
  }
  for (const [id, key] of Object.entries(patch.apiKeys || {})) {
    if (typeof key !== "string") continue;
    if (key.trim()) raw.apiKeys[id] = encode(key.trim());
    else delete raw.apiKeys[id];
  }
  for (const [id, model] of Object.entries(patch.models || {})) {
    if (typeof model === "string") raw.models[id] = model.trim();
  }
  writeRaw(raw);
  return getPublic();
}

function setModel(providerId, model) {
  setPublic({ models: { [providerId]: model } });
}

/** AI を呼ぶのに必要な情報（API キーを含む。main プロセスの中だけで使う） */
function getAiConfig(providerId) {
  const raw = readRaw();
  const pub = getPublic();
  const id = providerId || pub.aiProvider;
  const p = pub.providers.find((x) => x.id === id) || pub.providers[0];
  return { provider: p.id, apiKey: decode(raw.apiKeys[p.id]), model: p.model, baseUrl: pub.compatibleBaseUrl };
}

/** 前回起動したときの ShortMaker フォルダを返し、今回のものに書き換える（フォルダごと移動したかを見分ける） */
function swapLastLibraryDir(now) {
  const raw = readRaw();
  const before = raw.lastLibraryDir || null;
  if (before !== now) {
    raw.lastLibraryDir = now;
    writeRaw(raw);
  }
  return before;
}

module.exports = { getPublic, setPublic, setModel, getAiConfig, swapLastLibraryDir, translocated, DEFAULTS };
