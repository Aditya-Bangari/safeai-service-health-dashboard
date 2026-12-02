const DAY_MS = 24 * 60 * 60 * 1000;

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function stableFingerprint(row) {
  return JSON.stringify(
    Object.keys(row)
      .sort()
      .map((key) => [key, row[key]])
  );
}

function rowMetrics(row) {
  return {
    requests: row.requests,
    errorRate: row.requests > 0 ? row.errors / row.requests : null,
    p95Ms: row.p95_ms,
    costUsd: row.cost_usd
  };
}

function buildBaselines(rows, services) {
  return Object.fromEntries(
    services.map((service) => {
      const serviceRows = rows.filter((row) => row.service === service);
      return [
        service,
        {
          requests: median(serviceRows.map((row) => row.requests)),
          errorRate: median(
            serviceRows
              .filter((row) => row.requests > 0)
              .map((row) => row.errors / row.requests)
          ),
          p95Ms: median(serviceRows.map((row) => row.p95_ms)),
          costUsd: median(
            serviceRows
              .filter((row) => Number.isFinite(row.cost_usd) && row.cost_usd >= 0)
              .map((row) => row.cost_usd)
          )
        }
      ];
    })
  );
}

function similarityScore(row, baseline) {
  if (!baseline) return Number.POSITIVE_INFINITY;
  const metrics = rowMetrics(row);
  const pairs = [
    [metrics.requests, baseline.requests],
    [metrics.errorRate, baseline.errorRate],
    [metrics.p95Ms, baseline.p95Ms],
    [metrics.costUsd >= 0 ? metrics.costUsd : null, baseline.costUsd]
  ];
  const distances = pairs
    .filter(([value, typical]) => Number.isFinite(value) && value > 0 && Number.isFinite(typical) && typical > 0)
    .map(([value, typical]) => Math.abs(Math.log(value / typical)));

  return distances.length >= 3
    ? distances.reduce((sum, distance) => sum + distance, 0) / distances.length
    : Number.POSITIVE_INFINITY;
}

function makeIssue({
  service,
  date,
  field,
  value,
  issue,
  action,
  severity = "medium",
  suggestedAction,
  relatedService
}) {
  return {
    service,
    date,
    field,
    value,
    issue,
    action,
    severity,
    suggestedAction,
    ...(relatedService ? { relatedService } : {})
  };
}

function listDates(rows) {
  const dates = rows.map((row) => row.date).filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date));
  if (dates.length === 0) return [];
  const start = Date.parse(`${dates.sort()[0]}T00:00:00Z`);
  const end = Date.parse(`${dates.at(-1)}T00:00:00Z`);
  const result = [];
  for (let timestamp = start; timestamp <= end; timestamp += DAY_MS) {
    result.push(new Date(timestamp).toISOString().slice(0, 10));
  }
  return result;
}

/** Clean rows once at startup and return an audit trail for every adjustment. */
function cleanUsageData(inputRows) {
  const dataQuality = [];
  const seen = new Set();
  const rows = [];

  for (const input of inputRows) {
    const row = { ...input };
    const fingerprint = stableFingerprint(row);
    if (seen.has(fingerprint)) {
      dataQuality.push(
        makeIssue({
          service: String(row.service || "unknown").toLowerCase(),
          date: row.date,
          field: "row",
          value: row,
          issue: "exact_duplicate",
          action: "deduped",
          severity: "medium",
          suggestedAction: `Notify ${String(row.service || "unknown").toLowerCase()} owner: duplicate usage row for ${row.date}; check the upstream export.`
        })
      );
      continue;
    }
    seen.add(fingerprint);
    rows.push(row);
  }

  const services = [...new Set(rows.map((row) => String(row.service).toLowerCase()))].sort();
  const dates = listDates(rows);
  const canonicalRows = rows.filter((row) => row.service === String(row.service).toLowerCase());
  const baselines = buildBaselines(canonicalRows, services);
  const initialCoverage = new Set(
    canonicalRows.map((row) => `${row.service}|${row.date}`)
  );
  const reassignedGaps = new Map();
  const cleanedRows = [];

  for (const row of rows) {
    const originalName = String(row.service);
    const normalizedName = originalName.toLowerCase();
    if (originalName !== normalizedName) {
      const sourceScore = similarityScore(row, baselines[normalizedName]);
      const candidates = services
        .filter((service) => service !== normalizedName)
        .map((service) => ({ service, score: similarityScore(row, baselines[service]) }))
        .sort((a, b) => a.score - b.score);
      const best = candidates[0];
      const targetHasGap = best && !initialCoverage.has(`${best.service}|${row.date}`);
      const clearlyMatchesOtherService =
        best &&
        targetHasGap &&
        best.score <= 0.35 &&
        best.score < sourceScore * 0.35;

      if (!clearlyMatchesOtherService) {
        dataQuality.push(
          makeIssue({
            service: normalizedName,
            date: row.date,
            field: "service",
            value: originalName,
            issue: "ambiguous_service_label",
            action: "excluded",
            severity: "high",
            suggestedAction: `Notify ${normalizedName} owner: this row's metrics do not clearly match another service; confirm the source label before including it.`,
            relatedService: best?.service
          })
        );
        if (best) {
          dataQuality.push(
            makeIssue({
              service: best.service,
              date: row.date,
              field: "service",
              value: originalName,
              issue: "ambiguous_service_label",
              action: "excluded",
              severity: "high",
              suggestedAction: `Notify ${best.service} owner: a row may belong to this service, but the metrics were not a strong enough match to reassign safely.`,
              relatedService: normalizedName
            })
          );
        }
        continue;
      }

      reassignedGaps.set(`${best.service}|${row.date}`, { originalName, target: best.service });
      dataQuality.push(
        makeIssue({
          service: best.service,
          date: row.date,
          field: "service",
          value: originalName,
          issue: "service_name_mismatch",
          action: "reassigned_for_display",
          severity: "high",
          suggestedAction: `Notify ${best.service} owner: this row was assigned here because its metrics match this service's median profile and this date was missing. Correct the source label.`,
          relatedService: normalizedName
        })
      );
      dataQuality.push(
        makeIssue({
          service: normalizedName,
          date: row.date,
          field: "service",
          value: originalName,
          issue: "service_name_mismatch",
          action: "row_reassigned_away",
          severity: "high",
          suggestedAction: `Notify ${normalizedName} owner: the mislabelled row was removed from this service to avoid a false traffic spike. Correct the source label.`,
          relatedService: best.service
        })
      );
      cleanedRows.push({ ...row, service: best.service });
      continue;
    }

    cleanedRows.push(row);
  }

  const finalCoverage = new Set(cleanedRows.map((row) => `${row.service}|${row.date}`));
  for (const service of services) {
    for (const date of dates) {
      const key = `${service}|${date}`;
      if (initialCoverage.has(key)) continue;
      const reassignment = reassignedGaps.get(key);
      const resolved = finalCoverage.has(key) && reassignment;
      dataQuality.push(
        makeIssue({
          service,
          date,
          field: "date",
          value: date,
          issue: "missing_service_day",
          action: resolved ? "resolved_by_reassignment" : "gap_visible",
          severity: resolved ? "medium" : "high",
          suggestedAction: resolved
            ? `Notify ${service} owner: the missing day was filled from a row labelled ${reassignment.originalName}; correct the upstream service label.`
            : `Notify ${service} owner: no usage row was supplied for ${date}; check the source export. The dashboard will leave this as a gap.`
        })
      );
    }
  }

  for (const row of cleanedRows) {
    if (row.p95_ms === null) {
      dataQuality.push(
        makeIssue({
          service: row.service,
          date: row.date,
          field: "p95_ms",
          value: null,
          issue: "null_latency",
          action: "excluded_from_latency_aggregates",
          severity: "low",
          suggestedAction: `Notify ${row.service} owner: p95 latency was not measured; check telemetry and do not substitute zero.`
        })
      );
    }
    if (Number.isFinite(row.cost_usd) && row.cost_usd < 0) {
      const negativeCost = row.cost_usd;
      row.cost_usd = null;
      dataQuality.push(
        makeIssue({
          service: row.service,
          date: row.date,
          field: "cost_usd",
          value: negativeCost,
          issue: "negative_cost",
          action: "excluded_from_cost_totals",
          severity: "high",
          suggestedAction: `Notify ${row.service} owner: negative cost is not expected for usage billing; if this is a credit, send it as a separate credit_usd field.`
        })
      );
    }
  }

  return { rows: cleanedRows, dataQuality, services, dateRange: dates.length ? { from: dates[0], to: dates.at(-1) } : null };
}

module.exports = { cleanUsageData, median, similarityScore };
