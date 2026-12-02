const DAY_MS = 24 * 60 * 60 * 1000;

const HEALTH_CONFIG = Object.freeze({
  seedBaselineDays: 7,
  evaluationDays: 7,
  anomalyMultiplier: 1.5,
  anomalySustainDays: 3,
  degradedMultiplier: 2,
  criticalMultiplier: 3,
  criticalSustainDays: 2
});

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function summarizeByService(rows) {
  const grouped = new Map();
  for (const row of rows) {
    if (!grouped.has(row.service)) grouped.set(row.service, []);
    grouped.get(row.service).push(row);
  }

  return [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([service, items]) => {
    const requests = items.reduce((sum, row) => sum + row.requests, 0);
    const errors = items.reduce((sum, row) => sum + row.errors, 0);
    const p95Values = items.map((row) => row.p95_ms).filter(Number.isFinite);
    const costs = items.map((row) => row.cost_usd).filter(Number.isFinite);
    const costUsd = costs.reduce((sum, value) => sum + value, 0);
    const costRequests = items
      .filter((row) => Number.isFinite(row.cost_usd) && Number.isFinite(row.requests) && row.requests >= 0)
      .reduce((sum, row) => sum + row.requests, 0);
    return {
      service,
      region: [...new Set(items.map((row) => row.region).filter(Boolean))].join(", "),
      requests,
      errors,
      errorRate: requests > 0 ? errors / requests : null,
      avgDailyP95Ms: p95Values.length ? p95Values.reduce((sum, value) => sum + value, 0) / p95Values.length : null,
      p95Days: p95Values.length,
      costUsd,
      costDays: costs.length,
      costPartial: costs.length < items.length,
      costRequests,
      costPer1kRequests: costRequests > 0 ? (costUsd / costRequests) * 1000 : null,
      days: items.length
    };
  });
}

function buildTrend(rows) {
  return rows
    .map((row) => ({
      date: row.date,
      service: row.service,
      requests: row.requests,
      errors: row.errors,
      errorRate: row.requests > 0 ? row.errors / row.requests : null,
      p95Ms: row.p95_ms,
      costUsd: row.cost_usd
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.service.localeCompare(b.service));
}

function analyzeSustainedAnomalies(rows, config = HEALTH_CONFIG) {
  const dates = [...new Set(rows.map((row) => row.date))].sort();
  const seedDates = new Set(dates.slice(0, config.seedBaselineDays));
  const byService = new Map();
  for (const point of buildTrend(rows)) {
    if (!byService.has(point.service)) byService.set(point.service, []);
    byService.get(point.service).push(point);
  }

  const anomalies = [];
  const flaggedDates = {};
  const seedBaselines = {};
  for (const [service, points] of byService) {
    const seedRows = rows.filter((row) => row.service === service && seedDates.has(row.date));
    const baselineErrorRate = median(seedRows.filter((row) => row.requests > 0).map((row) => row.errors / row.requests));
    const baselineP95Ms = median(seedRows.map((row) => row.p95_ms));
    seedBaselines[service] = { baselineErrorRate, baselineP95Ms };
    flaggedDates[service] = new Set();
    let run = null;
    const finishRun = () => {
      if (run && run.days >= config.anomalySustainDays) {
        anomalies.push({ ...run, issue: "sustained_error_and_latency_spike", severity: "high" });
      }
      run = null;
    };

    for (let index = 0; index < points.length; index += 1) {
      const point = points[index];
      if (seedDates.has(point.date)) continue;
      const anomaly = baselineErrorRate > 0 && baselineP95Ms > 0 &&
        Number.isFinite(point.errorRate) && Number.isFinite(point.p95Ms) &&
        point.errorRate >= baselineErrorRate * config.anomalyMultiplier &&
        point.p95Ms >= baselineP95Ms * config.anomalyMultiplier;
      if (anomaly) flaggedDates[service].add(point.date);
      if (!anomaly) {
        finishRun();
        continue;
      }
      const priorPoint = points[index - 1];
      const consecutive = run && priorPoint &&
        Date.parse(`${point.date}T00:00:00Z`) - Date.parse(`${priorPoint.date}T00:00:00Z`) === DAY_MS;
      if (!consecutive) finishRun();
      if (!run) run = { service, startDate: point.date, endDate: point.date, days: 1 };
      else { run.endDate = point.date; run.days += 1; }
    }
    finishRun();
  }
  return { anomalies, flaggedDates, seedBaselines };
}

function buildHealthStatus(rows, config = HEALTH_CONFIG) {
  const dates = [...new Set(rows.map((row) => row.date))].sort();
  if (dates.length < config.seedBaselineDays + config.evaluationDays) return {};
  const evaluationStartIndex = dates.length - config.evaluationDays;
  const evaluationDates = new Set(dates.slice(evaluationStartIndex));
  const baselineDates = new Set(dates.slice(0, evaluationStartIndex));
  const analysis = analyzeSustainedAnomalies(rows, config);
  const services = [...new Set(rows.map((row) => row.service))];
  const result = {};

  for (const service of services) {
    const serviceRows = rows.filter((row) => row.service === service);
    const flagged = analysis.flaggedDates[service] || new Set();
    let baselineRows = serviceRows.filter((row) => baselineDates.has(row.date) && !flagged.has(row.date));
    if (!baselineRows.length) baselineRows = serviceRows.filter((row) => dates.slice(0, config.seedBaselineDays).includes(row.date));
    const baselineErrorRate = median(baselineRows.filter((row) => row.requests > 0).map((row) => row.errors / row.requests));
    const baselineP95Ms = median(baselineRows.map((row) => row.p95_ms));
    const baselineDateList = baselineRows.map((row) => row.date).sort();
    const latestDate = dates.at(-1);
    const latest = serviceRows.find((row) => row.date === latestDate);
    const matchingAnomaly = analysis.anomalies.find((item) => item.service === service && item.endDate >= dates[evaluationStartIndex]);

    if (!latest) {
      result[service] = {
        status: "unknown", latestDate,
        baselineFrom: baselineDateList[0] || null,
        baselineTo: baselineDateList.at(-1) || null,
        baselineErrorRate, baselineP95Ms, errorRateRatio: null, p95Ratio: null,
        sustainedCritical: false, sustainedSince: matchingAnomaly?.startDate || null
      };
      continue;
    }

    const latestErrorRate = latest.requests > 0 ? latest.errors / latest.requests : null;
    const errorRateRatio = Number.isFinite(latestErrorRate) && baselineErrorRate > 0 ? latestErrorRate / baselineErrorRate : null;
    const p95Ratio = Number.isFinite(latest.p95_ms) && baselineP95Ms > 0 ? latest.p95_ms / baselineP95Ms : null;
    let consecutiveAboveTwo = 0;
    let sustainedCritical = false;
    let previousDate = null;
    const evaluatedRows = serviceRows.filter((row) => evaluationDates.has(row.date)).sort((a, b) => a.date.localeCompare(b.date));
    for (const row of evaluatedRows) {
      if (previousDate && Date.parse(`${row.date}T00:00:00Z`) - Date.parse(`${previousDate}T00:00:00Z`) !== DAY_MS) consecutiveAboveTwo = 0;
      const dailyErrorRate = row.requests > 0 ? row.errors / row.requests : null;
      const aboveTwo = (baselineErrorRate > 0 && dailyErrorRate > baselineErrorRate * config.degradedMultiplier) ||
        (baselineP95Ms > 0 && Number.isFinite(row.p95_ms) && row.p95_ms > baselineP95Ms * config.degradedMultiplier);
      consecutiveAboveTwo = aboveTwo ? consecutiveAboveTwo + 1 : 0;
      if (consecutiveAboveTwo >= config.criticalSustainDays) sustainedCritical = true;
      previousDate = row.date;
    }

    const latestAboveCritical = (errorRateRatio !== null && errorRateRatio >= config.criticalMultiplier) ||
      (p95Ratio !== null && p95Ratio >= config.criticalMultiplier);
    const latestAboveDegraded = (errorRateRatio !== null && errorRateRatio > config.degradedMultiplier) ||
      (p95Ratio !== null && p95Ratio > config.degradedMultiplier);
    result[service] = {
      status: latestAboveCritical || sustainedCritical ? "critical" : latestAboveDegraded ? "degraded" : "healthy",
      latestDate,
      baselineFrom: baselineDateList[0] || null,
      baselineTo: baselineDateList.at(-1) || null,
      baselineErrorRate,
      baselineP95Ms,
      latestErrorRate,
      latestP95Ms: latest.p95_ms,
      errorRateRatio,
      p95Ratio,
      sustainedCritical,
      sustainedSince: matchingAnomaly?.startDate || null
    };
  }
  return result;
}

function detectSustainedAnomalies(rows, config = HEALTH_CONFIG) {
  return analyzeSustainedAnomalies(rows, config).anomalies;
}

module.exports = { HEALTH_CONFIG, summarizeByService, buildTrend, buildHealthStatus, detectSustainedAnomalies };
