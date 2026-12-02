const SERVICE_COLORS = {
  "auth-api": "#3f7db7", "payments-api": "#9a6ec1", search: "#d25752",
  notifications: "#d59335", reports: "#637c8c", "media-resize": "#39a18b",
  "web-gateway": "#427d62", ledger: "#a66b55"
};
const METRICS = {
  requests: { caption: "Daily request volume by service." },
  errorRate: { caption: "Daily errors divided by daily requests." },
  p95Ms: { caption: "Daily p95 latency. Missing measurements remain gaps." },
  costUsd: { caption: "Daily valid cost by service, with the selected total overlaid." }
};
const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const percent = new Intl.NumberFormat("en-US", { style: "percent", minimumFractionDigits: 2, maximumFractionDigits: 2 });
let servicesMeta = null;
let payload = null;
let chart = null;
let selectedMetric = "errorRate";
let selectedDetailService = null;
let currentViewState = null;
let stalenessDismissed = false;
let draggedPanel = null;
const panelAnimationTimers = new WeakMap();
const $ = (selector) => document.querySelector(selector);

function applyTheme(theme, persist) {
  const dark = theme === "dark";
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) themeMeta.content = dark ? "#101214" : "#F2F4F2";
  const toggle = $("#theme-toggle");
  if (toggle) {
    toggle.setAttribute("aria-pressed", String(dark));
    toggle.setAttribute("aria-label", "Switch to " + (dark ? "light" : "dark") + " mode");
    $("#theme-label").textContent = dark ? "Light mode" : "Dark mode";
    $("#theme-icon").textContent = dark ? "☀" : "◐";
  }
  if (persist) {
    try { localStorage.setItem("service-health-dashboard-theme", dark ? "dark" : "light"); } catch (_error) { /* Keep this page's chosen theme. */ }
  }
  if (chart && payload) renderChart();
}

function initializeTheme() {
  let saved = null;
  try { saved = localStorage.getItem("service-health-dashboard-theme"); } catch (_error) { /* Fall back to the system preference. */ }
  applyTheme(saved === "light" ? "light" : "dark", false);
}

function escapeHtml(value) {
  const chars = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" };
  return String(value == null ? "" : value).replace(/[&<>"']/g, (char) => chars[char]);
}
function shiftDate(date, amount) {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + amount);
  return value.toISOString().slice(0, 10);
}
function displayDate(date, options) {
  if (!date) return "—";
  return new Date(date + "T00:00:00Z").toLocaleDateString("en-US", Object.assign({ month: "short", day: "numeric" }, options || {}, { timeZone: "UTC" }));
}
function formatNumber(value) { return Number.isFinite(value) ? integer.format(value) : "—"; }
function formatPercent(value) { return Number.isFinite(value) ? percent.format(value) : "—"; }
function formatCost(value, digits) {
  if (!Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits || 0, maximumFractionDigits: digits || 0 }).format(value);
}
function formatRatio(value) { return Number.isFinite(value) ? value.toFixed(1) + "×" : "—"; }
function setBanner(status, title, detail, icon) {
  const banner = $("#status-banner");
  banner.className = "status-banner " + status;
  banner.innerHTML = '<span class="status-icon" aria-hidden="true">' + icon + '</span><div class="status-banner-copy"><div class="status-banner-title">' + title + '</div><p>' + detail + "</p></div>";
}
function toggleLoading(loading) {
  $("#dashboard-content").setAttribute("aria-busy", String(loading));
  $("#error-state").hidden = true;
  $("#apply-filters").disabled = loading;
  $("#apply-filters").textContent = loading ? "Loading…" : "Apply filters";
}
function showError(message) {
  $("#error-message").textContent = message;
  $("#error-state").hidden = false;
  setBanner("status-banner-error", "<strong>Dashboard data unavailable</strong>", escapeHtml("The last refresh did not complete."), "!");
}
async function initialize() {
  try {
    const response = await fetch("/api/services");
    if (!response.ok) throw new Error("Service list returned " + response.status + ".");
    servicesMeta = await response.json();
    const selector = $("#service-filter");
    servicesMeta.services.forEach((service) => {
      const option = document.createElement("option");
      option.value = service;
      option.textContent = service;
      selector.append(option);
    });
    const range = servicesMeta.dateRange;
    if (range) {
      $("#from-date").value = range.from;
      $("#to-date").value = range.to;
      $("#from-date").min = range.from; $("#from-date").max = range.to;
      $("#to-date").min = range.from; $("#to-date").max = range.to;
    }
    const parsed = ViewUrlState.parseViewState(new URLSearchParams(window.location.search), window.location.hash, servicesMeta);
    currentViewState = parsed.state;
    applyViewState(parsed.state);
    showLinkNotice(parsed.rejected.length > 0);
    await loadData();
    scrollToViewSection(parsed.state.section);
  } catch (error) {
    toggleLoading(false);
    showError(error.message || "The API could not be reached.");
  }
}
async function loadData() {
  if (!servicesMeta) return;
  toggleLoading(true);
  try {
    const params = new URLSearchParams();
    if ($("#from-date").value) params.set("from", $("#from-date").value);
    if ($("#to-date").value) params.set("to", $("#to-date").value);
    const response = await fetch("/api/usage?" + params.toString());
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || "Usage API returned " + response.status + ".");
    }
    payload = await response.json();
    toggleLoading(false);
    renderDashboard();
  } catch (error) {
    toggleLoading(false);
    showError(error.message || "The API could not be reached.");
  }
}
function visibleServices() {
  const selected = $("#service-filter").value;
  return selected === "all" ? servicesMeta.services : [selected];
}
function selectedSummaries() {
  const visible = new Set(visibleServices());
  return payload.summary.filter((summary) => visible.has(summary.service));
}
function renderDashboard() {
  if (!payload) return;
  renderFreshness(); renderHealthSummary(); renderMetrics(); renderServiceViews(); renderChart(); renderIssues(); renderDetail();
}
function renderFreshness() {
  const range = servicesMeta.dateRange;
  const today = new Date();
  const todayDate = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");
  const dataAge = ViewUrlState.daysOld(range.to, todayDate);
  const stalenessWarning = $("#staleness-warning");
  stalenessWarning.hidden = dataAge <= 1 || stalenessDismissed;
  $("#staleness-message").textContent = dataAge > 1
    ? "Data is " + dataAge + " days old (last updated " + displayDate(range.to, { month: "short", day: "numeric", year: "numeric" }) + "). Statuses reflect that date, not now."
    : "";
  $("#current-date-range").textContent = ViewUrlState.formatDateRange(payload.filters.from, payload.filters.to);
  $("#data-through").textContent = displayDate(range && range.to, { month: "short", day: "numeric", year: "numeric" });
  $("#page-subtitle").textContent = "What needs attention as of " + displayDate(range && range.to, { month: "short", day: "numeric", year: "numeric" }) + ".";
  $("#dataset-meta").textContent = servicesMeta.cleanedRows + " cleaned rows · " + servicesMeta.dataQualityCount + " data issues";
  const serviceDays = ViewDashboardMetrics.countServiceDays(payload.summary, $("#service-filter").value);
  $("#requests-foot").textContent = serviceDays + " service-days in selected period";
  const selectHint = currentViewState && currentViewState.view === "table"
    ? "Select a row to inspect its daily trend."
    : "Select a service to inspect its daily trend.";
  $("#health-asof").textContent = "Health status as of " + displayDate(range && range.to, { month: "short", day: "numeric", year: "numeric" }) + ", independent of filters. " + selectHint;
}
function renderHealthSummary() {
  const rows = payload.summary.filter((item) => item.health);
  const critical = rows.filter((item) => item.health.status === "critical");
  const degraded = rows.filter((item) => item.health.status === "degraded");
  const unknown = rows.filter((item) => item.health.status === "unknown");
  if (critical.length) {
    const details = critical.map((item) => {
      const since = item.health.sustainedSince ? ", sustained since <strong>" + escapeHtml(displayDate(item.health.sustainedSince)) + "</strong>" : "";
      return "<strong>" + escapeHtml(item.service) + "</strong>: p95 <strong>" + escapeHtml(formatRatio(item.health.p95Ratio)) + "</strong> baseline, errors <strong>" + escapeHtml(formatRatio(item.health.errorRateRatio)) + "</strong> baseline" + since;
    }).join(" · ");
    const names = critical.map((item) => "<strong>" + escapeHtml(item.service) + "</strong>").join(", ");
    setBanner("critical", "<strong>" + critical.length + " critical service" + (critical.length === 1 ? "" : "s") + "</strong>: " + names, details, "!");
  } else if (degraded.length) {
    const names = degraded.map((item) => "<strong>" + escapeHtml(item.service) + "</strong>").join(", ");
    setBanner("degraded", "<strong>" + degraded.length + " degraded service" + (degraded.length === 1 ? "" : "s") + "</strong>: " + names, "A latest daily metric is more than <strong>2×</strong> its own baseline.", "!");
  } else if (unknown.length) {
    const names = unknown.map((item) => "<strong>" + escapeHtml(item.service) + "</strong>").join(", ");
    setBanner("degraded", names + (unknown.length === 1 ? " is" : " are") + " missing the latest daily row", escapeHtml("Check the visible data gap before treating the service as healthy."), "!");
  } else {
    setBanner("healthy", "<strong>All services healthy</strong>", escapeHtml("Latest daily metrics are within each service’s baseline thresholds."), "✓");
  }
}
function renderMetrics() {
  const summaries = selectedSummaries();
  const requests = summaries.reduce((sum, item) => sum + item.requests, 0);
  const errors = summaries.reduce((sum, item) => sum + item.errors, 0);
  const rate = requests ? errors / requests : null;
  const cost = summaries.reduce((sum, item) => sum + item.costUsd, 0);
  const partial = summaries.some((item) => item.costPartial);
  $("#total-requests").textContent = formatNumber(requests);
  $("#overall-error-rate").textContent = formatPercent(rate);
  $("#total-cost").textContent = formatCost(cost) + (partial ? "*" : "");
  $("#cost-foot").textContent = partial ? "Partial: invalid cost values excluded" : "Valid cost values in selected period";
}
function ratioMarkup(ratio, status) {
  if (!Number.isFinite(ratio)) return "";
  const emphatic = status === "critical" || status === "degraded";
  const value = escapeHtml(formatRatio(ratio));
  const tone = status === "critical" ? "ratio-critical" : status === "degraded" ? "ratio-degraded" : "ratio-neutral";
  return '<span class="' + tone + (emphatic ? " ratio-emphasized" : "") + '">↑' + (emphatic ? "<strong>" + value + "</strong>" : value) + "</span>";
}
function serviceStatusColor(service) {
  const summary = payload.summary.find((item) => item.service === service);
  const status = summary && summary.health && summary.health.status;
  if (status === "critical") return "#bd3b3b";
  if (status === "degraded") return "#d59335";
  return "#929da6";
}
function makeSparkline(service) {
  const points = payload.trend.filter((point) => point.service === service && Number.isFinite(point.errorRate));
  if (points.length < 2) return '<span class="coverage-tag">—</span>';
  const values = points.map((point) => point.errorRate);
  const min = Math.min.apply(null, values); const max = Math.max.apply(null, values);
  const width = 92; const height = 24;
  const path = values.map((value, index) => {
    const x = index / (values.length - 1) * width;
    const y = height - 2 - (value - min) / (max - min || 1) * (height - 5);
    return (index ? "L" : "M") + x.toFixed(1) + "," + y.toFixed(1);
  }).join(" ");
  const color = serviceStatusColor(service);
  return '<svg class="sparkline" viewBox="0 0 ' + width + " " + height + '" role="img" aria-label="' + escapeHtml(service) + ' daily error-rate sparkline"><path d="' + path + '" fill="none" stroke="' + color + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
}
function healthBadge(health) {
  const status = health && health.status || "unknown";
  const labels = { healthy: "● Healthy", degraded: "▲ Degraded", critical: "■ Critical", unknown: "— Unknown" };
  if (status === "healthy") return '<span class="health-badge healthy"><span class="health-dot" aria-hidden="true"></span>Healthy</span>';
  const tag = status === "critical" || status === "degraded" ? "strong" : "span";
  return "<" + tag + ' class="health-badge ' + status + '">' + labels[status] + "</" + tag + ">";
}
function serviceSummariesBySeverity() {
  const ranks = { critical: 0, degraded: 1, unknown: 2, healthy: 3 };
  return selectedSummaries().slice().sort((a, b) => {
    const diff = (ranks[a.health && a.health.status] ?? 2) - (ranks[b.health && b.health.status] ?? 2);
    return diff || ((b.health && b.health.errorRateRatio) || 0) - ((a.health && a.health.errorRateRatio) || 0);
  });
}
function renderServiceViews() {
  const summaries = serviceSummariesBySeverity();
  const isCards = !currentViewState || currentViewState.view !== "table";
  const cards = $("#service-cards");
  const table = $(".table-wrap");
  cards.hidden = !isCards;
  table.hidden = isCards;
  $("#service-empty").hidden = summaries.length > 0;
  renderCards(summaries);
  renderTable(summaries);
  document.querySelectorAll("[data-service-view]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.serviceView === (isCards ? "cards" : "table")));
  });
}
function compactNumber(value) {
  return Number.isFinite(value) ? new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(value) : "—";
}
function compactCost(value) {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 1e9) return "$" + (value / 1e9).toFixed(2) + "B";
  if (abs >= 1e6) return "$" + (value / 1e6).toFixed(2) + "M";
  if (abs >= 1e3) return "$" + (value / 1e3).toFixed(1) + "k";
  return formatCost(value, 2);
}
function periodAverageLabel() {
  const from = payload.filters.from;
  const to = payload.filters.to;
  const fullRange = servicesMeta.dateRange && from === servicesMeta.dateRange.from && to === servicesMeta.dateRange.to;
  if (fullRange) {
    const days = Math.floor((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000) + 1;
    return days + "-day avg";
  }
  return ViewUrlState.formatDateRange(from, to) + " avg";
}
function openServiceDetail(service) {
  selectedDetailService = service;
  const next = viewStateFromControls(); next.detail = service;
  updateUrl(next, "push");
  renderDashboard();
  $("#detail-panel").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function renderCards(summaries) {
  const issueCounts = new Map();
  (payload.dataQuality || []).forEach((issue) => issueCounts.set(issue.service, (issueCounts.get(issue.service) || 0) + 1));
  $("#service-cards").innerHTML = summaries.map((summary) => {
    const health = summary.health || {};
    const routing = summary.routing || { team: "Routing unavailable", teamEmail: "" };
    const status = health.status || "unknown";
    const healthyBadge = status === "healthy" ? healthBadge(health) : "";
    const since = status !== "healthy" && health.sustainedSince
      ? '<span class="service-card-since">Sustained since ' + escapeHtml(displayDate(health.sustainedSince)) + "</span>" : "";
    const errorBase = Number.isFinite(health.baselineErrorRate) ? "normal " + formatPercent(health.baselineErrorRate) : "normal unavailable";
    const p95Base = Number.isFinite(health.baselineP95Ms) ? "normal ~" + formatNumber(health.baselineP95Ms) + " ms" : "normal unavailable";
    const latestDate = displayDate(health.latestDate);
    const periodLabel = periodAverageLabel();
    const latestErrorRate = Number.isFinite(health.latestErrorRate) ? formatPercent(health.latestErrorRate) : "—";
    const latestP95 = Number.isFinite(health.latestP95Ms) ? formatNumber(health.latestP95Ms) + " ms" : "—";
    const averageP95 = Number.isFinite(summary.avgDailyP95Ms) ? formatNumber(summary.avgDailyP95Ms) + " ms" : "—";
    const issueCount = issueCounts.get(summary.service) || 0;
    const issueText = issueCount + " data issue" + (issueCount === 1 ? "" : "s");
    const exactRequests = formatNumber(summary.requests) + " requests";
    const exactCost = formatCost(summary.costUsd, 2) + (summary.costPartial ? " (partial)" : "");
    const exactCostPer1k = formatCost(summary.costPer1kRequests, 2) + " per 1,000 requests";
    const selected = selectedDetailService === summary.service;
    return '<article class="service-card service-card--' + escapeHtml(status) + (selected ? " is-selected" : "") + '" role="button" tabindex="0" data-service="' + escapeHtml(summary.service) + '" aria-label="View ' + escapeHtml(summary.service) + ' details" aria-pressed="' + selected + '">' +
      (status === "healthy" ? "" : '<div class="service-card-top"><span>' + healthBadge(health) + "</span>" + since + "</div>") +
      '<div><div class="service-card-title-row"><h3 class="service-card-name">' + escapeHtml(summary.service) + "</h3>" + healthyBadge + '</div><p class="service-card-meta">' + escapeHtml(summary.region || "Region unavailable") + " · " + escapeHtml(routing.team) + "</p></div>" +
      '<div class="service-card-primary">' +
        '<div class="service-card-metric"><span>Error rate · ' + escapeHtml(latestDate) + '</span><strong>' + latestErrorRate + '</strong><small>' + errorBase + " " + ratioMarkup(health.errorRateRatio, status) + "</small><small>" + escapeHtml(periodLabel + " " + formatPercent(summary.errorRate)) + "</small></div>" +
        '<div class="service-card-metric"><span>p95 latency · ' + escapeHtml(latestDate) + '</span><strong>' + latestP95 + '</strong><small>' + p95Base + " " + ratioMarkup(health.p95Ratio, status) + "</small><small>" + escapeHtml(periodLabel + " " + averageP95) + "</small></div>" +
      "</div>" +
      '<div class="service-card-secondary">' +
        '<div><span>Requests</span><strong title="' + escapeHtml(exactRequests) + '">' + compactNumber(summary.requests) + '</strong></div>' +
        '<div><span>Total cost</span><strong title="' + escapeHtml(exactCost) + '">' + compactCost(summary.costUsd) + (summary.costPartial ? "*" : "") + '</strong></div>' +
        '<div><span>Cost / 1k</span><strong title="' + escapeHtml(exactCostPer1k) + '">' + formatCost(summary.costPer1kRequests, 2) + "</strong></div>" +
      "</div>" +
      '<div class="service-card-sparkline">' + makeSparkline(summary.service) + "</div>" +
      '<div class="service-card-footer"><span' + (issueCount ? ' class="service-card-issues"' : "") + '>' + (issueCount ? escapeHtml(issueText) : "No data issues") + '</span><span class="service-card-email">' + escapeHtml(routing.teamEmail || "Team email unavailable") + "</span></div>" +
    "</article>";
  }).join("");
  $("#service-cards").querySelectorAll(".service-card[data-service]").forEach((card) => {
    card.addEventListener("click", () => openServiceDetail(card.dataset.service));
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openServiceDetail(card.dataset.service); }
    });
  });
}
function renderTable(summaries) {
  summaries = summaries || serviceSummariesBySeverity();
  const tbody = $("#service-rows");
  tbody.innerHTML = summaries.map((summary) => {
    const health = summary.health || {};
    const routing = summary.routing || { team: "Routing unavailable", teamEmail: "" };
    const selected = selectedDetailService === summary.service;
    const periodLabel = periodAverageLabel();
    const latestDate = displayDate(health.latestDate);
    const latestErrorRate = Number.isFinite(health.latestErrorRate) ? formatPercent(health.latestErrorRate) : "—";
    const latestP95 = Number.isFinite(health.latestP95Ms) ? formatNumber(health.latestP95Ms) + " ms" : "—";
    const periodErrorRate = formatPercent(summary.errorRate);
    const periodP95 = Number.isFinite(summary.avgDailyP95Ms) ? formatNumber(summary.avgDailyP95Ms) + " ms" : "—";
    const p95Base = Number.isFinite(health.baselineP95Ms) ? "normal ~" + formatNumber(health.baselineP95Ms) + " ms" : "baseline unavailable";
    const errorBase = Number.isFinite(health.baselineErrorRate) ? "normal " + formatPercent(health.baselineErrorRate) : "baseline unavailable";
    return '<tr data-service="' + escapeHtml(summary.service) + '" tabindex="0" aria-selected="' + selected + '" aria-label="View ' + escapeHtml(summary.service) + ' details">' +
      "<td>" + healthBadge(health) + "</td>" +
      '<td><div><strong class="service-name">' + escapeHtml(summary.service) + '</strong></div><div class="service-region">' + escapeHtml(summary.region || "Region unavailable") + '</div><div class="service-region">' + escapeHtml(routing.team) + (routing.teamEmail ? " · " + escapeHtml(routing.teamEmail) : "") + "</div></td>" +
      '<td class="numeric">' + formatNumber(summary.requests) + "</td>" +
      '<td class="numeric"><span class="latest-date-label">Latest · ' + escapeHtml(latestDate) + "</span><strong>" + latestErrorRate + '</strong><span class="baseline-line">' + errorBase + " " + ratioMarkup(health.errorRateRatio, health.status) + '</span><span class="baseline-line">' + escapeHtml(periodLabel + " " + periodErrorRate) + "</span></td>" +
      '<td class="numeric"><span class="latest-date-label">Latest · ' + escapeHtml(latestDate) + "</span><strong>" + latestP95 + '</strong><span class="baseline-line">' + p95Base + " " + ratioMarkup(health.p95Ratio, health.status) + '</span><span class="baseline-line">' + escapeHtml(periodLabel + " " + periodP95) + "</span></td>" +
      '<td class="numeric">' + formatCost(summary.costUsd) + (summary.costPartial ? "*" : "") + "</td>" +
      '<td class="numeric">' + formatCost(summary.costPer1kRequests, 2) + "</td>" +
      "<td>" + makeSparkline(summary.service) + "</td></tr>";
  }).join("");
  tbody.querySelectorAll("tr[data-service]").forEach((row) => {
    row.addEventListener("click", () => openServiceDetail(row.dataset.service));
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openServiceDetail(row.dataset.service); }
    });
  });
}
function chartDates() {
  const from = $("#from-date").value || payload.filters.from;
  const to = $("#to-date").value || payload.filters.to;
  if (!from || !to || from > to) return [];
  const dates = [];
  for (let date = from; date <= to; date = shiftDate(date, 1)) dates.push(date);
  return dates;
}
function axisFormatter(value) {
  if (selectedMetric === "errorRate") return (value * 100).toFixed(value < .01 ? 2 : 1) + "%";
  if (selectedMetric === "p95Ms") return integer.format(value) + " ms";
  if (selectedMetric === "costUsd") return formatCost(value);
  return value >= 1000 ? (value / 1000).toFixed(value >= 10000 ? 0 : 1) + "k" : integer.format(value);
}
function cssColor(name, fallback) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}
function valueFor(point) {
  if (!point) return null;
  const value = point[selectedMetric];
  return Number.isFinite(value) ? value : null;
}
const anomalyBandPlugin = {
  id: "anomalyBands",
  beforeDatasetsDraw(instance, args, options) {
    if (!options || !instance.chartArea) return;
    const ctx = instance.ctx; const area = instance.chartArea; const x = instance.scales.x;
    const labels = instance.data.labels;
    ctx.save();
    (options.ranges || []).forEach((range) => {
      const first = labels.indexOf(range.startDate); const last = labels.indexOf(range.endDate);
      if (first < 0 || last < 0) return;
      const step = labels.length > 1 ? Math.abs(x.getPixelForValue(1) - x.getPixelForValue(0)) : 10;
      const left = Math.max(x.getPixelForValue(first) - step / 2, area.left);
      const right = Math.min(x.getPixelForValue(last) + step / 2, area.right);
      ctx.fillStyle = "rgba(189,59,59,.075)";
      ctx.fillRect(left, area.top, Math.max(0, right - left), area.bottom - area.top);
    });
    (options.incompleteDates || []).forEach((date) => {
      const index = labels.indexOf(date);
      if (index < 0) return;
      const center = x.getPixelForValue(index);
      ctx.fillStyle = "rgba(213,147,53,.13)";
      ctx.fillRect(center - 3, area.top, 6, area.bottom - area.top);
    });
    ctx.restore();
  }
};
function renderChart() {
  if (!payload) return;
  if (!window.Chart) {
    $("#chart-caption").textContent = "Chart library unavailable. Reload the page to retry.";
    return;
  }
  const dates = chartDates();
  const visible = new Set(visibleServices());
  const rows = payload.trend.filter((point) => visible.has(point.service));
  const chosen = selectedDetailService || $("#service-filter").value;
  const serviceList = chosen === "all" ? visibleServices() : [chosen];
  const maps = new Map(serviceList.map((service) => [service, new Map()]));
  rows.forEach((point) => { if (maps.has(point.service)) maps.get(point.service).set(point.date, point); });
  const anyServiceInTrouble = payload.summary.some((item) => ["critical", "degraded"].includes(item.health && item.health.status));
  const datasets = serviceList.map((service) => {
    const singleHealthyView = serviceList.length === 1 && !anyServiceInTrouble && payload.summary.find((item) => item.service === service)?.health?.status === "healthy";
    const color = singleHealthyView ? cssColor("--mint-bright", "#6EFCD9") : serviceStatusColor(service);
    return {
      label: service,
      data: dates.map((date) => valueFor(maps.get(service).get(date))),
      borderColor: color,
      backgroundColor: color,
      borderWidth: 2, pointRadius: selectedMetric === "costUsd" ? 2 : 0, pointHoverRadius: 4,
      tension: .22, spanGaps: false
    };
  });
  if (selectedMetric === "costUsd" && chosen === "all") {
    const incomplete = new Set();
    const totals = dates.map((date) => {
      const daily = rows.filter((point) => point.date === date);
      if (!daily.length) return null;
      if (daily.some((point) => !Number.isFinite(point.costUsd))) incomplete.add(date);
      const valid = daily.map((point) => point.costUsd).filter(Number.isFinite);
      return valid.length ? valid.reduce((sum, value) => sum + value, 0) : null;
    });
    const totalColor = cssColor("--chart-total", "#24394c");
    datasets.push({
      label: "All services total", data: totals, borderColor: totalColor, backgroundColor: totalColor,
      borderWidth: 2.6, pointRadius: (context) => incomplete.has(dates[context.dataIndex]) ? 6 : 2.5,
      pointHoverRadius: 7, pointStyle: (context) => incomplete.has(dates[context.dataIndex]) ? "triangle" : "circle",
      pointBackgroundColor: (context) => incomplete.has(dates[context.dataIndex]) ? "#d59335" : totalColor,
      pointBorderColor: "#fff", tension: .2, spanGaps: false, incompleteDates: incomplete
    });
  }
  const anomalies = (payload.anomalies || []).filter((item) => serviceList.includes(item.service));
  $("#trend-context").textContent = selectedDetailService ? selectedDetailService + " · selected date range" : chosen === "all" ? "All services · selected date range" : chosen + " · selected date range";
  $("#chart-caption").textContent = METRICS[selectedMetric].caption;
  const invalidCostDates = [...new Set(rows.filter((point) => !Number.isFinite(point.costUsd)).map((point) => point.date))].sort();
  $("#chart-footnote").textContent = selectedMetric === "costUsd"
    ? invalidCostDates.length ? "▲ Incomplete cost on " + invalidCostDates.map((date) => displayDate(date)).join(", ") + "; excluded values are not shown as real dips." : "No invalid cost values in this range. Cost totals use valid values only."
    : "A missing point is a data gap, not zero usage. Red shading marks a sustained service-specific anomaly.";
  if (chart) chart.destroy();
  const chartText = cssColor("--chart-text", "#89949d");
  const chartGrid = cssColor("--chart-grid", "#edf0f2");
  chart = new Chart($("#trend-chart"), {
    type: "line",
    data: { labels: dates, datasets: datasets },
    plugins: [anomalyBandPlugin],
    options: {
      responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { position: "bottom", labels: { color: chartText, usePointStyle: true, boxWidth: 9, boxHeight: 9, padding: 17, font: { family: "Lato", size: 12 } } },
        tooltip: { backgroundColor: cssColor("--chart-tooltip", "#1d2b38"), titleColor: cssColor("--chart-tooltip-text", "#fff"), bodyColor: cssColor("--chart-tooltip-text", "#fff"), padding: 10, callbacks: {
          title: (items) => displayDate(items[0] && items[0].label, { month: "short", day: "numeric", year: "numeric" }),
          label: (item) => {
            const raw = item.raw;
            const formatted = selectedMetric === "errorRate" ? formatPercent(raw) : selectedMetric === "p95Ms" ? formatNumber(raw) + " ms" : selectedMetric === "costUsd" ? formatCost(raw, 2) : formatNumber(raw);
            const invalid = item.dataset.incompleteDates && item.dataset.incompleteDates.has(dates[item.dataIndex]);
            return item.dataset.label + ": " + formatted + (invalid ? " · incomplete data (invalid cost excluded)" : "");
          }
        }},
        anomalyBands: { ranges: anomalies, incompleteDates: selectedMetric === "costUsd" ? invalidCostDates : [] }
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: chartText, maxTicksLimit: 8, maxRotation: 0, font: { family: "Lato", size: 11 }, callback: function(value) { return displayDate(this.getLabelForValue(value)); } }, border: { color: chartGrid } },
        y: { beginAtZero: true, grid: { color: chartGrid, drawTicks: false }, ticks: { color: chartText, padding: 8, maxTicksLimit: 5, font: { family: "Lato", size: 11 }, callback: axisFormatter }, border: { display: false } }
      }
    }
  });
}
function humanize(value) { return String(value || "issue").replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase()); }
function readableValue(issue) {
  if (issue.value === null) return "Not measured";
  if (typeof issue.value === "object") return "Identical source row";
  if (issue.field === "cost_usd" && Number.isFinite(issue.value)) return formatCost(issue.value, 2);
  return String(issue.value);
}
function suggestedActionMarkup(value) {
  const text = String(value || "");
  const match = text.match(/^(Notify\s+[^:]+:)(.*)$/i);
  return match ? "<strong>" + escapeHtml(match[1]) + "</strong>" + escapeHtml(match[2]) : escapeHtml(text);
}
function issueSeverityRank(severity) {
  return ({ high: 0, medium: 1, low: 2 })[severity] ?? 3;
}
function renderIssues() {
  const visible = new Set(visibleServices());
  const issues = payload.dataQuality.filter((issue) => visible.has(issue.service));
  const groups = new Map();
  issues.forEach((issue) => {
    if (!groups.has(issue.service)) groups.set(issue.service, []);
    groups.get(issue.service).push(issue);
  });
  $("#issue-count").textContent = String(issues.length);
  $("#issues-empty").hidden = issues.length > 0;
  const orderedGroups = Array.from(groups.entries()).sort((a, b) => {
    const severityA = Math.min(...a[1].map((issue) => issueSeverityRank(issue.severity)));
    const severityB = Math.min(...b[1].map((issue) => issueSeverityRank(issue.severity)));
    return severityA - severityB || a[0].localeCompare(b[0]);
  });
  $("#issues-list").innerHTML = orderedGroups.map(([service, groupedItems]) => {
    const items = [...groupedItems].sort((a, b) =>
      issueSeverityRank(a.severity) - issueSeverityRank(b.severity) ||
      String(a.date).localeCompare(String(b.date)) ||
      String(a.issue).localeCompare(String(b.issue))
    );
    const high = items.some((item) => item.severity === "high");
    const body = items.map((issue) =>
      '<article class="issue-item"><div class="issue-topline"><span class="severity ' + escapeHtml(issue.severity) + '">' + (issue.severity === "high" ? "<strong>high severity</strong>" : escapeHtml(issue.severity) + " severity") + '</span><span class="issue-title">' + escapeHtml(humanize(issue.issue)) + '</span><span class="issue-date">' + displayDate(issue.date, { month: "short", day: "numeric", year: "numeric" }) + "</span></div>" +
      '<p class="issue-action">' + escapeHtml(humanize(issue.action)) + " · " + escapeHtml(issue.field) + ": " + escapeHtml(readableValue(issue)) + (issue.relatedService ? " · related service: " + escapeHtml(issue.relatedService) : "") + "</p>" +
      '<p class="issue-suggestion">' + suggestedActionMarkup(issue.suggestedAction) + "</p></article>"
    ).join("");
    return '<details class="issue-group" ' + (high ? "open" : "") + '><summary><strong class="issue-service">' + escapeHtml(service) + '</strong><span class="issue-group-meta"><span class="issue-count-small">' + items.length + " issue" + (items.length === 1 ? "" : "s") + "</span></span></summary><div class=\"issue-items\">" + body + "</div></details>";
  }).join("");
}
function renderDetail() {
  const panel = $("#detail-panel");
  if (!selectedDetailService) { panel.hidden = true; return; }
  panel.hidden = false;
  const summary = payload.summary.find((item) => item.service === selectedDetailService);
  if (!summary) {
    $("#detail-heading").textContent = selectedDetailService + " · no data in range";
    $("#detail-description").textContent = "This service has no rows in the selected date range; the chart will show a gap.";
    $("#detail-stats").innerHTML = "";
    renderRoutingPanel(null);
    return;
  }
  $("#detail-heading").textContent = selectedDetailService;
  $("#detail-description").textContent = "Daily requests, errors, p95 and cost for " + ViewUrlState.formatDateRange($("#from-date").value, $("#to-date").value) + ". Select a chart tab above to change the metric.";
  const health = summary.health || {};
  const stats = [
    ["Requests", formatNumber(summary.requests)],
    ["Error rate", formatPercent(summary.errorRate) + " · baseline " + formatPercent(health.baselineErrorRate)],
    ["Avg of daily p95", formatNumber(summary.avgDailyP95Ms) + " ms · baseline " + formatNumber(health.baselineP95Ms) + " ms"],
    ["Total cost", formatCost(summary.costUsd) + (summary.costPartial ? " · partial" : "")],
    ["Cost / 1k valid requests", formatCost(summary.costPer1kRequests, 2)]
  ];
  const routing = summary.routing || { team: "Routing unavailable", teamEmail: "Unavailable" };
  stats.push(["Owning team", routing.team], ["Team email", routing.teamEmail]);
  $("#detail-stats").innerHTML = stats.map((item) => '<div class="detail-stat">' + escapeHtml(item[0]) + "<strong>" + escapeHtml(item[1]) + "</strong></div>").join("");
  renderRoutingPanel(summary);
}
function renderRoutingPanel(summary) {
  const panel = $("#incident-routing");
  if (!panel) return;
  const event = summary && summary.routing && summary.routing.pagerDutyEvent;
  if (!summary || !summary.health || summary.health.status !== "critical" || !event) { panel.hidden = true; return; }
  panel.hidden = false;
  const route = summary.routing.healthRoute;
  $("#routing-team").textContent = summary.routing.team + " · " + summary.routing.teamEmail;
  $("#routing-summary").textContent = "Would page: " + route.escalationTimeline.map((step) => "L" + step.level + " " + step.role + (step.afterMinutes === 0 ? " now" : " after " + step.afterMinutes + " min")).join(" → ");
  $("#routing-timeline").innerHTML = route.escalationTimeline.map((step) =>
    "<li><strong>L" + step.level + " " + escapeHtml(step.role) + "</strong> " + (step.afterMinutes === 0 ? "now" : "after " + step.afterMinutes + " min") + "</li>"
  ).join("");
  $("#routing-dedup-key").textContent = event.dedup_key;
  $("#pagerduty-event-json").textContent = JSON.stringify(event, null, 2);
}
function setMetric(metric) {
  if (!METRICS[metric]) return;
  selectedMetric = metric;
  document.querySelectorAll(".chart-tab").forEach((button) => {
    const active = button.dataset.metric === metric;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  renderChart();
}
function viewStateFromControls() {
  return {
    service: $("#service-filter").value || "all",
    from: $("#from-date").value,
    to: $("#to-date").value,
    metric: selectedMetric,
    detail: selectedDetailService,
    section: currentViewState && currentViewState.section || null,
    view: currentViewState && currentViewState.view || "cards"
  };
}
function updateUrl(state, method) {
  currentViewState = { ...state };
  const url = window.location.pathname + ViewUrlState.serializeViewState(state) + (state.section ? "#" + state.section : "");
  window.history[method + "State"]({}, "", url);
}
function applyViewState(state) {
  $("#service-filter").value = state.service;
  $("#from-date").value = state.from;
  $("#to-date").value = state.to;
  selectedMetric = state.metric;
  selectedDetailService = state.detail;
  currentViewState = { ...state };
  document.querySelectorAll("[data-service-view]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.serviceView === state.view));
  });
  document.querySelectorAll(".chart-tab").forEach((button) => {
    const active = button.dataset.metric === state.metric;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}
function showLinkNotice(show) {
  $("#link-notice").hidden = !show;
}
function scrollToViewSection(section) {
  if (section === "trends" || section === "issues") {
    document.getElementById(section).scrollIntoView({ behavior: "smooth", block: "start" });
  }
}
function initializePanels() {
  const dashboard = $("#dashboard-content");
  let pointerDraggedPanel = null;
  const reorderAtPoint = (clientX, clientY) => {
    if (!pointerDraggedPanel) return;
    const target = document.elementFromPoint(clientX, clientY)?.closest(".panel");
    if (!target || target === pointerDraggedPanel || target.parentElement !== dashboard || target.hidden) return;
    const rect = target.getBoundingClientRect();
    dashboard.insertBefore(pointerDraggedPanel, clientY < rect.top + rect.height / 2 ? target : target.nextElementSibling);
  };
  const finishPointerDrag = () => {
    if (pointerDraggedPanel) pointerDraggedPanel.classList.remove("is-dragging");
    pointerDraggedPanel = null;
  };
  dashboard.querySelectorAll(".panel-collapse").forEach((button) => {
    button.addEventListener("click", () => {
      const body = document.getElementById(button.getAttribute("aria-controls"));
      const expanded = button.getAttribute("aria-expanded") === "true";
      const priorTimer = panelAnimationTimers.get(body);
      if (priorTimer) window.clearTimeout(priorTimer);
      button.setAttribute("aria-expanded", String(!expanded));
      button.setAttribute("aria-label", (expanded ? "Expand " : "Collapse ") + button.closest(".panel").querySelector("h2").textContent.trim());
      button.setAttribute("title", expanded ? "Expand section" : "Collapse section");
      body.classList.toggle("is-collapsing", expanded);
      body.hidden = false;
      if (expanded) {
        body.style.maxHeight = body.scrollHeight + "px";
        requestAnimationFrame(() => { body.style.maxHeight = "0px"; });
      } else {
        body.style.maxHeight = "0px";
        requestAnimationFrame(() => { body.style.maxHeight = body.scrollHeight + "px"; });
      }
      panelAnimationTimers.set(body, window.setTimeout(() => {
        if (button.getAttribute("aria-expanded") === "false") {
          body.hidden = true;
          body.style.maxHeight = "";
        } else {
          body.style.maxHeight = "";
        }
      }, 280));
    });
  });
  const panelFor = (target) => target.closest(".panel");
  dashboard.querySelectorAll(".panel-drag-handle").forEach((handle) => {
    handle.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse" || event.button !== 0) return;
      const panel = panelFor(handle);
      if (!panel) return;
      event.preventDefault();
      pointerDraggedPanel = panel;
      panel.classList.add("is-dragging");
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener("pointermove", (event) => reorderAtPoint(event.clientX, event.clientY));
    handle.addEventListener("pointerup", finishPointerDrag);
    handle.addEventListener("pointercancel", finishPointerDrag);
    handle.addEventListener("lostpointercapture", finishPointerDrag);
    handle.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      const panel = panelFor(handle);
      const panels = Array.from(dashboard.children).filter((child) => child.classList.contains("panel") && !child.hidden);
      const index = panels.indexOf(panel);
      const sibling = panels[index + (event.key === "ArrowUp" ? -1 : 1)];
      if (!sibling) return;
      if (event.key === "ArrowUp") dashboard.insertBefore(panel, sibling);
      else dashboard.insertBefore(sibling, panel);
      handle.focus();
    });
    handle.addEventListener("dragstart", (event) => {
      const panel = panelFor(handle);
      if (!panel) return;
      draggedPanel = panel;
      panel.classList.add("is-dragging");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", panel.id || panel.className);
    });
    handle.addEventListener("dragend", () => {
      if (draggedPanel) draggedPanel.classList.remove("is-dragging");
      draggedPanel = null;
    });
  });
  dashboard.querySelectorAll(":scope > .panel").forEach((panel) => {
    panel.addEventListener("dragover", (event) => {
      if (!draggedPanel || draggedPanel === panel) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const rect = panel.getBoundingClientRect();
      dashboard.insertBefore(draggedPanel, event.clientY < rect.top + rect.height / 2 ? panel : panel.nextElementSibling);
    });
    panel.addEventListener("drop", (event) => event.preventDefault());
  });
}
function restoreFromLocation() {
  if (!servicesMeta) return;
  const parsed = ViewUrlState.parseViewState(new URLSearchParams(window.location.search), window.location.hash, servicesMeta);
  applyViewState(parsed.state);
  showLinkNotice(parsed.rejected.length > 0);
  loadData().then(() => scrollToViewSection(parsed.state.section));
}
$("#apply-filters").addEventListener("click", () => {
  const from = $("#from-date").value; const to = $("#to-date").value;
  if (from && to && from > to) { showError("The start date must be on or before the end date."); return; }
  selectedDetailService = null;
  const next = viewStateFromControls(); next.detail = null;
  updateUrl(next, "push"); loadData();
});
$("#reset-filters").addEventListener("click", () => {
  if (!servicesMeta || !servicesMeta.dateRange) return;
  $("#service-filter").value = "all";
  $("#from-date").value = servicesMeta.dateRange.from;
  $("#to-date").value = servicesMeta.dateRange.to;
  selectedDetailService = null;
  const next = viewStateFromControls(); next.detail = null;
  updateUrl(next, "push"); loadData();
});
$("#service-filter").addEventListener("change", () => {
  selectedDetailService = null;
  const next = viewStateFromControls(); next.detail = null;
  updateUrl(next, "push"); if (payload) renderDashboard();
});
$("#retry-load").addEventListener("click", loadData);
$("#clear-detail").addEventListener("click", () => {
  selectedDetailService = null;
  const next = viewStateFromControls(); next.detail = null;
  updateUrl(next, "push"); renderDashboard();
});
$("#theme-toggle").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(next, true);
});
document.querySelectorAll(".chart-tab").forEach((button) => button.addEventListener("click", () => {
  setMetric(button.dataset.metric);
  const next = viewStateFromControls(); next.metric = button.dataset.metric;
  updateUrl(next, "replace");
}));
document.querySelectorAll("[data-service-view]").forEach((button) => button.addEventListener("click", () => {
  const next = viewStateFromControls();
  next.view = button.dataset.serviceView;
  updateUrl(next, "replace");
  if (payload) { renderFreshness(); renderServiceViews(); }
}));
$("#last-7-days").addEventListener("click", () => {
  const next = ViewUrlState.presetViewState("last7", viewStateFromControls(), servicesMeta);
  applyViewState(next); updateUrl(next, "push"); loadData();
});
$("#last-14-days").addEventListener("click", () => {
  const next = ViewUrlState.presetViewState("last14", viewStateFromControls(), servicesMeta);
  applyViewState(next); updateUrl(next, "push"); loadData();
});
$("#copy-link").addEventListener("click", async () => {
  const state = viewStateFromControls();
  const url = window.location.origin + window.location.pathname + ViewUrlState.serializeViewState(state) + (state.section ? "#" + state.section : "");
  const status = $("#copy-link-status");
  $("#copy-link-fallback").hidden = true;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(url);
      status.textContent = "Link copied";
      window.setTimeout(() => { status.textContent = ""; }, 2200);
      return;
    } catch (_error) { /* Show a selectable URL if clipboard access is denied. */ }
  }
  const fallback = $("#copy-link-fallback");
  fallback.value = url; fallback.hidden = false; fallback.focus(); fallback.select();
  status.textContent = "Select and copy the link below";
});
$("#dismiss-link-notice").addEventListener("click", () => showLinkNotice(false));
$("#dismiss-staleness").addEventListener("click", () => {
  stalenessDismissed = true;
  $("#staleness-warning").hidden = true;
});
window.addEventListener("popstate", restoreFromLocation);
window.addEventListener("hashchange", restoreFromLocation);
document.querySelectorAll('a[href^="#"]').forEach((link) => link.addEventListener("click", (event) => {
  const section = link.getAttribute("href").slice(1);
  if (section === "trends" || section === "issues") {
    event.preventDefault();
    const next = viewStateFromControls(); next.section = section;
    updateUrl(next, "push");
    scrollToViewSection(section);
  }
}));
initializeTheme();
initializePanels();
initialize();
