function readStoredJson(key, fallback) {
  try {
    const value = localStorage.getItem(key) ?? sessionStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    localStorage.removeItem(key);
    sessionStorage.removeItem(key);
    return fallback;
  }
}

const state = {
  mode: localStorage.getItem("moneyGuyMode") || "serious",
  snapshot: null,
  finance: [],
  creditors: [],
  bills: [],
  drafts: [],
  audits: [],
  radar: { categories: [], providers: {} },
  map: {
    zoom: Number(localStorage.getItem("moneyGuyMapZoom") || 85),
    x: 0,
    y: 0,
    dragging: false,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0
  },
  placements: readStoredJson("moneyGuyMapPlacements", {}),
  placementDrag: null,
  timeline: {
    months: Number(localStorage.getItem("moneyGuyTimelineMonths") || 0)
  },
  advisor: {
    step: "goal",
    goal: "",
    messages: []
  },
  mutedIncomeIds: readStoredJson("moneyGuyMutedIncomeIds", []),
  pendingAdvisorPlan: null,
  routeAnimationFrame: null,
  routeStartingBalance: Number(localStorage.getItem("moneyGuyRouteStartingBalance") || 0),
  routeFuelTankSize: Number(localStorage.getItem("moneyGuyRouteFuelTankSize") || 1000),
  routeOffsetDays: Number(localStorage.getItem("moneyGuyRouteOffsetDays") || 0)
};

const ROUTE_HORIZON_DAYS = 31;
const ROUTE_WINDOW_STEP_DAYS = 31;
const OFFICE_SPRITES = [
  { key: "auto", label: "Auto" },
  { key: "entertainment", label: "Leisure" },
  { key: "groceries", label: "Groceries" },
  { key: "transport", label: "Transport" },
  { key: "housing", label: "Housing" },
  { key: "health", label: "Health" },
  { key: "local-tax", label: "Tax" },
  { key: "utilities", label: "Utilities" },
  { key: "communications", label: "Comms" }
];
const OFFICE_SPRITE_KEYS = new Set(OFFICE_SPRITES.map((sprite) => sprite.key).filter((key) => key !== "auto"));
const BUILDER_TEMPLATES = [
  { kind: "income", category: "Wages", name: "Main wage", label: "Wages", sprite: "income" },
  { kind: "income", category: "Benefits", name: "Benefit payment", label: "Benefits", sprite: "income" },
  { kind: "income", category: "Pension", name: "Pension", label: "Pension", sprite: "income" },
  { kind: "income", category: "Side income", name: "Side income", label: "Side income", sprite: "income" },
  { kind: "expense", category: "Housing", name: "Housing cost", label: "Housing", sprite: "housing" },
  { kind: "expense", category: "Groceries", name: "Groceries", label: "Groceries", sprite: "groceries" },
  { kind: "expense", category: "Utilities", name: "Utilities", label: "Utilities", sprite: "utilities" },
  { kind: "expense", category: "Transport", name: "Transport", label: "Transport", sprite: "transport" },
  { kind: "expense", category: "Communications", name: "Phone or broadband", label: "Comms", sprite: "communications" },
  { kind: "expense", category: "Health", name: "Health cost", label: "Health", sprite: "health" },
  { kind: "expense", category: "Entertainment", name: "Entertainment", label: "Leisure", sprite: "entertainment" },
  { kind: "expense", category: "Local tax", name: "Council tax", label: "Local tax", sprite: "local-tax" },
  { kind: "debt", category: "Credit card", name: "Credit card", label: "Credit card", sprite: "debt" },
  { kind: "debt", category: "Loan", name: "Loan", label: "Loan", sprite: "debt" },
  { kind: "debt", category: "Arrears", name: "Arrears", label: "Arrears", sprite: "debt" },
  { kind: "debt", category: "Overdraft", name: "Overdraft", label: "Overdraft", sprite: "debt" }
];

const money = (value) => `GBP ${Number(value || 0).toLocaleString("en-GB", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
})}`;

const api = async (url, options = {}) => {
  const response = await fetch(url, {
    headers: options.body instanceof FormData ? undefined : { "Content-Type": "application/json" },
    ...options
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error(error.error || response.statusText);
  }
  if (response.status === 204) return null;
  return response.json();
};

function asArrayResponse(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.value)) return value.value;
  if (Array.isArray(value?.items)) return value.items;
  return [];
}

function $(id) {
  return document.getElementById(id);
}

function rowEmpty(columns, text) {
  return `<tr><td colspan="${columns}">${text}</td></tr>`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function displayText(value) {
  if (value == null) return "";
  if (typeof value === "object") {
    return value.reference || value.accountReference || value.account_reference || value.value || "";
  }
  const text = String(value);
  return text === "[object Object]" ? "" : text;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function monthlyAmount(entry) {
  const value = Number(entry?.amount || 0);
  if (entry?.frequency === "weekly") return value * 52 / 12;
  if (entry?.frequency === "fortnightly") return value * 26 / 12;
  if (entry?.frequency === "four_weekly") return value * 13 / 12;
  if (entry?.frequency === "yearly") return value / 12;
  return value;
}

function debtPaymentMonthly(creditor) {
  const value = Number(creditor?.minimum_payment || 0);
  const weeks = Number(creditor?.payment_interval_weeks || 0);
  if (creditor?.payment_schedule === "interval_weeks" && weeks > 0) return value * 52 / weeks / 12;
  return value;
}

function ordinal(value) {
  const day = Number(value || 0);
  if (!day) return "";
  const suffix = day % 10 === 1 && day % 100 !== 11 ? "st"
    : day % 10 === 2 && day % 100 !== 12 ? "nd"
      : day % 10 === 3 && day % 100 !== 13 ? "rd"
        : "th";
  return `${day}${suffix}`;
}

function paymentScheduleLabel(item) {
  if (item?.payment_schedule === "monthly_day" && item.payment_day) return `Monthly on the ${ordinal(item.payment_day)}`;
  if (item?.payment_schedule === "interval_weeks" && item.payment_interval_weeks) {
    return `Every ${item.payment_interval_weeks} weeks${item.next_payment_date ? ` from ${item.next_payment_date}` : ""}`;
  }
  return "Not set";
}

function paymentSchedulePayload(prefix) {
  const schedule = $(`${prefix}PaymentSchedule`)?.value || "unscheduled";
  const day = Number($(`${prefix}PaymentDay`)?.value || 0);
  const weeks = Number($(`${prefix}PaymentIntervalWeeks`)?.value || 0);
  return {
    payment_schedule: schedule,
    payment_day: schedule === "monthly_day" && day ? day : null,
    payment_interval_weeks: schedule === "interval_weeks" && weeks ? weeks : null,
    next_payment_date: schedule === "interval_weeks" ? ($(`${prefix}NextPaymentDate`)?.value || null) : null
  };
}

function setPaymentScheduleFields(prefix, item = {}) {
  const schedule = item.payment_schedule || "unscheduled";
  if ($(`${prefix}PaymentSchedule`)) $(`${prefix}PaymentSchedule`).value = schedule;
  if ($(`${prefix}PaymentDay`)) $(`${prefix}PaymentDay`).value = item.payment_day || "";
  if ($(`${prefix}PaymentIntervalWeeks`)) $(`${prefix}PaymentIntervalWeeks`).value = item.payment_interval_weeks || "";
  if ($(`${prefix}NextPaymentDate`)) $(`${prefix}NextPaymentDate`).value = item.next_payment_date || "";
  updatePaymentScheduleFields(prefix);
}

function updatePaymentScheduleFields(prefix) {
  const schedule = $(`${prefix}PaymentSchedule`)?.value || "unscheduled";
  document.querySelectorAll(`[data-schedule-prefix="${prefix}"]`).forEach((item) => {
    item.classList.toggle("hidden", item.dataset.scheduleFor !== schedule);
  });
}

function mutedIncomeTotal() {
  const muted = new Set(state.mutedIncomeIds.map(String));
  return state.finance
    .filter((entry) => entry.type === "income" && muted.has(String(entry.id)))
    .reduce((sum, entry) => sum + monthlyAmount(entry), 0);
}

function gameSnapshot(snapshot = state.snapshot || {}) {
  const mutedTotal = mutedIncomeTotal();
  const incomeTotal = Math.max(0, Number(snapshot.incomeTotal || 0) - mutedTotal);
  const expenseTotal = Number(snapshot.expenseTotal || 0);
  const minimumDebtPayments = Number(snapshot.minimumDebtPayments || 0);
  const surplus = incomeTotal - expenseTotal - minimumDebtPayments;
  const suggestedPlanBudget = Math.max(0, surplus * 0.75);
  const totalDebt = Number(snapshot.totalDebt || 0);
  return {
    ...snapshot,
    incomeTotal,
    mutedIncomeTotal: mutedTotal,
    surplus,
    suggestedPlanBudget,
    debtFreeMonths: suggestedPlanBudget > 0 && totalDebt > 0 ? Math.ceil(totalDebt / suggestedPlanBudget) : null
  };
}

function isIncomeMuted(id) {
  return state.mutedIncomeIds.map(String).includes(String(id));
}

function toggleIncomeMute(id) {
  const key = String(id);
  state.mutedIncomeIds = isIncomeMuted(key)
    ? state.mutedIncomeIds.filter((item) => String(item) !== key)
    : [...state.mutedIncomeIds, Number(id)];
  sessionStorage.setItem("moneyGuyMutedIncomeIds", JSON.stringify(state.mutedIncomeIds));
  renderEmpire();
  renderTimeline();
}

function applyMapTransform() {
  if (!$("empireWorld")) return;
  state.map.zoom = clamp(Number(state.map.zoom || 85), 60, 150);
  $("empireWorld").style.transform = `translate(${state.map.x}px, ${state.map.y}px) scale(${state.map.zoom / 100})`;
  $("mapZoom").value = state.map.zoom;
  localStorage.setItem("moneyGuyMapZoom", state.map.zoom);
}

function placementKey(kind, id) {
  return `${kind}:${id}`;
}

function savePlacements() {
  localStorage.setItem("moneyGuyMapPlacements", JSON.stringify(state.placements));
}

function getPlacement(kind, id, fallback) {
  const saved = state.placements[placementKey(kind, id)];
  return saved && Number.isFinite(Number(saved.x)) && Number.isFinite(Number(saved.y))
    ? { x: Number(saved.x), y: Number(saved.y) }
    : fallback;
}

function setPlacement(kind, id, point) {
  state.placements[placementKey(kind, id)] = {
    x: Math.round(point.x),
    y: Math.round(point.y)
  };
  savePlacements();
}

function setMapZoom(nextZoom) {
  state.map.zoom = clamp(Number(nextZoom || 85), 60, 150);
  applyMapTransform();
}

function resetMap() {
  state.map.zoom = 85;
  state.map.x = 0;
  state.map.y = 0;
  applyMapTransform();
}

function setTimelineMonths(months) {
  state.timeline.months = clamp(Number(months || 0), 0, 60);
  localStorage.setItem("moneyGuyTimelineMonths", state.timeline.months);
  renderEmpire();
  renderTimeline();
}

function simulateDebtProjection(snapshot, months) {
  const incomeTotal = Number(snapshot.incomeTotal || 0);
  const expenseTotal = Number(snapshot.expenseTotal || 0);
  const creditors = state.creditors.map((creditor) => ({
    ...creditor,
    starting_balance: Number(creditor.balance || 0),
    balance: Number(creditor.balance || 0),
    minimum_payment: debtPaymentMonthly(creditor)
  }));
  let cashKept = 0;

  for (let month = 0; month < months; month += 1) {
    const activeCreditors = creditors.filter((creditor) => creditor.balance > 0);
    const plannedCreditors = activeCreditors.filter((creditor) => creditor.minimum_payment > 0);
    const activeMinimums = plannedCreditors.reduce((sum, creditor) => sum + Math.min(creditor.balance, creditor.minimum_payment), 0);
    const surplus = incomeTotal - expenseTotal - activeMinimums;
    cashKept += Math.max(0, surplus);

    plannedCreditors.forEach((creditor) => {
      const payment = Math.min(creditor.balance, creditor.minimum_payment);
      creditor.balance = Math.max(0, creditor.balance - payment);
    });
  }

  const activeCreditors = creditors.filter((creditor) => creditor.balance > 0);
  const minimumDebtPayments = activeCreditors.reduce((sum, creditor) => sum + creditor.minimum_payment, 0);
  const totalDebt = activeCreditors.reduce((sum, creditor) => sum + creditor.balance, 0);
  const surplus = incomeTotal - expenseTotal - minimumDebtPayments;
  const suggestedPlanBudget = Math.max(0, surplus * 0.75);

  return {
    creditors,
    activeCreditors,
    snapshot: {
      ...snapshot,
      minimumDebtPayments,
      totalDebt,
      surplus,
      suggestedPlanBudget,
      debtFreeMonths: suggestedPlanBudget > 0 && totalDebt > 0 ? Math.ceil(totalDebt / suggestedPlanBudget) : null
    },
    cashKept
  };
}

function forecastTimeline(snapshot, months) {
  const totalDebt = Number(snapshot.totalDebt || 0);
  const projection = simulateDebtProjection(snapshot, months);
  const remainingDebt = Number(projection.snapshot.totalDebt || 0);
  const debtCleared = Math.max(0, totalDebt - remainingDebt);
  const targetDate = new Date();
  targetDate.setMonth(targetDate.getMonth() + months);

  return {
    targetDate,
    debtCleared,
    remainingDebt,
    cashKept: projection.cashKept,
    projection
  };
}

function startOfLocalDay(date = new Date()) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function parseLocalDate(value) {
  if (!value) return null;
  const [year, month, day] = String(value).slice(0, 10).split("-").map(Number);
  if (!year || !month || !day) return null;
  return new Date(year, month - 1, day);
}

function daysBetween(from, to) {
  return Math.round((startOfLocalDay(to) - startOfLocalDay(from)) / 86400000);
}

function formatRouteDate(date) {
  return date.toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
}

function compactAmount(value) {
  const amount = Number(value || 0);
  if (Math.abs(amount) >= 1000) return `${Math.round(amount / 100) / 10}k`;
  return String(Math.round(amount));
}

function routeInitials(value) {
  const words = String(value || "")
    .replace(/[^a-z0-9 ]/gi, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return words.slice(0, 2).map((word) => word[0]).join("").toUpperCase();
}

function routeWindowStart() {
  return new Date(startOfLocalDay().getTime() + Number(state.routeOffsetDays || 0) * 86400000);
}

function routeProgressForDate(date, windowStart, horizonDays = ROUTE_HORIZON_DAYS) {
  return clamp((daysBetween(windowStart, date) / horizonDays) * 100, 8, 94);
}

function buildRouteDateMarkers(windowStart, horizonDays = ROUTE_HORIZON_DAYS) {
  return Array.from({ length: horizonDays + 1 }, (_, day) => {
    const date = new Date(windowStart.getTime() + day * 86400000);
    return {
      date,
      day,
      isToday: dateKey(date) === dateKey(startOfLocalDay()),
      isMonday: date.getDay() === 1,
      progress: routeProgressForDate(date, windowStart, horizonDays)
    };
  });
}

function nextMonthlyPaymentDate(day, fromDate = new Date()) {
  const start = startOfLocalDay(fromDate);
  const safeDay = clamp(Number(day || 1), 1, 31);
  let candidate = new Date(start.getFullYear(), start.getMonth(), safeDay);
  if (candidate.getMonth() !== start.getMonth()) candidate = new Date(start.getFullYear(), start.getMonth() + 1, 0);
  if (candidate < start) {
    candidate = new Date(start.getFullYear(), start.getMonth() + 1, safeDay);
    if (candidate.getDate() !== safeDay) candidate = new Date(start.getFullYear(), start.getMonth() + 2, 0);
  }
  return candidate;
}

function nextIntervalPaymentDate(nextDate, intervalWeeks, fromDate = new Date()) {
  const weeks = Number(intervalWeeks || 0);
  if (!nextDate || weeks <= 0) return null;
  const start = startOfLocalDay(fromDate);
  const intervalMs = weeks * 7 * 86400000;
  let candidate = parseLocalDate(nextDate);
  if (!candidate) return null;
  while (candidate < start) {
    candidate = new Date(candidate.getTime() + intervalMs);
  }
  return candidate;
}

function scheduledPaymentDate(item, fromDate = new Date()) {
  if (item?.payment_schedule === "monthly_day" && item.payment_day) return nextMonthlyPaymentDate(item.payment_day, fromDate);
  if (item?.payment_schedule === "interval_weeks") return nextIntervalPaymentDate(item.next_payment_date, item.payment_interval_weeks, fromDate);
  if (item?.next_payment_date) return parseLocalDate(item.next_payment_date);
  return null;
}

function scheduledPaymentDatesInRange(item, rangeStart, rangeEnd) {
  const start = startOfLocalDay(rangeStart);
  const end = startOfLocalDay(rangeEnd);
  const dates = [];
  if (item?.payment_schedule === "monthly_day" && item.payment_day) {
    let cursor = nextMonthlyPaymentDate(item.payment_day, start);
    while (cursor <= end) {
      dates.push(cursor);
      cursor = nextMonthlyPaymentDate(item.payment_day, new Date(cursor.getTime() + 86400000));
    }
    return dates;
  }
  if (item?.payment_schedule === "interval_weeks") {
    const weeks = Number(item.payment_interval_weeks || 0);
    let cursor = nextIntervalPaymentDate(item.next_payment_date, weeks, start);
    while (cursor && cursor <= end) {
      dates.push(cursor);
      cursor = new Date(cursor.getTime() + weeks * 7 * 86400000);
    }
    return dates;
  }
  const date = scheduledPaymentDate(item, start);
  return date && date >= start && date <= end ? [date] : [];
}

function scheduledDebtPaymentsInRange(creditor, rangeStart, rangeEnd) {
  const start = startOfLocalDay(rangeStart);
  const end = startOfLocalDay(rangeEnd);
  const projectionStart = start < startOfLocalDay() ? start : startOfLocalDay();
  const payment = Number(creditor?.minimum_payment || 0);
  let remaining = Number(creditor?.balance || 0);
  const payments = [];
  if (!Number.isFinite(remaining) || remaining <= 0 || !Number.isFinite(payment) || payment <= 0) return payments;

  const addPayment = (date) => {
    if (!date || date < projectionStart || date > end || remaining <= 0) return;
    const amount = Math.min(payment, remaining);
    remaining = Math.max(0, remaining - amount);
    if (date >= start) payments.push({ date, amount });
  };

  if (creditor?.payment_schedule === "monthly_day" && creditor.payment_day) {
    let cursor = nextMonthlyPaymentDate(creditor.payment_day, projectionStart);
    while (cursor <= end && remaining > 0) {
      addPayment(cursor);
      cursor = nextMonthlyPaymentDate(creditor.payment_day, new Date(cursor.getTime() + 86400000));
    }
    return payments;
  }

  if (creditor?.payment_schedule === "interval_weeks") {
    const weeks = Number(creditor.payment_interval_weeks || 0);
    let cursor = nextIntervalPaymentDate(creditor.next_payment_date, weeks, projectionStart);
    while (cursor && cursor <= end && remaining > 0) {
      addPayment(cursor);
      cursor = new Date(cursor.getTime() + weeks * 7 * 86400000);
    }
    return payments;
  }

  addPayment(scheduledPaymentDate(creditor, projectionStart));
  return payments;
}

function dateKey(date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-");
}

function routeKind(item) {
  if (item.type === "Debt toll") return "debt";
  if (item.type === "Due bill") return "bill";
  return "expense";
}

function buildRouteTolls(snapshot, windowStart = startOfLocalDay(), horizonDays = ROUTE_HORIZON_DAYS, startingBalance = Number(snapshot.incomeTotal || 0), boosts = []) {
  const horizon = new Date(windowStart.getTime() + horizonDays * 86400000);
  const tolls = [];
  const addToll = (item) => {
    if (!item.date || item.date < windowStart || item.date > horizon || Number(item.amount || 0) <= 0) return;
    tolls.push(item);
  };

  state.finance
    .filter((entry) => entry.type === "expense")
    .forEach((entry) => {
      scheduledPaymentDatesInRange(entry, windowStart, horizon).forEach((date) => addToll({
        id: `expense-${entry.id}-${dateKey(date)}`,
        type: "Bill toll",
        name: entry.name || entry.category || "Outgoing",
        amount: Number(entry.amount || 0),
        date,
        category: entry.category || "Outgoing"
      }));
    });

  state.creditors
    .filter((creditor) => Number(creditor.minimum_payment || 0) > 0 && Number(creditor.balance || 0) > 0)
    .forEach((creditor) => {
      scheduledDebtPaymentsInRange(creditor, windowStart, horizon).forEach((payment) => addToll({
        id: `debt-${creditor.id}-${dateKey(payment.date)}`,
        type: "Debt toll",
        name: creditor.name || "Creditor",
        amount: payment.amount,
        date: payment.date,
        category: "Debt payment"
      }));
    });

  state.bills.forEach((bill) => {
    addToll({
      id: `bill-${bill.id}`,
      type: "Due bill",
      name: bill.creditor_name || bill.file_name || "Uploaded bill",
      amount: Number(bill.amount_due || 0),
      date: parseLocalDate(bill.due_date),
      category: "Uploaded bill"
    });
  });

  const sorted = tolls.sort((a, b) => a.date - b.date || b.amount - a.amount).slice(0, 16);
  const tollStates = new Map();
  let projectedBalance = Number(startingBalance || 0);
  [
    ...boosts.map((boost) => ({ ...boost, kind: "boost" })),
    ...sorted.map((toll) => ({ ...toll, kind: "toll" }))
  ].sort((a, b) => a.date - b.date || (a.kind === "boost" ? -1 : 1)).forEach((event) => {
    if (event.kind === "boost") {
      projectedBalance += Number(event.amount || 0);
      return;
    }
    const balanceBefore = projectedBalance;
    projectedBalance -= Number(event.amount || 0);
    const balanceAfter = projectedBalance;
    const shortfall = Math.max(0, Number(event.amount || 0) - Math.max(0, balanceBefore));
    const status = shortfall > 0 ? "blocked" : balanceAfter <= Math.max(50, Math.max(Number(startingBalance || 0), 1) * 0.08) ? "tight" : "clear";
    tollStates.set(event.id, { balanceBefore, balanceAfter, shortfall, status });
  });
  return sorted.map((toll, index) => {
    const state = tollStates.get(toll.id) || {
      balanceBefore: Number(startingBalance || 0),
      balanceAfter: Number(startingBalance || 0) - Number(toll.amount || 0),
      shortfall: Math.max(0, Number(toll.amount || 0) - Math.max(0, Number(startingBalance || 0))),
      status: "blocked"
    };
    const daysAway = daysBetween(windowStart, toll.date);
    return {
      ...toll,
      kind: routeKind(toll),
      index,
      daysAway,
      ...state,
      progress: routeProgressForDate(toll.date, windowStart, horizonDays)
    };
  });
}

function buildRouteBoosts(windowStart = startOfLocalDay(), horizonDays = ROUTE_HORIZON_DAYS) {
  const horizon = new Date(windowStart.getTime() + horizonDays * 86400000);
  return state.finance
    .filter((entry) => entry.type === "income")
    .flatMap((entry) => scheduledPaymentDatesInRange(entry, windowStart, horizon).map((date) => ({
      id: `income-${entry.id}-${dateKey(date)}`,
      type: "Boost point",
      name: entry.name || entry.category || "Income",
      amount: Number(entry.amount || 0),
      date,
      category: entry.category || "Income"
    })))
    .filter((boost) => boost.amount > 0)
    .sort((a, b) => a.date - b.date || b.amount - a.amount)
    .slice(0, 12)
    .map((boost, index) => ({
      ...boost,
      index,
      daysAway: daysBetween(windowStart, boost.date),
      progress: routeProgressForDate(boost.date, windowStart, horizonDays)
    }));
}

function routeBalanceAt(windowStart) {
  const today = startOfLocalDay();
  const start = startOfLocalDay(windowStart);
  if (start <= today) return Number(state.routeStartingBalance || 0);
  const priorEnd = new Date(start.getTime() - 86400000);
  const priorBoosts = buildRouteBoosts(today, daysBetween(today, priorEnd));
  const priorTolls = buildRouteTolls(state.snapshot || {}, today, daysBetween(today, priorEnd), Number(state.routeStartingBalance || 0), priorBoosts);
  const priorEvents = [
    ...priorBoosts.map((boost) => ({ date: boost.date, delta: Number(boost.amount || 0), kind: "boost" })),
    ...priorTolls.map((toll) => ({ date: toll.date, delta: -Number(toll.amount || 0), kind: "toll" }))
  ].sort((a, b) => a.date - b.date || (a.kind === "boost" ? -1 : 1));
  return priorEvents.reduce((balance, event) => balance + event.delta, Number(state.routeStartingBalance || 0));
}

function buildRouteFuel(snapshot, tolls, boosts, windowStart) {
  const startBalance = routeBalanceAt(windowStart);
  const events = [
    ...boosts.map((boost) => ({ ...boost, kind: "boost", delta: Number(boost.amount || 0) })),
    ...tolls.map((toll) => ({ ...toll, kind: "toll", delta: -Number(toll.amount || 0) }))
  ].sort((a, b) => a.date - b.date || (a.kind === "boost" ? -1 : 1));
  let balance = startBalance;
  const projected = events.map((event) => {
    const before = balance;
    balance += event.delta;
    return {
      ...event,
      before,
      after: balance
    };
  });
  const maxFuel = Math.max(Number(state.routeFuelTankSize || 0), 1);
  const next = projected[0] || null;
  const currentLevel = clamp((startBalance / maxFuel) * 100, 0, 100);
  const nextLevel = next ? clamp((Math.max(0, next.after) / maxFuel) * 100, 0, 100) : currentLevel;
  return {
    events: projected,
    maxFuel,
    startBalance,
    currentLevel,
    nextLevel,
    nextBalance: next ? next.after : startBalance
  };
}

function applyRouteFuelState(fuel, progress, currentDate) {
  if (!$("routeFuelFill")) return;
  const crossedEvents = fuel.events.filter((event) => event.progress <= progress);
  const balance = crossedEvents.length
    ? crossedEvents[crossedEvents.length - 1].after
    : fuel.startBalance;
  const level = clamp((Math.max(0, balance) / fuel.maxFuel) * 100, 0, 100);
  $("routeFuelLabel").textContent = money(balance);
  if ($("routeFuelDate")) $("routeFuelDate").textContent = formatRouteDate(currentDate);
  $("routeFuelFill").closest(".route-fuel-card")?.style.setProperty("--fuel-level", level.toFixed(2));
  $("routeFuelFill").setAttribute("aria-valuetext", `${Math.round(level)}%`);
  $("routeFuelFill").classList.toggle("route-fuel-low", level < 25);
  $("routeFuelFill").classList.toggle("route-fuel-mid", level >= 25 && level < 55);
  $("routeFuelFill").classList.toggle("route-fuel-high", level >= 55);
}

function startRouteAnimation(fuel, windowStart, horizonDays = ROUTE_HORIZON_DAYS, fuelProblem = null) {
  if (state.routeAnimationFrame) cancelAnimationFrame(state.routeAnimationFrame);
  const routeMap = $("routeMap");
  const routeCar = routeMap?.querySelector(".route-car");
  if (!routeMap || !routeCar) return;
  if (routeMap.clientWidth <= 0) return;
  const duration = 18000;
  const driveWidth = Math.max(260, routeMap.clientWidth - 86);
  const stopProgress = fuelProblem ? clamp(Number(fuelProblem.progress || 0) / 100, 0, 1) : null;
  routeMap.style.setProperty("--route-drive-width", `${driveWidth}px`);
  routeCar.classList.toggle("route-car-stopped", false);

  const tick = (timestamp) => {
    if (!routeCar.dataset.routeStartedAt) routeCar.dataset.routeStartedAt = String(timestamp);
    const startedAt = Number(routeCar.dataset.routeStartedAt || timestamp);
    const progress = ((timestamp - startedAt) % duration) / duration;
    const reachedWarning = stopProgress != null && progress >= stopProgress;
    const displayedProgress = reachedWarning ? stopProgress : progress;
    const routeProgress = displayedProgress * 100;
    const x = driveWidth * displayedProgress;
    const y = Math.sin(displayedProgress * Math.PI) * 18;
    routeCar.style.transform = `translate(${x}px, ${y}px)`;
    routeCar.classList.toggle("route-car-stopped", reachedWarning);
    const currentDate = new Date(windowStart.getTime() + Math.round(displayedProgress * horizonDays) * 86400000);
    applyRouteFuelState(fuel, routeProgress, currentDate);
    if (reachedWarning) return;
    state.routeAnimationFrame = requestAnimationFrame(tick);
  };

  routeCar.dataset.routeStartedAt = "";
  state.routeAnimationFrame = requestAnimationFrame(tick);
}

function renderRoutePlanner(snapshot) {
  if (!$("routeMap")) return;
  const windowStart = routeWindowStart();
  const windowEnd = new Date(windowStart.getTime() + ROUTE_HORIZON_DAYS * 86400000);
  const boosts = buildRouteBoosts(windowStart, ROUTE_HORIZON_DAYS);
  const tolls = buildRouteTolls(snapshot, windowStart, ROUTE_HORIZON_DAYS, routeBalanceAt(windowStart), boosts);
  const fuel = buildRouteFuel(snapshot, tolls, boosts, windowStart);
  if ($("routeStartingBalance")) $("routeStartingBalance").value = state.routeStartingBalance || "";
  if ($("routeTankSize")) $("routeTankSize").value = state.routeFuelTankSize || "";
  if ($("routeWindowLabel")) $("routeWindowLabel").textContent = `${formatRouteDate(windowStart)} to ${formatRouteDate(windowEnd)}`;
  if ($("routeBackButton")) $("routeBackButton").disabled = Number(state.routeOffsetDays || 0) <= 0;
  const nextToll = tolls[0];
  const blockedToll = tolls.find((toll) => toll.status === "blocked");
  const tightToll = tolls.find((toll) => toll.status === "tight");
  const fuelProblem = tolls.find((toll) => toll.shortfall > 0 || toll.balanceAfter < 0);
  const debtMonths = Number(snapshot.debtFreeMonths || 0);
  $("routeDestination").textContent = Number(snapshot.totalDebt || 0) > 0 && debtMonths
    ? `Debt-free in ${debtMonths}m`
    : "Payday checkpoint";
  $("routeSignal").textContent = blockedToll ? "Blocked" : tightToll ? "Tight" : tolls.length ? "Clear" : "No tolls";
  $("routeSignal").className = `game-badge route-signal-${blockedToll ? "blocked" : tightToll ? "tight" : "clear"}`;
  $("nextTollName").textContent = nextToll ? `${nextToll.name} on ${formatRouteDate(nextToll.date)}` : "No dated payments";
  $("nextTollBalance").textContent = nextToll
    ? nextToll.shortfall > 0 ? `${money(nextToll.shortfall)} short` : money(nextToll.balanceBefore)
    : money(snapshot.incomeTotal);
  $("nextTollBalance").classList.toggle("negative", Boolean(nextToll?.shortfall));
  $("routeFuelLabel").textContent = money(fuel.startBalance);
  if ($("routeFuelDate")) $("routeFuelDate").textContent = formatRouteDate(windowStart);
  $("routeFuelFill").closest(".route-fuel-card")?.style.setProperty("--fuel-level", fuel.currentLevel.toFixed(2));
  $("routeFuelFill").setAttribute("aria-valuetext", `${Math.round(fuel.currentLevel)}%`);
  $("routeFuelFill").classList.toggle("route-fuel-low", fuel.currentLevel < 25);
  $("routeFuelFill").classList.toggle("route-fuel-mid", fuel.currentLevel >= 25 && fuel.currentLevel < 55);
  $("routeFuelFill").classList.toggle("route-fuel-high", fuel.currentLevel >= 55);
  $("routeFuelEvents").innerHTML = "";

  const dateMarkers = buildRouteDateMarkers(windowStart, ROUTE_HORIZON_DAYS);
  const dateMarkerHtml = dateMarkers.map((marker) => `
    <span class="route-date-marker ${marker.isMonday ? "route-date-monday" : ""} ${marker.isToday ? "route-date-today" : ""}" style="--route-left:${marker.progress}%">
      ${marker.isMonday || marker.isToday ? `<b>${marker.isToday ? "Today" : formatRouteDate(marker.date)}</b>` : ""}
    </span>
  `).join("");
  const layoutRouteItems = (items, laneCount = 5, minGap = 5) => {
    const laneEnds = Array(laneCount).fill(-Infinity);
    return items.map((item) => {
      let lane = laneEnds.findIndex((end) => item.progress - end >= minGap);
      if (lane < 0) lane = laneEnds.indexOf(Math.min(...laneEnds));
      laneEnds[lane] = item.progress;
      return { ...item, lane };
    });
  };
  const groupedTolls = [...tolls.reduce((groups, toll) => {
    const key = dateKey(toll.date);
    groups.set(key, [...(groups.get(key) || []), toll]);
    return groups;
  }, new Map()).entries()].map(([key, items]) => ({
    id: key,
    date: items[0].date,
    progress: items[0].progress,
    status: items.some((item) => item.status === "blocked") ? "blocked" : items.some((item) => item.status === "tight") ? "tight" : "clear",
    total: items.reduce((sum, item) => sum + Number(item.amount || 0), 0),
    items
  }));
  const renderRouteTollSprite = (toll) => `
    <span class="route-group-item route-kind-${toll.kind} route-${toll.status}" tabindex="0" title="${escapeHtml(toll.name)} - ${money(toll.amount)}">
      <span class="route-event-tooltip">
        <strong>${escapeHtml(toll.name)}</strong>
        <em>${toll.type} - ${money(toll.amount)}</em>
      </span>
      <span class="toll-gate" aria-hidden="true">
        <b>${escapeHtml(routeInitials(toll.name))}</b>
        <small>${compactAmount(toll.amount)}</small>
      </span>
    </span>
  `;
  const markerHtml = layoutRouteItems(groupedTolls, 5, 6).map((group) => `
    <article class="route-marker route-${group.status} ${group.progress < 15 ? "route-marker-near-start" : ""} ${group.progress > 85 ? "route-marker-near-end" : ""}" tabindex="0" style="--route-left:${group.progress}%;--route-hop:${group.lane};--route-group-count:${group.items.length}" title="${formatRouteDate(group.date)}">
      <span class="route-event-line" aria-hidden="true"></span>
      <div class="route-date-group-label">${formatRouteDate(group.date)}</div>
      <div class="route-date-group">
        ${group.items.length > 3 ? `
          <button class="route-group-stack route-${group.status}" type="button" data-route-group="${group.id}" aria-expanded="false" title="${group.items.length} payments - ${money(group.total)}">
            <b>${group.items.length}</b>
            <small>${compactAmount(group.total)}</small>
          </button>
          <div class="route-group-folder" data-route-folder="${group.id}" hidden>
            <header>
              <span>${formatRouteDate(group.date)}</span>
              <strong>${money(group.total)} due</strong>
            </header>
            <div class="route-group-folder-grid">
              ${group.items.map(renderRouteTollSprite).join("")}
            </div>
          </div>
        ` : group.items.map(renderRouteTollSprite).join("")}
      </div>
    </article>
  `).join("");
  const boostHtml = layoutRouteItems(boosts).map((boost) => `
    <article class="route-boost" tabindex="0" style="--route-left:${boost.progress}%;--route-hop:${boost.lane}" title="${escapeHtml(boost.name)} - ${money(boost.amount)}">
      <span class="route-event-line" aria-hidden="true"></span>
      <span class="petrol-station" aria-hidden="true">
        <b>${escapeHtml(routeInitials(boost.name))}</b>
        <small>${compactAmount(boost.amount)}</small>
      </span>
      <div class="route-event-tooltip">
        <strong>${escapeHtml(boost.name)}</strong>
        <em>${formatRouteDate(boost.date)} + ${money(boost.amount)}</em>
      </div>
    </article>
  `).join("");
  $("routeMap").innerHTML = `
    <div class="route-date-rail" aria-hidden="true">${dateMarkerHtml}</div>
    <div class="route-road" aria-hidden="true"></div>
    <div class="route-road route-road-shadow" aria-hidden="true"></div>
    <div class="route-car" aria-hidden="true"><span></span></div>
    <div class="route-start" aria-hidden="true">Start</div>
    <div class="route-finish" aria-hidden="true">Goal</div>
    ${fuelProblem ? `
      <button class="route-fuel-warning" type="button" data-route-fuel-warning>
        <span>Fuel warning</span>
      </button>
      <aside class="route-warning-popover" data-route-warning-popover hidden>
        <header>
          <div>
            <span>Problem area</span>
            <strong>${escapeHtml(fuelProblem.name)}</strong>
          </div>
          <button type="button" data-route-warning-close aria-label="Close fuel warning">x</button>
        </header>
        <dl>
          <div><dt>Due date</dt><dd>${formatRouteDate(fuelProblem.date)}</dd></div>
          <div><dt>Toll amount</dt><dd>${money(fuelProblem.amount)}</dd></div>
          <div><dt>Fuel before</dt><dd>${money(fuelProblem.balanceBefore)}</dd></div>
          <div><dt>Short by</dt><dd>${money(fuelProblem.shortfall)}</dd></div>
        </dl>
        <p>${escapeHtml(fuelProblem.name)} is projected to miss payment because the route balance drops to ${money(fuelProblem.balanceAfter)}.</p>
        <button class="route-mechanic-button" type="button" data-route-mechanic>Speak to mechanic</button>
      </aside>
    ` : ""}
    ${boostHtml}
    ${markerHtml || `<div class="route-empty">Add payment dates to plot toll gates.</div>`}
  `;
  $("routeMap").querySelectorAll("[data-route-group]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const folder = $("routeMap").querySelector(`[data-route-folder="${button.dataset.routeGroup}"]`);
      if (!folder) return;
      const isOpen = !folder.hidden;
      $("routeMap").querySelectorAll("[data-route-folder]").forEach((openFolder) => {
        openFolder.hidden = true;
        openFolder.closest(".route-marker")?.classList.remove("route-marker-folder-open");
      });
      $("routeMap").querySelectorAll("[data-route-group]").forEach((openButton) => {
        openButton.setAttribute("aria-expanded", "false");
      });
      folder.hidden = isOpen;
      folder.closest(".route-marker")?.classList.toggle("route-marker-folder-open", !isOpen);
      button.setAttribute("aria-expanded", String(!isOpen));
    });
  });
  $("routeMap").onclick = (event) => {
    if (event.target.closest(".route-group-folder") || event.target.closest("[data-route-group]")) return;
    if (event.target.closest(".route-warning-popover") || event.target.closest("[data-route-fuel-warning]")) return;
    $("routeMap").querySelectorAll("[data-route-folder]").forEach((folder) => {
      folder.hidden = true;
      folder.closest(".route-marker")?.classList.remove("route-marker-folder-open");
    });
    $("routeMap").querySelectorAll("[data-route-group]").forEach((button) => {
      button.setAttribute("aria-expanded", "false");
    });
  };
  const warningButton = $("routeMap").querySelector("[data-route-fuel-warning]");
  const warningPopover = $("routeMap").querySelector("[data-route-warning-popover]");
  warningButton?.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!warningPopover) return;
    warningPopover.hidden = !warningPopover.hidden;
  });
  $("routeMap").querySelector("[data-route-warning-close]")?.addEventListener("click", () => {
    if (warningPopover) warningPopover.hidden = true;
  });
  $("routeMap").querySelector("[data-route-mechanic]")?.addEventListener("click", async () => {
    if (warningPopover) warningPopover.hidden = true;
    const message = [
      "Fuel warning on the Money Sat Nav.",
      `${fuelProblem.name} (${fuelProblem.type}) is due on ${formatRouteDate(fuelProblem.date)} for ${money(fuelProblem.amount)}.`,
      `Projected fuel before that toll is ${money(fuelProblem.balanceBefore)}, leaving a shortfall of ${money(fuelProblem.shortfall)} and a route balance of ${money(fuelProblem.balanceAfter)} after the toll.`,
      "Please help me fix this situation with practical options."
    ].join(" ");
    await submitChatMessage(message, {
      displayText: `Mechanic, help fix ${fuelProblem.name} on ${formatRouteDate(fuelProblem.date)}.`
    });
  });
  startRouteAnimation(fuel, windowStart, ROUTE_HORIZON_DAYS, fuelProblem);

  const boostCards = boosts.slice(0, 3).map((boost) => `
    <article class="route-toll route-boost-card">
      <div>
        <span>${boost.type} - ${formatRouteDate(boost.date)}</span>
        <strong>${escapeHtml(boost.name)}</strong>
      </div>
      <b>+ ${money(boost.amount)}</b>
    </article>
  `);
  const tollCards = tolls.slice(0, 4).map((toll) => `
      <article class="route-toll route-${toll.status}">
        <div>
          <span>${toll.type} - ${formatRouteDate(toll.date)}</span>
          <strong>${escapeHtml(toll.name)}</strong>
        </div>
        <b>${toll.shortfall > 0 ? `${money(toll.shortfall)} short` : money(toll.amount)}</b>
      </article>
    `);
  $("routeTollList").innerHTML = [...boostCards, ...tollCards].length
    ? [...boostCards, ...tollCards].join("")
    : `<article class="route-toll route-clear">
        <div>
          <span>Route clear</span>
          <strong>No dated tolls or boost points from ${formatRouteDate(windowStart)} to ${formatRouteDate(windowEnd)}</strong>
        </div>
        <b>${money(snapshot.incomeTotal)}</b>
      </article>`;
}

function renderTimeline() {
  if (!$("timelineMonths")) return;
  const months = clamp(Number(state.timeline.months || 0), 0, 60);
  const snapshot = gameSnapshot(state.snapshot || {});
  const forecast = forecastTimeline(snapshot, months);
  const totalDebt = Number(snapshot.totalDebt || 0);
  const debtProgress = totalDebt > 0 ? (forecast.debtCleared / totalDebt) * 100 : 0;

  $("timelineMonths").value = months;
  $("timelineFill").style.width = `${months / 60 * 100}%`;
  $("timelineMonthLabel").textContent = months === 0
    ? "Today"
    : `${months} month${months === 1 ? "" : "s"} ahead, ${forecast.targetDate.toLocaleDateString("en-GB", { month: "short", year: "numeric" })}`;
  $("timelineDebtRemaining").textContent = money(forecast.remainingDebt);
  $("timelineDebtCleared").textContent = money(forecast.debtCleared);
  $("timelineCashKept").textContent = money(forecast.cashKept);
  $("timelineDebtRemaining").classList.toggle("complete", totalDebt > 0 && forecast.remainingDebt <= 0);
  $("timelineFill").style.setProperty("--timeline-debt-progress", `${Math.max(0, Math.min(100, debtProgress))}%`);
}

function setRouteOffset(days) {
  state.routeOffsetDays = Math.max(0, Number(days || 0));
  localStorage.setItem("moneyGuyRouteOffsetDays", String(state.routeOffsetDays));
  renderRoutePlanner(gameSnapshot(state.snapshot || {}));
}

function setMode(mode) {
  state.mode = mode === "game" ? "game" : "serious";
  localStorage.setItem("moneyGuyMode", state.mode);
  document.body.classList.toggle("game-mode", state.mode === "game");
  $("seriousModeButton").classList.toggle("active", state.mode === "serious");
  $("gameModeButton").classList.toggle("active", state.mode === "game");
  if (state.mode === "game" && document.querySelector(".nav-button.active")?.dataset.view === "overview") {
    document.querySelector('[data-view="empire"]').click();
  }
  if (state.mode === "serious" && document.querySelector(".nav-button.active")?.dataset.view === "empire") {
    document.querySelector('[data-view="overview"]').click();
  }
  renderEmpire();
  renderTimeline();
}

const advisorSteps = {
  goal: {
    title: "Main gate",
    prompt: "First, what should this app help you sort out?",
    quick: ["Get bills under control", "Deal with debts", "Work out what I can afford", "Not sure yet"]
  },
  income: {
    title: "Income booth",
    prompt: "Tell me what money comes in. Wages, benefits, pension, side income, anything regular.",
    quick: ["No more income", "I get paid weekly", "Benefits income", "Skip income"]
  },
  expenses: {
    title: "Bills boulevard",
    prompt: "Now add the regular outgoings: rent, council tax, food, utilities, transport, phone, and subscriptions.",
    quick: ["No more bills", "Rent or mortgage", "Utilities", "Skip outgoings"]
  },
  debts: {
    title: "Debt desk",
    prompt: "Any creditors, arrears, loans, overdrafts, cards, or bills you need a payment plan for?",
    quick: ["No debts to add", "Credit card", "Council tax arrears", "Skip debts"]
  },
  review: {
    title: "Plan station",
    prompt: "Have a quick look at what we captured. You can edit anything in the tables below.",
    quick: ["Review overview", "Add more income", "Add more bills", "Add a debt"]
  }
};

const stepOrder = ["goal", "income", "expenses", "debts", "review"];

function isSkipText(text) {
  return /^(no more|skip|none|no debts|that's all|thats all|done|finished)/i.test(String(text || "").trim());
}

function nextAdvisorStep(step) {
  return stepOrder[Math.min(stepOrder.indexOf(step) + 1, stepOrder.length - 1)];
}

function routeGoalToStep(text) {
  const value = String(text || "").toLowerCase();
  if (/\b(debt|creditor|credit card|loan|overdraft|arrears|payment plan|owe|owed)\b/.test(value)) {
    return "debts";
  }
  if (/\b(bill|bills|outgoing|outgoings|expense|expenses|rent|mortgage|council tax|utilities|energy|water|phone|broadband)\b/.test(value)) {
    return "expenses";
  }
  if (/\b(income|wage|salary|paid|pay|benefit|pension|universal credit|pip)\b/.test(value)) {
    return "income";
  }
  return "income";
}

async function refreshAll() {
  const [snapshot, finance, creditors, bills, drafts, audits, radar] = await Promise.all([
    api("/api/snapshot"),
    api("/api/finance"),
    api("/api/creditors"),
    api("/api/bills"),
    api("/api/email-drafts"),
    api("/api/audits"),
    api("/api/savings-radar")
  ]);
  Object.assign(state, {
    snapshot,
    finance: asArrayResponse(finance),
    creditors: asArrayResponse(creditors),
    bills: asArrayResponse(bills),
    drafts: asArrayResponse(drafts),
    audits: asArrayResponse(audits),
    radar
  });
  api("/api/llm-status").then((status) => {
    $("metricLlm").textContent = status.configured ? (status.provider || "Configured") : "Not configured";
    $("metricLlm").title = status.modelPath || status.baseUrl;
  }).catch(() => {
    $("metricLlm").textContent = "Unavailable";
  });
  render();
}

function render() {
  renderSnapshot();
  renderEmpire();
  renderFinance();
  renderDebts();
  renderCreditors();
  renderBills();
  renderDrafts();
  renderAudits();
  renderSavingsRadar();
  renderAdvisor();
  renderRoutePlanner(gameSnapshot(state.snapshot || {}));
  renderTimeline();
}

function renderSnapshot() {
  const snapshot = state.snapshot || {};
  const income = Number(snapshot.incomeTotal || 0);
  const expenses = Number(snapshot.expenseTotal || 0);
  const minimumDebtPayments = Number(snapshot.minimumDebtPayments || 0);
  const totalOutgoings = expenses + minimumDebtPayments;
  const surplus = Number(snapshot.surplus || 0);
  const debt = Number(snapshot.totalDebt || 0);
  const planBudget = Number(snapshot.suggestedPlanBudget || 0);

  $("metricIncome").textContent = money(income);
  $("metricExpenses").textContent = money(totalOutgoings);
  $("metricDebt").textContent = money(debt);
  $("metricPlan").textContent = money(planBudget);
  $("overviewNet").textContent = money(surplus);
  $("overviewNet").classList.toggle("negative", surplus < 0);

  const status = $("overviewStatus");
  status.classList.remove("warning", "danger");
  if (income <= 0) {
    status.textContent = "Needs income";
    status.classList.add("warning");
    $("overviewNetText").textContent = "Add income first so the snapshot can judge affordability properly.";
  } else if (surplus < 0) {
    status.textContent = "Shortfall";
    status.classList.add("danger");
    $("overviewNetText").textContent = `${money(Math.abs(surplus))} needs covering each month before new plans are affordable.`;
  } else if (surplus < income * 0.1) {
    status.textContent = "Tight";
    status.classList.add("warning");
    $("overviewNetText").textContent = "There is money left, but the margin is thin. Keep any payment plan conservative.";
  } else {
    status.textContent = "Workable";
    $("overviewNetText").textContent = `${money(planBudget)} is the current cautious plan budget, keeping some surplus back.`;
  }

  const monthlyRunway = totalOutgoings > 0 && surplus > 0 ? surplus / totalOutgoings : 0;
  $("overviewRunway").textContent = monthlyRunway > 0 ? `${monthlyRunway.toFixed(1)} months` : "No runway yet";
  $("overviewRunwayText").textContent = surplus > 0
    ? `${money(surplus)} left after regular commitments.`
    : "No monthly breathing room showing yet.";
  const debtPressure = income > 0 ? (minimumDebtPayments / income) * 100 : 0;
  $("overviewDebtPressure").textContent = debt > 0 ? `${Math.round(debtPressure)}% of income` : "No debt entered";
  $("overviewDebtPressureText").textContent = debt > 0
    ? `${money(minimumDebtPayments)} in minimum debt payments against ${money(income)} income.`
    : "Add creditor balances to see repayment pressure.";

  const flowTotal = Math.max(income, totalOutgoings, 1);
  const flow = $("incomeShare").parentElement;
  flow.style.setProperty("--income-share", `${Math.max(0.02, income / flowTotal).toFixed(3)}fr`);
  flow.style.setProperty("--outgoing-share", `${Math.max(0, expenses / flowTotal).toFixed(3)}fr`);
  flow.style.setProperty("--debt-share", `${Math.max(0, minimumDebtPayments / flowTotal).toFixed(3)}fr`);

  const months = snapshot.debtFreeMonths;
  if (months) {
    const date = new Date();
    date.setMonth(date.getMonth() + months);
    $("debtFreeDate").textContent = date.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
    $("debtFreeText").textContent = `${months} months at around ${money(snapshot.suggestedPlanBudget)} per month, before interest changes.`;
    $("goalFill").style.width = `${Math.max(5, Math.min(100, 100 - months))}%`;
  } else {
    $("debtFreeDate").textContent = "No projection yet";
    $("debtFreeText").textContent = "Add income, expenses, and creditor balances to calculate a timeline.";
    $("goalFill").style.width = "0";
  }
  renderOverviewRoutePreview(snapshot);
}

function renderOverviewRoutePreview(snapshot) {
  const target = $("overviewRoutePreview");
  if (!target) return;
  const windowStart = startOfLocalDay();
  const windowEnd = new Date(windowStart.getTime() + ROUTE_HORIZON_DAYS * 86400000);
  const boosts = buildRouteBoosts(windowStart, ROUTE_HORIZON_DAYS);
  const tolls = buildRouteTolls(snapshot, windowStart, ROUTE_HORIZON_DAYS, routeBalanceAt(windowStart), boosts);
  const blockedToll = tolls.find((toll) => toll.status === "blocked");
  const tightToll = tolls.find((toll) => toll.status === "tight");
  const nextToll = tolls[0];
  const signal = blockedToll ? "Blocked" : tightToll ? "Tight" : tolls.length ? "Clear" : "No tolls";
  const signalClass = blockedToll ? "blocked" : tightToll ? "tight" : "clear";
  const markerDays = [0, 7, 14, 21, 31].map((day) => {
    const date = new Date(windowStart.getTime() + day * 86400000);
    return { date, day, progress: routeProgressForDate(date, windowStart, ROUTE_HORIZON_DAYS) };
  });
  const miniTolls = tolls.slice(0, 8);
  const miniBoosts = boosts.slice(0, 5);
  const tollHtml = miniTolls.map((toll) => `
    <span class="mini-route-marker mini-route-toll mini-route-${toll.status}" style="--mini-left:${toll.progress}%" title="${escapeHtml(toll.name)} - ${money(toll.amount)}">
      <b>${escapeHtml(routeInitials(toll.name))}</b>
      <small>${compactAmount(toll.amount)}</small>
    </span>
  `).join("");
  const boostHtml = miniBoosts.map((boost) => `
    <span class="mini-route-marker mini-route-boost" style="--mini-left:${boost.progress}%" title="${escapeHtml(boost.name)} + ${money(boost.amount)}">
      <b>${escapeHtml(routeInitials(boost.name))}</b>
      <small>+${compactAmount(boost.amount)}</small>
    </span>
  `).join("");
  target.innerHTML = `
    <div class="mini-route-topline">
      <span class="overview-status-pill mini-route-signal ${signalClass === "clear" ? "" : signalClass === "tight" ? "warning" : "danger"}">${signal}</span>
      <strong>${formatRouteDate(windowStart)} to ${formatRouteDate(windowEnd)}</strong>
      <span>${nextToll ? `${escapeHtml(nextToll.name)} ${nextToll.shortfall > 0 ? `${money(nextToll.shortfall)} short` : money(nextToll.amount)}` : "No dated payments"}</span>
    </div>
    <div class="mini-route-map">
      <div class="mini-route-date-rail" aria-hidden="true">
        ${markerDays.map((marker) => `
          <span class="mini-route-date-marker" style="--mini-left:${marker.progress}%">
            <b>${marker.day === 0 ? "Today" : formatRouteDate(marker.date)}</b>
          </span>
        `).join("")}
      </div>
      <div class="mini-route-road" aria-hidden="true"></div>
      <div class="mini-route-car" aria-hidden="true"><span></span></div>
      ${boostHtml}
      ${tollHtml}
      ${!miniTolls.length && !miniBoosts.length ? `<div class="mini-route-empty">Add payment dates to plot the route.</div>` : ""}
    </div>
    <div class="mini-route-summary">
      <span><b class="income-dot"></b>${miniBoosts.length} income stop${miniBoosts.length === 1 ? "" : "s"}</span>
      <span><b class="outgoing-dot"></b>${miniTolls.length} toll${miniTolls.length === 1 ? "" : "s"}</span>
      <span><b class="debt-dot"></b>${nextToll ? `Next ${formatRouteDate(nextToll.date)}` : "Clear road"}</span>
    </div>
  `;
}

function financeTileClass(entry) {
  if (entry.type === "income") return "income-shop";
  const text = `${entry.category} ${entry.name}`.toLowerCase();
  if (/rent|mortgage|housing/.test(text)) return "house";
  if (/food|grocery/.test(text)) return "food";
  if (/transport|car|fuel|bus|train/.test(text)) return "ride";
  if (/energy|gas|electric|water|utilities/.test(text)) return "utility";
  return "expense-shop";
}

function categorySprite(entry) {
  const text = `${entry.category} ${entry.name}`.toLowerCase();
  if (/local tax|council tax|government|council|tax/.test(text)) return "local-tax";
  if (/utilities|utility|energy|gas|electric|electricity|water|sewer|pump/.test(text)) return "utilities";
  if (/communications|communication|comms|phone|mobile|broadband|internet|wifi|satellite/.test(text)) return "communications";
  if (/entertainment|cinema|movie|film|streaming|netflix|disney|spotify|game|leisure/.test(text)) return "entertainment";
  if (/grocer|grocery|supermarket|food|shopping|tesco|asda|sainsbury|morrisons|aldi|lidl/.test(text)) return "groceries";
  if (/transport|garage|car|fuel|petrol|diesel|bus|train|tram|taxi|uber|parking|mot|insurance/.test(text)) return "transport";
  if (/housing|rent|mortgage|house|home|landlord/.test(text)) return "housing";
  if (/health|hospital|doctor|dentist|medical|medicine|pharmacy|prescription|optician|therapy/.test(text)) return "health";
  return null;
}

function officeSprite(entry) {
  const override = String(entry?.sprite_key || "").trim();
  return OFFICE_SPRITE_KEYS.has(override) ? override : categorySprite(entry);
}

function selectedOfficeSpriteKey() {
  return document.querySelector("input[name='editFinanceSprite']:checked")?.value || "auto";
}

function templateKey(value) {
  return String(value || "").trim().toLowerCase();
}

function builderTemplatesForMap() {
  const usedIncome = new Set(state.finance
    .filter((entry) => entry.type === "income")
    .map((entry) => templateKey(entry.category)));
  const usedExpenses = new Set(state.finance
    .filter((entry) => entry.type === "expense")
    .map((entry) => templateKey(entry.category)));
  const hasDebt = state.creditors.some((creditor) => Number(creditor.balance || 0) > 0);
  return BUILDER_TEMPLATES.filter((template) => {
    if (template.kind === "income") return !usedIncome.has(templateKey(template.category));
    if (template.kind === "expense") return !usedExpenses.has(templateKey(template.category));
    return !hasDebt || !state.creditors.some((creditor) => templateKey(creditor.name).includes(templateKey(template.category)));
  });
}

function builderPaletteCard(template) {
  const kindLabel = template.kind === "income" ? "Income building" : template.kind === "expense" ? "Cost office" : "Debt office";
  return `
    <article class="builder-card builder-${template.kind} builder-sprite-${template.sprite}" draggable="true"
      data-builder-kind="${template.kind}" data-builder-category="${escapeHtml(template.category)}"
      data-builder-name="${escapeHtml(template.name)}" data-builder-sprite="${escapeHtml(template.sprite)}">
      <span class="builder-card-sprite" aria-hidden="true"></span>
      <div>
        <strong>${escapeHtml(template.label)}</strong>
        <span>${kindLabel}</span>
      </div>
      <button type="button" data-builder-add>Add</button>
    </article>
  `;
}

function renderBuilderPalette() {
  if (!$("empireBuildList")) return;
  const templates = builderTemplatesForMap();
  const groups = [
    ["income", "Income buildings"],
    ["expense", "Cost offices"],
    ["debt", "Debt offices"]
  ].map(([kind, label]) => ({
    kind,
    label,
    templates: templates.filter((template) => template.kind === kind)
  }));
  $("empireBuildList").innerHTML = groups.map((group) => `
    <section class="builder-group builder-group-${group.kind}">
      <h4>${group.label}</h4>
      ${group.templates.length
        ? group.templates.map(builderPaletteCard).join("")
        : `<p class="builder-empty">Everything in this set is already on the map.</p>`}
    </section>
  `).join("");
}

function renderOfficeSpritePicker(selected = "auto", type = "expense") {
  if (!$("editFinanceSpriteField")) return;
  const isExpense = type === "expense";
  $("editFinanceSpriteField").hidden = !isExpense;
  if (!isExpense) return;
  const active = OFFICE_SPRITE_KEYS.has(selected) ? selected : "auto";
  $("editFinanceSpriteOptions").innerHTML = OFFICE_SPRITES.map((sprite) => `
    <label class="sprite-choice ${sprite.key === "auto" ? "sprite-choice-auto" : `category-office-${sprite.key}`}">
      <input type="radio" name="editFinanceSprite" value="${sprite.key}" ${sprite.key === active ? "checked" : ""}>
      <span class="sprite-choice-preview" aria-hidden="true"></span>
      <strong>${escapeHtml(sprite.label)}</strong>
    </label>
  `).join("");
}

function renderCostOffice(entry) {
  const sprite = officeSprite(entry);
  if (!sprite) {
    return `
      <article class="cost-office ${financeTileClass(entry)} finance-office" role="button" tabindex="0" data-finance-id="${entry.id}" data-placeable-kind="cost" data-placeable-id="${entry.id}">
        <div>
          <span>${escapeHtml(entry.category)}</span>
          <strong>${escapeHtml(entry.name)}</strong>
        </div>
        <b>${money(entry.amount)}</b>
        <em>${escapeHtml(entry.frequency)} - ${escapeHtml(paymentScheduleLabel(entry))}</em>
      </article>
    `;
  }

  return `
    <article class="cost-office category-office category-office-${sprite}" role="button" tabindex="0" data-finance-id="${entry.id}" data-placeable-kind="cost" data-placeable-id="${entry.id}">
      <span class="category-office-sprite" aria-hidden="true"></span>
      <div class="category-office-label">
        <span>${escapeHtml(entry.category)}</span>
        <strong>${escapeHtml(entry.name)}</strong>
      </div>
      <b>${money(entry.amount)}</b>
      <em>${escapeHtml(entry.frequency)} - ${escapeHtml(paymentScheduleLabel(entry))}</em>
    </article>
  `;
}

function renderEmpire() {
  if (!$("empireBoard")) return;
  const baseSnapshot = gameSnapshot(state.snapshot || {});
  const timelineMonths = clamp(Number(state.timeline.months || 0), 0, 60);
  const projection = simulateDebtProjection(baseSnapshot, timelineMonths);
  const snapshot = projection.snapshot;
  const projectedCreditors = projection.activeCreditors;
  const costs = state.finance.filter((entry) => entry.type === "expense");
  const visibleCosts = costs.slice(0, 10);
  const visibleCostTotal = visibleCosts.reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
  $("empireCoins").textContent = money(snapshot.incomeTotal);
  $("empireCosts").textContent = money(visibleCostTotal);
  $("empirePlanBudget").textContent = money(Math.max(0, snapshot.suggestedPlanBudget || 0));
  $("costOfficeTotal").textContent = money(visibleCostTotal);

  const mood = Number(snapshot.surplus || 0) > 0 ? "Profitable" : Number(snapshot.incomeTotal || 0) > 0 ? "Squeezed" : "Planning";
  $("empireMood").textContent = mood;

  const tiles = [];
  const incomeEntries = state.finance.filter((entry) => entry.type === "income").slice(0, 8);
  const mainPathTop = 356;
  tiles.push(`<div class="park-main-path" aria-hidden="true"></div>`);
  const workerRoutes = [];
  const incomePlacements = [];
  const incomePositionById = new Map();
  incomeEntries.forEach((entry, index) => {
    const muted = isIncomeMuted(entry.id);
    const position = index + 2;
    const column = ((position - 1) % 5) + 1;
    const row = Math.floor((position - 1) / 5) + 1;
    const fallback = {
      x: 102 + (column - 1) * 166,
      y: 54 + (row - 1) * 138 + 104
    };
    const placed = getPlacement("income", entry.id, fallback);
    const left = clamp(placed.x, 54, 860);
    const top = clamp(placed.y, 54, 650);
    incomePlacements.push({ x: left, y: top });
    incomePositionById.set(entry.id, { left, top });
    const roadLeft = left + 48;
    const roadTop = Math.min(top + 48, mainPathTop);
    const height = Math.max(42, Math.abs(mainPathTop - (top + 48)) + 8);
    tiles.push(`<div class="park-path connector" style="--path-left:${roadLeft}px;--path-top:${roadTop}px;--path-height:${height}px" aria-hidden="true"></div>`);
    if (!muted) {
      workerRoutes.push({
        name: entry.name,
        x: left + 8,
        y: top - 20,
        mainY: mainPathTop + 8,
        delay: index * -1.35
      });
    }
  });
  tiles.push(`<div class="park-tile gate"><span>Main gate</span><strong>Map open</strong></div>`);
  incomeEntries.forEach((entry) => {
    const muted = isIncomeMuted(entry.id);
    const position = incomePositionById.get(entry.id) || { left: 102, top: 158 };
    tiles.push(`
      <div class="park-tile ${financeTileClass(entry)} finance-office income-tile placed-tile ${muted ? "income-muted" : ""}" role="button" tabindex="0" data-finance-id="${entry.id}" data-placeable-kind="income" data-placeable-id="${entry.id}" style="--tile-left:${position.left}px;--tile-top:${position.top}px">
        <button class="income-mute-button" type="button" data-income-toggle="${entry.id}" aria-pressed="${muted}" title="${muted ? "Turn income back on for this what-if view" : "Mute this income for a temporary what-if view"}">
          ${muted ? "On" : "Mute"}
        </button>
        <span>Income</span>
        <strong>${escapeHtml(entry.name)}</strong>
        <em>${muted ? `${money(entry.amount)} muted` : money(entry.amount)}</em>
      </div>`);
  });
  if (!state.finance.length && !state.creditors.length) {
    tiles.push(`<div class="park-tile empty-plot"><span>Plot</span><strong>Add your first money item</strong></div>`);
    tiles.push(`<div class="park-tile empty-plot"><span>Plot</span><strong>Build from onboarding</strong></div>`);
  }
  $("empireBoard").innerHTML = tiles.join("");
  const boardMaxX = Math.max(1010, ...incomePlacements.map((item) => item.x + 190));
  const boardMaxY = Math.max(620, ...incomePlacements.map((item) => item.y + 170));
  $("empireBoard").style.width = `${boardMaxX}px`;
  $("empireBoard").style.minHeight = `${boardMaxY}px`;
  $("moneyWorkers").innerHTML = workerRoutes.map((route) => `
    <div class="money-worker" title="Moving ${route.name} income to the offices" style="--worker-x:${route.x}px;--worker-y:${route.y}px;--main-y:${route.mainY}px;--worker-delay:${route.delay}s">
      <span></span>
    </div>
  `).join("");

  const costCards = visibleCosts.map(renderCostOffice);
  const visibleCreditors = projectedCreditors.slice(0, 8);
  const plannedDebtOrder = new Map(
    visibleCreditors
      .filter((creditor) => Number(creditor.minimum_payment || 0) > 0)
      .map((creditor, index) => [creditor.id, index])
  );
  const debtCards = visibleCreditors.map((creditor, index) => {
    const plannedIndex = plannedDebtOrder.get(creditor.id);
    const isPlanned = plannedIndex !== undefined;
    const isBailiffDispatched = !isPlanned && timelineMonths >= 3;
    const fallback = {
      x: 22 + (index % 3) * 172,
      y: 84 + Math.floor(index / 3) * 168
    };
    const placed = getPlacement("debt", creditor.id, fallback);
    const left = clamp(placed.x, 8, 470);
    const top = clamp(placed.y, 60, 650);
    return `
      <article class="cost-office debt-office placed-debt ${isPlanned ? "planned" : "needs-plan"} ${isBailiffDispatched ? "bailiff-dispatched" : ""}" role="button" tabindex="0" data-debt-id="${creditor.id}" data-placeable-kind="debt" data-placeable-id="${creditor.id}" style="--debt-left:${left}px;--debt-top:${top}px;--debt-arrival-delay:${isPlanned ? plannedIndex * -1.2 : 0}s">
        <span class="debt-office-sprite" aria-hidden="true"></span>
        ${!isPlanned && !isBailiffDispatched ? `<span class="bailiff-waiting-sprite" aria-hidden="true"></span>` : ""}
        <div class="debt-office-label">
        <span>${isPlanned ? "Plan active" : isBailiffDispatched ? "Bailiff sent" : "Debt"}</span>
          <strong>${escapeHtml(creditor.name)}</strong>
        </div>
        <b>${money(creditor.balance)}</b>
        <em>${isPlanned ? `${money(creditor.minimum_payment)} - ${paymentScheduleLabel(creditor)}` : isBailiffDispatched ? "Still no plan" : "Click to assign"}</em>
      </article>
    `;
  });
  $("costOfficeList").innerHTML = costCards.length
    ? costCards.join("")
    : `<article class="cost-office empty-office">
        <div>
          <span>Admin</span>
          <strong>No outgoing costs mapped yet</strong>
        </div>
        <b>${money(0)}</b>
        <em>monthly</em>
      </article>`;
  $("debtOfficeList").innerHTML = debtCards.length
    ? debtCards.join("")
    : `<article class="cost-office empty-office">
        <div>
          <span>Debt</span>
          <strong>${state.creditors.length ? "All projected debts cleared" : "No debt offices yet"}</strong>
        </div>
        <b>${money(0)}</b>
        <em>${state.creditors.length ? "timeline" : "minimums"}</em>
      </article>`;
  const debtBounds = [...$("debtOfficeList").querySelectorAll("[data-debt-id]")].map((card) => ({
    x: Number(card.style.getPropertyValue("--debt-left").replace("px", "")) || 0,
    y: Number(card.style.getPropertyValue("--debt-top").replace("px", "")) || 0
  }));
  const debtAreaHeight = Math.max(690, ...debtBounds.map((item) => item.y + 150));
  $("debtOfficeList").style.minHeight = `${debtAreaHeight}px`;
  document.querySelector(".debt-office-yard")?.style.setProperty("--office-height", `${Math.max(850, debtAreaHeight + 112)}px`);
  const bankAfterCosts = Number(snapshot.incomeTotal || 0) - Number(snapshot.expenseTotal || 0);
  const personalAfterDebt = bankAfterCosts - Number(snapshot.minimumDebtPayments || 0);
  $("bankBalance").textContent = money(Math.max(0, bankAfterCosts));
  $("personalBalance").textContent = money(personalAfterDebt);
  $("debtOfficePayments").textContent = money(snapshot.minimumDebtPayments);
  $("personalBalance").classList.toggle("negative", personalAfterDebt < 0);
  const pointInWorld = (element) => {
    let x = 0;
    let y = 0;
    let current = element;
    while (current && current !== $("empireWorld")) {
      x += current.offsetLeft || 0;
      y += current.offsetTop || 0;
      current = current.offsetParent;
    }
    return { x, y };
  };
  const renderDebtPaths = () => {
    const list = $("debtOfficeList");
    const cards = [...list.querySelectorAll("[data-debt-id]")];
    list.querySelector(".debt-path-layer")?.remove();
    if (!cards.length) return;
    const layer = document.createElement("div");
    layer.className = "debt-path-layer";
    list.prepend(layer);
    const roadHeight = 44;
    const halfRoad = roadHeight / 2;
    const roadWidth = 44;
    const halfRoadWidth = roadWidth / 2;
    const listPoint = pointInWorld(list);
    const rows = [...cards.reduce((groups, card) => {
      const rowTop = card.offsetTop;
      const row = [...groups.keys()].find((top) => Math.abs(top - rowTop) < 8);
      const key = row ?? rowTop;
      groups.set(key, [...(groups.get(key) || []), card]);
      return groups;
    }, new Map()).entries()]
      .sort(([a], [b]) => a - b)
      .map(([, rowCards]) => rowCards.sort((a, b) => a.offsetLeft - b.offsetLeft));
    const firstFullRow = rows.reduce((best, row) => row.length > best.length ? row : best, rows[0]);
    const middleGapIndex = Math.max(0, Math.floor(firstFullRow.length / 2) - 1);
    const leftCard = firstFullRow[middleGapIndex];
    const rightCard = firstFullRow[middleGapIndex + 1] || firstFullRow[middleGapIndex];
    const trunkX = rightCard && rightCard !== leftCard
      ? Math.round(leftCard.offsetLeft + leftCard.offsetWidth + (rightCard.offsetLeft - (leftCard.offsetLeft + leftCard.offsetWidth)) / 2 - halfRoadWidth)
      : Math.round(list.clientWidth / 2 - halfRoadWidth);
    const rowRoads = rows.map((rowCards, index) => {
      const rowTop = rowCards[0].offsetTop;
      const rowBottom = rowTop + rowCards[0].offsetHeight;
      const blockIndex = Math.floor(index / 2);
      if (blockIndex % 2 === 1) {
        if (index % 2 === 0) {
          const previousBottom = rows[index - 1]
            ? rows[index - 1][0].offsetTop + rows[index - 1][0].offsetHeight
            : rowTop - 58;
          return Math.round(previousBottom + (rowTop - previousBottom) / 2);
        }
        const blockTop = rows[index - 1][0].offsetTop;
        const previousBottom = rows[index - 2]
          ? rows[index - 2][0].offsetTop + rows[index - 2][0].offsetHeight
          : blockTop - 58;
        return Math.round(previousBottom + (blockTop - previousBottom) / 2);
      }
      if (index % 2 === 0 && index < rows.length - 1) {
        const nextTop = rows[index + 1][0].offsetTop;
        return Math.round(rowBottom + (nextTop - rowBottom) / 2);
      }
      if (index % 2 === 1) {
        return rowTop - Math.round((rowTop - (rows[index - 1][0].offsetTop + rows[index - 1][0].offsetHeight)) / 2);
      }
      return rowBottom + 18;
    });
    const rowSpans = rows.map((rowCards, index) => {
      const left = Math.min(...rowCards.map((card) => card.offsetLeft + card.offsetWidth / 2), trunkX) - halfRoadWidth;
      const right = Math.max(...rowCards.map((card) => card.offsetLeft + card.offsetWidth / 2), trunkX) + halfRoadWidth;
      return { left, top: rowRoads[index] - halfRoad, width: right - left };
    });
    const minY = Math.min(356 - listPoint.y, ...rowRoads) - halfRoad;
    const maxY = Math.max(356 - listPoint.y, ...rowRoads) + halfRoad;
    list.dataset.trunkX = String(trunkX);
    const lines = [
      { x1: -74, y1: 356 - listPoint.y + halfRoad, x2: trunkX + roadWidth, y2: 356 - listPoint.y + halfRoad },
      { x1: trunkX + halfRoadWidth, y1: minY, x2: trunkX + halfRoadWidth, y2: maxY },
      ...rowSpans.map((span) => ({
        x1: span.left,
        y1: span.top + halfRoad,
        x2: span.left + span.width,
        y2: span.top + halfRoad
      }))
    ];
    rows.forEach((rowCards, rowIndex) => {
      rowCards.forEach((card) => {
        const centerX = card.offsetLeft + card.offsetWidth / 2;
        const roadY = rowRoads[rowIndex];
        card.dataset.roadY = String(roadY);
        card.dataset.officeY = String(roadY > card.offsetTop ? card.offsetTop + card.offsetHeight : card.offsetTop);
        const stemTop = Math.min(roadY, card.offsetTop + card.offsetHeight);
        const stemBottom = Math.max(roadY, card.offsetTop);
        lines.push({
          x1: centerX,
          y1: stemTop,
          x2: centerX,
          y2: stemBottom
        });
      });
    });
    const width = Math.max(list.scrollWidth, list.clientWidth, trunkX + roadWidth + 80);
    const height = Math.max(list.scrollHeight, list.clientHeight, maxY + 80);
    const svgLines = (className) => lines.map((line) => `
      <line class="${className}" x1="${line.x1}" y1="${line.y1}" x2="${line.x2}" y2="${line.y2}"></line>
    `).join("");
    layer.innerHTML = `
      <svg class="debt-road-network" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true">
        <g class="debt-road-underlay">${svgLines("debt-road-shadow")}</g>
        <g class="debt-road-surface">${svgLines("debt-road-fill")}</g>
      </svg>
    `;
  };
  renderDebtPaths();
  const plannedDebts = visibleCreditors.filter((creditor) => Number(creditor.minimum_payment || 0) > 0);
  const bankerActors = plannedDebts.map((creditor, index) => {
    const card = document.querySelector(`[data-debt-id="${creditor.id}"]`);
    const cardPoint = card ? pointInWorld(card) : null;
    const listPoint = $("debtOfficeList") ? pointInWorld($("debtOfficeList")) : null;
    const spineX = listPoint ? listPoint.x + Number($("debtOfficeList")?.dataset.trunkX || 0) : 1780;
    const targetX = cardPoint ? cardPoint.x + card.offsetWidth / 2 - 12 : 1900 + (index % 3) * 184;
    const roadY = listPoint && card ? listPoint.y + Number(card.dataset.roadY || 0) - 18 : 354;
    const targetY = cardPoint && card ? listPoint.y + Number(card.dataset.officeY || 0) - 18 : 100 + Math.floor(index / 3) * 98;
    return `
      <div class="banker-worker" title="Banker delivering ${money(creditor.minimum_payment)} plan to ${escapeHtml(creditor.name)}" style="--banker-spine-x:${spineX}px;--banker-road-y:${roadY}px;--banker-target-x:${targetX}px;--banker-target-y:${targetY}px;--banker-delay:${index * -1.2}s">
        <span></span>
      </div>`;
  });
  const unplannedDebts = timelineMonths >= 3
    ? visibleCreditors.filter((creditor) => Number(creditor.minimum_payment || 0) <= 0)
    : [];
  const personalCard = document.querySelector(".personal-card");
  const personalPoint = personalCard ? pointInWorld(personalCard) : null;
  const bailiffActors = unplannedDebts.map((creditor, index) => {
    const card = document.querySelector(`[data-debt-id="${creditor.id}"]`);
    const cardPoint = card ? pointInWorld(card) : null;
    const startX = cardPoint ? cardPoint.x + card.offsetWidth / 2 - 12 : 1900 + (index % 3) * 184;
    const startY = cardPoint ? cardPoint.y + 54 : 180 + Math.floor(index / 3) * 98;
    const endX = personalPoint && personalCard ? personalPoint.x + 18 + (index % 3) * 8 : 620 + (index % 3) * 8;
    const endY = personalPoint && personalCard ? personalPoint.y + personalCard.offsetHeight - 46 : 570;
    return `
      <div class="bailiff-enforcer" title="Bailiff heading from ${escapeHtml(creditor.name)} to personal money" style="--bailiff-start-x:${startX}px;--bailiff-start-y:${startY}px;--bailiff-end-x:${endX}px;--bailiff-end-y:${endY}px;--bailiff-delay:${index * 0.4}s">
        <span class="bailiff-walk-sprite" aria-hidden="true"></span>
        <span class="bailiff-smash-sprite" aria-hidden="true"></span>
      </div>`;
  });
  $("bankerWorkers").innerHTML = [...bankerActors, ...bailiffActors].join("");

  renderBuilderPalette();

  const debt = Number(snapshot.totalDebt || 0);
  const plan = Number(snapshot.suggestedPlanBudget || 0);
  const progress = debt > 0 && plan > 0 ? Math.min(100, Math.max(8, (plan / debt) * 100)) : (Number(snapshot.incomeTotal || 0) ? 35 : 8);
  $("empireQuestFill").style.width = `${progress}%`;
  if (state.creditors.length && debt <= 0) {
    $("empireQuestTitle").textContent = "Debt offices cleared";
    $("empireQuestText").textContent = "This forecast month has no remaining debt offices on the map.";
  } else if (debt > 0 && plan > 0) {
    $("empireQuestTitle").textContent = "Fund the repayment route";
    $("empireQuestText").textContent = `${money(plan)} per month can be aimed at payment plans before interest changes.`;
  } else if (debt > 0) {
    $("empireQuestTitle").textContent = "Power up the surplus forge";
    $("empireQuestText").textContent = "Add or adjust income and outgoings until there is a safe monthly plan budget.";
  } else if (Number(snapshot.incomeTotal || 0) > 0) {
    $("empireQuestTitle").textContent = "Finish the money map";
    $("empireQuestText").textContent = "Add bills and any debts so the map can show the full route.";
  } else {
    $("empireQuestTitle").textContent = "Open the main gate";
    $("empireQuestText").textContent = "Use onboarding to add the first income, bill, or debt.";
  }
  applyMapTransform();
}

function drawCashflow(snapshot) {
  const canvas = $("cashflowChart");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const width = canvas.width;
  const height = canvas.height;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#f8faf9";
  ctx.fillRect(0, 0, width, height);

  const items = [
    ["Income", snapshot.incomeTotal || 0, "#0f766e"],
    ["Bills", snapshot.expenseTotal || 0, "#d97706"],
    ["Debt minimums", snapshot.minimumDebtPayments || 0, "#334155"],
    [Number(snapshot.surplus || 0) < 0 ? "Shortfall" : "Surplus", Math.abs(snapshot.surplus || 0), Number(snapshot.surplus || 0) < 0 ? "#b91c1c" : "#22c55e"]
  ];
  const max = Math.max(...items.map((item) => item[1]), 1);
  const chartTop = 28;
  const chartBottom = 204;
  const chartHeight = chartBottom - chartTop;
  const barWidth = 92;
  const gap = 50;
  const start = 42;

  ctx.strokeStyle = "#dce5e1";
  ctx.lineWidth = 1;
  ctx.font = "12px system-ui";
  ctx.fillStyle = "#7a8580";
  for (let i = 0; i <= 3; i += 1) {
    const y = chartBottom - (chartHeight / 3) * i;
    ctx.beginPath();
    ctx.moveTo(24, y);
    ctx.lineTo(width - 24, y);
    ctx.stroke();
  }

  ctx.font = "700 13px system-ui";
  ctx.textBaseline = "top";
  items.forEach(([label, value, color], index) => {
    const x = start + index * (barWidth + gap);
    const barHeight = Math.max(6, Math.round((value / max) * chartHeight));
    const y = chartBottom - barHeight;
    ctx.fillStyle = "rgba(23, 33, 28, 0.06)";
    ctx.fillRect(x + 8, y + 8, barWidth, barHeight);
    ctx.fillStyle = color;
    ctx.fillRect(x, y, barWidth, barHeight);
    ctx.fillStyle = "#17211c";
    ctx.fillText(label, x, 222);
    ctx.fillStyle = "#5c6761";
    ctx.fillText(money(value).replace("GBP ", "GBP "), x, Math.max(10, y - 24));
  });
}

function renderFinance() {
  $("financeTable").innerHTML = state.finance.length
    ? state.finance.map((entry) => `
      <tr>
        <td>${entry.type}</td>
        <td>${entry.category}</td>
        <td>${entry.name}</td>
        <td>${money(entry.amount)}</td>
        <td>${entry.frequency}</td>
        <td>${paymentScheduleLabel(entry)}</td>
        <td>
          <button onclick="editFinance(${entry.id})">Edit</button>
          <button onclick="deleteFinance(${entry.id})">Delete</button>
        </td>
      </tr>`).join("")
    : rowEmpty(7, "No finance entries yet.");
}

function renderDebts() {
  const snapshot = state.snapshot || {};
  $("debtTotal").textContent = money(snapshot.totalDebt);
  $("debtMinimums").textContent = money(snapshot.minimumDebtPayments);
  $("debtCount").textContent = state.creditors.length;

  $("debtsTable").innerHTML = state.creditors.length
    ? state.creditors.map((creditor) => `
      <tr>
        <td>${creditor.name}</td>
        <td>${creditor.account_reference || ""}</td>
        <td>${money(creditor.balance)}</td>
        <td><strong>${money(creditor.minimum_payment)}</strong></td>
        <td>${paymentScheduleLabel(creditor)}</td>
        <td>${creditor.apr ? `${Number(creditor.apr).toFixed(2)}%` : ""}</td>
        <td>${creditor.status || "active"}</td>
        <td>
          <button onclick="editCreditor(${creditor.id})">Edit</button>
          <button onclick="startManualBill(${creditor.id})">Add bill</button>
          <button onclick="deleteCreditor(${creditor.id})">Delete</button>
        </td>
      </tr>`).join("")
    : rowEmpty(8, "No debts added yet.");
}

function renderCreditors() {
  $("creditorsTable").innerHTML = state.creditors.length
    ? state.creditors.map((creditor) => `
      <tr>
        <td>${creditor.name}</td>
        <td>${creditor.email || ""}</td>
        <td>${creditor.account_reference || ""}</td>
        <td>${money(creditor.balance)}</td>
        <td>${money(creditor.minimum_payment)}</td>
        <td>${paymentScheduleLabel(creditor)}</td>
        <td>
          <button onclick="startManualBill(${creditor.id})">Add</button>
          <button onclick="editCreditor(${creditor.id})">Edit</button>
          <button onclick="deleteCreditor(${creditor.id})">Delete</button>
        </td>
      </tr>`).join("")
    : rowEmpty(7, "No creditors yet.");

  $("draftCreditor").innerHTML = state.creditors.length
    ? state.creditors.map((creditor) => `<option value="${creditor.id}">${creditor.name}</option>`).join("")
    : `<option value="">Add a creditor first</option>`;

  $("manualCreditorSelect").innerHTML = [
    `<option value="">New creditor</option>`,
    ...state.creditors.map((creditor) => `<option value="${creditor.id}">${creditor.name}${creditor.account_reference ? ` - ${creditor.account_reference}` : ""}</option>`)
  ].join("");
}

function renderBills() {
  $("billsTable").innerHTML = state.bills.length
    ? state.bills.map((bill) => `
      <tr>
        <td>${bill.creditor_name || "Unknown"}</td>
        <td>${displayText(bill.file_name)}</td>
        <td>${bill.due_date || ""}</td>
        <td>${bill.amount_due ? money(bill.amount_due) : ""}</td>
        <td>${displayText(bill.reference)}</td>
        <td>
          ${bill.creditor_id ? `<button onclick="editCreditor(${bill.creditor_id})">Edit debt</button>` : ""}
          <button onclick="deleteBill(${bill.id})">Delete</button>
        </td>
      </tr>`).join("")
    : rowEmpty(6, "No bills uploaded yet.");
}

function radarPosition(index, total) {
  const angleDeg = -70 + (index * 300 / Math.max(1, total));
  const angle = angleDeg * Math.PI / 180;
  const radius = 24 + ((index * 17) % 34);
  const sweepDelay = (((angleDeg + 360) % 360) / 360 * 4) + 0.7;
  return {
    x: 50 + Math.cos(angle) * radius,
    y: 50 + Math.sin(angle) * radius,
    sweepDelay
  };
}

function radarStatusLabel(status) {
  return {
    saving_found: "Better price found",
    offers_found: "Offers found",
    no_better_price: "No better price",
    needs_config: "Needs API key",
    needs_bill: "Needs bill",
    watching: "Watching",
    provider_needed: "Provider needed",
    error: "Check failed"
  }[status] || "Watching";
}

function radarCheckTime(category) {
  const checkedAt = category?.latestCheck?.checked_at;
  if (!checkedAt) return "";
  return new Date(`${checkedAt}Z`).toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function renderSavingsRadar() {
  if (!$("radarMarkers")) return;
  const categories = state.radar?.categories || [];
  const totalSaving = categories.reduce((sum, category) => {
    return sum + (category.recommendations || []).reduce((inner, item) => inner + Number(item.annual_saving || 0), 0);
  }, 0);
  const latestChecks = categories
    .map((category) => category.latestCheck?.checked_at)
    .filter(Boolean)
    .sort();
  $("radarProviderStatus").textContent = state.radar?.providers?.switchcraft?.configured ? "Switchcraft ready" : "Switchcraft key needed";
  $("radarAnnualSaving").textContent = money(totalSaving);
  $("radarLastSweep").textContent = latestChecks.length
    ? new Date(`${latestChecks.at(-1)}Z`).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
    : "Not scanned yet";

  $("radarMarkers").innerHTML = categories.map((category, index) => {
    const position = radarPosition(index, categories.length);
    const recommendationCount = (category.recommendations || []).length;
    return `
      <button class="radar-marker ${category.status}" type="button" onclick="openRadarDetail('${category.key}')" style="--marker-x:${position.x}%;--marker-y:${position.y}%;--marker-pulse-delay:${position.sweepDelay}s">
        <span>${recommendationCount || category.monitoredCount || ""}</span>
      </button>
    `;
  }).join("");

  $("radarCategoryList").innerHTML = categories.map((category) => {
    const best = (category.recommendations || [])[0];
    return `
      <button class="radar-category ${category.status}" type="button" onclick="openRadarDetail('${category.key}')">
        <span>
          <strong>${escapeHtml(category.label)}</strong>
          <em>${radarStatusLabel(category.status)}${radarCheckTime(category) ? ` - ${radarCheckTime(category)}` : ""}</em>
        </span>
        <b>${best ? money(best.annual_saving) : money(category.currentMonthly)}</b>
      </button>
    `;
  }).join("");
}

function openRadarDetail(key) {
  const category = (state.radar?.categories || []).find((item) => item.key === key);
  if (!category) return;
  const recommendations = category.recommendations || [];
  $("radarDetailEyebrow").textContent = radarStatusLabel(category.status);
  $("radarDetailTitle").textContent = category.label;
  $("radarDetailBody").innerHTML = `
    <div class="radar-detail-stats">
      <div><span>Current monthly</span><strong>${money(category.currentMonthly)}</strong></div>
      <div><span>Monitored bills</span><strong>${category.monitoredCount}</strong></div>
      <div><span>Source</span><strong>${escapeHtml(category.source)}</strong></div>
    </div>
    ${category.latestCheck?.error ? `<p class="radar-warning">${escapeHtml(category.latestCheck.error)}</p>` : ""}
    ${category.monitoredExpenses?.length ? `
      <div class="radar-mini-list">
        ${category.monitoredExpenses.map((entry) => `<span>${escapeHtml(entry.name)} <b>${money(entry.monthly)}</b></span>`).join("")}
      </div>
    ` : `<p class="radar-warning">Add a ${escapeHtml(category.label.toLowerCase())} outgoing or upload a bill so this marker has something to monitor.</p>`}
    ${recommendations.length ? `
      <div class="radar-offers">
        ${recommendations.map((offer) => `
          <article class="radar-offer">
            <header>
              <div>
                <strong>${escapeHtml(offer.provider_name)}</strong>
                <span>${escapeHtml(offer.plan_name)}</span>
              </div>
              <b>${money(offer.annual_saving)} / year</b>
            </header>
            <dl>
              <div><dt>Estimated monthly</dt><dd>${money(offer.estimated_monthly)}</dd></div>
              <div><dt>Confidence</dt><dd>${escapeHtml(offer.confidence)}</dd></div>
            </dl>
            ${offer.caveats ? `<p>${escapeHtml(offer.caveats)}</p>` : ""}
            <div class="radar-offer-actions">
              ${offer.action_url ? `<a class="primary-button" href="${escapeHtml(offer.action_url)}" target="_blank" rel="noreferrer">View deal</a>` : ""}
              ${offer.source_url ? `<a class="ghost-button" href="${escapeHtml(offer.source_url)}" target="_blank" rel="noreferrer">Source</a>` : ""}
              <button class="ghost-button" type="button" onclick="dismissRadarRecommendation(${offer.id})">Dismiss</button>
            </div>
          </article>
        `).join("")}
      </div>
    ` : `<p class="radar-empty-detail">No better-price recommendation is active for this category yet.</p>`}
    <div class="form-actions">
      <button class="primary-button" type="button" onclick="scanRadarCategory('${category.key}')">Run scan</button>
      <button class="ghost-button" type="button" onclick="closeRadarDetail()">Close</button>
    </div>
  `;
  $("radarDetailModal").classList.remove("hidden");
}

function closeRadarDetail() {
  $("radarDetailModal").classList.add("hidden");
}

async function scanRadarCategory(category) {
  const button = category === "energy" ? $("scanEnergyButton") : null;
  if (button) {
    button.disabled = true;
    button.textContent = "Scanning";
  }
  try {
    const result = await api(`/api/savings-radar/check/${category}`, { method: "POST", body: JSON.stringify({}) });
    state.radar = result.radar;
    renderSavingsRadar();
    if (!$("radarDetailModal").classList.contains("hidden")) openRadarDetail(category);
  } catch (error) {
    alert(error.message);
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "Scan energy";
    }
  }
}

async function dismissRadarRecommendation(id) {
  state.radar = await api(`/api/savings-radar/recommendations/${id}/dismiss`, { method: "POST", body: JSON.stringify({}) });
  renderSavingsRadar();
  closeRadarDetail();
}

function renderDrafts() {
  $("draftList").innerHTML = state.drafts.length
    ? state.drafts.map((draft) => `
      <article class="draft">
        <header>
          <div>
            <strong>${draft.creditor_name}</strong>
            <div>${draft.subject}</div>
          </div>
          <span class="status">${draft.status}</span>
        </header>
        <pre>${draft.body}</pre>
        <div class="draft-actions">
          <button onclick="sendDraft(${draft.id})">Send email</button>
          <span>${draft.creditor_email || "No creditor email saved"}</span>
        </div>
      </article>`).join("")
    : "No email drafts yet.";
}

function renderAudits() {
  $("auditsTable").innerHTML = state.audits.length
    ? state.audits.map((audit) => `
      <tr>
        <td>${audit.audit_month}</td>
        <td>${money(audit.income_total)}</td>
        <td>${money(audit.expense_total)}</td>
        <td>${money(audit.minimum_debt_payments)}</td>
        <td>${money(audit.surplus)}</td>
      </tr>`).join("")
    : rowEmpty(5, "No audits yet.");
}

function renderAdvisor() {
  const step = advisorSteps[state.advisor.step] || advisorSteps.goal;
  $("advisorStageTitle").textContent = step.title;
  $("advisorPrompt").textContent = step.prompt;

  document.querySelectorAll(".setup-stop").forEach((item) => {
    const stepName = item.dataset.stepDot;
    const currentIndex = stepOrder.indexOf(state.advisor.step);
    const itemIndex = stepOrder.indexOf(stepName);
    item.classList.toggle("active", stepName === state.advisor.step);
    item.classList.toggle("done", itemIndex >= 0 && itemIndex < currentIndex);
  });

  $("advisorMessages").innerHTML = "";
  state.advisor.messages.forEach((entry) => {
    const message = document.createElement("div");
    message.className = `advisor-message ${entry.who}`;
    message.textContent = entry.text;
    $("advisorMessages").appendChild(message);
  });
  $("advisorMessages").scrollTop = $("advisorMessages").scrollHeight;

  $("advisorQuickReplies").innerHTML = "";
  step.quick.forEach((label) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", () => handleAdvisorInput(label));
    $("advisorQuickReplies").appendChild(button);
  });

  const snapshot = state.snapshot || {};
  $("capturedGoal").textContent = state.advisor.goal || "Not set";
  $("capturedIncome").textContent = money(snapshot.incomeTotal);
  $("capturedExpenses").textContent = money(snapshot.expenseTotal);
  $("capturedDebts").textContent = money(snapshot.totalDebt);
}

function addAdvisorMessage(text, who = "assistant") {
  state.advisor.messages.push({ text, who });
  renderAdvisor();
}

function setAdvisorStep(step) {
  state.advisor.step = step;
  const next = advisorSteps[step];
  if (next) addAdvisorMessage(next.prompt, "assistant");
  renderAdvisor();
}

function cleanFinanceEntry(entry, forcedType) {
  const amount = Number(entry.amount || 0);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const type = forcedType || (entry.type === "income" ? "income" : "expense");
  const frequency = ["monthly", "weekly", "fortnightly", "four_weekly", "yearly"].includes(entry.frequency)
    ? entry.frequency
    : "monthly";
  return {
    type,
    category: entry.category && !/^other$/i.test(entry.category) ? entry.category : (type === "income" ? "Income" : "General"),
    name: entry.name && !/^other$/i.test(entry.name) ? entry.name : (entry.category && !/^other$/i.test(entry.category) ? entry.category : (type === "income" ? "Income" : "Outgoing")),
    amount,
    frequency,
    payment_schedule: entry.payment_schedule || "unscheduled",
    payment_day: entry.payment_day || null,
    payment_interval_weeks: entry.payment_interval_weeks || null,
    next_payment_date: entry.next_payment_date || null,
    notes: entry.notes || "Added from guided onboarding."
  };
}

function cleanCreditor(entry) {
  const balance = Number(entry.balance || 0);
  const minimum = Number(entry.minimum_payment || entry.minimumPayment || 0);
  if ((!entry.name && balance <= 0) || !Number.isFinite(balance)) return null;
  return {
    name: entry.name || "Creditor",
    email: entry.email || "",
    account_reference: entry.account_reference || entry.accountReference || "",
    balance: Math.max(0, balance),
    minimum_payment: Number.isFinite(minimum) ? Math.max(0, minimum) : 0,
    payment_schedule: entry.payment_schedule || "unscheduled",
    payment_day: entry.payment_day || null,
    payment_interval_weeks: entry.payment_interval_weeks || null,
    next_payment_date: entry.next_payment_date || null,
    apr: entry.apr || "",
    notes: entry.notes || "Added from guided onboarding."
  };
}

async function saveAdvisorExtraction(result) {
  const stage = state.advisor.step;
  const forcedType = stage === "income" ? "income" : stage === "expenses" ? "expense" : null;
  const entries = (result.financeEntries || [])
    .map((entry) => cleanFinanceEntry(entry, forcedType))
    .filter(Boolean);
  const creditors = (result.creditors || [])
    .map(cleanCreditor)
    .filter(Boolean);

  for (const entry of entries) {
    await api("/api/finance", { method: "POST", body: JSON.stringify(entry) });
  }
  for (const creditor of creditors) {
    await api("/api/creditors", { method: "POST", body: JSON.stringify(creditor) });
  }

  if (entries.length || creditors.length) await refreshAll();
  return { entries, creditors };
}

async function handleAdvisorInput(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return;
  $("advisorInput").value = "";
  addAdvisorMessage(text, "user");

  if (state.advisor.step === "goal") {
    state.advisor.goal = text;
    const routedStep = routeGoalToStep(text);
    const routeText = routedStep === "expenses"
      ? "Good. We will start with bills and regular outgoings."
      : routedStep === "debts"
        ? "Good. We will start at the debt desk and handle it carefully."
        : "Good. I will keep that as the aim while we set the numbers up.";
    addAdvisorMessage(routeText, "assistant");
    setAdvisorStep(routedStep);
    return;
  }

  if (state.advisor.step === "review") {
    if (/income/i.test(text)) return setAdvisorStep("income");
    if (/bill|outgoing/i.test(text)) return setAdvisorStep("expenses");
    if (/debt|credit/i.test(text)) return setAdvisorStep("debts");
    document.querySelector('[data-view="overview"]').click();
    return;
  }

  if (isSkipText(text)) {
    setAdvisorStep(nextAdvisorStep(state.advisor.step));
    return;
  }

  addAdvisorMessage("Checking that and putting it in the right place...", "assistant");
  try {
    const result = await api("/api/onboarding-advisor", {
      method: "POST",
      body: JSON.stringify({
        stage: state.advisor.step,
        message: text,
        snapshot: state.snapshot
      })
    });
    const saved = await saveAdvisorExtraction(result);
    const captured = saved.entries.length + saved.creditors.length;
    state.advisor.messages[state.advisor.messages.length - 1].text = captured
      ? result.reply || "Added. Keep going when you are ready."
      : result.reply || "I need an amount or a bit more detail before I can add that.";
    if (captured) {
      state.advisor.messages.push({
        who: "assistant",
        text: state.advisor.step === "debts"
          ? "Add another debt, or tap 'No debts to add' when that desk is clear."
          : "Add another one, or use the quick button when this section is done."
      });
    }
    renderAdvisor();
  } catch (error) {
    state.advisor.messages[state.advisor.messages.length - 1].text = error.message;
    renderAdvisor();
  }
}

function clearFinanceForm() {
  $("financeId").value = "";
  $("financeForm").reset();
  updatePaymentScheduleFields("finance");
}

function clearCreditorForm() {
  $("creditorId").value = "";
  $("creditorForm").reset();
  updatePaymentScheduleFields("creditor");
}

function clearManualBillForm() {
  $("manualSourceCreditor").value = "";
  $("manualBillForm").reset();
  updatePaymentScheduleFields("manual");
  $("manualBillForm").classList.add("hidden");
}

function showOnboardingControl(id) {
  document.querySelector('[data-view="onboarding"]').click();
  requestAnimationFrame(() => {
    const element = $(id);
    element?.scrollIntoView({ behavior: "smooth", block: "center" });
    const focusable = element?.matches?.("input, select, textarea, button")
      ? element
      : element?.querySelector?.("input, select, textarea, button");
    focusable?.focus?.();
  });
}

function fillManualCreditor(creditor) {
  $("manualSourceCreditor").value = creditor?.id || "";
  $("manualCreditorSelect").value = creditor?.id || "";
  $("manualCreditorName").value = creditor?.name || "";
  $("manualCreditorEmail").value = creditor?.email || "";
  $("manualReference").value = "";
  $("manualBalance").value = "";
  $("manualMinimum").value = creditor?.minimum_payment || "";
  setPaymentScheduleFields("manual", creditor || {});
  $("manualAmountDue").value = "";
  $("manualDueDate").value = "";
  $("manualApr").value = creditor?.apr || "";
  $("manualNotes").value = "";
}

function openDebtPlanModal(id) {
  const creditor = state.creditors.find((item) => item.id === id);
  if (!creditor) return;
  $("planCreditorId").value = creditor.id;
  $("planCreditorName").textContent = creditor.name;
  $("planBalance").textContent = money(creditor.balance);
  $("planApr").textContent = creditor.apr ? `${Number(creditor.apr).toFixed(2)}%` : "Not set";
  $("planPayment").value = Number(creditor.minimum_payment || 0) || "";
  setPaymentScheduleFields("plan", creditor);
  $("planHint").textContent = Number(creditor.minimum_payment || 0) > 0
    ? "This debt already has a banker route. Update the plan to change the monthly delivery."
    : "Assign a plan and a banker will carry it from the bank to this debt office.";
  $("debtPlanModal").classList.remove("hidden");
  $("planPayment").focus();
}

function closeDebtPlanModal() {
  $("debtPlanModal").classList.add("hidden");
  $("debtPlanForm").reset();
  updatePaymentScheduleFields("plan");
  $("planCreditorId").value = "";
}

function openFinanceEditModal(id) {
  const entry = state.finance.find((item) => item.id === id);
  if (!entry) return;
  $("editFinanceId").value = entry.id;
  $("editFinanceType").value = entry.type;
  $("editFinanceCategory").value = entry.category;
  $("editFinanceName").value = entry.name;
  $("editFinanceAmount").value = entry.amount;
  $("editFinanceFrequency").value = entry.frequency;
  setPaymentScheduleFields("editFinance", entry);
  renderOfficeSpritePicker(entry.sprite_key || "auto", entry.type);
  $("editFinanceNotes").value = entry.notes || "";
  $("editFinanceEyebrow").textContent = entry.type === "income" ? "Income card" : "Cost office";
  $("editFinanceTitle").textContent = entry.name;
  $("financeEditModal").classList.remove("hidden");
  $("editFinanceName").focus();
}

function closeFinanceEditModal() {
  $("financeEditModal").classList.add("hidden");
  $("financeEditForm").reset();
  updatePaymentScheduleFields("editFinance");
  renderOfficeSpritePicker("auto", "expense");
  $("editFinanceId").value = "";
}

function builderTemplateFromElement(element) {
  if (!element) return null;
  return {
    kind: element.dataset.builderKind,
    category: element.dataset.builderCategory,
    name: element.dataset.builderName,
    sprite: element.dataset.builderSprite
  };
}

function clearBuilderPreview() {
  $("builderDropPreview")?.remove();
  $("builderDropRoad")?.remove();
}

function worldPointFromEvent(event) {
  const viewport = $("empireViewport");
  const world = $("empireWorld");
  const viewportRect = viewport.getBoundingClientRect();
  const zoom = Number(state.map.zoom || 100) / 100;
  return {
    x: clamp((event.clientX - viewportRect.left - world.offsetLeft - state.map.x) / zoom, 40, 980),
    y: clamp((event.clientY - viewportRect.top - world.offsetTop - state.map.y) / zoom, 40, 650)
  };
}

function pointInPlacementParent(event, parent) {
  const rect = parent.getBoundingClientRect();
  const zoom = Number(state.map.zoom || 100) / 100;
  return {
    x: (event.clientX - rect.left) / zoom,
    y: (event.clientY - rect.top) / zoom
  };
}

function startPlacementDrag(event) {
  const target = event.target.closest("[data-placeable-kind]");
  if (!target || event.target.closest("button, input, select, textarea, a")) return;
  if (event.button !== 0) return;
  const kind = target.dataset.placeableKind;
  if (kind !== "income" && kind !== "debt") return;
  const parent = kind === "income" ? $("empireBoard") : $("debtOfficeList");
  const point = pointInPlacementParent(event, parent);
  const current = kind === "income"
    ? {
        x: Number(getComputedStyle(target).getPropertyValue("--tile-left").replace("px", "")) || target.offsetLeft,
        y: Number(getComputedStyle(target).getPropertyValue("--tile-top").replace("px", "")) || target.offsetTop
      }
    : {
        x: Number(getComputedStyle(target).getPropertyValue("--debt-left").replace("px", "")) || target.offsetLeft,
        y: Number(getComputedStyle(target).getPropertyValue("--debt-top").replace("px", "")) || target.offsetTop
      };
  state.placementDrag = {
    kind,
    id: target.dataset.placeableId,
    target,
    parent,
    offsetX: point.x - current.x,
    offsetY: point.y - current.y,
    moved: false
  };
  target.classList.add("dragging-placement");
  target.setPointerCapture?.(event.pointerId);
}

function movePlacementDrag(event) {
  if (!state.placementDrag) return;
  event.preventDefault();
  const drag = state.placementDrag;
  const point = pointInPlacementParent(event, drag.parent);
  const maxX = drag.kind === "income" ? 900 : 480;
  const maxY = drag.kind === "income" ? 700 : 720;
  const next = {
    x: clamp(point.x - drag.offsetX, 8, maxX),
    y: clamp(point.y - drag.offsetY, drag.kind === "income" ? 36 : 54, maxY)
  };
  drag.moved = true;
  if (drag.kind === "income") {
    drag.target.style.setProperty("--tile-left", `${next.x}px`);
    drag.target.style.setProperty("--tile-top", `${next.y}px`);
  } else {
    drag.target.style.setProperty("--debt-left", `${next.x}px`);
    drag.target.style.setProperty("--debt-top", `${next.y}px`);
  }
  drag.next = next;
}

function endPlacementDrag(event) {
  if (!state.placementDrag) return;
  const drag = state.placementDrag;
  drag.target.classList.remove("dragging-placement");
  drag.target.releasePointerCapture?.(event.pointerId);
  if (drag.next) setPlacement(drag.kind, drag.id, drag.next);
  state.placementDrag = null;
  if (drag.moved) {
    state.suppressPlacementClickUntil = Date.now() + 350;
    renderEmpire();
  }
}

function renderBuilderPreview(template, point) {
  clearBuilderPreview();
  const world = $("empireWorld");
  if (!world || !template || !point) return;
  const preview = document.createElement("div");
  preview.id = "builderDropPreview";
  preview.className = `builder-drop-preview builder-${template.kind} builder-sprite-${template.sprite}`;
  preview.style.left = `${point.x}px`;
  preview.style.top = `${point.y}px`;
  preview.innerHTML = `
    <span class="builder-card-sprite" aria-hidden="true"></span>
    <strong>${escapeHtml(template.category)}</strong>
  `;
  const road = document.createElement("span");
  road.id = "builderDropRoad";
  road.className = "builder-drop-road";
  const roadX = point.x + 54;
  const roadTop = Math.min(point.y + 48, 356);
  const roadHeight = Math.max(40, Math.abs(356 - (point.y + 48)));
  road.style.left = `${roadX}px`;
  road.style.top = `${roadTop}px`;
  road.style.height = `${roadHeight}px`;
  world.append(road, preview);
}

function openBuilderModal(template, point = null) {
  if (!template) return;
  if (point) renderBuilderPreview(template, point);
  $("builderKind").value = template.kind;
  $("builderSprite").value = template.sprite || "";
  $("builderCategory").value = template.category || "";
  $("builderName").value = template.name || template.category || "";
  $("builderAmount").value = "";
  $("builderMinimum").value = "";
  $("builderApr").value = "";
  $("builderFrequency").value = "monthly";
  $("builderNotes").value = "";
  setPaymentScheduleFields("builder", {});

  const isDebt = template.kind === "debt";
  $("builderEyebrow").textContent = isDebt ? "Debt office" : template.kind === "income" ? "Income building" : "Cost office";
  $("builderTitle").textContent = `Add ${template.category}`;
  document.querySelectorAll("[data-builder-field='category'], [data-builder-field='frequency'], [data-builder-field='amount']")
    .forEach((field) => field.classList.toggle("hidden", isDebt && field.dataset.builderField !== "amount"));
  $("builderAmount").closest("label").firstChild.textContent = isDebt ? "Balance" : "Amount";
  document.querySelectorAll("[data-builder-field='minimum'], [data-builder-field='apr']")
    .forEach((field) => field.classList.toggle("hidden", !isDebt));
  $("builderModal").classList.remove("hidden");
  $("builderName").focus();
}

function closeBuilderModal(keepPreview = false) {
  $("builderModal").classList.add("hidden");
  $("builderForm").reset();
  updatePaymentScheduleFields("builder");
  if (!keepPreview) clearBuilderPreview();
}

async function saveBuilderItem() {
  const kind = $("builderKind").value;
  if (kind === "debt") {
    await api("/api/creditors", {
      method: "POST",
      body: JSON.stringify({
        name: $("builderName").value,
        email: "",
        account_reference: "",
        balance: $("builderAmount").value,
        minimum_payment: $("builderMinimum").value,
        ...paymentSchedulePayload("builder"),
        apr: $("builderApr").value,
        notes: $("builderNotes").value
      })
    });
  } else {
    await api("/api/finance", {
      method: "POST",
      body: JSON.stringify({
        type: kind,
        category: $("builderCategory").value,
        name: $("builderName").value,
        amount: $("builderAmount").value,
        frequency: $("builderFrequency").value,
        sprite_key: kind === "expense" && OFFICE_SPRITE_KEYS.has($("builderSprite").value) ? $("builderSprite").value : null,
        ...paymentSchedulePayload("builder"),
        notes: $("builderNotes").value
      })
    });
  }
  closeBuilderModal();
  await refreshAll();
}

function handleFinanceOfficeAction(event) {
  if (Date.now() < Number(state.suppressPlacementClickUntil || 0)) return;
  if (event.target.closest("[data-income-toggle]")) return;
  const card = event.target.closest("[data-finance-id]");
  if (!card) return;
  if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  openFinanceEditModal(Number(card.dataset.financeId));
}

async function saveDebtPlan(payment) {
  const id = Number($("planCreditorId").value || 0);
  const creditor = state.creditors.find((item) => item.id === id);
  if (!creditor) return;
  await api(`/api/creditors/${id}`, {
    method: "PUT",
    body: JSON.stringify({
      name: creditor.name,
      email: creditor.email || "",
      phone: creditor.phone || "",
      account_reference: creditor.account_reference || "",
      balance: creditor.balance || 0,
      minimum_payment: Number(payment || 0),
      ...paymentSchedulePayload("plan"),
      apr: creditor.apr || "",
      status: creditor.status || "active",
      notes: creditor.notes || ""
    })
  });
  closeDebtPlanModal();
  await refreshAll();
}

window.editFinance = (id) => {
  const entry = state.finance.find((item) => item.id === id);
  if (!entry) return;
  $("financeId").value = entry.id;
  $("financeType").value = entry.type;
  $("financeCategory").value = entry.category;
  $("financeName").value = entry.name;
  $("financeAmount").value = entry.amount;
  $("financeFrequency").value = entry.frequency;
  setPaymentScheduleFields("finance", entry);
  $("financeNotes").value = entry.notes || "";
  showOnboardingControl("financeForm");
};

window.deleteFinance = async (id) => {
  await api(`/api/finance/${id}`, { method: "DELETE" });
  await refreshAll();
};

window.editCreditor = (id) => {
  const creditor = state.creditors.find((item) => item.id === id);
  if (!creditor) return;
  $("creditorId").value = creditor.id;
  $("creditorName").value = creditor.name;
  $("creditorEmail").value = creditor.email || "";
  $("creditorReference").value = creditor.account_reference || "";
  $("creditorBalance").value = creditor.balance || 0;
  $("creditorMinimum").value = creditor.minimum_payment || 0;
  setPaymentScheduleFields("creditor", creditor);
  $("creditorApr").value = creditor.apr || "";
  showOnboardingControl("creditorForm");
};

window.startManualBill = (id = null) => {
  const creditor = id ? state.creditors.find((item) => item.id === id) : null;
  $("manualBillForm").classList.remove("hidden");
  fillManualCreditor(creditor);
  showOnboardingControl("manualBillForm");
  $("manualReference").focus();
};

window.startDebt = () => {
  clearCreditorForm();
  showOnboardingControl("creditorForm");
  $("creditorName").focus();
};

window.deleteCreditor = async (id) => {
  await api(`/api/creditors/${id}`, { method: "DELETE" });
  await refreshAll();
};

window.deleteBill = async (id) => {
  await api(`/api/bills/${id}`, { method: "DELETE" });
  await refreshAll();
};

window.sendDraft = async (id) => {
  try {
    await api(`/api/email-drafts/${id}/send`, { method: "POST", body: JSON.stringify({}) });
    await refreshAll();
  } catch (error) {
    alert(error.message);
  }
};

document.querySelectorAll(".nav-button").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".nav-button").forEach((item) => item.classList.remove("active"));
    document.querySelectorAll(".view").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    $(button.dataset.view).classList.add("active");
    if (button.dataset.view === "route") {
      requestAnimationFrame(() => renderRoutePlanner(gameSnapshot(state.snapshot || {})));
    }
  });
});

document.querySelectorAll("[data-view-jump]").forEach((button) => {
  button.addEventListener("click", () => {
    if (button.dataset.viewJump === "route" || button.dataset.viewJump === "empire") {
      setMode("game");
    }
    document.querySelector(`.nav-button[data-view="${button.dataset.viewJump}"]`)?.click();
  });
});

document.querySelectorAll("[data-payment-schedule-prefix]").forEach((select) => {
  select.addEventListener("change", () => updatePaymentScheduleFields(select.dataset.paymentSchedulePrefix));
  updatePaymentScheduleFields(select.dataset.paymentSchedulePrefix);
});

$("editFinanceType").addEventListener("change", () => {
  renderOfficeSpritePicker(selectedOfficeSpriteKey(), $("editFinanceType").value);
});

$("routeStartingBalance").addEventListener("input", (event) => {
  state.routeStartingBalance = Math.max(0, Number(event.target.value || 0));
  localStorage.setItem("moneyGuyRouteStartingBalance", String(state.routeStartingBalance));
  renderRoutePlanner(gameSnapshot(state.snapshot || {}));
});
$("routeTankButton").addEventListener("click", () => {
  const panel = $("routeTankPanel");
  const isOpen = !panel.hidden;
  panel.hidden = isOpen;
  $("routeTankButton").setAttribute("aria-expanded", String(!isOpen));
  if (!isOpen) $("routeTankSize")?.focus();
});
$("routeTankSize").addEventListener("input", (event) => {
  state.routeFuelTankSize = Math.max(1, Number(event.target.value || 1));
  localStorage.setItem("moneyGuyRouteFuelTankSize", String(state.routeFuelTankSize));
  renderRoutePlanner(gameSnapshot(state.snapshot || {}));
});
$("routeBackButton").addEventListener("click", () => {
  setRouteOffset(Number(state.routeOffsetDays || 0) - ROUTE_WINDOW_STEP_DAYS);
});
$("routeTodayButton").addEventListener("click", () => {
  setRouteOffset(0);
});
$("routeForwardButton").addEventListener("click", () => {
  setRouteOffset(Number(state.routeOffsetDays || 0) + ROUTE_WINDOW_STEP_DAYS);
});

$("financeForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const id = $("financeId").value;
  const payload = {
    type: $("financeType").value,
    category: $("financeCategory").value,
    name: $("financeName").value,
    amount: $("financeAmount").value,
    frequency: $("financeFrequency").value,
    ...paymentSchedulePayload("finance"),
    notes: $("financeNotes").value
  };
  await api(id ? `/api/finance/${id}` : "/api/finance", {
    method: id ? "PUT" : "POST",
    body: JSON.stringify(payload)
  });
  clearFinanceForm();
  await refreshAll();
});

$("creditorForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const id = $("creditorId").value;
  const payload = {
    name: $("creditorName").value,
    email: $("creditorEmail").value,
    account_reference: $("creditorReference").value,
    balance: $("creditorBalance").value,
    minimum_payment: $("creditorMinimum").value,
    ...paymentSchedulePayload("creditor"),
    apr: $("creditorApr").value
  };
  await api(id ? `/api/creditors/${id}` : "/api/creditors", {
    method: id ? "PUT" : "POST",
    body: JSON.stringify(payload)
  });
  clearCreditorForm();
  await refreshAll();
});

$("manualCreditorSelect").addEventListener("change", () => {
  const id = Number($("manualCreditorSelect").value || 0);
  const creditor = state.creditors.find((item) => item.id === id);
  fillManualCreditor(creditor || null);
});

$("manualBillForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  await api("/api/manual-bills", {
    method: "POST",
    body: JSON.stringify({
      source_creditor_id: $("manualSourceCreditor").value || null,
      creditor_name: $("manualCreditorName").value,
      creditor_email: $("manualCreditorEmail").value,
      account_reference: $("manualReference").value,
      balance: $("manualBalance").value,
      minimum_payment: $("manualMinimum").value,
      ...paymentSchedulePayload("manual"),
      amount_due: $("manualAmountDue").value,
      due_date: $("manualDueDate").value,
      apr: $("manualApr").value,
      notes: $("manualNotes").value
    })
  });
  clearManualBillForm();
  await refreshAll();
});

$("billForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = $("billFile").files[0];
  if (!file) return;
  $("billResult").textContent = "Scanning bill...";
  const data = new FormData();
  data.append("bill", file);
  try {
    const result = await api("/api/bills", { method: "POST", body: data });
    $("billResult").textContent = `Added ${result.creditor.name}. Check creditor details before sending emails.`;
    $("billForm").reset();
    await refreshAll();
  } catch (error) {
    $("billResult").textContent = error.message;
  }
});

$("draftForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  await api("/api/email-drafts", {
    method: "POST",
    body: JSON.stringify({
      creditor_id: $("draftCreditor").value,
      proposed_payment: $("draftPayment").value
    })
  });
  $("draftPayment").value = "";
  await refreshAll();
});

$("empireBoard").addEventListener("click", handleFinanceOfficeAction);
$("empireBoard").addEventListener("keydown", handleFinanceOfficeAction);
$("empireWorld").addEventListener("pointerdown", startPlacementDrag);
$("empireWorld").addEventListener("pointermove", movePlacementDrag);
$("empireWorld").addEventListener("pointerup", endPlacementDrag);
$("empireWorld").addEventListener("pointercancel", endPlacementDrag);
$("empireBoard").addEventListener("click", (event) => {
  const button = event.target.closest("[data-income-toggle]");
  if (!button) return;
  event.preventDefault();
  event.stopPropagation();
  toggleIncomeMute(Number(button.dataset.incomeToggle));
});
$("costOfficeList").addEventListener("click", handleFinanceOfficeAction);
$("costOfficeList").addEventListener("keydown", handleFinanceOfficeAction);

$("debtOfficeList").addEventListener("click", (event) => {
  if (Date.now() < Number(state.suppressPlacementClickUntil || 0)) return;
  const card = event.target.closest("[data-debt-id]");
  if (!card) return;
  openDebtPlanModal(Number(card.dataset.debtId));
});

$("debtOfficeList").addEventListener("keydown", (event) => {
  if (event.key !== "Enter" && event.key !== " ") return;
  const card = event.target.closest("[data-debt-id]");
  if (!card) return;
  event.preventDefault();
  openDebtPlanModal(Number(card.dataset.debtId));
});

$("debtPlanForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  await saveDebtPlan($("planPayment").value);
});

$("financeEditForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const id = $("editFinanceId").value;
  if (!id) return;
  await api(`/api/finance/${id}`, {
    method: "PUT",
    body: JSON.stringify({
      type: $("editFinanceType").value,
      category: $("editFinanceCategory").value,
      name: $("editFinanceName").value,
      amount: $("editFinanceAmount").value,
      frequency: $("editFinanceFrequency").value,
      sprite_key: $("editFinanceType").value === "expense" && OFFICE_SPRITE_KEYS.has(selectedOfficeSpriteKey())
        ? selectedOfficeSpriteKey()
        : null,
      ...paymentSchedulePayload("editFinance"),
      notes: $("editFinanceNotes").value
    })
  });
  closeFinanceEditModal();
  await refreshAll();
});

$("builderPaymentSchedule")?.addEventListener("change", () => updatePaymentScheduleFields("builder"));
$("builderForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  await saveBuilderItem();
});
$("closeBuilderModal")?.addEventListener("click", () => closeBuilderModal());
$("cancelBuilderModal")?.addEventListener("click", () => closeBuilderModal());
$("builderModal")?.addEventListener("click", (event) => {
  if (event.target === $("builderModal")) closeBuilderModal();
});
$("closePlanModal").addEventListener("click", closeDebtPlanModal);
$("debtPlanModal").addEventListener("click", (event) => {
  if (event.target === $("debtPlanModal")) closeDebtPlanModal();
});
$("clearPlanPayment").addEventListener("click", async () => {
  await saveDebtPlan(0);
});
$("closeFinanceModal").addEventListener("click", closeFinanceEditModal);
$("financeEditModal").addEventListener("click", (event) => {
  if (event.target === $("financeEditModal")) closeFinanceEditModal();
});
$("cancelFinanceEdit").addEventListener("click", closeFinanceEditModal);

$("auditButton").addEventListener("click", async () => {
  await api("/api/audits", { method: "POST", body: JSON.stringify({}) });
  await refreshAll();
});

$("advisorForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  await handleAdvisorInput($("advisorInput").value);
});

$("refreshButton").addEventListener("click", refreshAll);
$("empireRefreshButton").addEventListener("click", refreshAll);
$("routeRefreshButton").addEventListener("click", refreshAll);
$("scanEnergyButton")?.addEventListener("click", () => scanRadarCategory("energy"));
$("closeRadarModal")?.addEventListener("click", closeRadarDetail);
$("mapZoom").addEventListener("input", (event) => setMapZoom(event.target.value));
$("zoomOutButton").addEventListener("click", () => setMapZoom(state.map.zoom - 10));
$("zoomInButton").addEventListener("click", () => setMapZoom(state.map.zoom + 10));
$("resetMapButton").addEventListener("click", resetMap);
$("toggleBuildPanel")?.addEventListener("click", () => {
  const panel = document.querySelector(".build-overlay");
  if (!panel) return;
  const collapsed = panel.classList.toggle("collapsed");
  $("toggleBuildPanel").setAttribute("aria-expanded", String(!collapsed));
  $("toggleBuildPanel").textContent = collapsed ? "+" : "-";
});
$("empireBuildList")?.addEventListener("dragstart", (event) => {
  const card = event.target.closest("[data-builder-kind]");
  if (!card) return;
  const template = builderTemplateFromElement(card);
  event.dataTransfer.setData("application/json", JSON.stringify(template));
  event.dataTransfer.effectAllowed = "copy";
});
$("empireBuildList")?.addEventListener("click", (event) => {
  const addButton = event.target.closest("[data-builder-add]");
  if (!addButton) return;
  const card = addButton.closest("[data-builder-kind]");
  const template = builderTemplateFromElement(card);
  openBuilderModal(template, { x: 210, y: 156 });
});
$("empireViewport")?.addEventListener("dragover", (event) => {
  if (!event.dataTransfer.types.includes("application/json")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
});
$("empireViewport")?.addEventListener("drop", (event) => {
  const raw = event.dataTransfer.getData("application/json");
  if (!raw) return;
  event.preventDefault();
  try {
    const template = JSON.parse(raw);
    openBuilderModal(template, worldPointFromEvent(event));
  } catch {
    clearBuilderPreview();
  }
});
$("timelineMonths").addEventListener("input", (event) => setTimelineMonths(event.target.value));
document.querySelectorAll("[data-skip-months]").forEach((button) => {
  button.addEventListener("click", () => setTimelineMonths(button.dataset.skipMonths));
});
$("empireViewport").addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  if (event.target.closest("[data-debt-id], [data-finance-id], button, input, select, textarea, a")) return;
  state.map.dragging = true;
  state.map.startX = event.clientX;
  state.map.startY = event.clientY;
  state.map.originX = state.map.x;
  state.map.originY = state.map.y;
  $("empireViewport").classList.add("dragging");
  $("empireViewport").setPointerCapture(event.pointerId);
});
$("empireViewport").addEventListener("pointermove", (event) => {
  if (!state.map.dragging) return;
  state.map.x = state.map.originX + event.clientX - state.map.startX;
  state.map.y = state.map.originY + event.clientY - state.map.startY;
  applyMapTransform();
});
$("empireViewport").addEventListener("pointerup", (event) => {
  state.map.dragging = false;
  $("empireViewport").classList.remove("dragging");
  if ($("empireViewport").hasPointerCapture(event.pointerId)) {
    $("empireViewport").releasePointerCapture(event.pointerId);
  }
});
$("empireViewport").addEventListener("pointercancel", () => {
  state.map.dragging = false;
  $("empireViewport").classList.remove("dragging");
});
$("empireViewport").addEventListener("wheel", (event) => {
  event.preventDefault();
  setMapZoom(state.map.zoom + (event.deltaY > 0 ? -5 : 5));
}, { passive: false });
$("clearFinanceForm").addEventListener("click", clearFinanceForm);
$("clearCreditorForm").addEventListener("click", clearCreditorForm);
$("showManualBillForm").addEventListener("click", () => window.startManualBill());
$("addDebtButton").addEventListener("click", () => window.startDebt());
$("cancelManualBill").addEventListener("click", clearManualBillForm);

$("chatToggle").addEventListener("click", () => $("chatPanel").classList.add("open"));
$("chatClose").addEventListener("click", () => $("chatPanel").classList.remove("open"));
$("seriousModeButton").addEventListener("click", () => setMode("serious"));
$("gameModeButton").addEventListener("click", () => setMode("game"));

function addMessage(text, who) {
  const message = document.createElement("div");
  message.className = `message ${who}`;
  message.textContent = text;
  $("chatMessages").appendChild(message);
  $("chatMessages").scrollTop = $("chatMessages").scrollHeight;
  return message;
}

function renderAdvisorPlan(plan, target) {
  state.pendingAdvisorPlan = plan;
  const hasActions = Array.isArray(plan.actions) && plan.actions.length;
  target.className = "message assistant action-proposal";
  target.innerHTML = `
    <strong>${escapeHtml(plan.reply || "I found a possible game update.")}</strong>
    ${hasActions ? `
      <dl>
        <div><dt>Personal now</dt><dd>${money(plan.before?.surplus)}</dd></div>
        <div><dt>Personal after</dt><dd>${money(plan.after?.surplus)}</dd></div>
        <div><dt>Extra Personal</dt><dd>${money(plan.personalGain)}</dd></div>
      </dl>
      <ul>${plan.summaries.map((summary) => `<li>${escapeHtml(summary)}</li>`).join("")}</ul>
      <div class="proposal-actions">
        <button type="button" id="applyAdvisorPlan">Apply to game</button>
        <button type="button" id="discardAdvisorPlan">Leave it</button>
      </div>
      <small>Applying updates serious-mode data, redraws game mode, and creates draft creditor emails where payment plans change.</small>
    ` : `<p>No automatic game update is ready from that request.</p>`}
  `;
  $("chatMessages").scrollTop = $("chatMessages").scrollHeight;
}

async function applyAdvisorPlan() {
  const plan = state.pendingAdvisorPlan;
  if (!plan?.actions?.length) return;
  const button = $("applyAdvisorPlan");
  if (button) {
    button.disabled = true;
    button.textContent = "Applying...";
  }
  try {
    const result = await api("/api/advisor-actions/apply", {
      method: "POST",
      body: JSON.stringify({ actions: plan.actions })
    });
    state.pendingAdvisorPlan = null;
    await refreshAll();
    addMessage(`Applied ${result.applied.length} change${result.applied.length === 1 ? "" : "s"} and created ${result.drafts.length} email draft${result.drafts.length === 1 ? "" : "s"}.`, "assistant");
  } catch (error) {
    addMessage(error.message, "assistant");
    if (button) {
      button.disabled = false;
      button.textContent = "Apply to game";
    }
  }
}

async function submitChatMessage(text, options = {}) {
  const message = String(text || "").trim();
  if (!message) return;
  if ($("chatInput")) $("chatInput").value = "";
  $("chatPanel").classList.add("open");
  addMessage(options.displayText || message, "user");
  const pending = addMessage("Thinking...", "assistant");
  try {
    const plan = await api("/api/advisor-actions/plan", { method: "POST", body: JSON.stringify({ message }) });
    if (plan.actions?.length) {
      renderAdvisorPlan(plan, pending);
    } else {
      const response = await api("/api/chat", { method: "POST", body: JSON.stringify({ message }) });
      pending.textContent = response.reply || plan.reply;
    }
  } catch (error) {
    pending.textContent = error.message;
  }
}

$("chatForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  await submitChatMessage($("chatInput").value);
});

$("chatMessages").addEventListener("click", async (event) => {
  if (event.target.id === "applyAdvisorPlan") await applyAdvisorPlan();
  if (event.target.id === "discardAdvisorPlan") {
    state.pendingAdvisorPlan = null;
    event.target.closest(".action-proposal")?.remove();
    addMessage("No changes applied.", "assistant");
  }
});

state.advisor.messages.push({
  who: "assistant",
  text: advisorSteps.goal.prompt
});

setMode(state.mode);
refreshAll().catch((error) => {
  console.error(error);
  alert(error.message);
});
