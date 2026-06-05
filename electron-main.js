const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { app, BrowserWindow, session } = require("electron");

const modelName = "gemma-3-4b-it-Q4_K_M.gguf";
const modelUrl = "https://huggingface.co/ggml-org/gemma-3-4b-it-GGUF/resolve/main/gemma-3-4b-it-Q4_K_M.gguf";
const modelSize = 2489757856;
const modelSha256 = "882e8d2db44dc554fb0ea5077cb7e4bc49e7342a1f0da57901c0802ea21a0863";

let mainWindow;
let setupWindow;
let serverModule;
let server;

function ensurePackagedFactoryReset() {
  if (!app.isPackaged) return false;

  const userData = app.getPath("userData");
  const markerPath = path.join(userData, `factory-reset-${app.getVersion()}.done`);
  if (fs.existsSync(markerPath)) return false;

  fs.rmSync(path.join(userData, "data"), { recursive: true, force: true });
  fs.rmSync(path.join(userData, "uploads"), { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(markerPath, new Date().toISOString());
  return true;
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  const input = fs.openSync(filePath, "r");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    while (true) {
      const bytesRead = fs.readSync(input, buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest("hex");
  } finally {
    fs.closeSync(input);
  }
}

function createSetupWindow() {
  setupWindow = new BrowserWindow({
    width: 520,
    height: 260,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: "Our Money Guy setup",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  setupWindow.on("closed", () => {
    setupWindow = undefined;
  });
  setupWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`
<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { margin: 0; font-family: Segoe UI, Arial, sans-serif; color: #18202f; background: #f8fafc; }
    main { padding: 28px; }
    h1 { margin: 0 0 10px; font-size: 22px; font-weight: 700; }
    p { margin: 0 0 18px; color: #4b5563; line-height: 1.45; }
    .bar { height: 12px; background: #dbe3ef; border-radius: 999px; overflow: hidden; }
    .fill { width: 0; height: 100%; background: #1f7a8c; transition: width .2s ease; }
    .status { margin-top: 12px; font-size: 13px; color: #4b5563; }
  </style>
</head>
<body>
  <main>
    <h1>Setting up the local model</h1>
    <p>Our Money Guy is downloading the local finance assistant model. This only needs to happen once.</p>
    <div class="bar"><div class="fill" id="fill"></div></div>
    <div class="status" id="status">Starting download...</div>
  </main>
  <script>
    window.updateSetup = ({ percent, status }) => {
      document.getElementById("fill").style.width = Math.max(0, Math.min(100, percent || 0)) + "%";
      document.getElementById("status").textContent = status || "";
    };
  </script>
</body>
</html>
`)}`);
}

function updateSetup(percent, status) {
  if (!setupWindow) return;
  setupWindow.setProgressBar(percent > 0 && percent < 100 ? percent / 100 : -1);
  setupWindow.webContents.executeJavaScript(
    `window.updateSetup(${JSON.stringify({ percent, status })})`,
    true
  ).catch(() => {});
}

function installedModelIsValid(modelPath) {
  const completeMarker = `${modelPath}.complete`;
  return fs.existsSync(modelPath) &&
    fs.existsSync(completeMarker) &&
    fs.statSync(modelPath).size === modelSize &&
    fs.readFileSync(completeMarker, "utf8").trim() === modelSha256;
}

async function downloadModel(modelPath) {
  createSetupWindow();
  updateSetup(0, "Connecting to Hugging Face...");

  const response = await fetch(modelUrl);
  if (!response.ok || !response.body) {
    throw new Error(`Model download failed: ${response.status} ${response.statusText}`);
  }

  fs.mkdirSync(path.dirname(modelPath), { recursive: true });
  const tempPath = `${modelPath}.download`;
  fs.rmSync(tempPath, { force: true });

  const output = fs.createWriteStream(tempPath);
  const hash = crypto.createHash("sha256");
  let downloaded = 0;

  try {
    for await (const chunk of response.body) {
      output.write(chunk);
      hash.update(chunk);
      downloaded += chunk.length;
      const percent = Math.round((downloaded / modelSize) * 100);
      updateSetup(percent, `Downloaded ${(downloaded / 1024 / 1024).toFixed(0)} MB of ${(modelSize / 1024 / 1024).toFixed(0)} MB`);
    }
  } finally {
    await new Promise((resolve) => output.end(resolve));
  }

  updateSetup(100, "Verifying model...");
  if (fs.statSync(tempPath).size !== modelSize) {
    fs.rmSync(tempPath, { force: true });
    throw new Error("Model download failed verification: size mismatch.");
  }
  const actualHash = hash.digest("hex");
  if (actualHash !== modelSha256) {
    fs.rmSync(tempPath, { force: true });
    throw new Error("Model download failed verification: checksum mismatch.");
  }

  fs.renameSync(tempPath, modelPath);
  fs.writeFileSync(`${modelPath}.complete`, actualHash);
  updateSetup(100, "Model ready.");
}

async function ensureLocalModel(userData) {
  if (process.env.LOCAL_GGUF_MODEL_PATH && fs.existsSync(process.env.LOCAL_GGUF_MODEL_PATH)) {
    return process.env.LOCAL_GGUF_MODEL_PATH;
  }

  const devModelPath = path.join(__dirname, "models", modelName);
  if (!app.isPackaged && fs.existsSync(devModelPath)) return devModelPath;

  const modelPath = path.join(userData, "models", modelName);
  if (!installedModelIsValid(modelPath)) {
    await downloadModel(modelPath);
  }
  if (setupWindow) {
    setupWindow.close();
  }
  return modelPath;
}

async function startApp() {
  const userData = app.getPath("userData");
  process.env.OMG_DATA_DIR = path.join(userData, "data");
  process.env.OMG_UPLOAD_DIR = path.join(userData, "uploads");
  const modelPath = await ensureLocalModel(userData);
  process.env.OMG_MODEL_DIR = path.dirname(modelPath);
  process.env.LLM_PROVIDER = process.env.LLM_PROVIDER || "local-gguf";
  process.env.LOCAL_GGUF_MODEL_PATH = process.env.LOCAL_GGUF_MODEL_PATH || modelPath;
  process.env.LLM_MODEL = process.env.LLM_MODEL || "gemma-3-4b-it-Q4_K_M";
  process.env.LOCAL_GGUF_CONTEXT_SIZE = process.env.LOCAL_GGUF_CONTEXT_SIZE || "4096";
  process.env.LOCAL_GGUF_MAX_TOKENS = process.env.LOCAL_GGUF_MAX_TOKENS || "900";
  process.env.LOCAL_GGUF_GPU_LAYERS = process.env.LOCAL_GGUF_GPU_LAYERS || "auto";
  process.env.PORT = "0";

  const didFactoryReset = ensurePackagedFactoryReset();
  if (didFactoryReset) {
    await session.defaultSession.clearStorageData({ storages: ["localstorage", "sessionstorage"] });
  }

  serverModule = require("./server");
  server = await serverModule.startServer({ port: 0, host: "127.0.0.1" });
  const address = server.address();
  const port = typeof address === "object" ? address.port : 3000;

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 850,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    title: "Our Money Guy",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.on("closed", () => {
    mainWindow = undefined;
  });
  await mainWindow.loadURL(`http://127.0.0.1:${port}`);
}

async function shutdown() {
  if (serverModule) {
    await serverModule.stopServer().catch((error) => console.error(error));
  }
  server = undefined;
}

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady()
    .then(startApp)
    .catch((error) => {
      console.error(error);
      app.quit();
    });

  app.on("window-all-closed", () => {
    app.quit();
  });

  app.on("before-quit", (event) => {
    if (!server) return;
    event.preventDefault();
    shutdown().finally(() => app.exit(0));
  });
}
