// 設定の読み書き。保存先は Electron の userData（Mac なら ~/Library/Application Support/short-maker）。
// Claude の API キーは safeStorage（Mac ではキーチェーン）で暗号化して保存する。
const fs = require("fs");
const path = require("path");
const os = require("os");
const { app, safeStorage } = require("electron");

const DEFAULTS = {
  voicevoxUrl: "http://127.0.0.1:50021",
  libraryDir: path.join(os.homedir(), "Documents", "ShortMaker"),
  ffmpegPath: "",
  ffprobePath: "",
  claudeModel: "claude-opus-5-5",
};

function file() {
  return path.join(app.getPath("userData"), "config.json");
}

function readRaw() {
  try {
    return JSON.parse(fs.readFileSync(file(), "utf8"));
  } catch {
    return {};
  }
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
  out.hasApiKey = Boolean(raw.apiKeyEnc || raw.apiKeyPlain);
  return out;
}

function setPublic(patch) {
  const raw = readRaw();
  for (const k of Object.keys(DEFAULTS)) {
    if (typeof patch[k] === "string") raw[k] = patch[k].trim();
  }
  if (typeof patch.apiKey === "string") {
    delete raw.apiKeyEnc;
    delete raw.apiKeyPlain;
    const key = patch.apiKey.trim();
    if (key) {
      if (safeStorage.isEncryptionAvailable()) raw.apiKeyEnc = safeStorage.encryptString(key).toString("base64");
      else raw.apiKeyPlain = key; // 暗号化が使えない環境（Linux の一部など）だけ平文
    }
  }
  writeRaw(raw);
  return getPublic();
}

/** 保存された API キー。無ければ null（その場合 SDK が ANTHROPIC_API_KEY や ant auth login を探す） */
function getApiKey() {
  const raw = readRaw();
  try {
    if (raw.apiKeyEnc) return safeStorage.decryptString(Buffer.from(raw.apiKeyEnc, "base64"));
  } catch {
    return null;
  }
  return raw.apiKeyPlain || null;
}

module.exports = { getPublic, setPublic, getApiKey, DEFAULTS };
