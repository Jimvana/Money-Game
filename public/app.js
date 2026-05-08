const state = {
  mode: localStorage.getItem("moneyGuyMode") || "serious",
  snapshot: null,
  finance: [],
  creditors: [],
  bills: [],
  drafts: [],
  audits: [],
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
  timeline: {
    months: Number(localStorage.getItem("moneyGuyTimelineMonths") || 0)
  },
  advisor: {
    step: "goal",
    goal: "",
    messages: []
  },
  mutedIncomeIds: JSON.parse(sessionStorage.getItem("moneyGuyMutedIncomeIds") || "[]"),
  pendingAdvisorPlan: null
};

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

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function monthlyAmount(entry) {
  const value = Number(entry?.amount || 0);
  if (entry?.frequency === "weekly") return value * 52 / 12;
  if (entry?.frequency === "fortnightly") return value * 26 / 12;
  if (entry?.frequency === "yearly") return value / 12;
  return value;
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
    minimum_payment: Number(creditor.minimum_payment || 0)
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
  const [snapshot, finance, creditors, bills, drafts, audits] = await Promise.all([
    api("/api/snapshot"),
    api("/api/finance"),
    api("/api/creditors"),
    api("/api/bills"),
    api("/api/email-drafts"),
    api("/api/audits")
  ]);
  Object.assign(state, { snapshot, finance, creditors, bills, drafts, audits });
  api("/api/llm-status").then((status) => {
    $("metricLlm").textContent = status.configured ? `${status.model} (${status.provider})` : "Not configured";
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
  renderAdvisor();
  renderTimeline();
}

function renderSnapshot() {
  const snapshot = state.snapshot || {};
  $("metricIncome").textContent = money(snapshot.incomeTotal);
  $("metricExpenses").textContent = money((snapshot.expenseTotal || 0) + (snapshot.minimumDebtPayments || 0));
  $("metricDebt").textContent = money(snapshot.totalDebt);
  $("metricPlan").textContent = money(snapshot.suggestedPlanBudget);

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
  drawCashflow(snapshot);
}

function empireRank(snapshot) {
  const income = Number(snapshot.incomeTotal || 0);
  const costs = Number(snapshot.expenseTotal || 0) + Number(snapshot.minimumDebtPayments || 0);
  const surplus = Number(snapshot.surplus || 0);
  const debt = Number(snapshot.totalDebt || 0);
  const score = Math.max(0, income + Math.max(0, surplus * 4) - debt * 0.08 - costs * 0.25);
  return Math.max(1, Math.min(10, Math.floor(score / 350) + 1));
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

function renderCostOffice(entry) {
  const sprite = categorySprite(entry);
  if (!sprite) {
    return `
      <article class="cost-office ${financeTileClass(entry)} finance-office" role="button" tabindex="0" data-finance-id="${entry.id}">
        <div>
          <span>${escapeHtml(entry.category)}</span>
          <strong>${escapeHtml(entry.name)}</strong>
        </div>
        <b>${money(entry.amount)}</b>
        <em>${escapeHtml(entry.frequency)}</em>
      </article>
    `;
  }

  return `
    <article class="cost-office category-office category-office-${sprite}" role="button" tabindex="0" data-finance-id="${entry.id}">
      <span class="category-office-sprite" aria-hidden="true"></span>
      <div class="category-office-label">
        <span>${escapeHtml(entry.category)}</span>
        <strong>${escapeHtml(entry.name)}</strong>
      </div>
      <b>${money(entry.amount)}</b>
      <em>${escapeHtml(entry.frequency)}</em>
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
  const rank = empireRank(snapshot);
  const costs = state.finance.filter((entry) => entry.type === "expense");
  const visibleCosts = costs.slice(0, 10);
  const visibleCostTotal = visibleCosts.reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
  $("empireRank").textContent = `Rank ${rank}`;
  $("empireCoins").textContent = money(snapshot.incomeTotal);
  $("empireCosts").textContent = money(visibleCostTotal);
  $("costOfficeTotal").textContent = money(visibleCostTotal);
  $("empireVillains").textContent = projectedCreditors.length;

  const mood = Number(snapshot.surplus || 0) > 0 ? "Profitable" : Number(snapshot.incomeTotal || 0) > 0 ? "Squeezed" : "Planning";
  $("empireMood").textContent = mood;

  const tiles = [];
  const incomeEntries = state.finance.filter((entry) => entry.type === "income").slice(0, 8);
  const mainPathTop = 356;
  tiles.push(`<div class="park-main-path" aria-hidden="true"></div>`);
  const workerRoutes = [];
  incomeEntries.forEach((entry, index) => {
    const muted = isIncomeMuted(entry.id);
    const position = index + 2;
    const column = ((position - 1) % 5) + 1;
    const row = Math.floor((position - 1) / 5) + 1;
    const left = 102 + (column - 1) * 166;
    const top = 54 + (row - 1) * 138 + 104;
    const height = Math.max(42, mainPathTop - top + 8);
    tiles.push(`<div class="park-path connector" style="--path-left:${left}px;--path-top:${top}px;--path-height:${height}px" aria-hidden="true"></div>`);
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
  tiles.push(`<div class="park-tile gate"><span>Main gate</span><strong>Rank ${rank}</strong></div>`);
  incomeEntries.forEach((entry) => {
    const muted = isIncomeMuted(entry.id);
    tiles.push(`
      <div class="park-tile ${financeTileClass(entry)} finance-office income-tile ${muted ? "income-muted" : ""}" role="button" tabindex="0" data-finance-id="${entry.id}">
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
    return `
      <article class="cost-office debt-office ${isPlanned ? "planned" : "needs-plan"} ${isBailiffDispatched ? "bailiff-dispatched" : ""} ${index > 5 ? "debt-block-lower" : ""}" role="button" tabindex="0" data-debt-id="${creditor.id}" style="--debt-arrival-delay:${isPlanned ? plannedIndex * -1.2 : 0}s">
        <span class="debt-office-sprite" aria-hidden="true"></span>
        ${!isPlanned && !isBailiffDispatched ? `<span class="bailiff-waiting-sprite" aria-hidden="true"></span>` : ""}
        <div class="debt-office-label">
        <span>${isPlanned ? "Plan active" : isBailiffDispatched ? "Bailiff sent" : "Debt"}</span>
          <strong>${escapeHtml(creditor.name)}</strong>
        </div>
        <b>${money(creditor.balance)}</b>
        <em>${isPlanned ? `${money(creditor.minimum_payment)} plan` : isBailiffDispatched ? "Still no plan" : "Click to assign"}</em>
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
    const roads = [
      `<span class="debt-road" style="left:-74px;top:${356 - listPoint.y}px;width:${74 + trunkX + roadWidth}px;height:${roadHeight}px"></span>`,
      `<span class="debt-road vertical" style="left:${trunkX}px;top:${minY}px;height:${Math.max(roadHeight, maxY - minY)}px"></span>`,
      ...rowSpans.map((span) => `<span class="debt-road" style="left:${span.left}px;top:${span.top}px;width:${span.width}px;height:${roadHeight}px"></span>`)
    ];
    rows.forEach((rowCards, rowIndex) => {
      rowCards.forEach((card) => {
        const centerX = card.offsetLeft + card.offsetWidth / 2;
        const roadY = rowRoads[rowIndex];
        card.dataset.roadY = String(roadY);
        card.dataset.officeY = String(roadY > card.offsetTop ? card.offsetTop + card.offsetHeight : card.offsetTop);
        const stemTop = Math.min(roadY, card.offsetTop + card.offsetHeight);
        const stemBottom = Math.max(roadY, card.offsetTop);
        roads.push(`<span class="debt-road vertical" style="left:${centerX - halfRoadWidth}px;top:${stemTop}px;height:${Math.max(roadHeight, stemBottom - stemTop)}px"></span>`);
      });
    });
    layer.innerHTML = roads.join("");
  };
  renderDebtPaths();
  const plannedDebts = visibleCreditors.filter((creditor) => Number(creditor.minimum_payment || 0) > 0);
  const bankerActors = plannedDebts.map((creditor, index) => {
    const card = document.querySelector(`[data-debt-id="${creditor.id}"]`);
    const cardPoint = card ? pointInWorld(card) : null;
    const listPoint = $("debtOfficeList") ? pointInWorld($("debtOfficeList")) : null;
    const trunk = $("debtOfficeList")?.querySelector(".debt-road.vertical");
    const spineX = listPoint && trunk ? listPoint.x + trunk.offsetLeft : 1780;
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

  const buildItems = [
    {
      name: Number(snapshot.mutedIncomeTotal || 0) ? "Income kiosk - what-if" : "Income kiosk",
      value: money(snapshot.incomeTotal),
      note: Number(snapshot.mutedIncomeTotal || 0)
        ? `${money(snapshot.mutedIncomeTotal)} temporarily muted. Database income is unchanged.`
        : state.finance.filter((entry) => entry.type === "income").length ? "Your regular money coming in." : "Add wages, benefits, pension, or side income."
    },
    {
      name: "Bills boulevard",
      value: money(snapshot.expenseTotal),
      note: state.finance.filter((entry) => entry.type === "expense").length ? "Every bill becomes a managed attraction." : "Add rent, utilities, food, travel, and subscriptions."
    },
    {
      name: "Debt dungeon",
      value: money(snapshot.totalDebt),
      note: state.creditors.length
        ? projectedCreditors.length
          ? "Only unpaid creditors stay on the forecast map."
          : "All creditor sprites are cleared in this forecast."
        : "Add creditors or arrears to unlock payment-plan quests."
    },
    {
      name: "Surplus forge",
      value: money(Math.max(0, snapshot.surplus || 0)),
      note: "Positive surplus powers upgrades and debt attacks."
    }
  ];
  $("empireBuildList").innerHTML = buildItems.map((item) => `
    <article class="build-card">
      <div>
        <strong>${item.name}</strong>
        <span>${item.note}</span>
      </div>
      <b>${item.value}</b>
    </article>
  `).join("");

  const debt = Number(snapshot.totalDebt || 0);
  const plan = Number(snapshot.suggestedPlanBudget || 0);
  const progress = debt > 0 && plan > 0 ? Math.min(100, Math.max(8, (plan / debt) * 100)) : (Number(snapshot.incomeTotal || 0) ? 35 : 8);
  $("empireQuestFill").style.width = `${progress}%`;
  if (state.creditors.length && debt <= 0) {
    $("empireQuestTitle").textContent = "Debt villains cleared";
    $("empireQuestText").textContent = "This forecast month has no remaining debt offices on the map.";
  } else if (debt > 0 && plan > 0) {
    $("empireQuestTitle").textContent = "Defeat the debt villains";
    $("empireQuestText").textContent = `${money(plan)} per month can be aimed at payment plans before interest changes.`;
  } else if (debt > 0) {
    $("empireQuestTitle").textContent = "Power up the surplus forge";
    $("empireQuestText").textContent = "Add or adjust income and outgoings until there is a safe monthly plan budget.";
  } else if (Number(snapshot.incomeTotal || 0) > 0) {
    $("empireQuestTitle").textContent = "Finish mapping the park";
    $("empireQuestText").textContent = "Add bills and any debts so the empire view can show the full map.";
  } else {
    $("empireQuestTitle").textContent = "Open the main gate";
    $("empireQuestText").textContent = "Use onboarding to add the first income, bill, or debt.";
  }
  applyMapTransform();
}

function drawCashflow(snapshot) {
  const canvas = $("cashflowChart");
  const ctx = canvas.getContext("2d");
  const width = canvas.width;
  const height = canvas.height;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  const items = [
    ["Income", snapshot.incomeTotal || 0, "#0f766e"],
    ["Outgoings", snapshot.expenseTotal || 0, "#9a3412"],
    ["Debt minimums", snapshot.minimumDebtPayments || 0, "#334155"],
    ["Surplus", Math.max(0, snapshot.surplus || 0), "#22c55e"]
  ];
  const max = Math.max(...items.map((item) => item[1]), 1);
  const barWidth = 86;
  const gap = 58;
  const start = 50;

  ctx.font = "15px system-ui";
  items.forEach(([label, value, color], index) => {
    const x = start + index * (barWidth + gap);
    const barHeight = Math.round((value / max) * 170);
    const y = 200 - barHeight;
    ctx.fillStyle = color;
    ctx.fillRect(x, y, barWidth, barHeight);
    ctx.fillStyle = "#17211c";
    ctx.fillText(label, x, 226);
    ctx.fillText(money(value).replace("GBP ", "GBP"), x, Math.max(18, y - 10));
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
        <td>
          <button onclick="editFinance(${entry.id})">Edit</button>
          <button onclick="deleteFinance(${entry.id})">Delete</button>
        </td>
      </tr>`).join("")
    : rowEmpty(6, "No finance entries yet.");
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
        <td>${creditor.apr ? `${Number(creditor.apr).toFixed(2)}%` : ""}</td>
        <td>${creditor.status || "active"}</td>
        <td>
          <button onclick="editCreditor(${creditor.id})">Edit</button>
          <button onclick="startManualBill(${creditor.id})">Add bill</button>
        </td>
      </tr>`).join("")
    : rowEmpty(7, "No debts added yet.");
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
        <td>
          <button onclick="startManualBill(${creditor.id})">Add</button>
          <button onclick="editCreditor(${creditor.id})">Edit</button>
          <button onclick="deleteCreditor(${creditor.id})">Delete</button>
        </td>
      </tr>`).join("")
    : rowEmpty(6, "No creditors yet.");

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
        <td>${bill.file_name}</td>
        <td>${bill.due_date || ""}</td>
        <td>${bill.amount_due ? money(bill.amount_due) : ""}</td>
        <td>${bill.reference || ""}</td>
      </tr>`).join("")
    : rowEmpty(5, "No bills uploaded yet.");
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
  const frequency = ["monthly", "weekly", "fortnightly", "yearly"].includes(entry.frequency)
    ? entry.frequency
    : "monthly";
  return {
    type,
    category: entry.category && !/^other$/i.test(entry.category) ? entry.category : (type === "income" ? "Income" : "General"),
    name: entry.name && !/^other$/i.test(entry.name) ? entry.name : (entry.category && !/^other$/i.test(entry.category) ? entry.category : (type === "income" ? "Income" : "Outgoing")),
    amount,
    frequency,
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
}

function clearCreditorForm() {
  $("creditorId").value = "";
  $("creditorForm").reset();
}

function clearManualBillForm() {
  $("manualSourceCreditor").value = "";
  $("manualBillForm").reset();
  $("manualBillForm").classList.add("hidden");
}

function fillManualCreditor(creditor) {
  $("manualSourceCreditor").value = creditor?.id || "";
  $("manualCreditorSelect").value = creditor?.id || "";
  $("manualCreditorName").value = creditor?.name || "";
  $("manualCreditorEmail").value = creditor?.email || "";
  $("manualReference").value = "";
  $("manualBalance").value = "";
  $("manualMinimum").value = creditor?.minimum_payment || "";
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
  $("planHint").textContent = Number(creditor.minimum_payment || 0) > 0
    ? "This debt already has a banker route. Update the plan to change the monthly delivery."
    : "Assign a plan and a banker will carry it from the bank to this debt office.";
  $("debtPlanModal").classList.remove("hidden");
  $("planPayment").focus();
}

function closeDebtPlanModal() {
  $("debtPlanModal").classList.add("hidden");
  $("debtPlanForm").reset();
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
  $("editFinanceNotes").value = entry.notes || "";
  $("editFinanceEyebrow").textContent = entry.type === "income" ? "Income card" : "Cost office";
  $("editFinanceTitle").textContent = entry.name;
  $("financeEditModal").classList.remove("hidden");
  $("editFinanceName").focus();
}

function closeFinanceEditModal() {
  $("financeEditModal").classList.add("hidden");
  $("financeEditForm").reset();
  $("editFinanceId").value = "";
}

function handleFinanceOfficeAction(event) {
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
  $("financeNotes").value = entry.notes || "";
  document.querySelector('[data-view="onboarding"]').click();
};

window.deleteFinance = async (id) => {
  await api(`/api/finance/${id}`, { method: "DELETE" });
  await refreshAll();
};

window.editCreditor = (id) => {
  const creditor = state.creditors.find((item) => item.id === id);
  if (!creditor) return;
  document.querySelector('[data-view="creditors"]').click();
  $("creditorId").value = creditor.id;
  $("creditorName").value = creditor.name;
  $("creditorEmail").value = creditor.email || "";
  $("creditorReference").value = creditor.account_reference || "";
  $("creditorBalance").value = creditor.balance || 0;
  $("creditorMinimum").value = creditor.minimum_payment || 0;
  $("creditorApr").value = creditor.apr || "";
};

window.startManualBill = (id = null) => {
  const creditor = id ? state.creditors.find((item) => item.id === id) : null;
  document.querySelector('[data-view="creditors"]').click();
  $("manualBillForm").classList.remove("hidden");
  fillManualCreditor(creditor);
  $("manualReference").focus();
};

window.startDebt = () => {
  document.querySelector('[data-view="creditors"]').click();
  clearCreditorForm();
  $("creditorName").focus();
};

window.deleteCreditor = async (id) => {
  await api(`/api/creditors/${id}`, { method: "DELETE" });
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
  });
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
      notes: $("editFinanceNotes").value
    })
  });
  closeFinanceEditModal();
  await refreshAll();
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
$("mapZoom").addEventListener("input", (event) => setMapZoom(event.target.value));
$("zoomOutButton").addEventListener("click", () => setMapZoom(state.map.zoom - 10));
$("zoomInButton").addEventListener("click", () => setMapZoom(state.map.zoom + 10));
$("resetMapButton").addEventListener("click", resetMap);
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

$("chatForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = $("chatInput").value.trim();
  if (!text) return;
  $("chatInput").value = "";
  addMessage(text, "user");
  const pending = addMessage("Thinking...", "assistant");
  try {
    const plan = await api("/api/advisor-actions/plan", { method: "POST", body: JSON.stringify({ message: text }) });
    if (plan.actions?.length) {
      renderAdvisorPlan(plan, pending);
    } else {
      const response = await api("/api/chat", { method: "POST", body: JSON.stringify({ message: text }) });
      pending.textContent = response.reply || plan.reply;
    }
  } catch (error) {
    pending.textContent = error.message;
  }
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
