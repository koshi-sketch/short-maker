// ほかの Mac にコピーして使うためのアプリ（ShortMaker.app）を作り、zip にまとめる。
//   npm run dist → dist/ShortMaker-mac-arm64.zip
// 同梱の ffmpeg（ffmpeg-static）は npm install した Mac の種類用なので、作れるのはこの Mac と同じ種類（Apple シリコン / Intel）向けだけ。
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "dist");

(async () => {
  if (process.platform !== "darwin") throw new Error("Mac で実行してください（アプリの署名と zip に macOS のコマンドを使います）");
  const { packager } = await import("@electron/packager");
  const pkg = require("../package.json");
  const arch = process.arch;

  const [appDir] = await packager({
    dir: ROOT,
    out: OUT,
    overwrite: true,
    platform: "darwin",
    arch,
    name: "ShortMaker",
    appBundleId: "local.shortmaker",
    appVersion: pkg.version,
    appCategoryType: "public.app-category.video",
    // ffmpeg は実行ファイルなので asar（アプリを 1 つにまとめたファイル）の外に出す。render.js が app.asar.unpacked を見る
    asar: { unpack: "**/node_modules/ffmpeg-static/**" },
    ignore: [
      /^\/(test|dist|scripts)(\/|$)/,
      /^\/CLAUDE\.md$/,
      // ffprobe-static の Mac 用は中身が Intel 用で、Rosetta の無い Mac では動かない。入れずに ffmpeg で調べる（render.js の tools）
      /^\/node_modules\/ffprobe-static(\/|$)/,
    ],
  });

  const app = path.join(appDir, "ShortMaker.app");
  // 名前や Info.plist を書き換えると元の署名が合わなくなるので、アプリ全体に署名し直す（Apple の審査なしの「アドホック署名」）
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "inherit" });
  execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });

  const zip = path.join(OUT, `ShortMaker-mac-${arch}.zip`);
  fs.rmSync(zip, { force: true });
  execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, zip], { stdio: "inherit" });

  const mb = (fs.statSync(zip).size / 1024 / 1024).toFixed(0);
  console.log(`\nできました: ${path.relative(ROOT, app)}`);
  console.log(`コピー用: ${path.relative(ROOT, zip)}（${mb}MB）`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
