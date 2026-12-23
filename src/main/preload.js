// 画面から使える機能だけを window.api として渡す（Node の機能は直接は渡さない）。
const { contextBridge, ipcRenderer } = require("electron");

async function call(channel, ...args) {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

function on(channel, fn) {
  const listener = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("api", {
  platform: process.platform,
  settings: { get: () => call("settings:get"), set: (patch) => call("settings:set", patch) },
  library: {
    list: () => call("library:list"),
    open: (which) => call("library:open", which),
    pickDir: () => call("library:pickDir"),
  },
  media: { pick: (opts) => call("media:pick", opts), probe: (file) => call("media:probe", file) },
  fileExists: (file) => call("file:exists", file),
  showItem: (file) => call("shell:showItem", file),
  voices: { list: () => call("voices:list"), preview: (args) => call("voices:preview", args) },
  ai: {
    style: (args) => call("ai:style", args),
    revise: (args) => call("ai:revise", args),
    models: (args) => call("ai:models", args),
  },
  auto: {
    pick: () => call("auto:pick"),
    run: (args) => call("ai:auto", args),
    onLog: (fn) => on("auto:log", fn),
  },
  project: {
    load: () => call("project:load"),
    save: (p) => call("project:save", p),
    export: (p) => call("project:export", p),
    import: () => call("project:import"),
  },
  batch: {
    plan: (args) => call("batch:plan", args),
    save: (dir, state) => call("batch:save", dir, state),
    load: (dir) => call("batch:load", dir),
    latest: () => call("batch:latest"),
    check: (dir) => call("batch:check", dir),
    onLog: (fn) => on("batch:log", fn),
  },
  render: {
    plan: (project, opts) => call("render:plan", project, opts),
    frame: (jobDir, index, data) => call("render:frame", jobDir, index, data),
    link: (jobDir, index, src) => call("render:link", jobDir, index, src),
    compose: (job) => call("render:compose", job),
    cancel: (jobId) => call("render:cancel", jobId),
    onLog: (fn) => on("render:log", fn),
    onProgress: (fn) => on("render:progress", fn),
  },
});
