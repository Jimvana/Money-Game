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
const dataDir = process.env.OMG_DATA_DIR || path.join(root, "data");
const uploadDir = process.env.OMG_UPLOAD_DIR || path.join(root, "uploads");
const modelDir = process.env.OMG_MODEL_DIR || path.join(root, "models");

fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(uploadDir, { recursive: true });
fs.mkdirSync(modelDir, { recursive: true });

const dbPath = path.join(dataDir, "our-money-guy.sqlite");
let db;
let httpServer;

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
  payment_schedule TEXT NOT NULL DEFAULT 'unscheduled',
  payment_day INTEGER,
  payment_interval_weeks INTEGER,
  next_payment_date TEXT,
  sprite_key TEXT,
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
  payment_schedule TEXT NOT NULL DEFAULT 'unscheduled',
  payment_day INTEGER,
  payment_interval_weeks INTEGER,
  next_payment_date TEXT,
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

CREATE TABLE IF NOT EXISTS savings_radar_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  request_json TEXT,
  response_json TEXT,
  error TEXT,
  checked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS savings_recommendations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL,
  source TEXT NOT NULL,
  provider_name TEXT NOT NULL,
  plan_name TEXT NOT NULL,
  current_monthly REAL,
  estimated_monthly REAL,
  annual_saving REAL,
  confidence TEXT NOT NULL DEFAULT 'medium',
  caveats TEXT,
  source_url TEXT,
  action_url TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);
  ensureColumn("finance_entries", "payment_schedule", "TEXT NOT NULL DEFAULT 'unscheduled'");
  ensureColumn("finance_entries", "payment_day", "INTEGER");
  ensureColumn("finance_entries", "payment_interval_weeks", "INTEGER");
  ensureColumn("finance_entries", "next_payment_date", "TEXT");
  ensureColumn("finance_entries", "sprite_key", "TEXT");
  ensureColumn("creditors", "payment_schedule", "TEXT NOT NULL DEFAULT 'unscheduled'");
  ensureColumn("creditors", "payment_day", "INTEGER");
  ensureColumn("creditors", "payment_interval_weeks", "INTEGER");
  ensureColumn("creditors", "next_payment_date", "TEXT");
  saveDb();
}

function ensureColumn(table, column, definition) {
  const columns = query(`PRAGMA table_info(${table})`).all().map((item) => item.name);
  if (!columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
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
const localGgufModelPath = path.resolve(root, process.env.LOCAL_GGUF_MODEL_PATH || process.env.LLM_MODEL_PATH || path.join("models", "gemma-3-4b-it-Q4_K_M.gguf"));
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
const model = process.env.LLM_MODEL || process.env.OPENAI_MODEL || "gemma-3-4b-it-Q4_K_M";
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
  if (frequency === "four_weekly") return value * 13 / 12;
  if (frequency === "yearly") return value / 12;
  return value;
}

function paymentToMonthly(amount, paymentSchedule, intervalWeeks) {
  const value = Number(amount || 0);
  const weeks = Number(intervalWeeks || 0);
  if (paymentSchedule === "interval_weeks" && weeks > 0) return value * 52 / weeks / 12;
  return value;
}

function normalisePaymentSchedule(body = {}) {
  const schedule = ["monthly_day", "interval_weeks"].includes(body.payment_schedule)
    ? body.payment_schedule
    : "unscheduled";
  const day = Number(body.payment_day || 0);
  const weeks = Number(body.payment_interval_weeks || 0);
  return {
    payment_schedule: schedule,
    payment_day: schedule === "monthly_day" && day >= 1 && day <= 31 ? day : null,
    payment_interval_weeks: schedule === "interval_weeks" && weeks >= 1 && weeks <= 52 ? weeks : null,
    next_payment_date: schedule === "interval_weeks" && body.next_payment_date ? String(body.next_payment_date) : null
  };
}

function normaliseOfficeSprite(value) {
  const key = String(value || "").trim();
  return [
    "entertainment",
    "groceries",
    "transport",
    "housing",
    "health",
    "local-tax",
    "utilities",
    "communications"
  ].includes(key) ? key : null;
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
  const unpaidCreditors = creditors.filter((creditor) => Number(creditor.balance || 0) > 0);
  const minimumDebtPayments = unpaidCreditors.reduce((sum, creditor) => {
    return sum + paymentToMonthly(creditor.minimum_payment, creditor.payment_schedule, creditor.payment_interval_weeks);
  }, 0);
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

const radarCategories = [
  {
    key: "energy",
    label: "Energy",
    source: "switchcraft",
    match: /energy|electric|electricity|gas|power|octopus|british gas|e\.?on|edf|ovo|scottish power|utility warehouse/i
  },
  {
    key: "broadband",
    label: "Broadband",
    source: "pending",
    match: /broadband|internet|wifi|wi-fi|virgin media|bt|sky|talktalk|plusnet|vodafone/i
  },
  {
    key: "mobile",
    label: "Mobile",
    source: "pending",
    match: /mobile|phone|sim|ee|o2|three|giffgaff|voxi|lebara|id mobile/i
  },
  {
    key: "subscriptions",
    label: "Subscriptions",
    source: "pending",
    match: /subscription|streaming|netflix|spotify|disney|prime|now tv|apple tv|paramount/i
  },
  {
    key: "insurance",
    label: "Insurance",
    source: "pending",
    match: /insurance|cover|policy|car insurance|home insurance|contents/i
  }
];

function latestRadarCheck(category) {
  return query(`
    SELECT * FROM savings_radar_checks
    WHERE category = ?
    ORDER BY checked_at DESC, id DESC
    LIMIT 1
  `).get(category);
}

function activeRadarRecommendations(category) {
  return query(`
    SELECT * FROM savings_recommendations
    WHERE category = ? AND status = 'active'
    ORDER BY annual_saving DESC, updated_at DESC
  `).all(category);
}

function matchingExpenses(category) {
  const radar = radarCategories.find((item) => item.key === category);
  if (!radar) return [];
  return query("SELECT * FROM finance_entries WHERE type = 'expense' ORDER BY category, name").all()
    .filter((entry) => radar.match.test(`${entry.category} ${entry.name} ${entry.notes || ""}`));
}

function currentMonthlyForCategory(category) {
  return matchingExpenses(category).reduce((sum, entry) => sum + toMonthly(entry.amount, entry.frequency), 0);
}

function getSwitchcraftConfig() {
  return {
    configured: Boolean(process.env.SWITCHCRAFT_ENERGY_API_KEY && process.env.SWITCHCRAFT_ENERGY_QUOTES_URL),
    quotesUrl: process.env.SWITCHCRAFT_ENERGY_QUOTES_URL || "",
    apiKey: process.env.SWITCHCRAFT_ENERGY_API_KEY || "",
    partnerId: process.env.SWITCHCRAFT_PARTNER_ID || "",
    sourceUrl: "https://swc-api.switchcraft.co.uk/energy-api/api-docs/openapi/index.html"
  };
}

function buildEnergyQuoteRequest(body = {}) {
  const currentMonthly = currentMonthlyForCategory("energy");
  return {
    postcode: body.postcode || process.env.SAVINGS_RADAR_POSTCODE || "",
    addressId: body.addressId || body.address_id || "",
    currentSupplier: body.currentSupplier || body.current_supplier || "",
    currentTariff: body.currentTariff || body.current_tariff || "",
    currentMonthlySpend: currentMonthly || Number(body.currentMonthlySpend || body.current_monthly_spend || 0),
    electricityKwh: Number(body.electricityKwh || body.electricity_kwh || 0) || null,
    gasKwh: Number(body.gasKwh || body.gas_kwh || 0) || null
  };
}

function findOfferArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  for (const key of ["offers", "plans", "tariffs", "results", "quotes", "data"]) {
    if (Array.isArray(payload[key])) return payload[key];
  }
  for (const value of Object.values(payload)) {
    const nested = findOfferArray(value);
    if (nested.length) return nested;
  }
  return [];
}

function numberFromFields(item, fields) {
  for (const field of fields) {
    const value = field.split(".").reduce((current, part) => current?.[part], item);
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric;
  }
  return 0;
}

function textFromFields(item, fields, fallback = "") {
  for (const field of fields) {
    const value = field.split(".").reduce((current, part) => current?.[part], item);
    if (value) return String(value);
  }
  return fallback;
}

function normaliseSwitchcraftOffers(payload, currentMonthly) {
  return findOfferArray(payload).map((item) => {
    const monthly = numberFromFields(item, [
      "monthlyCost",
      "monthly_cost",
      "estimatedMonthly",
      "estimated_monthly",
      "projectedMonthlyCost",
      "projected_monthly_cost",
      "cost.monthly",
      "quote.monthlyCost"
    ]);
    const annual = numberFromFields(item, [
      "annualCost",
      "annual_cost",
      "estimatedAnnual",
      "estimated_annual",
      "projectedAnnualCost",
      "projected_annual_cost",
      "cost.annual",
      "quote.annualCost"
    ]);
    const estimatedMonthly = monthly || (annual ? annual / 12 : 0);
    const annualSaving = currentMonthly && estimatedMonthly
      ? (currentMonthly - estimatedMonthly) * 12
      : numberFromFields(item, ["annualSaving", "annual_saving", "saving", "savings.annual"]);
    return {
      providerName: textFromFields(item, ["providerName", "provider_name", "supplierName", "supplier_name", "supplier", "provider"], "Energy supplier"),
      planName: textFromFields(item, ["planName", "plan_name", "tariffName", "tariff_name", "name"], "Energy tariff"),
      estimatedMonthly,
      annualSaving,
      confidence: textFromFields(item, ["confidence"], currentMonthly && estimatedMonthly ? "high" : "medium"),
      caveats: textFromFields(item, ["caveats", "notes", "terms", "description"], ""),
      sourceUrl: textFromFields(item, ["sourceUrl", "source_url", "url"], getSwitchcraftConfig().sourceUrl),
      actionUrl: textFromFields(item, ["actionUrl", "action_url", "switchUrl", "switch_url", "applyUrl", "apply_url"], "")
    };
  }).filter((offer) => offer.estimatedMonthly > 0 || offer.annualSaving > 0)
    .filter((offer) => !currentMonthly || offer.estimatedMonthly <= 0 || offer.estimatedMonthly < currentMonthly)
    .sort((a, b) => Number(b.annualSaving || 0) - Number(a.annualSaving || 0))
    .slice(0, 8);
}

async function checkEnergyRadar(body = {}) {
  const config = getSwitchcraftConfig();
  const requestPayload = buildEnergyQuoteRequest(body);
  if (!config.configured) {
    const result = query(`
      INSERT INTO savings_radar_checks (category, source, status, request_json, error)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      "energy",
      "switchcraft",
      "needs_config",
      JSON.stringify(requestPayload),
      "Set SWITCHCRAFT_ENERGY_API_KEY and SWITCHCRAFT_ENERGY_QUOTES_URL to enable live energy quotes."
    );
    return query("SELECT * FROM savings_radar_checks WHERE id = ?").get(result.lastInsertRowid);
  }

  const response = await fetch(config.quotesUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${config.apiKey}`,
      "x-api-key": config.apiKey,
      ...(config.partnerId ? { "x-partner-id": config.partnerId } : {})
    },
    body: JSON.stringify(requestPayload)
  });
  const text = await response.text();
  let payload;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = { raw: text };
  }
  if (!response.ok) {
    const result = query(`
      INSERT INTO savings_radar_checks (category, source, status, request_json, response_json, error)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run("energy", "switchcraft", "error", JSON.stringify(requestPayload), JSON.stringify(payload), `Switchcraft returned ${response.status}`);
    return query("SELECT * FROM savings_radar_checks WHERE id = ?").get(result.lastInsertRowid);
  }

  const currentMonthly = currentMonthlyForCategory("energy") || Number(requestPayload.currentMonthlySpend || 0);
  const offers = normaliseSwitchcraftOffers(payload, currentMonthly);
  const check = query(`
    INSERT INTO savings_radar_checks (category, source, status, request_json, response_json)
    VALUES (?, ?, ?, ?, ?)
  `).run("energy", "switchcraft", offers.length ? "offers_found" : "no_better_price", JSON.stringify(requestPayload), JSON.stringify(payload));

  query("UPDATE savings_recommendations SET status = 'superseded', updated_at = CURRENT_TIMESTAMP WHERE category = ? AND source = ? AND status = 'active'")
    .run("energy", "switchcraft");
  offers.forEach((offer) => {
    query(`
      INSERT INTO savings_recommendations
        (category, source, provider_name, plan_name, current_monthly, estimated_monthly, annual_saving, confidence, caveats, source_url, action_url, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "energy",
      "switchcraft",
      offer.providerName,
      offer.planName,
      moneyValue(currentMonthly),
      moneyValue(offer.estimatedMonthly),
      moneyValue(offer.annualSaving),
      offer.confidence,
      offer.caveats,
      offer.sourceUrl,
      offer.actionUrl,
      "active"
    );
  });
  return query("SELECT * FROM savings_radar_checks WHERE id = ?").get(check.lastInsertRowid);
}

function savingsRadarPayload() {
  const switchcraft = getSwitchcraftConfig();
  const categories = radarCategories.map(({ match, ...category }) => {
    const expenses = matchingExpenses(category.key);
    const recommendations = activeRadarRecommendations(category.key);
    const latestCheck = latestRadarCheck(category.key);
    const currentMonthly = expenses.reduce((sum, entry) => sum + toMonthly(entry.amount, entry.frequency), 0);
    return {
      ...category,
      currentMonthly: moneyValue(currentMonthly),
      monitoredCount: expenses.length,
      monitoredExpenses: expenses.map((entry) => ({
        id: entry.id,
        name: entry.name,
        category: entry.category,
        monthly: moneyValue(toMonthly(entry.amount, entry.frequency))
      })),
      status: recommendations.length ? "saving_found" : latestCheck?.status || (expenses.length ? "watching" : "needs_bill"),
      latestCheck,
      recommendations
    };
  });
  return {
    generatedAt: new Date().toISOString(),
    providers: {
      switchcraft: {
        configured: switchcraft.configured,
        sourceUrl: switchcraft.sourceUrl
      }
    },
    categories
  };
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
  if (/every\s*4\s*weeks?|four[-\s]?weekly|4[-\s]?weekly/.test(text)) return "four_weekly";
  if (text.includes("week")) return "weekly";
  if (text.includes("fortnight") || text.includes("two week")) return "fortnightly";
  if (text.includes("year") || text.includes("annual")) return "yearly";
  return "monthly";
}

function extractPaymentSchedule(text) {
  const value = String(text || "").toLowerCase();
  const dayMatch = value.match(/\b(?:on|around|by|due(?:\s+on)?)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\b/);
  const intervalMatch = value.match(/\b(?:every|each)\s+(\d{1,2})\s+weeks?\b|four[-\s]?weekly|4[-\s]?weekly/);
  const dateMatch = String(text || "").match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (intervalMatch) {
    return {
      payment_schedule: "interval_weeks",
      payment_interval_weeks: intervalMatch[1] ? Number(intervalMatch[1]) : 4,
      next_payment_date: dateMatch?.[1] || null
    };
  }
  if (dayMatch) {
    return {
      payment_schedule: "monthly_day",
      payment_day: Number(dayMatch[1])
    };
  }
  return {};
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
      frequency: normaliseFrequency(entry.frequency || message),
      ...normalisePaymentSchedule({ ...extractPaymentSchedule(message), ...entry })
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
    ...normalisePaymentSchedule(extractPaymentSchedule(text)),
    notes: index > 0 ? "Check this amount was split correctly from onboarding." : "Added from onboarding advisor."
  }));

  const creditorHints = /debt|credit card|loan|overdraft|arrears|owe|owed|catalogue|finance/i.test(text);
  const creditors = stage === "debts" && amounts.length
    ? [{
        name: text.replace(/(?:gbp|£)?\s*\d+(?:,\d{3})*(?:\.\d{1,2})?/gi, "").replace(/\s+/g, " ").trim().slice(0, 60) || "Creditor",
        balance: amounts[0],
        minimum_payment: amounts[1] || 0,
        ...normalisePaymentSchedule(extractPaymentSchedule(text)),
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
    })().catch((error) => {
      localLlmStatePromise = undefined;
      throw new Error(`Failed to load local GGUF model at ${localGgufModelPath}. The model file may be incompatible with this node-llama-cpp/llama.cpp build. Use the default Gemma 3 model or another supported GGUF. Original error: ${error.message || error}`);
    });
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
  const schedule = normalisePaymentSchedule(req.body);
  const spriteKey = type === "expense" ? normaliseOfficeSprite(req.body.sprite_key) : null;
  const result = query(`
    INSERT INTO finance_entries (type, category, name, amount, frequency, payment_schedule, payment_day, payment_interval_weeks, next_payment_date, sprite_key, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(type, category, name, Number(amount), frequency || "monthly", schedule.payment_schedule, schedule.payment_day, schedule.payment_interval_weeks, schedule.next_payment_date, spriteKey, notes || null);
  res.status(201).json(query("SELECT * FROM finance_entries WHERE id = ?").get(result.lastInsertRowid));
});

app.put("/api/finance/:id", (req, res) => {
  const { type, category, name, amount, frequency, notes } = req.body;
  const schedule = normalisePaymentSchedule(req.body);
  const spriteKey = type === "expense" ? normaliseOfficeSprite(req.body.sprite_key) : null;
  query(`
    UPDATE finance_entries
    SET type = ?, category = ?, name = ?, amount = ?, frequency = ?, payment_schedule = ?, payment_day = ?,
        payment_interval_weeks = ?, next_payment_date = ?, sprite_key = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(type, category, name, Number(amount), frequency || "monthly", schedule.payment_schedule, schedule.payment_day, schedule.payment_interval_weeks, schedule.next_payment_date, spriteKey, notes || null, req.params.id);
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
  const schedule = normalisePaymentSchedule(req.body);
  const result = query(`
    INSERT INTO creditors (name, email, phone, account_reference, balance, minimum_payment, payment_schedule, payment_day, payment_interval_weeks, next_payment_date, apr, status, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(name, email || null, phone || null, account_reference || null, Number(balance || 0), Number(minimum_payment || 0), schedule.payment_schedule, schedule.payment_day, schedule.payment_interval_weeks, schedule.next_payment_date, parseNumber(apr), status || "active", notes || null);
  res.status(201).json(query("SELECT * FROM creditors WHERE id = ?").get(result.lastInsertRowid));
});

app.put("/api/creditors/:id", (req, res) => {
  const { name, email, phone, account_reference, balance, minimum_payment, apr, status, notes } = req.body;
  const schedule = normalisePaymentSchedule(req.body);
  query(`
    UPDATE creditors
    SET name = ?, email = ?, phone = ?, account_reference = ?, balance = ?, minimum_payment = ?,
        payment_schedule = ?, payment_day = ?, payment_interval_weeks = ?, next_payment_date = ?,
        apr = ?, status = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(name, email || null, phone || null, account_reference || null, Number(balance || 0), Number(minimum_payment || 0), schedule.payment_schedule, schedule.payment_day, schedule.payment_interval_weeks, schedule.next_payment_date, parseNumber(apr), status || "active", notes || null, req.params.id);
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
  const schedule = normalisePaymentSchedule(req.body);

  const existing = reference
    ? query("SELECT * FROM creditors WHERE account_reference = ?").get(reference)
    : null;

  let creditorId;
  if (existing) {
    creditorId = existing.id;
    query(`
      UPDATE creditors
      SET name = ?, email = COALESCE(?, email), phone = COALESCE(?, phone),
          balance = ?, minimum_payment = ?, payment_schedule = ?, payment_day = ?,
          payment_interval_weeks = ?, next_payment_date = ?, apr = ?, notes = COALESCE(?, notes),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(name, email, phone || null, debtBalance, minimum, schedule.payment_schedule, schedule.payment_day, schedule.payment_interval_weeks, schedule.next_payment_date, parseNumber(apr), notes || null, creditorId);
  } else {
    creditorId = query(`
      INSERT INTO creditors (name, email, phone, account_reference, balance, minimum_payment, payment_schedule, payment_day, payment_interval_weeks, next_payment_date, apr, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(name, email, phone || null, reference, debtBalance, minimum, schedule.payment_schedule, schedule.payment_day, schedule.payment_interval_weeks, schedule.next_payment_date, parseNumber(apr), notes || null).lastInsertRowid;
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
      paymentSchedule: schedule.payment_schedule,
      paymentDay: schedule.payment_day,
      paymentIntervalWeeks: schedule.payment_interval_weeks,
      nextPaymentDate: schedule.next_payment_date,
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

app.get("/api/savings-radar", (_req, res) => {
  res.json(savingsRadarPayload());
});

app.post("/api/savings-radar/check/:category", async (req, res, next) => {
  try {
    const category = String(req.params.category || "").toLowerCase();
    if (category !== "energy") {
      const result = query(`
        INSERT INTO savings_radar_checks (category, source, status, request_json, error)
        VALUES (?, ?, ?, ?, ?)
      `).run(
        category,
        "pending",
        "provider_needed",
        JSON.stringify(req.body || {}),
        "No live comparison provider is wired for this category yet."
      );
      return res.json({
        check: query("SELECT * FROM savings_radar_checks WHERE id = ?").get(result.lastInsertRowid),
        radar: savingsRadarPayload()
      });
    }
    const check = await checkEnergyRadar(req.body || {});
    res.json({ check, radar: savingsRadarPayload() });
  } catch (error) {
    next(error);
  }
});

app.post("/api/savings-radar/recommendations/:id/dismiss", (req, res) => {
  query("UPDATE savings_recommendations SET status = 'dismissed', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(req.params.id);
  res.json(savingsRadarPayload());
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
  "financeEntries": [{"type":"income"|"expense","category":"string","name":"string","amount":number,"frequency":"monthly"|"weekly"|"fortnightly"|"four_weekly"|"yearly","payment_schedule":"unscheduled"|"monthly_day"|"interval_weeks","payment_day":number|null,"payment_interval_weeks":number|null,"next_payment_date":"YYYY-MM-DD"|null,"notes":"string"}],
  "creditors": [{"name":"string","email":null,"account_reference":null,"balance":number,"minimum_payment":number,"payment_schedule":"unscheduled"|"monthly_day"|"interval_weeks","payment_day":number|null,"payment_interval_weeks":number|null,"next_payment_date":"YYYY-MM-DD"|null,"apr":null,"notes":"string"}],
  "reply": "one short advisor sentence",
  "confidence": number
}
Only extract data the user actually gave. For financeEntries, preserve the user's label as "name" and infer a broader "category" separately. Example: "test 100 pounds monthly" becomes name "test", category "General", amount 100, frequency "monthly". Use payment_schedule "monthly_day" for phrases like "on the 14th"; use "interval_weeks" for "every 4 weeks" and capture next_payment_date only if the user gives an actual date. Never set both name and category to "Other" unless the user literally said Other. If a frequency is missing, use monthly. If the stage is debts, put balances and minimum payments in creditors rather than financeEntries.`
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

async function startServer(options = {}) {
  if (httpServer) return httpServer;
  await initDatabase();
  const listenPort = options.port ?? port;
  const host = options.host;
  return new Promise((resolve, reject) => {
    httpServer = app.listen(listenPort, host, () => {
      const address = httpServer.address();
      const actualPort = typeof address === "object" ? address.port : listenPort;
      console.log(`Our Money Guy running at http://localhost:${actualPort}`);
      resolve(httpServer);
    });
    httpServer.on("error", reject);
  });
}

function stopServer() {
  if (!httpServer) return Promise.resolve();
  return new Promise((resolve, reject) => {
    httpServer.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      httpServer = undefined;
      resolve();
    });
  });
}

if (require.main === module) {
  startServer()
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}

module.exports = {
  app,
  startServer,
  stopServer
};
