# ShortMaker（開発メモ）

縦型ショート動画（1080×1920・30fps）を作る、自分用の Electron デスクトップアプリ。Mac mini で使う。
使い方は README.md。画面の文言・コメント・コミットメッセージは日本語。

## 流れ（8 ステップ）

1 カット数と素材（カットごとに動画か写真 1 つ）→ 2 テロップ文言 → 3 テロップの出方（プリセット 31 種 + 文章で指示して AI が作る）
→ 4 BGM（ShortMaker フォルダの bgm/）→ 5 効果音（se/、カットごと）→ 6 ナレーション（VOICEVOX、カットごとに別の文）
→ 7 生成 → 8 レビューと修正（文章で指示 → AI が設定を書き換えて作り直す）

カットの長さは「自動」ならナレーションの長さに合わせる（手動で秒数指定も可）。

**おまかせ（全自動）**：右上「おまかせで作る」→ 作りたい動画（文章）+ 素材（ファイルかフォルダ）→ AI が 1〜6 を全部決める → そのまま 7 生成 → 8 で開く。
素材の中身は、取り出した小さな静止画（長い辺 512px・合計 40 枚まで）を AI に見せて判断させる（ユーザーが「見せる」を選んだ）。

## 構成

- `src/main/main.js` … IPC（`ipcMain.handle` は `{ok, value|error}` を返す）。`SHORTMAKER_USER_DATA` で保存先を変えられる
- `src/main/preload.js` … `window.api`（contextIsolation・sandbox 有効）
- `src/main/config.js` … 設定。API キーは AI ごとに safeStorage で暗号化（`apiKeys`）。旧形式 `apiKeyEnc/apiKeyPlain` は Claude のキーとして引き継ぐ
  - `portableDir()`：書き出したアプリが bgm・se のあるフォルダの中にあれば、そこを ShortMaker フォルダにする（設定の `libraryDir` より優先、設定画面では変えられない）
  - `lastLibraryDir`：前回の ShortMaker フォルダ。変わっていたら main.js がプロジェクト内のパスを `library.relocate` で新しい場所に付け替える
  - App Translocation（ダウンロードしたアプリを macOS が仮の場所で開く）だと同じフォルダが見えないので、起動時に直し方を出す
- `src/main/library.js` … ShortMaker フォルダ（`素材/`・`bgm/`・`se/`・`output/`）。素材を選ぶ画面は `素材/` から開く
- `src/main/render.js` … Electron に依存しない書き出し。`plan`（素材の情報取得・ナレーション合成・長さ決め）→ 画面側がテロップのコマを PNG で書く → `compose`
  - ffmpeg は 2 回に分ける：音（ナレーション・BGM のダッキング・効果音・元の音 → mix.wav）→ 映像（切り出し + テロップ重ね + mix.wav → mp4）
  - 1 つのグラフにまとめると ffmpeg 7 で時々止まったため分けた。45 秒進まなければ止めて 1 回だけやり直す
  - mix.wav ができたら全体の大きさを測り（loudnorm の測定）、一律に上げ下げして -14 LUFS にそろえる。はみ出す山は alimiter で -1.5 dBFS に抑える。無音ならそのまま
  - HDR（HLG/PQ）は SDR に変換、HEIC は macOS の `sips` で JPEG に変換。libx264 が無ければ h264_videotoolbox
  - `tools()` は動く ffprobe が無ければ ffprobe の代わりに ffmpeg を返し、`probe()` は `ffmpeg -i` の表示を読む（`-version` の 1 行目で見分ける）
- `src/shared/telop.js` … テロップの出方の形式（`TelopFX`）。main と画面の両方で使う。AI の出力は `normalizeSpec` で丸めてから使う
  - 文言の飾り：`**強調**`（style.accentColor・accentScale 倍）/ `~~打ち消し~~`（0.6 倍・subColor・badgeColor の線）/ `[バッジ]`（0.7 倍・badgeColor の札に白文字）。
    `parseRich` で文字ごとの種類に分け、大きさの違う文字は下をそろえる。`plainText` が記号を除いた文字（文字数・ナレーションへのコピー）
  - style に color2（グラデーション）・outerStroke（二重フチ）・font（gothic / mincho / maru）・glowColor・glowSize（光る文字）、
    box に radius・borderColor・borderWidth（枠線）・shape（rect / bubble＝吹き出し）・skew（斜めの帯）、emphasis に blink（点滅）を足した
  - 折り返し（`greedyLines`）：空白があれば空白のあとで切る（空白のある段落は長さをそろえない）、飾りのまとまり（`run`）は分けない、
    行頭禁止の文字は前の文字ごと送る、句読点（、。）はぶら下げる
  - プリセット 11〜15（priceBoom・saleTag・headCard・tsukkomi・coupon）は TikTok Shop の商品紹介風、
    16〜24（aori・comment・neon・gold・ranking・review・timeSale・kawaii・kaisetsu）はバラエティ・SNS の定番。
    `sample` は一覧のプレビューで、カットにテロップが無いときに出す文
  - unit `word`（言葉ごと）：`wordIndexes` が Intl.Segmenter で区切り、助詞・助動詞（`PARTICLES`）と記号は前へ、漢字どうし・カタカナどうしはつなげる。
    `wordMode` が pop（順に出る）/ karaoke（今の言葉だけ `activeColor`・`activeScale`）。時刻は `drawFrame` の `opts.speech`
    （`{ start: カット頭からの秒, marks: [[読んだ割合, 秒]] }`）から `wordTimes` で決める。無ければ `stagger` 秒ごと。word のカットは毎コマ描く
  - `voicevox.js` の `speechMarks`：audio_query のモーラ（子音 + 母音）と息つぎから読み上げの時刻を作る。`render.js` が `narration.marks` に入れる
    （取れなければ頭と終わりの無音を除いて均等）
  - 位置 `header`（画面のいちばん上・TikTok のタブにかからない）。プリセット 25〜31：wordPop・karaoke・keyword・simple・hookBlack・hookYellow・hookRed
  - 通しタイトル：プロジェクトの `hook: {text, style}`。`render.js` の `hookOf` が位置を header にしてジョブの `hook` に入れ、
    画面側が全コマに描く（動画の頭で 1 回だけ出てくる）。AI は `hookText`・`hookStyle` で書き換える
  - 画面演出（`EFFECTS` / `drawEffect` / `effectIsStatic`）：カットの `effect: {type, color}`。none・shuchu・kirakira・confetti・hearts・flash・spotlight・gaan・speed・
    ctaBuy（購入はこちら↙︎ + チェックしてみてね♡）・ctaSave・ctaProfile。CTA の矢印の先は `TIKTOK_UI`（TikTok の画面の割合）。
    `specForEffect`：ctaBuy のカットは下・真ん中のテロップを上に寄せる。`drawSafeZone` は 3. のプレビューだけに出す TikTok の UI の目安
    テロップのコマ（PNG）にテロップより先に描く。並びはカットの番号から作る乱数で決まり、プレビューと書き出しで同じ。動く演出のカットは毎コマ書き出す
- `src/main/ai/` … AI の切り替え口
  - `index.js` の `askJSON(cfg, {system, user, schema, schemaName})` だけを `tasks.js`（出方づくり・修正指示）が使う
  - `claude.js`（@anthropic-ai/sdk、`claude-opus-5-5`）、`openai.js`（Responses API / 互換は Chat Completions）、`gemini.js`（generateContent）
  - どれも JSON スキーマで形を指定し、受け付けられなければ JSON モード → 文章での指示に切り替える。モデル名が空なら一覧から自動で選んで保存
  - Claude は構造化出力（`output_config.format`）が「The compiled grammar is too large」などで断られたら、スキーマを system に書いて形の指定なしで頼み直す
    （`isSchemaRejected`）。テロップや演出を足してスキーマが大きくなり、本物の Claude で修正指示・おまかせが 400 になった（2026-12-23）
  - `askJSON` の `images: [{label, mime, base64}]` で画像も渡せる（4 種類とも。ラベルの文と画像を交互に並べ、最後に本文）
  - `tasks.js` の `autoPlan` がおまかせ。返答の cuts は `material`（素材の番号）付きで、`buildAutoProject` が素材を当ててから `applyRevision` で中身を当てる。
    そのあと開始位置を素材の長さに収める・ナレーションの無いカットは秒数指定にする・VOICEVOX が無ければナレーションを消す
  - おまかせのカットは 3〜10 個（`MAX_CUTS` = 10）。画面でカット数（1〜10）を選ぶと、依頼の文に「（カットは N 個にする）」を足して渡す
- まとめて作る（1〜100 本）：`tasks.js` の `batchPlan`（`BATCH_SCHEMA` = variants の配列、5 本ずつ・作ったパターンの要約を渡す）と `src/main/batch.js`
  - `signature`（素材の使う場所を 2 秒ごとのまとまりで・冒頭・通しタイトル・テロップ・ナレーション・BGM）、`tooClose`（並びが同じ、
    または使う場所が 8 割以上同じで冒頭・言葉・BGM のうち 2 つ以上同じ）、`makeDistinct`（使う場所をずらす → 冒頭を入れ替え → BGM を替える。だめなら捨てて頼み直す）
  - `frameHashes` / `similarPairs`：書き出した動画の冒頭 0.5 秒と 10〜90% の 5 コマを 9×8 の白黒にした dHash で比べる（冒頭の差 4 以下か平均 6 以下で似すぎ）
  - 作業フォルダ `output/まとめて_日時/`：`batch.json`（items の status：待ち・書き出し中・完了・失敗）と `一覧.csv`（BOM 付き）。`latestUnfinished` で続きから
  - main の IPC `batch:plan` / `batch:save` / `batch:load` / `batch:latest` / `batch:check`。`render.plan` の 4 番目の引数 `{ outputDir, outputName }` で書き出し先を決める
  - 画面は `openBatch`。1 本の書き出しは `renderProject`（7. の生成と共通）
  - 方針（ユーザーと決めた）：似ているのはよいが同じにはしない（TikTok Shop の重複判定で止められるため）。違いは中身で作り、ノイズやメタデータだけの加工はしない
- `src/main/auto.js` … おまかせの下ごしらえ（Electron に依存しない）。`collect`（ファイル・フォルダ → 動画と写真）、`describe`（長さ・音の有無と静止画）
- `src/main/voicevox.js` … VOICEVOX の HTTP API（既定 `http://127.0.0.1:50021`）
- `src/renderer/app.js` … 画面（ライブラリなしの素の DOM。`h()` で組み立てる）
- `scripts/dist.js` … `npm run dist` で `dist/ShortMaker/`（ShortMaker.app と空の 素材・bgm・se・output）と、その zip を作る（@electron/packager → アドホック署名 → ditto）。
  ffmpeg-static は asar の外に出し、ffprobe-static は入れない。electron と @electron/packager は devDependencies
- 「1. カット」の上の「はじめに」（`setupGuide`）：AI のキー・VOICEVOX・BGM と効果音がそろっていなければ出す。「もう出さない」は localStorage

## テスト

```sh
npm run test:render   # 書き出しだけ（音の組み合わせ 5 通り + ffprobe なしで ffmpeg だけで調べる場合）
npm run test:ai       # AI 4 種類の呼び出し（偽の API サーバー）。おまかせの素材集め・静止画・画像の渡し方・組み立てもここ。
                      # あわせて test/batch-test.js（まとめて作るの指紋・ずらし・5 本ずつの計画・見た目の比較・作業フォルダ）
npm i --no-save playwright && npm test   # アプリを起動して 1〜8 とおまかせを画面から操作（Linux では xvfb-run -a npm test）
```

VOICEVOX と AI はテストでは偽のサーバーを使う。結果の画像は `test/.out/shots/`。
`npm test` は `SHORTMAKER_APP`（書き出したアプリの実行ファイル）を入れるとそちらを動かす。アプリは `--use-mock-keychain` で起動する
（書き出したアプリは署名が開発版と違うので、本物のキーチェーンを使うと macOS の確認が出たまま止まる）。手順は README の「開発用のテスト」。

## いまの状態

- 最初はクラウド（Linux）で作って、テストはすべてそこで通した
- Mac mini（Apple シリコン・macOS 27・Rosetta なし）で確かめた（2026-12-06）：`npm start` で起動、test:render / test:ai / npm test（1〜8）がすべて通る、
  ヒラギノでのテロップ表示、書き出し（同梱 ffmpeg 6.0 の libx264。h264_videotoolbox もこの Mac で使える）
  - Electron 本体は最初の `npm start` で自動でダウンロードされる
  - ffprobe-static の darwin/arm64 は中身が Intel 用で、Rosetta が無いと動かない（spawn エラー -86）。
    `render.js` の `tools()` は、設定・環境変数の指定が無ければ 同梱 → Homebrew → PATH の順に「実際に動くもの」を選ぶようにした
- 実素材でも確かめた（2026-12-06）：iPhone の縦動画（HEVC・回転情報 -90°、4K 24fps も）と HEIC（Display P3・タイル分割）を 5 カットで書き出し、
  向き・色とも元と同じ。HEIC（3:4）は中央を 9:16 に切り出す
- safeStorage（キーチェーン）：Gemini のキーが `enc` で保存され、再起動後も読める。ただし Electron 45 で `safeStorage.decryptString` が非推奨の警告を出す（いまは動く）
- 本物の Gemini API：「一覧を取得」（49 件）と、文章からのテロップの出方づくりが通った。モデルは空のまま → `gemini-3.8-flash` を自動で選んで保存
- iPhone の HDR 動画（HLG・10bit・BT.2020・4K）：HDR と判定され、同梱 ffmpeg の zscale + tonemap で SDR に変換。色あせずに出る
  （Homebrew の ffmpeg には zscale が無いので、ffmpeg は同梱のものを使う）
- 本物の VOICEVOX アプリ（0.26.2）：つながり、ナレーションも作れる。直したこと 2 つ
  - 0.26 から話し声のスタイルの type が `talk` ではなく `streaming_talk` になり、声の一覧が 0 件になっていた → type に talk を含むものを入れる
  - 本物には ID 0 の声（四国めたん あまあま）があり、カットの声が未選択（null）でも `Number(null) === 0` でその声が選ばれて見えていた
  - 偽の VOICEVOX にも streaming_talk と ID 0 の声を入れ、test:render と npm test で確かめるようにした
- おまかせを本物の Gemini と VOICEVOX で確かめた（2026-12-06）：デスクトップの素材 6 個（静止画 31 枚）から 5 カット・約 22 秒を 40 秒ほどで書き出し。
  画面の中身（電子ペーパー・裏の心拍センサー・腕につけたところ）を見分けて並べ、依頼どおり腕につけたところで締めた
  - 最初はテロップが「名作スマートウォッ / チ」のように 1 文字だけ次の行に落ちていた →
    `telop.js` の `wrapLines` ではみ出す段落は行の長さをそろえて折り返す。AI への指示にも「1 行は全角 `LINE_CHARS`（9）文字まで・意味の切れ目で改行」を入れた
- ほかの Mac にコピーできるようにした（2026-12-06）：`npm run dist` → `dist/ShortMaker-mac-arm64.zip`（約 135MB、Apple シリコン用）。
  書き出したアプリで、同梱の ffmpeg だけで素材を調べる設定（`SHORTMAKER_FFPROBE` に同梱の ffmpeg）にして `npm test`（1〜8 とおまかせ）が通る。
  ffmpeg で調べた結果は実物の iPhone 動画 5 本（HDR 判定を含む）で ffprobe と同じ。mp3 の長さだけ ffmpeg の版の違いで 0.05 秒ほどずれる
  - まだほかの Mac では起動していない。API キー（キーチェーン）・VOICEVOX はその Mac で用意する（README の「アプリとフォルダをまとめる・ほかの Mac で使う」）
- アプリとフォルダをまとめて移動できるようにした（2026-12-07）：ShortMaker.app を ShortMaker フォルダに入れると、そのフォルダを使う。`素材/` フォルダを追加。
  `npm test` を書き出したアプリで回すと、アプリをテスト用の ShortMaker フォルダに複製して起動し、設定の場所より同じフォルダが使われることも確かめる
  - この Mac の `~/Documents/ShortMaker/` に ShortMaker.app を入れた。開発版（`npm start`）も同じ `~/Documents/ShortMaker/` を使う
  - App Translocation の直し方（アプリだけ Finder で出し入れ）は実際には試していない
- ユーザーが入れた BGM 47 曲・効果音 376 個でおまかせを本物の Gemini と VOICEVOX で確かめた（2026-12-07）：BGM「ヒダマリトロニカ」・効果音 3 か所を選び、約 20 秒を 39 秒で書き出し
  - 音が -21 LUFS と小さかった → 書き出しの最後に -14 LUFS にそろえるようにした。同じ内容で作り直すと -13.9 LUFS、音の強弱の幅（LRA 6.2）は変わらない
  - se/ に「〜 2.mp3」の重複が 56 個（中身は元と同じ）あった → ユーザーの了承を得てゴミ箱に移した。残りは BGM 47 曲・効果音 320 個
- TikTok Shop 風のテロップ（2026-12-17、クラウドで作って test:render / test:ai / npm test が通った）：
  ユーザーが #TikTokShopこれ買い のページを見せて「こんな感じのテロップも」と頼んだ。値段ドン・値札・見出し札・ツッコミ・クーポン帯と、文言の飾り 3 種を足した。
  おまかせのカット数を 10 まで・画面で選べるようにした。
  続けて「もっと種類を」と頼まれ、バラエティ・SNS の定番 9 種と、書体・光る文字・吹き出し・斜めの帯・点滅を足した（TikTok のページは CAPTCHA が出たので、Web の定番テロップの情報から選んだ）。
  さらに「集中線とかキラキラとか画面演出も」と頼まれ、画面演出 8 種を足した（3. の下で選ぶ。AI も effect で選べる）。
  Mac（ヒラギノ・丸ゴシック・明朝）での見え方はまだ確かめていない。クラウドには丸ゴシックが無く、普通のゴシックで出る
- ほかの Mac で使う準備（2026-12-20）：ユーザーの目標は「どのパソコンでも、好きな AI をつないで使える」。
  対象は自分のほかの Mac（Apple シリコン）。Windows・Intel の Mac・人に配るための正式な署名は要らない（ユーザーが決めた。
  一度 Intel 向けの書き出しと Developer ID の署名を作ったが、使わないので外した）。はじめての Mac での「はじめに」を足した
- TikTok の字幕（2026-12-22、クラウドで test:render / test:ai / npm test が通った）：ユーザーが「全部入れたい」と頼んだ
  ワードポップ・カラオケ字幕（VOICEVOX に同期）・通しタイトル・キーワード色・控えめ字幕・CTA 3 種（保存してね・続きはプロフで、
  ユーザー指定の「購入はこちらから↙︎ + センターにチェックしてみてね♡」）・TikTok の UI の目安線を足した。
  偽の VOICEVOX も audio_query にモーラを返すようにした。本物の VOICEVOX での同期のずれ・Mac（Chromium の Intl.Segmenter）での区切りはまだ確かめていない
- MacBook への引越し用データを作った（2026-12-23、mini・main = `5b12e57`）：`~/Desktop/ShortMaker引越し/ShortMaker引越し.zip`（約 316MB、展開すると約 500MB）。
  中身は新しい ShortMaker.app・BGM 47 曲・効果音 320 個・はじめに.txt・空の 素材 と output（元の素材と書き出した動画は入れていない）。
  mini で test:render が通り、zip を別の場所に展開して、曲と効果音が元と同じ・署名の確認が通る・起動して展開先のフォルダを使うことを確かめた。
  MacBook での起動はまだ
- まとめて作る（2026-12-23、クラウドで test:render / test:ai / npm test が通った。npm test で 3 本を画面から作り、2 本目と 3 本目がずらされ、似すぎの確認まで動く）。
  本物の AI・実際の素材・100 本での時間はまだ確かめていない
- Mac でまだ確かめていないこと：本物の ChatGPT・Claude の API
