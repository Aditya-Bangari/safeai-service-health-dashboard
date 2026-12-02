const defaultEscalationConfig = require("../config/escalation.json");

function findServiceConfig(service, config = defaultEscalationConfig) {
  const entries = Array.isArray(config) ? config : [];
  return entries.find((entry) => entry.service === service);
}

function validateEscalationConfig(config, expectedServices) {
  const services = [...expectedServices];
  if (!Array.isArray(config)) throw new Error("Escalation config invalid: expected an array of service entries.");
  const names = config.map((entry) => entry && entry.service);
  const duplicates = names.filter((name, index) => names.indexOf(name) !== index);
  const missing = services.filter((service) => !names.includes(service));
  const unexpected = names.filter((service) => !services.includes(service));
  if (config.length !== services.length || missing.length || unexpected.length || duplicates.length) {
    const details = [
      missing.length ? `missing services: ${missing.join(", ")}` : null,
      unexpected.length ? `unexpected services: ${unexpected.join(", ")}` : null,
      duplicates.length ? `duplicate services: ${[...new Set(duplicates)].join(", ")}` : null
    ].filter(Boolean).join("; ");
    throw new Error(`Escalation config invalid: expected exactly one entry for each service${details ? ` (${details})` : ""}.`);
  }

  for (const entry of config) {
    const required = ["team", "teamEmail", "pagerDutyServiceId"];
    const missingFields = required.filter((field) => typeof entry[field] !== "string" || !entry[field].trim());
    if (missingFields.length) throw new Error(`Escalation config invalid for ${entry.service}: missing ${missingFields.join(", ")}.`);
    if (!Array.isArray(entry.escalation) || entry.escalation.length !== 3) {
      throw new Error(`Escalation config invalid for ${entry.service}: escalation must contain exactly levels 1, 2, and 3.`);
    }

    const levels = entry.escalation;
    if (levels.some((level, index) => level.level !== index + 1)) {
      throw new Error(`Escalation config invalid for ${entry.service}: escalation must contain exactly levels 1, 2, and 3.`);
    }
    for (const level of levels) {
      const levelFields = ["role", "name", "email", "phone"];
      const missingLevelFields = levelFields.filter((field) => typeof level[field] !== "string" || !level[field].trim());
      if (missingLevelFields.length) {
        throw new Error(`Escalation config invalid for ${entry.service} level ${level.level}: missing ${missingLevelFields.join(", ")}.`);
      }
      if (level.level < 3 && (!Number.isFinite(level.escalateAfterMinutes) || level.escalateAfterMinutes <= 0)) {
        throw new Error(`Escalation config invalid for ${entry.service} level ${level.level}: escalateAfterMinutes must be a positive number.`);
      }
    }
  }
  return config;
}

function routeFor(service, healthStatus, dataQualityIssues = [], config = defaultEscalationConfig) {
  const owner = findServiceConfig(service, config);
  if (!owner) throw new Error(`No escalation config for service ${service}.`);
  if (Array.isArray(dataQualityIssues) && dataQualityIssues.length > 0) {
    return {
      service,
      action: "ticket",
      page: false,
      team: owner.team,
      teamEmail: owner.teamEmail,
      issueCount: dataQualityIssues.length
    };
  }
  if (healthStatus === "critical") {
    return {
      service,
      action: "page",
      page: true,
      team: owner.team,
      teamEmail: owner.teamEmail,
      pagerDutyServiceId: owner.pagerDutyServiceId,
      target: { level: 1, role: owner.escalation[0].role },
      escalationTimeline: owner.escalation.map((level, index) => ({
        level: level.level,
        role: level.role,
        afterMinutes: owner.escalation.slice(0, index).reduce((total, previous) => total + (previous.escalateAfterMinutes || 0), 0)
      }))
    };
  }
  if (healthStatus === "degraded") {
    return { service, action: "notify_team", page: false, team: owner.team, teamEmail: owner.teamEmail };
  }
  return { service, action: "none", page: false, team: owner.team, teamEmail: owner.teamEmail };
}

function buildPagerDutyEvent(service, health, anomaly, config = defaultEscalationConfig) {
  const owner = findServiceConfig(service, config);
  if (!owner) throw new Error(`No escalation config for service ${service}.`);
  const issue = anomaly && anomaly.issue ? anomaly.issue : "health_status";
  const startDate = anomaly && anomaly.startDate ? anomaly.startDate : health.latestDate;
  const status = health && health.status ? health.status : "unknown";
  const severity = status === "critical" ? "critical" : status === "degraded" ? "warning" : "info";
  const errorRatio = Number.isFinite(health.errorRateRatio) ? health.errorRateRatio : null;
  const p95Ratio = Number.isFinite(health.p95Ratio) ? health.p95Ratio : null;
  return {
    event_action: "trigger",
    dedup_key: `${service}:${issue}:${startDate || "unknown-date"}`,
    payload: {
      summary: `${service} health is ${status}; error-rate baseline ratio ${errorRatio === null ? "unavailable" : errorRatio.toFixed(1) + "x"}, p95 baseline ratio ${p95Ratio === null ? "unavailable" : p95Ratio.toFixed(1) + "x"}.`,
      severity,
      source: "service-health-dashboard",
      custom_details: {
        service,
        team: owner.team,
        pagerDutyServiceId: owner.pagerDutyServiceId,
        healthStatus: status,
        latestDate: health.latestDate || null,
        anomaly: anomaly || null,
        baselineRatios: { errorRate: errorRatio, p95: p95Ratio }
      }
    }
  };
}

function maskPhone(phone) {
  return phone.replace(/^(\+1-555-)(\d{4})$/, "$1***-$2");
}

module.exports = { validateEscalationConfig, routeFor, buildPagerDutyEvent, maskPhone, findServiceConfig };
