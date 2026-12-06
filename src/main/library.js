// ShortMaker フォルダ（bgm・se・素材・output）。bgm/ と se/ に置いたファイルをそのまま一覧にする。
const fs = require("fs");
const path = require("path");

const AUDIO_EXT = [".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".aif", ".aiff"];
const SUBDIRS = { bgm: "bgm", se: "se", media: "素材", output: "output" };

const README = [
  "ShortMaker のフォルダです。",
  "",
  "素材/   … 動画・写真を入れてください（素材を選ぶ画面が最初にここを開きます）",
  "bgm/    … BGM にする音楽ファイルを入れてください（mp3, wav, m4a など）",
  "se/     … 効果音のファイルを入れてください",
  "output/ … 作った動画がここに保存されます",
  "",
  "BGM・効果音はファイル名がそのままアプリの一覧に出ます（おまかせでは AI が名前で雰囲気を判断します）。",
  "サブフォルダに分けると「フォルダ名 / ファイル名」で表示されます。",
  "",
  "ShortMaker.app をこのフォルダに入れておくと、アプリとフォルダをまとめて移動・コピーできます。",
  "",
].join("\n");
// 前の版が書いた「はじめに.txt」。これと同じ中身なら新しい説明に書き換える（手で書き足したものは残す）
const OLD_README = [
  "ShortMaker の素材フォルダです。",
  "",
  "bgm/    … BGM にする音楽ファイルを入れてください（mp3, wav, m4a など）",
  "se/     … 効果音のファイルを入れてください",
  "output/ … 作った動画がここに保存されます",
  "",
  "ファイル名がそのままアプリの一覧に出ます。",
  "サブフォルダに分けると「フォルダ名 / ファイル名」で表示されます。",
  "",
].join("\n");

function ensureDirs(libraryDir) {
  for (const sub of Object.values(SUBDIRS)) fs.mkdirSync(path.join(libraryDir, sub), { recursive: true });
  const readme = path.join(libraryDir, "はじめに.txt");
  let current = null;
  try {
    current = fs.readFileSync(readme, "utf8");
  } catch {}
  if (current === null || current === OLD_README) fs.writeFileSync(readme, README);
}

/**
 * フォルダごと移動したとき、プロジェクトの中の古い場所のパス（素材・BGM・効果音など）を新しい場所に置き換える。
 * 古い場所にファイルが残っていれば変えない。新しい場所に同じファイルがあるものだけ置き換える
 */
function relocate(value, from, to) {
  if (!from || !to || from === to) return value;
  const prefix = from.endsWith(path.sep) ? from : from + path.sep;
  const walk = (v) => {
    if (typeof v === "string") {
      if (!v.startsWith(prefix) || fs.existsSync(v)) return v;
      const moved = path.join(to, v.slice(prefix.length));
      return fs.existsSync(moved) ? moved : v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value);
}

function scan(dir) {
  const out = [];
  function walk(d, prefix) {
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, "ja"));
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full, prefix + e.name + " / ");
      else if (AUDIO_EXT.includes(path.extname(e.name).toLowerCase())) {
        out.push({ name: prefix + path.basename(e.name, path.extname(e.name)), file: full });
      }
    }
  }
  walk(dir, "");
  return out;
}

function list(libraryDir) {
  ensureDirs(libraryDir);
  return {
    bgm: scan(path.join(libraryDir, "bgm")),
    se: scan(path.join(libraryDir, "se")),
    dirs: {
      root: libraryDir,
      ...Object.fromEntries(Object.entries(SUBDIRS).map(([k, sub]) => [k, path.join(libraryDir, sub)])),
    },
  };
}

module.exports = { list, ensureDirs, relocate, AUDIO_EXT, SUBDIRS };
