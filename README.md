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

## Optional AI and email setup

Copy `.env.example` to `.env`.

The default `.env.example` uses an embedded GGUF backend, so the app can run a local model without Ollama or LM Studio:

```powershell
.\tools\download-gemma-model.ps1
```

That downloads `gemma-4-E4B-it-Q4_K_M.gguf` into `models/`. The app loads it directly through `node-llama-cpp` when these settings are present:

```powershell
LLM_PROVIDER=local-gguf
LOCAL_GGUF_MODEL_PATH=models/gemma-4-E4B-it-Q4_K_M.gguf
LLM_MODEL=gemma-4-E4B-it-Q4_K_M
```

You can still use an OpenAI-compatible server by clearing `LLM_PROVIDER` and setting `LLM_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL`, or use OpenAI cloud by setting `OPENAI_API_KEY` and `OPENAI_MODEL`.

SMTP settings enable the `Send email` action. Without SMTP, creditor emails are saved as drafts only.

## Data

The app stores local data in `data/our-money-guy.sqlite` and uploaded bills in `uploads/`.

Review creditor details and payment-plan drafts before sending. The assistant is a budgeting and drafting tool, not regulated debt advice.
