const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { cleanUsageData } = require("../src/cleanData");
const { createApp } = require("../src/createApp");
const { summarizeByService, buildHealthStatus, detectSustainedAnomalies } = require("../src/metrics");
const escalationConfig = require("../config/escalation.json");
const { validateEscalationConfig, routeFor, buildPagerDutyEvent } = require("../src/routing");

const sourceRows = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", "service-usage.json"), "utf8"));

function row(date, service, overrides = {}) {
  return {
    date,
    service,
    region: "test-region",
    requests: 100,
    errors: 2,
    p95_ms: 20,
    cost_usd: 5,
    ...overrides
  };
}

function invokeUsageRoute(app, query) {
  const route = app.router.stack.find((layer) => layer.route && layer.route.path === "/api/usage");
  assert.ok(route, "the GET /api/usage route is registered");
  let statusCode;
  let body;
  const response = {
    status(code) { statusCode = code; return this; },
    json(value) { body = value; return this; }
  };
  route.route.stack[0].handle({ query }, response);
  return { statusCode, body };
}

test("dedupes exact rows and reports the duplicate", () => {
  const duplicate = row("2026-01-01", "alpha");
  const result = cleanUsageData([duplicate, { ...duplicate }]);
  assert.equal(result.rows.length, 1);
  assert.ok(result.dataQuality.some((issue) => issue.issue === "exact_duplicate" && issue.action === "deduped"));
});

test("reassigns Payments-API only when medians and the missing-day check agree", () => {
  const result = cleanUsageData(sourceRows);
  const candidate = result.rows.find((item) => item.date === "2026-10-19" && item.requests === 588035);
  assert.equal(candidate.service, "web-gateway");
  assert.ok(result.dataQuality.some((issue) => issue.issue === "service_name_mismatch" && issue.service === "web-gateway" && issue.action === "reassigned_for_display"));
  assert.ok(result.dataQuality.some((issue) => issue.issue === "service_name_mismatch" && issue.service === "payments-api" && issue.action === "row_reassigned_away"));
  assert.ok(result.dataQuality.some((issue) => issue.issue === "missing_service_day" && issue.service === "web-gateway" && issue.date === "2026-10-19" && issue.action === "resolved_by_reassignment"));
  assert.equal(result.rows.filter((item) => item.service === "payments-api" && item.date === "2026-10-19").length, 1);
});

test("excludes an ambiguous casing row and reports the missing date instead of inventing zero usage", () => {
  const fixture = [
    row("2026-01-01", "alpha", { requests: 100, errors: 2, p95_ms: 20, cost_usd: 5 }),
    row("2026-01-02", "alpha", { requests: 110, errors: 2, p95_ms: 21, cost_usd: 6 }),
    row("2026-01-01", "beta", { requests: 5000, errors: 50, p95_ms: 400, cost_usd: 200 }),
    row("2026-01-02", "beta", { requests: 5200, errors: 52, p95_ms: 410, cost_usd: 210 }),
    row("2026-01-03", "alpha", { requests: 100, errors: 2, p95_ms: 20, cost_usd: 5 }),
    row("2026-01-03", "Alpha", { requests: 10000000, errors: 5000000, p95_ms: 50000, cost_usd: 1000000 })
  ];
  const result = cleanUsageData(fixture);
  assert.equal(result.rows.some((item) => item.date === "2026-01-03" && item.requests === 10000000), false);
  assert.ok(result.dataQuality.some((issue) => issue.issue === "ambiguous_service_label" && issue.action === "excluded"));
  assert.ok(result.dataQuality.some((issue) => issue.issue === "missing_service_day" && issue.service === "beta" && issue.date === "2026-01-03" && issue.action === "gap_visible"));
});

test("keeps null p95 rows and excludes null from latency aggregates", () => {
  const result = cleanUsageData([
    row("2026-01-01", "alpha", { p95_ms: null }),
    row("2026-01-02", "alpha", { p95_ms: 40 })
  ]);
  assert.equal(result.rows.length, 2);
  assert.ok(result.dataQuality.some((issue) => issue.issue === "null_latency" && issue.action === "excluded_from_latency_aggregates"));
  const response = require("../src/metrics").summarizeByService(result.rows)[0];
  assert.equal(response.avgDailyP95Ms, 40);
  assert.equal(response.p95Days, 1);
});

test("excludes negative cost only and reports it", () => {
  const result = cleanUsageData([row("2026-01-01", "alpha", { requests: 123, errors: 4, cost_usd: -12 })]);
  assert.equal(result.rows[0].requests, 123);
  assert.equal(result.rows[0].errors, 4);
  assert.equal(result.rows[0].cost_usd, null);
  assert.ok(result.dataQuality.some((issue) => issue.issue === "negative_cost" && issue.value === -12 && issue.action === "excluded_from_cost_totals"));
});

test("error rate uses total errors divided by total requests, not an average of daily rates", () => {
  const summary = summarizeByService([
    row("2026-01-01", "alpha", { requests: 100, errors: 10 }),
    row("2026-01-02", "alpha", { requests: 900, errors: 9 })
  ])[0];
  assert.equal(summary.errorRate, 19 / 1000);
});

test("cost per 1k excludes requests from days with invalid cost", () => {
  const summary = summarizeByService([
    row("2026-01-01", "alpha", { requests: 1000, cost_usd: 10 }),
    row("2026-01-02", "alpha", { requests: 2000, cost_usd: null })
  ])[0];
  assert.equal(summary.requests, 3000);
  assert.equal(summary.costRequests, 1000);
  assert.equal(summary.costPer1kRequests, 10);
});

test("health is critical at 3x baseline and reports' normal 1s p95 stays healthy", () => {
  const rows = [];
  for (let day = 1; day <= 14; day += 1) {
    const date = `2026-01-${String(day).padStart(2, "0")}`;
    rows.push(row(date, "search", {
      requests: 1000,
      errors: day === 14 ? 40 : 10,
      p95_ms: day === 14 ? 300 : 100,
      cost_usd: 10
    }));
    rows.push(row(date, "reports", {
      requests: 1000,
      errors: 10,
      p95_ms: 1000,
      cost_usd: 10
    }));
  }
  const health = buildHealthStatus(rows);
  assert.equal(health.search.status, "critical");
  assert.equal(health.search.p95Ratio, 3);
  assert.equal(health.reports.status, "healthy");
  assert.equal(health.reports.p95Ratio, 1);
});

test("a worsening run remains flagged through its last day and shares its start with health", () => {
  const rows = [];
  for (let day = 1; day <= 7; day += 1) {
    rows.push(row("2026-02-" + String(day).padStart(2, "0"), "search", { requests: 1000, errors: 10, p95_ms: 100 }));
  }
  for (let day = 8; day <= 14; day += 1) {
    rows.push(row("2026-02-" + String(day).padStart(2, "0"), "search", {
      requests: 1000,
      errors: day < 11 ? 20 : 35,
      p95_ms: day < 11 ? 160 + (day - 8) * 10 : 350 + (day - 11) * 10
    }));
  }
  const anomaly = detectSustainedAnomalies(rows).find((item) => item.service === "search");
  const health = buildHealthStatus(rows).search;
  assert.equal(anomaly.startDate, "2026-02-08");
  assert.equal(anomaly.endDate, "2026-02-14");
  assert.equal(anomaly.days, 7);
  assert.equal(health.sustainedSince, anomaly.startDate);
});

test("health baseline spans all pre-evaluation days but excludes flagged anomaly days", () => {
  const cleaned = cleanUsageData(sourceRows);
  const health = buildHealthStatus(cleaned.rows).search;
  const anomaly = detectSustainedAnomalies(cleaned.rows).find((item) => item.service === "search");
  assert.equal(health.baselineFrom, "2026-10-01");
  assert.equal(health.baselineTo, "2026-10-21");
  assert.equal(health.sustainedSince, anomaly.startDate);
  assert.equal(anomaly.endDate, "2026-10-30");
});

test("sample escalation config covers all eight services with exactly three levels", () => {
  const services = [...new Set(sourceRows.map((item) => item.service.toLowerCase()))].sort();
  assert.equal(validateEscalationConfig(escalationConfig, services).length, 8);
  for (const entry of escalationConfig) {
    assert.deepEqual(entry.escalation.map((level) => level.level), [1, 2, 3]);
    assert.match(entry.teamEmail, /^[^@]+@example\.com$/);
    for (const level of entry.escalation) {
      assert.match(level.email, /^[^@]+@example\.com$/);
      assert.match(level.phone, /^\+1-555-01\d{2}$/);
    }
  }
});

test("startup escalation validation accepts non-sample contact details", () => {
  const config = structuredClone(escalationConfig);
  config[0].teamEmail = "auth-team@company.test";
  config[0].escalation[0].email = "primary@company.test";
  config[0].escalation[0].phone = "+44 20 7946 0958";
  assert.equal(validateEscalationConfig(config, config.map((entry) => entry.service)), config);
});

test("escalation delays are validated independently as positive relative intervals", () => {
  const config = structuredClone(escalationConfig);
  const search = config.find((entry) => entry.service === "search");
  search.escalation[0].escalateAfterMinutes = 30;
  search.escalation[1].escalateAfterMinutes = 15;
  assert.equal(validateEscalationConfig(config, config.map((entry) => entry.service)), config);
});

test("critical routing pages level 1 with a three-step escalation timeline", () => {
  const route = routeFor("search", "critical", []);
  assert.equal(route.action, "page");
  assert.equal(route.page, true);
  assert.deepEqual(route.escalationTimeline.map((step) => [step.level, step.afterMinutes]), [[1, 0], [2, 15], [3, 45]]);
  assert.equal(route.escalationTimeline[2].afterMinutes, escalationConfig.find((entry) => entry.service === "search").escalation[0].escalateAfterMinutes + escalationConfig.find((entry) => entry.service === "search").escalation[1].escalateAfterMinutes);
});

test("degraded routing notifies the team without paging", () => {
  const route = routeFor("search", "degraded", []);
  assert.equal(route.action, "notify_team");
  assert.equal(route.teamEmail, "search-team@example.com");
  assert.equal(route.page, false);
});

test("data-quality routing tickets the team and never pages", () => {
  const route = routeFor("search", "critical", [{ issue: "negative_cost" }]);
  assert.equal(route.action, "ticket");
  assert.equal(route.teamEmail, "search-team@example.com");
  assert.equal(route.page, false);
});

test("healthy routing returns no action", () => {
  assert.equal(routeFor("search", "healthy", []).action, "none");
});

test("PagerDuty event dedup key is stable for the same incident", () => {
  const health = { status: "critical", latestDate: "2026-10-30", errorRateRatio: 5.7, p95Ratio: 5.6 };
  const anomaly = { issue: "sustained_error_and_latency_spike", startDate: "2026-10-22", endDate: "2026-10-30" };
  const first = buildPagerDutyEvent("search", health, anomaly);
  const second = buildPagerDutyEvent("search", health, anomaly);
  assert.equal(first.event_action, "trigger");
  assert.equal(first.dedup_key, "search:sustained_error_and_latency_spike:2026-10-22");
  assert.equal(second.dedup_key, first.dedup_key);
  assert.equal(first.payload.severity, "critical");
  assert.equal(first.payload.custom_details.baselineRatios.p95, 5.6);
});

test("GET /api/usage returns selected service summary numbers and data-quality list", () => {
  const cleanedData = cleanUsageData([
    row("2026-01-01", "auth-api", { requests: 1000, errors: 10, p95_ms: 30, cost_usd: 4 }),
    row("2026-01-02", "auth-api", { requests: 3000, errors: 90, p95_ms: 50, cost_usd: 8 })
  ]);
  const app = createApp(cleanedData);
  const { statusCode, body } = invokeUsageRoute(app, { service: "auth-api" });
  assert.equal(statusCode, 200);
  assert.equal(body.summary[0].requests, 4000);
  assert.equal(body.summary[0].errorRate, 0.025);
  assert.equal(body.summary[0].avgDailyP95Ms, 40);
  assert.equal(body.summary[0].costUsd, 12);
  assert.equal(body.summary[0].costPer1kRequests, 3);
  assert.ok(Array.isArray(body.dataQuality));
  assert.ok(Array.isArray(body.trend));
  assert.equal(Object.hasOwn(body, "rows"), false);
  assert.equal(body.summary[0].routing.team, "Auth Platform");
  assert.equal(body.summary[0].routing.teamEmail, "auth-team@example.com");
  assert.equal(body.summary[0].routing.escalation[0].role, "Primary on-call");
  const serialized = JSON.stringify(body);
  for (const entry of escalationConfig) {
    for (const level of entry.escalation) assert.equal(serialized.includes(level.phone), false);
  }
  assert.ok(serialized.includes("+1-555-***-0104"));
});

test("GET /api/usage includes routing ownership on every service summary", () => {
  const app = createApp(cleanUsageData(sourceRows));
  const { statusCode, body } = invokeUsageRoute(app, {});
  assert.equal(statusCode, 200);
  assert.equal(body.summary.length, 8);
  for (const summary of body.summary) {
    assert.ok(summary.routing, `${summary.service} has routing details`);
    assert.ok(summary.routing.team);
    assert.ok(summary.routing.teamEmail);
  }
});

test("GET /api/usage returns JSON 400 errors for invalid filters", () => {
  const cleanedData = cleanUsageData(sourceRows);
  const app = createApp(cleanedData);
  const cases = [
    [{ from: "not-a-date" }, "from must be a valid YYYY-MM-DD date"],
    [{ from: "2026-10-20", to: "2026-10-19" }, "from must be on or before to"],
    [{ service: "unknown-service" }, "Unknown service"]
  ];
  for (const [query, message] of cases) {
    const result = invokeUsageRoute(app, query);
    assert.equal(result.statusCode, 400);
    assert.equal(result.body.error, message);
  }
});

test("Express disables its version header and returns a generic JSON error", () => {
  const app = createApp(cleanUsageData(sourceRows));
  assert.equal(app.enabled("x-powered-by"), false);
  let contentSecurityPolicy;
  const securityLayer = app.router.stack.find((item) => !item.route && item.handle.length === 3);
  assert.ok(securityLayer, "security header middleware is registered");
  securityLayer.handle({}, { setHeader(name, value) { if (name === "Content-Security-Policy") contentSecurityPolicy = value; } }, () => {});
  assert.equal(contentSecurityPolicy, "default-src 'self'");
  const layer = app.router.stack.find((item) => !item.route && item.handle.length === 4);
  assert.ok(layer, "JSON error middleware is registered");
  let statusCode;
  let body;
  const response = {
    headersSent: false,
    status(code) { statusCode = code; return this; },
    json(value) { body = value; return this; }
  };
  const originalError = console.error;
  console.error = () => {};
  try {
    layer.handle(new Error("sensitive stack detail"), {}, response, () => {});
  } finally {
    console.error = originalError;
  }
  assert.equal(statusCode, 500);
  assert.deepEqual(body, { error: "Internal server error" });
});
