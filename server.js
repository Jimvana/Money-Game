require("dotenv").config();

const path = require("path");
const fs = require("fs");
const express = require("express");
const cors = require("cors");
const multer = require("multer");
const initSqlJs = require("sql.js");
const nodemailer = require("nodemailer");
const pdfParse = require("pdf-parse");
const OpenAI = require("openai");

const app = express();
const port = Number(process.env.PORT || 3000);
const root = __dirname;
const dataDir = path.join(root, "data");
const uploadDir = path.join(root, "uploads");
const modelDir = path.join(root, "models");

fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(uploadDir, { recursive: true });
fs.mkdirSync(modelDir, { recursive: true });

const dbPath = path.join(dataDir, "our-money-guy.sqlite");
let db;

function saveDb() {
  fs.writeFileSync(dbPath, Buffer.from(db.export()));
}

function query(sql) {
  return {
    all(...params) {
      const stmt = db.prepare(sql);
      stmt.bind(params.map((value) => value === undefined ? null : value));
      const rows = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      stmt.free();
      return rows;
    },
    get(...params) {
      const stmt = db.prepare(sql);
      stmt.bind(params.map((value) => value === undefined ? null : value));
      const row = stmt.step() ? stmt.getAsObject() : undefined;
      stmt.free();
      return row;
    },
    run(...params) {
      const stmt = db.prepare(sql);
      stmt.run(params.map((value) => value === undefined ? null : value));
      stmt.free();
      const row = query("SELECT last_insert_rowid() AS id").get();
      saveDb();
      return { lastInsertRowid: Number(row?.id || 0) };
    }
  };
}

async function initDatabase() {
  const SQL = await initSqlJs();
  db = fs.existsSync(dbPath)
    ? new SQL.Database(fs.readFileSync(dbPath))
    : new SQL.Database();

  db.exec(`
CREATE TABLE IF NOT EXISTS finance_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK(type IN ('income', 'expense')),
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  amount REAL NOT NULL,
  frequency TEXT NOT NULL DEFAULT 'monthly',
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS creditors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  account_reference TEXT,
  balance REAL NOT NULL DEFAULT 0,
  minimum_payment REAL NOT NULL DEFAULT 0,
  apr REAL,
  status TEXT NOT NULL DEFAULT 'active',
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  creditor_id INTEGER,
  file_name TEXT NOT NULL,
  file_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  bill_date TEXT,
  due_date TEXT,
  amount_due REAL,
  reference TEXT,
  extracted_text TEXT,
  extraction_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (creditor_id) REFERENCES creditors(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS email_drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  creditor_id INTEGER NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  proposed_payment REAL,
  affordability_snapshot TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (creditor_id) REFERENCES creditors(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS monthly_audits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  audit_month TEXT NOT NULL UNIQUE,
  income_total REAL NOT NULL,
  expense_total REAL NOT NULL,
  minimum_debt_payments REAL NOT NULL,
  surplus REAL NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);
  saveDb();
}

const upload = multer({
  dest: uploadDir,
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter(_req, file, cb) {
    const allowed = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
    cb(null, allowed.includes(file.mimetype));
  }
});

app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(root, "public")));

const requestedLlmProvider = String(process.env.LLM_PROVIDER || "").trim().toLowerCase();
const localGgufModelPath = path.resolve(root, process.env.LOCAL_GGUF_MODEL_PATH || process.env.LLM_MODEL_PATH || path.join("models", "gemma-4-E4B-it-Q4_K_M.gguf"));
const localGgufRequested = ["local", "local-gguf", "gguf", "node-llama-cpp"].includes(requestedLlmProvider);
const localGgufConfigured = localGgufRequested && fs.existsSync(localGgufModelPath);
const llmBaseUrl = localGgufRequested ? "" : (process.env.LLM_BASE_URL || process.env.OPENAI_BASE_URL || "");
const llmApiKey = localGgufRequested ? "" : (process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || (llmBaseUrl ? "lm-studio" : ""));
const openAiClient = llmApiKey
  ? new OpenAI({
      apiKey: llmApiKey,
      baseURL: llmBaseUrl || undefined
    })
  : null;
const model = process.env.LLM_MODEL || process.env.OPENAI_MODEL || "google/gemma-4-e4b";
const llm = localGgufConfigured
  ? { provider: "local-gguf" }
  : openAiClient
    ? { provider: "openai-compatible" }
    : null;
let localLlmStatePromise;
let localLlmQueue = Promise.resolve();

function toMonthly(amount, frequency) {
  const value = Number(amount || 0);
  if (frequency === "weekly") return value * 52 / 12;
  if (frequency === "fortnightly") return value * 26 / 12;
  if (frequency === "yearly") return value / 12;
  return value;
}

function getFinanceSnapshot() {
  const entries = query("SELECT * FROM finance_entries ORDER BY type, category, name").all();
  const creditors = query("SELECT * FROM creditors ORDER BY name").all();
  const incomeTotal = entries
    .filter((entry) => entry.type === "income")
    .reduce((sum, entry) => sum + toMonthly(entry.amount, entry.frequency), 0);
  const expenseTotal = entries
    .filter((entry) => entry.type === "expense")
    .reduce((sum, entry) => sum + toMonthly(entry.amount, entry.frequency), 0);
  const minimumDebtPayments = creditors.reduce((sum, creditor) => sum + Number(creditor.minimum_payment || 0), 0);
  const totalDebt = creditors.reduce((sum, creditor) => sum + Number(creditor.balance || 0), 0);
  const surplus = incomeTotal - expenseTotal - minimumDebtPayments;
  const suggestedPlanBudget = Math.max(0, surplus * 0.75);
  return {
    entries,
    creditors,
    incomeTotal,
    expenseTotal,
    minimumDebtPayments,
    totalDebt,
    surplus,
    suggestedPlanBudget,
    debtFreeMonths: suggestedPlanBudget > 0 && totalDebt > 0 ? Math.ceil(totalDebt / suggestedPlanBudget) : null
  };
}

function moneyValue(value) {
  return Number(Number(value || 0).toFixed(2));
}

function actionSummary(action) {
  if (action.type === "update_expense") {
    return `Reduce ${action.name} from GBP ${Number(action.fromAmount).toFixed(2)} to GBP ${Number(action.toAmount).toFixed(2)}`;
  }
  if (action.type === "update_creditor_payment") {
    return `Ask ${action.name} to change the payment plan from GBP ${Number(action.fromPayment).toFixed(2)} to GBP ${Number(action.toPayment).toFixed(2)}`;
  }
  return action.reason || action.type;
}

function applyActionsToSnapshot(snapshot, actions) {
  const expenseReduction = actions
    .filter((action) => action.type === "update_expense")
    .reduce((sum, action) => sum + (Number(action.fromMonthly || action.fromAmount || 0) - Number(action.toMonthly || action.toAmount || 0)), 0);
  const debtPaymentReduction = actions
    .filter((action) => action.type === "update_creditor_payment")
    .reduce((sum, action) => sum + (Number(action.fromPayment || 0) - Number(action.toPayment || 0)), 0);
  const expenseTotal = snapshot.expenseTotal - expenseReduction;
  const minimumDebtPayments = snapshot.minimumDebtPayments - debtPaymentReduction;
  const surplus = snapshot.incomeTotal - expenseTotal - minimumDebtPayments;
  return {
    incomeTotal: moneyValue(snapshot.incomeTotal),
    expenseTotal: moneyValue(expenseTotal),
    minimumDebtPayments: moneyValue(minimumDebtPayments),
    totalDebt: moneyValue(snapshot.totalDebt),
    bankAfterCosts: moneyValue(snapshot.incomeTotal - expenseTotal),
    surplus: moneyValue(surplus),
    suggestedPlanBudget: moneyValue(Math.max(0, surplus * 0.75))
  };
}

function buildPersonalMoneyPlan(message) {
  const snapshot = getFinanceSnapshot();
  const actions = [];
  const flexibleExpensePatterns = /food|grocer|takeaway|subscription|entertainment|fuel|transport|phone|internet|clothing|shopping/i;
  const flexibleExpenses = snapshot.entries
    .filter((entry) => entry.type === "expense" && flexibleExpensePatterns.test(`${entry.category} ${entry.name}`))
    .sort((a, b) => toMonthly(b.amount, b.frequency) - toMonthly(a.amount, a.frequency))
    .slice(0, 3);

  flexibleExpenses.forEach((entry) => {
    const fromMonthly = toMonthly(entry.amount, entry.frequency);
    const monthlyReduction = Math.min(50, Math.max(10, fromMonthly * 0.1));
    const factor = fromMonthly > 0 ? (fromMonthly - monthlyReduction) / fromMonthly : 1;
    const toAmount = moneyValue(Number(entry.amount || 0) * factor);
    if (toAmount >= 0 && toAmount < Number(entry.amount || 0)) {
      actions.push({
        type: "update_expense",
        id: entry.id,
        name: entry.name,
        category: entry.category,
        fromAmount: moneyValue(entry.amount),
        toAmount,
        fromMonthly: moneyValue(fromMonthly),
        toMonthly: moneyValue(toMonthly(toAmount, entry.frequency)),
        frequency: entry.frequency,
        reason: `Trim flexible ${entry.category || "expense"} spending to move more money into Personal.`
      });
    }
  });

  snapshot.creditors
    .filter((creditor) => Number(creditor.minimum_payment || 0) > 0)
    .sort((a, b) => Number(b.minimum_payment || 0) - Number(a.minimum_payment || 0))
    .slice(0, 3)
    .forEach((creditor) => {
      const current = Number(creditor.minimum_payment || 0);
      const reduction = Math.min(40, Math.max(10, current * 0.2));
      const nextPayment = moneyValue(Math.max(1, current - reduction));
      if (nextPayment < current) {
        actions.push({
          type: "update_creditor_payment",
          id: creditor.id,
          name: creditor.name,
          accountReference: creditor.account_reference || "",
          fromPayment: moneyValue(current),
          toPayment: nextPayment,
          reason: "Request a lower affordable monthly payment plan and ask for interest or charges to be frozen.",
          createEmailDraft: true
        });
      }
    });

  const limitedActions = actions.slice(0, 5);
  const before = {
    incomeTotal: moneyValue(snapshot.incomeTotal),
    expenseTotal: moneyValue(snapshot.expenseTotal),
    minimumDebtPayments: moneyValue(snapshot.minimumDebtPayments),
    totalDebt: moneyValue(snapshot.totalDebt),
    bankAfterCosts: moneyValue(snapshot.incomeTotal - snapshot.expenseTotal),
    surplus: moneyValue(snapshot.surplus),
    suggestedPlanBudget: moneyValue(snapshot.suggestedPlanBudget)
  };
  const after = applyActionsToSnapshot(snapshot, limitedActions);
  const personalGain = moneyValue(after.surplus - before.surplus);

  return {
    intent: "increase_personal_money",
    message,
    reply: limitedActions.length
      ? `I found ${limitedActions.length} possible change${limitedActions.length === 1 ? "" : "s"} that could move about GBP ${personalGain.toFixed(2)} more into Personal.`
      : "I could not find a safe automatic change to suggest yet. Add more flexible costs or payment-plan details first.",
    before,
    after,
    personalGain,
    actions: limitedActions,
    summaries: limitedActions.map(actionSummary)
  };
}

function looksLikeGameActionRequest(message) {
  return /personal|left for (me|you)|more money|surplus|cut back|reduce|payment plan|debt office|game/i.test(String(message || ""));
}

function parseNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(String(value).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function scalarText(value) {
  if (Array.isArray(value)) return value.filter(Boolean).join(", ");
  if (value === null || value === undefined) return null;
  return String(value).trim() || null;
}

function parseJsonFromModel(raw) {
  const trimmed = String(raw || "").trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const first = candidate.indexOf("{");
  const last = candidate.lastIndexOf("}");
  const json = first >= 0 && last > first ? candidate.slice(first, last + 1) : candidate;
  return JSON.parse(json);
}

function normaliseFrequency(value) {
  const text = String(value || "").toLowerCase();
  if (text.includes("week")) return "weekly";
  if (text.includes("fortnight") || text.includes("two week")) return "fortnightly";
  if (text.includes("year") || text.includes("annual")) return "yearly";
  return "monthly";
}

function guessEntryType(stage, text) {
  if (stage === "income") return "income";
  if (stage === "expenses") return "expense";
  return /wage|salary|paid|benefit|pension|income|universal credit|pip/i.test(text) ? "income" : "expense";
}

function guessCategory(type, text) {
  const value = String(text || "").toLowerCase();
  if (type === "income") {
    if (value.includes("benefit") || value.includes("universal credit") || value.includes("pip")) return "Benefits";
    if (value.includes("pension")) return "Pension";
    if (value.includes("side") || value.includes("self")) return "Side income";
    return "Salary";
  }
  if (value.includes("rent") || value.includes("mortgage")) return "Housing";
  if (value.includes("council")) return "Council tax";
  if (value.includes("energy") || value.includes("gas") || value.includes("electric")) return "Utilities";
  if (value.includes("food") || value.includes("grocery")) return "Food";
  if (value.includes("car") || value.includes("fuel") || value.includes("bus") || value.includes("train")) return "Transport";
  if (value.includes("phone") || value.includes("broadband")) return "Comms";
  return "General";
}

function inferEntryName(message, amount) {
  const amountPattern = amount
    ? new RegExp(`(?:gbp|£)?\\s*${String(amount).replace(".", "\\.")}(?:\\.00)?|${String(amount).replace(".", "\\.")}\\s*(?:pounds|quid)`, "i")
    : /(?:gbp|£)?\s*\d+(?:,\d{3})*(?:\.\d{1,2})?\s*(?:pounds|quid)?/i;
  const cleaned = String(message || "")
    .replace(amountPattern, "")
    .replace(/\b(monthly|month|weekly|week|fortnightly|fortnight|yearly|annual|annually|every)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || null;
}

function normaliseExtractedFinanceEntries(entries, stage, message) {
  return (Array.isArray(entries) ? entries : []).map((entry) => {
    const amount = parseNumber(entry.amount);
    const type = stage === "income" ? "income" : stage === "expenses" ? "expense" : entry.type;
    const inferredName = inferEntryName(message, amount);
    const modelName = scalarText(entry.name);
    const modelCategory = scalarText(entry.category);
    const name = !modelName || /^other|general|expense|income|outgoing$/i.test(modelName)
      ? inferredName || modelName || (type === "income" ? "Income" : "Outgoing")
      : modelName;
    const category = !modelCategory || /^other$/i.test(modelCategory)
      ? guessCategory(type, `${name} ${message}`)
      : modelCategory;
    return {
      ...entry,
      type,
      category,
      name,
      amount,
      frequency: normaliseFrequency(entry.frequency || message)
    };
  });
}

function fallbackOnboardingExtraction(stage, message) {
  const text = String(message || "").trim();
  const amounts = [...text.matchAll(/(?:gbp|£)?\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/gi)]
    .map((match) => parseNumber(match[1]))
    .filter((amount) => amount !== null && amount > 0);
  const frequency = normaliseFrequency(text);
  const type = guessEntryType(stage, text);
  const financeEntries = amounts.map((amount, index) => ({
    type,
    category: guessCategory(type, text),
    name: inferEntryName(text, amount) || (type === "income" ? "Income" : "Outgoing"),
    amount,
    frequency,
    notes: index > 0 ? "Check this amount was split correctly from onboarding." : "Added from onboarding advisor."
  }));

  const creditorHints = /debt|credit card|loan|overdraft|arrears|owe|owed|catalogue|finance/i.test(text);
  const creditors = stage === "debts" && amounts.length
    ? [{
        name: text.replace(/(?:gbp|£)?\s*\d+(?:,\d{3})*(?:\.\d{1,2})?/gi, "").replace(/\s+/g, " ").trim().slice(0, 60) || "Creditor",
        balance: amounts[0],
        minimum_payment: amounts[1] || 0,
        account_reference: null,
        notes: "Added from onboarding advisor."
      }]
    : [];

  return {
    intent: /no|none|skip|done|finished|that's all|thats all/i.test(text) ? "skip" : "add",
    financeEntries,
    creditors: creditorHints || stage === "debts" ? creditors : [],
    reply: amounts.length
      ? "I found the money details in that. Check the captured cards and keep going."
      : "I could not spot an amount there. Try something like 'rent 850 monthly' or use one of the quick buttons.",
    confidence: amounts.length ? 0.55 : 0.2
  };
}

function envNumber(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
}

function envGpuLayers(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  if (raw === "auto" || raw === "max") return raw;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function contentToText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part?.type === "text") return part.text || "";
      if (part?.type === "image_url") return "[Image input omitted: local GGUF mode is text-only.]";
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function openAiMessagesToPrompt(messages = []) {
  const systemPrompt = messages
    .filter((message) => message.role === "system")
    .map((message) => contentToText(message.content))
    .filter(Boolean)
    .join("\n\n");
  const prompt = messages
    .filter((message) => message.role !== "system")
    .map((message) => {
      const label = message.role === "assistant" ? "Assistant" : message.role === "tool" ? "Tool" : "User";
      return `${label}: ${contentToText(message.content)}`;
    })
    .filter((line) => !line.endsWith(": "))
    .join("\n\n");
  return { systemPrompt, prompt };
}

async function getLocalLlmState() {
  if (!localLlmStatePromise) {
    localLlmStatePromise = (async () => {
      if (!fs.existsSync(localGgufModelPath)) {
        throw new Error(`Local GGUF model not found at ${localGgufModelPath}`);
      }

      const { getLlama, LlamaChatSession } = await import("node-llama-cpp");
      const llama = await getLlama();
      const contextSize = envNumber("LOCAL_GGUF_CONTEXT_SIZE", 4096);
      const modelOptions = {
        modelPath: localGgufModelPath,
        gpuLayers: envGpuLayers("LOCAL_GGUF_GPU_LAYERS", "auto")
      };
      const llamaModel = await llama.loadModel(modelOptions);
      const context = await llamaModel.createContext({
        contextSize,
        sequences: envNumber("LOCAL_GGUF_SEQUENCES", 1)
      });
      const jsonGrammar = await llama.getGrammarFor("json");
      return { llama, LlamaChatSession, llamaModel, context, jsonGrammar };
    })();
  }
  return localLlmStatePromise;
}

function runLocalLlmQueued(task) {
  const run = localLlmQueue.then(task, task);
  localLlmQueue = run.catch(() => {});
  return run;
}

function llmSetupHint() {
  if (localGgufRequested) return `Place a GGUF model at ${localGgufModelPath} or set LOCAL_GGUF_MODEL_PATH.`;
  return "Set LLM_BASE_URL/LLM_MODEL, OPENAI_API_KEY, or LLM_PROVIDER=local-gguf with LOCAL_GGUF_MODEL_PATH.";
}

async function createLocalChatCompletion(options) {
  return runLocalLlmQueued(async () => {
    const state = await getLocalLlmState();
    const { systemPrompt, prompt } = openAiMessagesToPrompt(options.messages);
    const sequence = state.context.getSequence();
    const session = new state.LlamaChatSession({
      contextSequence: sequence,
      systemPrompt: systemPrompt || undefined,
      autoDisposeSequence: true
    });

    try {
      const wantsJson = options.response_format?.type === "json_object";
      const content = await session.prompt(wantsJson ? `${prompt}\n\nReturn only valid JSON. Do not use markdown.` : prompt, {
        maxTokens: options.max_tokens || options.max_completion_tokens || envNumber("LOCAL_GGUF_MAX_TOKENS", 900),
        temperature: options.temperature ?? envNumber("LOCAL_GGUF_TEMPERATURE", 0.2),
        grammar: wantsJson ? state.jsonGrammar : undefined
      });
      return {
        id: `local-gguf-${Date.now()}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{
          index: 0,
          message: { role: "assistant", content },
          finish_reason: "stop"
        }]
      };
    } finally {
      session.dispose({ disposeSequence: true });
    }
  });
}

async function createChatCompletion(options) {
  if (!llm) throw new Error("LLM is not configured");
  if (llm.provider === "local-gguf") {
    return createLocalChatCompletion(options);
  }
  try {
    return await openAiClient.chat.completions.create(options);
  } catch (error) {
    if (!options.response_format) throw error;
    const fallback = { ...options };
    delete fallback.response_format;
    return openAiClient.chat.completions.create(fallback);
  }
}

function upsertCreditorFromExtraction(data) {
  const creditorName = scalarText(data.creditorName || data.creditor) || "Unknown creditor";
  const email = scalarText(data.creditorEmail || data.email);
  const reference = scalarText(data.accountReference || data.reference);
  const amount = parseNumber(data.amountDue || data.balance || data.totalDue) || 0;

  const existing = reference
    ? query("SELECT * FROM creditors WHERE account_reference = ?").get(reference)
    : query("SELECT * FROM creditors WHERE lower(name) = lower(?)").get(creditorName);

  if (existing) {
    query(`
      UPDATE creditors
      SET name = ?, email = COALESCE(?, email), account_reference = COALESCE(?, account_reference),
          balance = CASE WHEN ? > 0 THEN ? ELSE balance END, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(creditorName, email, reference, amount, amount, existing.id);
    return existing.id;
  }

  return query(`
    INSERT INTO creditors (name, email, account_reference, balance)
    VALUES (?, ?, ?, ?)
  `).run(creditorName, email, reference, amount).lastInsertRowid;
}

async function extractBill(file) {
  let text = "";
  if (file.mimetype === "application/pdf") {
    const buffer = fs.readFileSync(file.path);
    const parsed = await pdfParse(buffer);
    text = parsed.text || "";
  }

  if (!llm) {
    return {
      extractedText: text,
      data: {
        creditorName: "",
        creditorEmail: "",
        accountReference: "",
        billDate: "",
        dueDate: "",
        amountDue: null,
        notes: `${llmSetupHint()} Automatic bill extraction is disabled until an LLM is configured.`
      }
    };
  }

  const schemaPrompt = `Extract bill details as strict JSON with keys:
creditorName, creditorEmail, phone, accountReference, billDate, dueDate, amountDue, balance, minimumPayment, apr, summary.
Use null for missing values. Dates should be ISO yyyy-mm-dd when possible.`;

  const content = [{ type: "text", text: `${schemaPrompt}\n\nPDF text:\n${text.slice(0, 12000)}` }];
  if (file.mimetype.startsWith("image/")) {
    const image = fs.readFileSync(file.path).toString("base64");
    content.push({
      type: "image_url",
      image_url: { url: `data:${file.mimetype};base64,${image}` }
    });
  }

  const response = await createChatCompletion({
    model,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: "You extract creditor bill data accurately. Return JSON only." },
      { role: "user", content }
    ]
  });

  const raw = response.choices[0]?.message?.content || "{}";
  let data;
  try {
    data = parseJsonFromModel(raw);
  } catch {
    data = { summary: raw };
  }
  return { extractedText: text || data.summary || "", data };
}

async function generateEmailDraft(creditorId, requestedPayment) {
  const creditor = query("SELECT * FROM creditors WHERE id = ?").get(creditorId);
  if (!creditor) throw new Error("Creditor not found");

  const snapshot = getFinanceSnapshot();
  const payment = Number(requestedPayment || creditor.minimum_payment || snapshot.suggestedPlanBudget || 0);
  const affordability = payment <= snapshot.surplus && payment > 0;
  const subject = `Payment plan request for account ${creditor.account_reference || creditor.name}`;

  if (!llm) {
    const body = [
      `Dear ${creditor.name},`,
      "",
      `I am writing to request an affordable payment plan for my account${creditor.account_reference ? ` (${creditor.account_reference})` : ""}.`,
      `Based on my current household budget, I can offer GBP ${payment.toFixed(2)} per month.`,
      "",
      "Please confirm whether you can accept this arrangement and freeze interest or charges while the plan is in place.",
      "",
      "Kind regards"
    ].join("\n");
    return { creditor, snapshot, affordability, payment, subject, body };
  }

  const response = await createChatCompletion({
    model,
    messages: [
      {
        role: "system",
        content: "You write concise, professional UK creditor negotiation emails. Do not invent facts. Ask for interest and charges to be frozen. Be calm and cooperative."
      },
      {
        role: "user",
        content: JSON.stringify({
          creditor,
          requestedMonthlyPayment: payment,
          affordable: affordability,
          financeSnapshot: {
            monthlyIncome: snapshot.incomeTotal,
            monthlyExpenses: snapshot.expenseTotal,
            currentMinimumDebtPayments: snapshot.minimumDebtPayments,
            monthlySurplusAfterMinimums: snapshot.surplus
          }
        })
      }
    ]
  });

  return {
    creditor,
    snapshot,
    affordability,
    payment,
    subject,
    body: response.choices[0]?.message?.content || ""
  };
}

function smtpReady() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS && process.env.SMTP_FROM);
}

function getTransporter() {
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE).toLowerCase() === "true",
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });
}

app.get("/api/snapshot", (_req, res) => res.json(getFinanceSnapshot()));

app.get("/api/llm-status", (_req, res) => {
  res.json({
    configured: Boolean(llm),
    provider: llm?.provider || (localGgufRequested ? "local-gguf" : "none"),
    baseUrl: llmBaseUrl || (localGgufRequested ? "in-process GGUF" : "OpenAI default"),
    model,
    modelPath: localGgufRequested ? localGgufModelPath : null,
    modelFilePresent: localGgufRequested ? fs.existsSync(localGgufModelPath) : null
  });
});

app.get("/api/finance", (_req, res) => {
  res.json(query("SELECT * FROM finance_entries ORDER BY type, category, name").all());
});

app.post("/api/finance", (req, res) => {
  const { type, category, name, amount, frequency, notes } = req.body;
  const result = query(`
    INSERT INTO finance_entries (type, category, name, amount, frequency, notes)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(type, category, name, Number(amount), frequency || "monthly", notes || null);
  res.status(201).json(query("SELECT * FROM finance_entries WHERE id = ?").get(result.lastInsertRowid));
});

app.put("/api/finance/:id", (req, res) => {
  const { type, category, name, amount, frequency, notes } = req.body;
  query(`
    UPDATE finance_entries
    SET type = ?, category = ?, name = ?, amount = ?, frequency = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(type, category, name, Number(amount), frequency || "monthly", notes || null, req.params.id);
  res.json(query("SELECT * FROM finance_entries WHERE id = ?").get(req.params.id));
});

app.delete("/api/finance/:id", (req, res) => {
  query("DELETE FROM finance_entries WHERE id = ?").run(req.params.id);
  res.status(204).end();
});

app.get("/api/creditors", (_req, res) => {
  res.json(query("SELECT * FROM creditors ORDER BY name").all());
});

app.post("/api/creditors", (req, res) => {
  const { name, email, phone, account_reference, balance, minimum_payment, apr, status, notes } = req.body;
  const result = query(`
    INSERT INTO creditors (name, email, phone, account_reference, balance, minimum_payment, apr, status, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(name, email || null, phone || null, account_reference || null, Number(balance || 0), Number(minimum_payment || 0), parseNumber(apr), status || "active", notes || null);
  res.status(201).json(query("SELECT * FROM creditors WHERE id = ?").get(result.lastInsertRowid));
});

app.put("/api/creditors/:id", (req, res) => {
  const { name, email, phone, account_reference, balance, minimum_payment, apr, status, notes } = req.body;
  query(`
    UPDATE creditors
    SET name = ?, email = ?, phone = ?, account_reference = ?, balance = ?, minimum_payment = ?,
        apr = ?, status = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(name, email || null, phone || null, account_reference || null, Number(balance || 0), Number(minimum_payment || 0), parseNumber(apr), status || "active", notes || null, req.params.id);
  res.json(query("SELECT * FROM creditors WHERE id = ?").get(req.params.id));
});

app.delete("/api/creditors/:id", (req, res) => {
  query("DELETE FROM email_drafts WHERE creditor_id = ?").run(req.params.id);
  query("UPDATE bills SET creditor_id = NULL WHERE creditor_id = ?").run(req.params.id);
  query("DELETE FROM creditors WHERE id = ?").run(req.params.id);
  res.status(204).end();
});

app.post("/api/bills", upload.single("bill"), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No bill uploaded" });
    const extraction = await extractBill(req.file);
    const creditorId = upsertCreditorFromExtraction(extraction.data);
    const amountDue = parseNumber(extraction.data.amountDue || extraction.data.balance);
    const result = query(`
      INSERT INTO bills (creditor_id, file_name, file_path, mime_type, bill_date, due_date, amount_due, reference, extracted_text, extraction_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      creditorId,
      req.file.originalname,
      req.file.path,
      req.file.mimetype,
      extraction.data.billDate || null,
      extraction.data.dueDate || null,
      amountDue,
      scalarText(extraction.data.accountReference || extraction.data.reference),
      extraction.extractedText,
      JSON.stringify(extraction.data)
    );
    res.status(201).json({
      bill: query("SELECT * FROM bills WHERE id = ?").get(result.lastInsertRowid),
      creditor: query("SELECT * FROM creditors WHERE id = ?").get(creditorId),
      extraction: extraction.data
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/manual-bills", (req, res) => {
  const {
    source_creditor_id,
    creditor_name,
    creditor_email,
    phone,
    account_reference,
    balance,
    minimum_payment,
    apr,
    bill_date,
    due_date,
    amount_due,
    notes
  } = req.body;

  const sourceCreditor = source_creditor_id
    ? query("SELECT * FROM creditors WHERE id = ?").get(source_creditor_id)
    : null;
  const name = creditor_name || sourceCreditor?.name;
  if (!name) return res.status(400).json({ error: "Creditor name is required" });

  const email = creditor_email || sourceCreditor?.email || null;
  const reference = scalarText(account_reference);
  const debtBalance = Number(balance || amount_due || 0);
  const minimum = Number(minimum_payment || 0);

  const existing = reference
    ? query("SELECT * FROM creditors WHERE account_reference = ?").get(reference)
    : null;

  let creditorId;
  if (existing) {
    creditorId = existing.id;
    query(`
      UPDATE creditors
      SET name = ?, email = COALESCE(?, email), phone = COALESCE(?, phone),
          balance = ?, minimum_payment = ?, apr = ?, notes = COALESCE(?, notes),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(name, email, phone || null, debtBalance, minimum, parseNumber(apr), notes || null, creditorId);
  } else {
    creditorId = query(`
      INSERT INTO creditors (name, email, phone, account_reference, balance, minimum_payment, apr, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(name, email, phone || null, reference, debtBalance, minimum, parseNumber(apr), notes || null).lastInsertRowid;
  }

  const result = query(`
    INSERT INTO bills (creditor_id, file_name, file_path, mime_type, bill_date, due_date, amount_due, reference, extracted_text, extraction_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    creditorId,
    "Manual entry",
    "",
    "manual/entry",
    bill_date || null,
    due_date || null,
    Number(amount_due || debtBalance || 0),
    reference,
    notes || "",
    JSON.stringify({
      manual: true,
      creditorName: name,
      creditorEmail: email,
      accountReference: reference,
      balance: debtBalance,
      minimumPayment: minimum,
      amountDue: Number(amount_due || debtBalance || 0)
    })
  );

  res.status(201).json({
    bill: query("SELECT * FROM bills WHERE id = ?").get(result.lastInsertRowid),
    creditor: query("SELECT * FROM creditors WHERE id = ?").get(creditorId)
  });
});

app.get("/api/bills", (_req, res) => {
  res.json(query(`
    SELECT bills.*, creditors.name AS creditor_name
    FROM bills
    LEFT JOIN creditors ON creditors.id = bills.creditor_id
    ORDER BY bills.created_at DESC
  `).all());
});

app.delete("/api/bills/:id", (req, res) => {
  query("DELETE FROM bills WHERE id = ?").run(req.params.id);
  res.status(204).end();
});

app.post("/api/email-drafts", async (req, res, next) => {
  try {
    const draft = await generateEmailDraft(req.body.creditor_id, req.body.proposed_payment);
    const result = query(`
      INSERT INTO email_drafts (creditor_id, subject, body, proposed_payment, affordability_snapshot, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      draft.creditor.id,
      draft.subject,
      draft.body,
      draft.payment,
      JSON.stringify({
        affordable: draft.affordability,
        incomeTotal: draft.snapshot.incomeTotal,
        expenseTotal: draft.snapshot.expenseTotal,
        minimumDebtPayments: draft.snapshot.minimumDebtPayments,
        surplus: draft.snapshot.surplus
      }),
      "draft"
    );
    res.status(201).json(query("SELECT * FROM email_drafts WHERE id = ?").get(result.lastInsertRowid));
  } catch (error) {
    next(error);
  }
});

app.get("/api/email-drafts", (_req, res) => {
  res.json(query(`
    SELECT email_drafts.*, creditors.name AS creditor_name, creditors.email AS creditor_email
    FROM email_drafts
    JOIN creditors ON creditors.id = email_drafts.creditor_id
    ORDER BY email_drafts.created_at DESC
  `).all());
});

app.post("/api/advisor-actions/plan", async (req, res, next) => {
  try {
    const message = String(req.body.message || "");
    if (!message.trim()) return res.status(400).json({ error: "Message is required" });

    if (!looksLikeGameActionRequest(message)) {
      return res.json({
        intent: "general_guidance",
        reply: "I can help turn game-mode goals into proposed budget changes. Try asking for more money in Personal or lower debt-office payments.",
        actions: []
      });
    }

    const fallbackPlan = buildPersonalMoneyPlan(message);
    if (!llm) return res.json(fallbackPlan);

    const response = await createChatCompletion({
      model,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: `You help convert game-mode budgeting goals into safe structured proposals. Use only supplied candidate actions and do not invent ids or amounts.
Return JSON only:
{
  "reply": "short friendly summary",
  "selectedActionIndexes": [0,1,2],
  "notes": ["short note"]
}
Prefer actions that increase Personal while keeping creditor requests plausible.`
        },
        {
          role: "user",
          content: JSON.stringify({
            userGoal: message,
            liveSnapshot: getFinanceSnapshot(),
            candidateActions: fallbackPlan.actions.map((action, index) => ({ index, ...action }))
          })
        }
      ]
    });

    let parsed;
    try {
      parsed = parseJsonFromModel(response.choices[0]?.message?.content || "{}");
    } catch {
      parsed = {};
    }
    const selectedIndexes = Array.isArray(parsed.selectedActionIndexes) ? parsed.selectedActionIndexes : fallbackPlan.actions.map((_, index) => index);
    const selectedActions = selectedIndexes
      .map((index) => fallbackPlan.actions[Number(index)])
      .filter(Boolean)
      .slice(0, 5);
    const after = applyActionsToSnapshot(getFinanceSnapshot(), selectedActions);
    const before = fallbackPlan.before;
    const personalGain = moneyValue(after.surplus - before.surplus);
    res.json({
      ...fallbackPlan,
      reply: parsed.reply || fallbackPlan.reply,
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      actions: selectedActions,
      summaries: selectedActions.map(actionSummary),
      after,
      personalGain
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/advisor-actions/apply", async (req, res, next) => {
  try {
    const actions = Array.isArray(req.body.actions) ? req.body.actions : [];
    if (!actions.length) return res.status(400).json({ error: "No actions supplied" });
    const applied = [];
    const drafts = [];

    for (const action of actions) {
      if (action.type === "update_expense") {
        const entry = query("SELECT * FROM finance_entries WHERE id = ?").get(action.id);
        if (!entry || entry.type !== "expense") continue;
        const toAmount = Math.max(0, Number(action.toAmount));
        if (!Number.isFinite(toAmount) || toAmount > Number(entry.amount || 0)) continue;
        query(`
          UPDATE finance_entries
          SET amount = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(toAmount, `${entry.notes || ""}${entry.notes ? " " : ""}Advisor change: ${action.reason || "increase Personal money"}`.trim(), entry.id);
        applied.push({ ...action, fromAmount: moneyValue(entry.amount), toAmount: moneyValue(toAmount) });
      }

      if (action.type === "update_creditor_payment") {
        const creditor = query("SELECT * FROM creditors WHERE id = ?").get(action.id);
        if (!creditor) continue;
        const toPayment = Math.max(0, Number(action.toPayment));
        if (!Number.isFinite(toPayment) || toPayment > Number(creditor.minimum_payment || 0)) continue;
        query(`
          UPDATE creditors
          SET minimum_payment = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(toPayment, `${creditor.notes || ""}${creditor.notes ? " " : ""}Advisor change: proposed reduced payment plan.`.trim(), creditor.id);
        applied.push({ ...action, fromPayment: moneyValue(creditor.minimum_payment), toPayment: moneyValue(toPayment) });

        if (action.createEmailDraft !== false) {
          const draft = await generateEmailDraft(creditor.id, toPayment);
          const result = query(`
            INSERT INTO email_drafts (creditor_id, subject, body, proposed_payment, affordability_snapshot, status)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(
            draft.creditor.id,
            draft.subject,
            draft.body,
            draft.payment,
            JSON.stringify({
              affordable: draft.affordability,
              incomeTotal: draft.snapshot.incomeTotal,
              expenseTotal: draft.snapshot.expenseTotal,
              minimumDebtPayments: draft.snapshot.minimumDebtPayments,
              surplus: draft.snapshot.surplus,
              source: "advisor-action"
            }),
            "draft"
          );
          drafts.push(query("SELECT * FROM email_drafts WHERE id = ?").get(result.lastInsertRowid));
        }
      }
    }

    res.json({
      applied,
      drafts,
      snapshot: getFinanceSnapshot()
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/email-drafts/:id/send", async (req, res, next) => {
  try {
    const draft = query(`
      SELECT email_drafts.*, creditors.email AS creditor_email
      FROM email_drafts
      JOIN creditors ON creditors.id = email_drafts.creditor_id
      WHERE email_drafts.id = ?
    `).get(req.params.id);
    if (!draft) return res.status(404).json({ error: "Draft not found" });
    if (!draft.creditor_email) return res.status(400).json({ error: "Creditor has no email address" });
    if (!smtpReady()) return res.status(400).json({ error: "SMTP is not configured. Draft saved but not sent." });

    await getTransporter().sendMail({
      from: process.env.SMTP_FROM,
      to: draft.creditor_email,
      subject: draft.subject,
      text: draft.body
    });

    query("UPDATE email_drafts SET status = 'sent', sent_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(req.params.id);
    res.json(query("SELECT * FROM email_drafts WHERE id = ?").get(req.params.id));
  } catch (error) {
    next(error);
  }
});

app.post("/api/audits", (req, res) => {
  const snapshot = getFinanceSnapshot();
  const auditMonth = req.body.audit_month || new Date().toISOString().slice(0, 7);
  query(`
    INSERT INTO monthly_audits (audit_month, income_total, expense_total, minimum_debt_payments, surplus, notes)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(audit_month) DO UPDATE SET
      income_total = excluded.income_total,
      expense_total = excluded.expense_total,
      minimum_debt_payments = excluded.minimum_debt_payments,
      surplus = excluded.surplus,
      notes = excluded.notes
  `).run(auditMonth, snapshot.incomeTotal, snapshot.expenseTotal, snapshot.minimumDebtPayments, snapshot.surplus, req.body.notes || null);
  res.status(201).json(query("SELECT * FROM monthly_audits WHERE audit_month = ?").get(auditMonth));
});

app.get("/api/audits", (_req, res) => {
  res.json(query("SELECT * FROM monthly_audits ORDER BY audit_month DESC").all());
});

app.post("/api/onboarding-advisor", async (req, res, next) => {
  try {
    const { stage, message, snapshot } = req.body;
    if (!message) return res.status(400).json({ error: "Message is required" });

    if (!llm) {
      return res.json(fallbackOnboardingExtraction(stage, message));
    }

    const response = await createChatCompletion({
      model,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: `You help a UK household finance app onboard users. Extract useful structured data from natural language and keep replies short, friendly, and non-judgemental.
Return strict JSON only with:
{
  "intent": "add" | "skip" | "clarify" | "done",
  "financeEntries": [{"type":"income"|"expense","category":"string","name":"string","amount":number,"frequency":"monthly"|"weekly"|"fortnightly"|"yearly","notes":"string"}],
  "creditors": [{"name":"string","email":null,"account_reference":null,"balance":number,"minimum_payment":number,"apr":null,"notes":"string"}],
  "reply": "one short advisor sentence",
  "confidence": number
}
Only extract data the user actually gave. For financeEntries, preserve the user's label as "name" and infer a broader "category" separately. Example: "test 100 pounds monthly" becomes name "test", category "General", amount 100, frequency "monthly". Never set both name and category to "Other" unless the user literally said Other. If a frequency is missing, use monthly. If the stage is debts, put balances and minimum payments in creditors rather than financeEntries.`
        },
        {
          role: "user",
          content: JSON.stringify({
            stage,
            message,
            liveSnapshot: snapshot || getFinanceSnapshot()
          })
        }
      ]
    });

    const raw = response.choices[0]?.message?.content || "{}";
    let parsed;
    try {
      parsed = parseJsonFromModel(raw);
    } catch {
      parsed = fallbackOnboardingExtraction(stage, message);
      parsed.reply = raw || parsed.reply;
    }

    parsed.financeEntries = normaliseExtractedFinanceEntries(parsed.financeEntries, stage, message);
    parsed.creditors = Array.isArray(parsed.creditors) ? parsed.creditors : [];
    parsed.intent = parsed.intent || "add";
    parsed.reply = parsed.reply || "Got it. I have updated your setup notes.";
    res.json(parsed);
  } catch (error) {
    next(error);
  }
});

app.post("/api/chat", async (req, res, next) => {
  try {
    const snapshot = getFinanceSnapshot();
    if (!llm) {
      return res.json({
        reply: `${llmSetupHint()} Current monthly surplus after expenses and minimum debt payments is GBP ${snapshot.surplus.toFixed(2)}.`
      });
    }
    const response = await createChatCompletion({
      model,
      messages: [
        {
          role: "system",
          content: "You are a careful household finance assistant. Use only the supplied live database snapshot. Give practical, non-judgemental guidance. Do not claim to be a regulated debt adviser."
        },
        { role: "user", content: `Live database snapshot:\n${JSON.stringify(snapshot)}\n\nQuestion:\n${req.body.message}` }
      ]
    });
    res.json({ reply: response.choices[0]?.message?.content || "" });
  } catch (error) {
    next(error);
  }
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: error.message || "Something went wrong" });
});

initDatabase()
  .then(() => {
    app.listen(port, () => {
      console.log(`Our Money Guy running at http://localhost:${port}`);
    });
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
