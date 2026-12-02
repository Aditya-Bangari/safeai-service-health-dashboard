const { serializeViewState } = require("../public/urlState");

const STATUS_RANK = { critical: 0, degraded: 1, unknown: 2, healthy: 3 };
const ISSUE_LABELS = {
  ambiguous_service_label: "Ambiguous service label",
  exact_duplicate: "Exact duplicate",
  missing_service_day: "Missing service day",
  negative_cost: "Negative cost",
  null_latency: "Missing latency",
  service_name_mismatch: "Service name mismatch"
};

function escapeHtml(value) {
  const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(value == null ? "" : value).replace(/[&<>"']/g, (character) => entities[character]);
}

function isIsoDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

function formatDate(value) {
  if (!isIsoDate(value)) throw new RangeError("Digest date must be a valid YYYY-MM-DD date.");
  return new Date(`${value}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC"
  });
}

function formatDay(value) {
  return isIsoDate(value)
    ? new Date(`${value}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })
    : "date unavailable";
}

function formatPercent(value) {
  return Number.isFinite(value)
    ? new Intl.NumberFormat("en-US", { style: "percent", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)
    : "not measured";
}

function formatRatio(value) {
  return Number.isFinite(value) ? `${value.toFixed(1)}\u00d7` : "not available";
}

function formatRatioWithDirection(value) {
  if (!Number.isFinite(value)) return "not available";
  return `${value > 1 ? "\u2191" : value < 1 ? "\u2193" : "\u2192"}${formatRatio(value)}`;
}

function formatP95(value) {
  return Number.isFinite(value) ? `${Math.round(value).toLocaleString("en-US")} ms` : "not measured";
}

function shiftDate(date, amount) {
  const shifted = new Date(`${date}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + amount);
  return shifted.toISOString().slice(0, 10);
}

function readableIssue(issue) {
  return ISSUE_LABELS[issue] || String(issue || "Data quality issue").replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function actionDescription(issue) {
  const action = String(issue.suggestedAction || issue.action || "Review and correct the source data.");
  return action.replace(/^\s*Notify\s+[^:]+:\s*/i, "").trim();
}

function latestMetricsLine(health) {
  const error = `Error rate ${formatPercent(health.latestErrorRate)} (normal ${formatPercent(health.baselineErrorRate)}) ${formatRatioWithDirection(health.errorRateRatio)}`;
  const p95 = `p95 ${formatP95(health.latestP95Ms)} (normal ${formatP95(health.baselineP95Ms)}) ${formatRatioWithDirection(health.p95Ratio)}`;
  return `${error} \u00b7 ${p95} \u00b7 ${formatDay(health.latestDate)}`;
}

function issueMarker(summary, anomaly, date, apiData) {
  const status = summary.health && summary.health.status || "unknown";
  if (status === "healthy") return "HEALTHY";
  const observationDate = summary.health && summary.health.latestDate || date;
  const yesterday = shiftDate(observationDate, -1);
  if (anomaly) return anomaly.startDate >= yesterday ? "NEW SINCE YESTERDAY" : "ONGOING";

  const health = summary.health || {};
  const previous = (apiData.trend || []).find((point) => point.service === summary.service && point.date === yesterday);
  if (!previous) return "NEW SINCE YESTERDAY";
  const multiplier = apiData.healthConfig && apiData.healthConfig.degradedMultiplier || 2;
  const priorErrorElevated = Number.isFinite(health.baselineErrorRate) && health.baselineErrorRate > 0 &&
    Number.isFinite(previous.errorRate) && previous.errorRate > health.baselineErrorRate * multiplier;
  const priorP95Elevated = Number.isFinite(health.baselineP95Ms) && health.baselineP95Ms > 0 &&
    Number.isFinite(previous.p95Ms) && previous.p95Ms > health.baselineP95Ms * multiplier;
  return priorErrorElevated || priorP95Elevated ? "ONGOING" : "NEW SINCE YESTERDAY";
}

function serviceLink(baseUrl, summary, apiData) {
  const filters = apiData.filters || {};
  const startDate = filters.from || summary.health && summary.health.baselineFrom || summary.health && summary.health.latestDate;
  const endDate = filters.to || summary.health && summary.health.latestDate;
  const query = serializeViewState({
    service: summary.service,
    from: startDate,
    to: endDate,
    metric: "errorRate",
    view: "cards",
    detail: summary.service
  });
  return new URL(query, baseUrl).toString();
}

function subjectFor(services, issueCount, dataDate, stale) {
  const issueLabel = `${issueCount} data issue${issueCount === 1 ? "" : "s"}`;
  const sorted = services.slice().sort((a, b) =>
    (STATUS_RANK[a.health && a.health.status] ?? 2) - (STATUS_RANK[b.health && b.health.status] ?? 2)
  );
  const worst = sorted.length ? sorted[0].health && sorted[0].health.status || "unknown" : "healthy";
  const dataThrough = `data through ${formatDate(dataDate)}${stale ? " \u00b7 STALE" : ""}`;
  if (worst === "healthy") return `[OK] All services healthy \u00b7 ${issueLabel} \u00b7 ${dataThrough}`;
  const affected = sorted.filter((service) => (service.health && service.health.status || "unknown") === worst);
  const names = affected.map((service) => service.service).join(", ");
  const plural = affected.length === 1 ? "service" : "services";
  const prefix = worst === "critical" ? "CRITICAL" : worst === "degraded" ? "DEGRADED" : "ATTENTION";
  return `[${prefix}] ${affected.length} ${plural} ${worst}: ${names} \u00b7 ${issueLabel} \u00b7 ${dataThrough}`;
}

function buildDigest(apiData, { date, dashboardBaseUrl, team } = {}) {
  if (!apiData || !Array.isArray(apiData.summary)) throw new TypeError("Digest requires an API usage response with summary data.");
  if (!dashboardBaseUrl) throw new TypeError("dashboardBaseUrl is required.");
  if (!isIsoDate(date)) throw new RangeError("Digest date must be a valid YYYY-MM-DD date.");
  const baseUrl = new URL(dashboardBaseUrl);
  if (!["http:", "https:"].includes(baseUrl.protocol)) throw new TypeError("dashboardBaseUrl must use HTTP or HTTPS.");

  const services = apiData.summary
    .filter((summary) => !team || summary.routing && summary.routing.team === team)
    .slice()
    .sort((a, b) => {
      const statusDiff = (STATUS_RANK[a.health && a.health.status] ?? 2) - (STATUS_RANK[b.health && b.health.status] ?? 2);
      if (statusDiff) return statusDiff;
      const ratioA = Math.max(a.health && a.health.errorRateRatio || 0, a.health && a.health.p95Ratio || 0);
      const ratioB = Math.max(b.health && b.health.errorRateRatio || 0, b.health && b.health.p95Ratio || 0);
      return ratioB - ratioA || a.service.localeCompare(b.service);
    });
  const serviceNames = new Set(services.map((summary) => summary.service));
  const issues = (apiData.dataQuality || []).filter((issue) => serviceNames.has(issue.service));
  const dataDate = services.map((summary) => summary.health && summary.health.latestDate).filter(isIsoDate).sort().at(-1) ||
    (isIsoDate(apiData.filters && apiData.filters.to) ? apiData.filters.to : date);
  const age = Math.max(0, Math.floor((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${dataDate}T00:00:00Z`)) / 86400000));
  const stale = age > 1;
  const subject = subjectFor(services, issues.length, dataDate, stale);
  const staleNote = stale
    ? `Data is ${age} days old (last updated ${formatDate(dataDate)}). Statuses reflect that date, not now.`
    : `Data is current through ${formatDate(dataDate)}.`;
  const anomalies = apiData.anomalies || [];
  const rows = services.map((summary) => {
    const health = summary.health || {};
    const status = health.status || "unknown";
    const observationDate = health.latestDate || date;
    const anomaly = anomalies.find((item) => item.service === summary.service && item.startDate <= observationDate && item.endDate >= observationDate);
    const marker = issueMarker(summary, anomaly, date, apiData);
    const statusLabel = status.toUpperCase();
    const metricsLine = latestMetricsLine(health);
    const since = health.sustainedSince ? ` \u00b7 sustained since ${formatDate(health.sustainedSince)}` : "";
    const href = serviceLink(baseUrl, summary, apiData);
    const tone = status === "critical" ? "#f09a93" : status === "degraded" ? "#edc56e" : status === "healthy" ? "#aeb9b7" : "#9aa5a3";
    const markerLabel = status === "healthy" ? "" : ` [${marker}]`;
    return {
      summary, status, marker, metricsLine, since, href, tone,
      text: `${statusLabel} \u00b7 ${summary.service}${markerLabel}\n  ${metricsLine}${since}\n  ${href}`,
      html: `<tr><td style="padding:14px 12px;border-bottom:1px solid #303738;color:${tone};font:700 12px Arial,sans-serif;vertical-align:top;">${escapeHtml(statusLabel)}${status === "healthy" ? "" : `<br><span style="font-size:10px;font-weight:400;">${escapeHtml(marker)}</span>`}</td><td style="padding:14px 12px;border-bottom:1px solid #303738;color:#e7eceb;font:700 14px Arial,sans-serif;vertical-align:top;"><a href="${escapeHtml(href)}" style="color:#6efcd9;text-decoration:underline;">${escapeHtml(summary.service)}</a>${since ? `<div style="margin-top:5px;color:#b0b9b7;font:400 12px Arial,sans-serif;">${escapeHtml(since.replace(/^ \u00b7 /, ""))}</div>` : ""}</td><td style="padding:14px 12px;border-bottom:1px solid #303738;color:#e7eceb;font:400 12px/1.6 Arial,sans-serif;vertical-align:top;">${escapeHtml(metricsLine)}</td></tr>`
    };
  });

  const groupedIssues = new Map();
  for (const issue of issues) {
    const owner = services.find((summary) => summary.service === issue.service)?.routing || {};
    const key = owner.team || "Unassigned team";
    if (!groupedIssues.has(key)) groupedIssues.set(key, { team: key, email: owner.teamEmail || "", issues: [] });
    groupedIssues.get(key).issues.push(issue);
  }
  const issueGroups = [...groupedIssues.values()].map((group) => {
    const heading = `${group.team}${group.email ? ` \u00b7 ${group.email}` : ""}`;
    const groupHtml = group.issues.map((issue) => {
      const ownerText = !team ? ` \u00b7 Owner: ${group.team}` : "";
      const details = `${issue.date ? formatDate(issue.date) + " \u00b7 " : ""}${readableIssue(issue.issue)}${issue.field ? ` \u00b7 ${issue.field}` : ""}${issue.value != null ? `: ${String(issue.value)}` : ""}${ownerText}`;
      return `<tr><td style="padding:10px 12px;border-top:1px solid #303738;color:#e7eceb;font:400 12px/1.5 Arial,sans-serif;"><strong>${escapeHtml(issue.service)}</strong> \u00b7 ${escapeHtml(details)}<br><span style="color:#b8c2bf;"><strong>Action:</strong> ${escapeHtml(actionDescription(issue))}</span></td></tr>`;
    }).join("");
    return {
      text: `${heading}\n${group.issues.map((issue) => `  - ${issue.service}: ${issue.date ? formatDate(issue.date) + " \u00b7 " : ""}${readableIssue(issue.issue)}${issue.field ? ` \u00b7 ${issue.field}` : ""}${issue.value != null ? `: ${String(issue.value)}` : ""}${!team ? ` \u00b7 Owner: ${group.team}` : ""}\n    Action: ${actionDescription(issue)}`).join("\n")}`,
      html: `<tr><td style="padding:10px 12px;background:#16211f;color:#6efcd9;font:700 13px Arial,sans-serif;">${escapeHtml(heading)}</td></tr>${groupHtml}`
    };
  });

  const overallStatus = services.length ? (services[0].health && services[0].health.status || "unknown").toUpperCase() : "NO SERVICES";
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#101214;color:#e7eceb;font-family:Arial,sans-serif;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#101214;"><tr><td align="center" style="padding:24px 12px;"><table role="presentation" width="680" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:680px;background:#171c1d;border:1px solid #303738;border-radius:12px;overflow:hidden;"><tr><td style="padding:22px 24px;background:#14231f;border-bottom:3px solid #6efcd9;"><div style="color:#6efcd9;font:700 11px Arial,sans-serif;letter-spacing:1.2px;text-transform:uppercase;">Service Health · Daily Digest</div><h1 style="margin:10px 0 4px;color:#e7eceb;font:300 28px Arial,sans-serif;">${escapeHtml(subject)}</h1><div style="color:#bdc7c4;font:400 13px Arial,sans-serif;">${team ? `Team: ${escapeHtml(team)} · ` : ""}Digest run: ${escapeHtml(formatDate(date))}</div></td></tr><tr><td style="padding:20px 24px;color:#e7eceb;font:400 14px/1.6 Arial,sans-serif;"><strong>Overall status:</strong> ${escapeHtml(overallStatus)}. ${escapeHtml(staleNote)}</td></tr><tr><td style="padding:0 12px 20px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;"><tr><th align="left" style="padding:10px 12px;background:#202829;color:#aeb9b7;font:700 11px Arial,sans-serif;text-transform:uppercase;">Status</th><th align="left" style="padding:10px 12px;background:#202829;color:#aeb9b7;font:700 11px Arial,sans-serif;text-transform:uppercase;">Service · deep link</th><th align="left" style="padding:10px 12px;background:#202829;color:#aeb9b7;font:700 11px Arial,sans-serif;text-transform:uppercase;">Latest values · baseline · ratio</th></tr>${rows.map((row) => row.html).join("") || '<tr><td colspan="3" style="padding:16px;color:#aeb9b7;font:400 13px Arial,sans-serif;">No services in this team.</td></tr>'}</table></td></tr><tr><td style="padding:0 12px 20px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;"><tr><td style="padding:13px 12px;background:#202829;color:#6efcd9;font:700 14px Arial,sans-serif;">Data-quality issues · ${issues.length}</td></tr>${issueGroups.map((group) => group.html).join("") || '<tr><td style="padding:12px;color:#aeb9b7;font:400 12px Arial,sans-serif;">No data-quality issues for this team.</td></tr>'}</table></td></tr><tr><td style="padding:14px 24px;border-top:1px solid #303738;color:#aeb9b7;font:400 11px/1.5 Arial,sans-serif;">This digest is a summary, not an incident paging channel. Critical incidents are routed immediately through PagerDuty.</td></tr></table></td></tr></table></body></html>`;
  const text = `${subject}\n\nOverall status: ${overallStatus}. ${staleNote}\n\nSERVICES\n${rows.map((row) => row.text).join("\n\n") || "No services in this team."}\n\nDATA-QUALITY ISSUES · ${issues.length}\n${issueGroups.map((group) => group.text).join("\n\n") || "No data-quality issues for this team."}\n\nCritical incidents are routed immediately through PagerDuty, not held for this digest.`;
  return { subject, html, text };
}

module.exports = { buildDigest, formatDate, readableIssue, actionDescription };
