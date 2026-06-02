# Our Money Guy

Local web app for tracking household finances, uploading bills, creating creditor records, drafting payment-plan negotiation emails, and chatting with an AI assistant using the live finance database.

## Run

```powershell
npm install
npm start
```

Open `http://localhost:3000`.

You can also use the convenience scripts:

```powershell
.\launch.ps1
.\shutdown.ps1
```

Or double-click `launch.bat` and `shutdown.bat` from Windows Explorer.

## Desktop executable

Build the Windows desktop app:

```powershell
npm run build:exe
```

Open `dist\win-unpacked\Our Money Guy.exe`. The desktop app starts its own local server, opens in a dedicated window, and shuts the server down when the window closes.

Build the Windows installer:

```powershell
npm run build:installer
```

Run `dist\Our Money Guy Setup 1.0.0.msi` to install the app.

The packaged app uses its own Windows app data folder instead of the repository `data/` and `uploads/` folders. On first packaged launch for an app version, those packaged app data folders are reset so the EXE starts from a clean finance database.

The desktop app downloads `gemma-3-4b-it-Q4_K_M.gguf` from Hugging Face into its Windows app data folder on first launch, verifies the download, then runs it in-process through `node-llama-cpp`. It does not require Ollama, LM Studio, or a separate model server.

## Optional AI and email setup

Copy `.env.example` to `.env`.

The default `.env.example` uses an embedded GGUF backend, so the app can run a local model without Ollama or LM Studio:

```powershell
.\tools\download-gemma-model.ps1
```

That downloads `gemma-3-4b-it-Q4_K_M.gguf` into `models/`. The app loads it directly through `node-llama-cpp` when these settings are present:

```powershell
LLM_PROVIDER=local-gguf
LOCAL_GGUF_MODEL_PATH=models/gemma-3-4b-it-Q4_K_M.gguf
LLM_MODEL=gemma-3-4b-it-Q4_K_M
```

You can still use an OpenAI-compatible server by clearing `LLM_PROVIDER` and setting `LLM_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL`, or use OpenAI cloud by setting `OPENAI_API_KEY` and `OPENAI_MODEL`.

SMTP settings enable the `Send email` action. Without SMTP, creditor emails are saved as drafts only.

## Data

The app stores local data in `data/our-money-guy.sqlite` and uploaded bills in `uploads/`.

Review creditor details and payment-plan drafts before sending. The assistant is a budgeting and drafting tool, not regulated debt advice.
