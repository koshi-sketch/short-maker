// テスト用の素材を ffmpeg で作る（リポジトリには入れない）。
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { tools } = require("../src/main/render.js");

function make(outDir) {
  const { ffmpeg } = tools();
  const lib = path.join(outDir, "library");
  for (const d of ["bgm", "se", "output"]) fs.mkdirSync(path.join(lib, d), { recursive: true });
  const f = {
    landscape: path.join(outDir, "landscape.mp4"),
    portrait: path.join(outDir, "portrait.mp4"),
    photo: path.join(outDir, "photo.jpg"),
    bgm: path.join(lib, "bgm", "テスト曲.mp3"),
    se1: path.join(lib, "se", "ポン.wav"),
    se2: path.join(lib, "se", "シャキーン.wav"),
    library: lib,
  };
  const ff = (args) => execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...args]);
  if (!fs.existsSync(f.landscape))
    ff(["-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=30:d=6", "-f", "lavfi", "-i", "sine=f=660:d=6",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", f.landscape]);
  if (!fs.existsSync(f.portrait))
    ff(["-f", "lavfi", "-i", "testsrc=s=1080x1920:r=30:d=1.5", "-c:v", "libx264", "-pix_fmt", "yuv420p", f.portrait]);
  if (!fs.existsSync(f.photo))
    ff(["-f", "lavfi", "-i", "smptehdbars=s=1200x900", "-frames:v", "1", f.photo]);
  if (!fs.existsSync(f.bgm))
    ff(["-f", "lavfi", "-i", "sine=f=220:d=8", "-f", "lavfi", "-i", "sine=f=277:d=8", "-f", "lavfi", "-i", "sine=f=330:d=8",
      "-filter_complex", "amix=inputs=3,volume=2,tremolo=f=2:d=0.6", "-c:a", "libmp3lame", "-b:a", "128k", f.bgm]);
  if (!fs.existsSync(f.se1))
    ff(["-f", "lavfi", "-i", "sine=f=1200:d=0.15", "-af", "afade=t=out:st=0.05:d=0.1", f.se1]);
  if (!fs.existsSync(f.se2))
    ff(["-f", "lavfi", "-i", "anoisesrc=d=0.4:c=pink", "-af", "highpass=f=2000,afade=t=out:st=0.1:d=0.3", f.se2]);
  return f;
}

module.exports = { make };
