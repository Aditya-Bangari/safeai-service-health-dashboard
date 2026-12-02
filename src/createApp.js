const express = require("express");
const path = require("node:path");
const { HEALTH_CONFIG, summarizeByService, buildTrend, buildHealthStatus, detectSustainedAnomalies } = require("./metrics");
const sampleEscalationConfig = require("../config/escalation.json");
const { validateEscalationConfig, routeFor, buildPagerDutyEvent, maskPhone, findServiceConfig } = require("./routing");
const { buildDigest } = require("./digest");
const { resolveDashboardBaseUrl } = require("./dashboardUrl");

function isIsoDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

function buildUsageResponse(cleanedData, query = {}, escalationConfig = sampleEscalationConfig) {
  const { rows, dataQuality, services, dateRange } = cleanedData;
  const anomalies = cleanedData.anomalies || detectSustainedAnomalies(rows);
  const health = cleanedData.health || buildHealthStatus(rows);
  const { service, from, to } = query;
  if (from && !isIsoDate(from)) return { status: 400, body: { error: "from must be a valid YYYY-MM-DD date" } };
  if (to && !isIsoDate(to)) return { status: 400, body: { error: "to must be a valid YYYY-MM-DD date" } };
  if (from && to && from > to) return { status: 400, body: { error: "from must be on or before to" } };
  if (service && service !== "all" && !services.includes(service)) {
    return { status: 400, body: { error: "Unknown service", services } };
  }

  const filteredRows = rows.filter((row) =>
    (!service || service === "all" || row.service === service) &&
    (!from || row.date >= from) &&
    (!to || row.date <= to)
  );
  const visibleServices = service && service !== "all" ? [service] : services;
  const visibleQuality = dataQuality.filter((issue) =>
    visibleServices.includes(issue.service)
  ).map((issue) => {
    const owner = findServiceConfig(issue.service, escalationConfig);
    const suggestedAction = owner
      ? issue.suggestedAction.replace(/^Notify\s+[^:]*owner:/i, `Notify ${owner.team} (${owner.teamEmail}):`)
      : issue.suggestedAction;
    return { ...issue, suggestedAction };
  });
  const visibleAnomalies = anomalies.filter((item) =>
    visibleServices.includes(item.service) &&
    (!from || item.endDate >= from) &&
    (!to || item.startDate <= to)
  );
  const summariesByService = new Map(summarizeByService(filteredRows).map((item) => [item.service, item]));
  const routingFor = (name) => {
    const owner = findServiceConfig(name, escalationConfig);
    const serviceIssues = dataQuality.filter((issue) => issue.service === name);
    const serviceHealth = health[name] || { status: "unknown" };
    const healthRoute = routeFor(name, serviceHealth.status, [], escalationConfig);
    const dataQualityRoute = routeFor(name, "healthy", serviceIssues, escalationConfig);
    const anomaly = anomalies.find((item) => item.service === name) || null;
    return {
      team: owner.team,
      teamEmail: owner.teamEmail,
      pagerDutyServiceId: owner.pagerDutyServiceId,
      escalation: owner.escalation.map((level) => ({
        level: level.level,
        role: level.role,
        phone: maskPhone(level.phone),
        ...(Number.isFinite(level.escalateAfterMinutes) ? { escalateAfterMinutes: level.escalateAfterMinutes } : {})
      })),
      healthRoute,
      dataQualityRoute,
      pagerDutyEvent: serviceHealth.status === "critical" ? buildPagerDutyEvent(name, serviceHealth, anomaly, escalationConfig) : null
    };
  };
  const summaries = visibleServices.map((name) => {
    const item = summariesByService.get(name);
    if (item) return { ...item, health: health[name] || null, routing: routingFor(name) };
    const sample = rows.find((row) => row.service === name);
    return {
      service: name,
      region: sample?.region || "",
      requests: null,
      errors: null,
      errorRate: null,
      avgDailyP95Ms: null,
      p95Days: 0,
      costUsd: null,
      costDays: 0,
      costPartial: false,
      costRequests: 0,
      costPer1kRequests: null,
      days: 0,
      health: health[name] || null,
      routing: routingFor(name)
    };
  });

  return {
    status: 200,
    body: {
      filters: { service: service || "all", from: from || dateRange?.from || null, to: to || dateRange?.to || null },
      summary: summaries,
      trend: buildTrend(filteredRows),
      anomalies: visibleAnomalies,
      dataQuality: visibleQuality,
      healthConfig: HEALTH_CONFIG
    }
  };
}

function buildDigestPreviewResult(query, cleanedData, escalationConfig, { now = new Date(), dashboardBaseUrl } = {}) {
  const params = query && typeof query === "object" ? query : {};
  const allowedParams = new Set(["team", "date"]);
  if (Object.keys(params).some((key) => !allowedParams.has(key))) {
    return { status: 400, contentType: "text/plain", body: "Only team and date parameters are supported." };
  }
  for (const key of Object.keys(params)) {
    if (typeof params[key] !== "string") {
      return { status: 400, contentType: "text/plain", body: `The ${key} parameter must appear once and have a single value.` };
    }
  }
  if (Object.hasOwn(params, "date") && !isIsoDate(params.date)) {
    return { status: 400, contentType: "text/plain", body: "date must be a valid YYYY-MM-DD date." };
  }
  const team = Object.hasOwn(params, "team") ? params.team : undefined;
  if (team !== undefined && !escalationConfig.some((entry) => entry.team === team)) {
    return { status: 400, contentType: "text/plain", body: "Unknown team." };
  }
  const apiResult = buildUsageResponse(cleanedData, {}, escalationConfig);
  if (apiResult.status !== 200) return { status: 400, contentType: "text/plain", body: "Could not build the digest preview." };
  const date = params.date || now.toISOString().slice(0, 10);
  const baseUrl = dashboardBaseUrl || resolveDashboardBaseUrl();
  const digest = buildDigest(apiResult.body, { date, dashboardBaseUrl: baseUrl, team });
  return { status: 200, contentType: "text/html", body: digest.html };
}

function createApp(cleanedData, config = sampleEscalationConfig, expressFactory = express) {
  const configuredServices = Array.isArray(config) ? config.map((entry) => entry && entry.service) : [];
  const escalationConfig = validateEscalationConfig(config, configuredServices);
  const app = expressFactory();
  app.disable("x-powered-by");
  app.use((_request, response, next) => {
    response.setHeader("Content-Security-Policy", "default-src 'self'");
    next();
  });
  app.get("/vendor/chart.js", (_request, response) => {
    response.sendFile(path.join(__dirname, "..", "node_modules", "chart.js", "dist", "chart.umd.js"));
  });
  const fontPackages = {
    lato: ["@fontsource", "lato"],
    barlow: ["@fontsource", "barlow"]
  };
  for (const [family, packageParts] of Object.entries(fontPackages)) {
    const packageRoot = path.join(__dirname, "..", "node_modules", ...packageParts);
    app.use(`/vendor/fonts/${family}`, express.static(packageRoot, { fallthrough: false, index: false }));
  }
  app.get("/", (_request, response) => {
    response.sendFile(path.join(__dirname, "..", "public", "index.html"));
  });
  app.use(express.static(path.join(__dirname, "..", "public")));
  app.get("/api/services", (_request, response) => {
    response.json({
      services: cleanedData.services,
      dateRange: cleanedData.dateRange,
      cleanedRows: cleanedData.rows.length,
      dataQualityCount: cleanedData.dataQuality.length
    });
  });
  app.get("/api/usage", (request, response) => {
    const result = buildUsageResponse(cleanedData, request.query, escalationConfig);
    response.status(result.status).json(result.body);
  });
  app.get("/digest/preview", (request, response) => {
    response.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    const result = buildDigestPreviewResult(request.query, cleanedData, escalationConfig);
    response.status(result.status).type(result.contentType).send(result.body);
  });
  app.use((_request, response) => {
    response.status(404).json({ error: "Not found" });
  });
  app.use((error, _request, response, _next) => {
    console.error("Request failed:", error && error.message ? error.message : "unknown error");
    if (response.headersSent) return;
    response.status(500).json({ error: "Internal server error" });
  });

  return app;
}

module.exports = { createApp, buildUsageResponse, buildDigestPreviewResult };
