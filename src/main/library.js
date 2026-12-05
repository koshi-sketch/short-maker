// BGM・効果音のライブラリ。素材フォルダの bgm/ と se/ に置いたファイルをそのまま一覧にする。
const fs = require("fs");
const path = require("path");

const AUDIO_EXT = [".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".aif", ".aiff"];

function ensureDirs(libraryDir) {
  for (const sub of ["bgm", "se", "output"]) fs.mkdirSync(path.join(libraryDir, sub), { recursive: true });
  const readme = path.join(libraryDir, "はじめに.txt");
  if (!fs.existsSync(readme)) {
    fs.writeFileSync(
      readme,
      [
        "ShortMaker の素材フォルダです。",
        "",
        "bgm/    … BGM にする音楽ファイルを入れてください（mp3, wav, m4a など）",
        "se/     … 効果音のファイルを入れてください",
        "output/ … 作った動画がここに保存されます",
        "",
        "ファイル名がそのままアプリの一覧に出ます。",
        "サブフォルダに分けると「フォルダ名 / ファイル名」で表示されます。",
        "",
      ].join("\n"),
    );
  }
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
      bgm: path.join(libraryDir, "bgm"),
      se: path.join(libraryDir, "se"),
      output: path.join(libraryDir, "output"),
    },
  };
}

module.exports = { list, ensureDirs, AUDIO_EXT };
