# ShortMaker

カットごとに **素材・テロップ・テロップの出方・BGM・効果音・ナレーション** を決めて「生成」を押すと、
縦型（1080×1920）のショート動画を作るデスクトップアプリです。自分用。

1. カット — カット数を決めて、カットごとに動画か写真を選ぶ
2. テロップ文言 — カットごとに文字を入れる
3. テロップの出方 — 10 種類から選ぶ。合うものがなければ文章で指示すると AI が作る
4. BGM — ShortMaker フォルダの `bgm/` に入れた曲から選ぶ
5. 効果音 — カットごとに、`se/` に入れた音から選ぶ
6. ナレーション — VOICEVOX の声を選び、カットごとに読み上げる文を入れる
7. 生成
8. レビューと修正 — 直したいところを文章で書くと、AI が設定を書き換えて作り直す

右上の **「おまかせで作る」** なら、作りたい動画を文章で書いて素材を選ぶだけで、1〜8 を AI が全部決めて動画まで作ります（下の「おまかせ（全自動）」）。

使う AI は **Claude・ChatGPT・Gemini・その他（OpenAI 互換）** から「設定」で選べます。

動画の処理はすべて Mac の中で行います。AI に送るのは文字（テロップ文言や設定、指示）だけで、動画そのものは送りません。
ただし「おまかせで作る」のときだけ、素材から取り出した小さな静止画（長い辺 512px、合計 40 枚まで）も AI に送ります。

## Mac mini での準備（最初の 1 回）

ターミナルで順に実行します。

```sh
# 1. Homebrew が無ければ https://brew.sh の手順で入れる。Node.js（v20 以上）を入れる
brew install node
node -v

# 2. このリポジトリを取ってくる
mkdir -p ~/Developer && cd ~/Developer
git clone https://github.com/koshi-sketch/short-maker.git
cd short-maker

# 3. 部品を入れる（Electron と ffmpeg もここで入る。数分かかる）
npm install
#    同梱の ffprobe は Intel 用で、Rosetta の無い Apple シリコンの Mac では動かないが、
#    そのときは同梱の ffmpeg で素材を調べるので、ほかに入れるものは無い

# 4. Claude を使うなら（ブラウザでログイン）。ほかの AI を使うなら下の「AI の切り替え」へ
brew install anthropics/tap/ant
ant auth login        # または API キーをアプリの「設定」に入れる
```

ナレーションを使うなら、**VOICEVOX**（無料）を https://voicevox.hiroshiba.jp/ から入れて、起動しておきます。

## 起動

`ShortMaker` フォルダの中の **ShortMaker.app** をダブルクリックします（作り方は下の「アプリとフォルダをまとめる」）。
開発中は次のようにも起動できます。

```sh
cd ~/Developer/short-maker
npm start
```

## ShortMaker フォルダ

| フォルダ | 中身 |
|---|---|
| `素材/` | 動画・写真を入れる。素材を選ぶ画面が最初にここを開く |
| `bgm/` | BGM にする曲（mp3・wav・m4a など）を入れる |
| `se/` | 効果音を入れる |
| `output/` | できた動画が保存される |

BGM・効果音はファイル名がそのままアプリの一覧に出ます（おまかせでは AI が名前で雰囲気を判断します）。サブフォルダで分けてもかまいません。

- **ShortMaker.app がこのフォルダの中にあるとき**は、アプリと同じフォルダを使います。フォルダごと好きな場所に移動・コピーしてかまいません。
  移動したあとも、前回の作業の素材・BGM・効果音は新しい場所から読み直します
- `npm start` やほかの場所に置いたアプリでは `~/Documents/ShortMaker/` を使います（「設定」で変えられます）

## おまかせ（全自動）

右上の「おまかせで作る」を押して、作りたい動画（内容・長さ・雰囲気など）を書き、素材を選んで「作る」を押します。
素材はファイルでもフォルダでも選べます（フォルダなら中の動画・写真を名前順に。30 個まで）。

1. 素材ごとに長さを調べ、動画からは数コマ、写真は 1 枚、小さな静止画を取り出す
2. AI が静止画を見て、カット割り（使う素材・順番・どこから何秒）、テロップの文と出方、ナレーション、声、BGM、効果音を決める
3. そのまま動画を書き出し、「8. レビューと修正」で開く。直したいところは文章で頼める

- BGM と効果音は、ShortMaker フォルダの `bgm/`・`se/` に入っているものから選びます（曲は名前で雰囲気を判断するので、わかりやすい名前にしておくと合いやすい）。空なら BGM・効果音なしで作ります
- VOICEVOX につながっていなければ、ナレーションなしで作ります
- 今の内容は置き換わります（「設定を1つ前に戻す」で戻せます）。前に作ったテロップの出方は引き継ぎます
- OpenAI 互換の接続先（Ollama など）で使うときは、画像を読めるモデルを選んでください

## AI の切り替え

右上の「設定」→「使う AI」で選び、API キーを入れて「保存」します。キーは AI ごとに Mac のキーチェーンで暗号化して保存するので、切り替えても消えません。
「一覧を取得」を押すと、つながるかの確認と、使えるモデルの一覧の取得ができます。

| AI | キーの作り方 | モデル |
|---|---|---|
| Claude（Anthropic） | `ant auth login` を済ませればキーは不要。またはコンソール（console.anthropic.com）でキーを作る | 空なら `claude-opus-5-5` |
| ChatGPT（OpenAI） | platform.openai.com で API キーを作る。**ChatGPT の有料プラン（Plus など）とは別**に、API の支払い設定が必要 | 空なら一覧から最新の GPT を自動で選ぶ |
| Gemini（Google） | Google AI Studio（aistudio.google.com）でキーを作る。無料枠あり | 空なら一覧から最新の flash を自動で選ぶ |
| その他（OpenAI 互換） | 接続先の URL を入れる。例：OpenRouter は `https://openrouter.ai/api/v1`、Ollama は `http://localhost:11434/v1`（キー不要） | 「一覧を取得」で選ぶ |

自動で選んだモデルは設定に保存されます。別のモデル（Gemini の pro など）にしたいときは、モデル欄に名前を入れてください。

## 更新するとき

```sh
cd ~/Developer/short-maker
git pull
npm install
npm start
```

## アプリとフォルダをまとめる・ほかの Mac で使う

### A. ShortMaker フォルダごとコピーする（使うだけならこちら。Node.js も Homebrew も要らない）

1. この Mac で `npm run dist` を実行する → `dist/ShortMaker/`（ShortMaker.app と空の 素材・bgm・se・output）と、それをまとめた `dist/ShortMaker-mac-arm64.zip`（約 135MB）ができる
2. この Mac で使うなら、`dist/ShortMaker/ShortMaker.app` を今の ShortMaker フォルダ（`~/Documents/ShortMaker/`）に入れる。
   ほかの Mac には、使っている ShortMaker フォルダを丸ごと（または zip を）送る（USB メモリ・AirDrop など）
3. 送った先では、フォルダを好きな場所に置いて ShortMaker.app を開く。最初の 1 回は「開けません」と出る（Apple の公証を受けていない自作アプリのため）。
   「完了」を押して、**システム設定 → プライバシーとセキュリティ** の下の方にある「“ShortMaker”はブロックされました」の **「このまま開く」** を押す
4. 「ShortMaker フォルダの bgm・se・素材・output を使えません」と出たら、macOS がダウンロードしたアプリだけを仮の場所で開いている。
   ShortMaker を終了し、Finder で ShortMaker.app をいったんデスクトップに移して、元のフォルダに戻してから開き直す
   （ターミナルで `xattr -dr com.apple.quarantine` のあとに ShortMaker フォルダをドラッグして実行してもよい。3 の確認も出なくなる）

- 作れるのは、`npm run dist` を実行した Mac と同じ種類（Apple シリコン）向けだけ。Intel の Mac では B の方法で
- 新しい版にするときは、この Mac で `git pull` → `npm run dist` をして、**ShortMaker.app だけ**入れ替える（素材・bgm・se・output はそのまま）。
  そのあと最初に起動したときにキーチェーンの確認が出たら、Mac のログインパスワードを入れて「常に許可」を押す（版ごとに署名が変わるため）

### B. 開発の環境ごと用意する（その Mac でも Claude Code で手を入れるなら）

上の「Mac mini での準備」と同じ手順（`git clone` → `npm install` → `npm start`）。作業の前に `git pull` で最新にする。

### どちらの方法でも、その Mac でやること

- **API キー**：「設定」で入れ直す（キーはその Mac のキーチェーンで暗号化して保存しているので、コピーされない）
- **VOICEVOX**：入れて起動しておく
- **素材・BGM・効果音**：A なら ShortMaker フォルダに入っている。B なら `~/Documents/ShortMaker/` をコピーする

## メモ

- **テロップの出方**は、プリセットも AI が作るものも同じ形式の設定（`src/shared/telop.js`）で表しています。AI の出力は範囲を確かめてから使うので、どの AI でも、おかしな値で描画が壊れることはありません。
- **カットの長さ**は「自動」だと、ナレーションを読み終わる長さ（前に 0.25 秒、後に 0.45 秒の余白）になります。ナレーションが無いカットは文字数から決まります。「秒数を指定」も選べます。
- 素材の動画がカットより短いときは、最後のコマで止めて長さを合わせます。横向きの動画や写真は、中央を縦長に切り出します。
- iPhone の HDR 動画は SDR に変換し、HEIC の写真は JPEG に変換してから使います。
- BGM はナレーション中だけ自動で音量が下がり、最後の 1.5 秒でフェードアウトします。
- 動画全体の音の大きさは、ショート動画でよく使われる大きさ（-14 LUFS）にそろえます。
- VOICEVOX の声を使った動画を公開するときは、クレジット（例: `VOICEVOX:ずんだもん`）が必要です。レビュー画面に表示されます。キャラクターごとの利用規約も確認してください。
- AI とのやりとりは `src/main/ai/` にまとまっています。どの AI にも JSON スキーマで返答の形を指定し、対応していない接続先では JSON モード → 文章での指示の順に切り替えます。

## 開発用のテスト

```sh
npm run test:render                # 書き出し（音の組み合わせ 5 通り・ffprobe なし）と、ShortMaker フォルダのパスの付け替え
node test/ai-mock.js               # AI の呼び出し 4 種類（偽の API サーバーで確認）
npm i --no-save playwright && npm test   # アプリを起動して 1〜8 を画面から操作（Linux では xvfb-run -a npm test）

# npm run dist で作ったアプリを確かめる。テスト用の ShortMaker フォルダに複製して起動し、
# ffprobe の無い Mac と同じく、同梱の ffmpeg で素材を調べる
A=dist/ShortMaker/ShortMaker.app/Contents
SHORTMAKER_APP=$PWD/$A/MacOS/ShortMaker SHORTMAKER_FFPROBE=$PWD/$A/Resources/app.asar.unpacked/node_modules/ffmpeg-static/ffmpeg npm test
```

テストのアプリは `--use-mock-keychain` で起動するので、本物のキーチェーンには触りません。

VOICEVOX と AI はテストでは偽のサーバーを使うので、API キーは要りません。
