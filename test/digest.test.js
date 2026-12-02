const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { buildDigest } = require("../src/digest");
const { buildDigestPreviewResult } = require("../src/app");
const { buildUsageResponse } = require("../src/app");
const { generateDigests } = require("../scripts/digest");
const { parseViewState } = require("../public/urlState");

function sampleApiData() {
  const summary = [
    {
      service: "auth-api", health: { status: "healthy", latestDate: "2026-10-30", latestErrorRate: 0.002, latestP95Ms: 95, baselineErrorRate: 0.002, baselineP95Ms: 90, errorRateRatio: 1, p95Ratio: 1.1 },
      routing: { team: "Auth Platform", teamEmail: "auth@example.com" }
    },
    {
      service: "search", health: { status: "critical", latestDate: "2026-10-30", latestErrorRate: 0.03, latestP95Ms: 1200, baselineErrorRate: 0.005, baselineP95Ms: 240, errorRateRatio: 6, p95Ratio: 5, sustainedSince: "2026-10-28" },
      routing: { team: "Search Platform", teamEmail: "search@example.com" }
    },
    {
      service: "reports", health: { status: "degraded", latestDate: "2026-10-30", latestErrorRate: 0.02, latestP95Ms: 1000, baselineErrorRate: 0.01, baselineP95Ms: 900, errorRateRatio: 2, p95Ratio: 1.1 },
      routing: { team: "Reports", teamEmail: "reports@example.com" }
    }
  ];
  return {
    filters: { from: "2026-10-01", to: "2026-10-30" },
    summary,
    anomalies: [{ service: "search", startDate: "2026-10-28", endDate: "2026-10-30" }],
    trend: [{ service: "search", date: "2026-10-29", errorRate: 0.02, p95Ms: 1000 }],
    healthConfig: { degradedMultiplier: 2 },
    dataQuality: [{ service: "search", date: "2026-10-09", issue: "negative_cost", field: "cost_usd", value: -1, suggestedAction: "Notify search-team@example.com owner: verify the source cost." }]
  };
}

function testConfig(apiData) {
  return apiData.summary.map((summary, index) => ({
    service: summary.service,
    team: summary.routing.team,
    teamEmail: summary.routing.teamEmail,
    pagerDutyServiceId: `PTEST${index}`,
    escalation: [
      { level: 1, role: "Primary on-call", name: "Sample A", email: "a@example.com", phone: "+1-555-0101", escalateAfterMinutes: 15 },
      { level: 2, role: "Secondary on-call", name: "Sample B", email: "b@example.com", phone: "+1-555-0102", escalateAfterMinutes: 30 },
      { level: 3, role: "Engineering manager", name: "Sample C", email: "c@example.com", phone: "+1-555-0103" }
    ]
  }));
}

const options = { date: "2026-10-30", dashboardBaseUrl: "https://health.example.test" };

test("digest subject reports worst status and the data date", () => {
  const digest = buildDigest(sampleApiData(), options);
  assert.equal(digest.subject, "[CRITICAL] 1 service critical: search · 1 data issue · data through Oct 30, 2026");
  assert.match(digest.html, /Overall status:<\/strong> CRITICAL/);
});

test("stale digest subject uses data date and adds STALE", () => {
  const digest = buildDigest(sampleApiData(), { ...options, date: "2026-12-02" });
  assert.equal(digest.subject, "[CRITICAL] 1 service critical: search · 1 data issue · data through Oct 30, 2026 · STALE");
  assert.match(digest.text, /Data is 33 days old/);
});

test("both digest formats show latest values, date, baselines, and ratios", () => {
  const digest = buildDigest(sampleApiData(), options);
  const expected = "Error rate 3.00% (normal 0.50%) ↑6.0× · p95 1,200 ms (normal 240 ms) ↑5.0× · Oct 30";
  assert.ok(digest.text.includes(expected));
  assert.ok(digest.html.includes(expected));
});

test("critical services are first and healthy status is printed once", () => {
  const digest = buildDigest(sampleApiData(), options);
  const criticalPosition = digest.text.indexOf("CRITICAL · search");
  const degradedPosition = digest.text.indexOf("DEGRADED · reports");
  const healthyPosition = digest.text.indexOf("HEALTHY · auth-api");
  assert.ok(criticalPosition >= 0 && criticalPosition < degradedPosition && degradedPosition < healthyPosition);
  assert.match(digest.text, /ONGOING/);
  assert.match(digest.text, /sustained since Oct 28, 2026/);
  assert.doesNotMatch(digest.text, /HEALTHY · auth-api \[HEALTHY\]/);
});

test("team filter excludes services owned by other teams and labels an action", () => {
  const digest = buildDigest(sampleApiData(), { ...options, team: "Search Platform" });
  assert.match(digest.text, /search/);
  assert.doesNotMatch(digest.text, /auth-api|reports@example\.com|Auth Platform/);
  assert.match(digest.text, /Search Platform · search@example.com/);
  assert.match(digest.text, /Negative cost/);
  assert.match(digest.text, /Action: verify the source cost\./);
  assert.doesNotMatch(digest.text, /Notify .*owner/);
});

test("all-teams issues include their owning team", () => {
  const digest = buildDigest(sampleApiData(), options);
  assert.match(digest.text, /Negative cost.*Owner: Search Platform/);
});

test("untrusted service names and issue text are escaped in digest HTML", () => {
  const apiData = sampleApiData();
  apiData.summary.push({
    service: "<script>alert(1)</script>",
    health: { status: "healthy", latestDate: "2026-10-30", latestErrorRate: 0, latestP95Ms: 20, baselineErrorRate: 0.001, baselineP95Ms: 25, errorRateRatio: 0, p95Ratio: 0.8 },
    routing: { team: "Safe Team", teamEmail: "safe@example.com" }
  });
  apiData.dataQuality.push({ service: "<script>alert(1)</script>", date: "2026-10-30", issue: "<script>issue</script>", suggestedAction: "Review <script>input</script>." });
  const digest = buildDigest(apiData, options);
  assert.match(digest.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(digest.html, /&lt;Script&gt;Issue&lt;\/Script&gt;/);
  assert.doesNotMatch(digest.html, /<script>/i);
});

test("digest preview validates unknown, invalid, and repeated parameters with 400", () => {
  const config = require("../config/escalation.json");
  for (const query of [
    { team: "Made-up team" },
    { date: "2026-02-30" },
    { date: ["2026-10-30", "2026-10-31"] },
    { team: ["Search Platform", "Auth Platform"] }
  ]) {
    const result = buildDigestPreviewResult(query, null, config, { now: new Date("2026-10-30T12:00:00Z") });
    assert.equal(result.status, 400);
    assert.equal(result.contentType, "text/plain");
    assert.ok(result.body.length > 0);
  }
});

test("API data-quality action names the owning team and team email", () => {
  const rawRows = require("../data/service-usage.json");
  const { cleanUsageData } = require("../src/cleanData");
  const config = require("../config/escalation.json");
  const result = buildUsageResponse(cleanUsageData(rawRows), {}, config);
  assert.equal(result.status, 200);
  assert.ok(result.body.dataQuality.some((issue) =>
    issue.suggestedAction.startsWith("Notify Search Platform (search-team@example.com):")
  ));
});

test("service links use the validated shareable URL format", () => {
  const digest = buildDigest(sampleApiData(), options);
  const links = [...digest.html.matchAll(/href="([^"]+)"/g)].map((match) => new URL(match[1].replace(/&amp;/g, "&")));
  assert.equal(links.length, 3);
  for (const link of links) {
    assert.equal(link.origin, "https://health.example.test");
    const parsed = parseViewState(link.searchParams, link.hash, { services: ["auth-api", "search", "reports"], dateRange: { from: "2026-10-01", to: "2026-10-30" } });
    assert.deepEqual(parsed.rejected, []);
    assert.equal(parsed.state.detail, parsed.state.service);
    assert.equal(parsed.state.view, "cards");
  }
});

test("digest HTML has no external assets or non-dashboard links", () => {
  const digest = buildDigest(sampleApiData(), options);
  const links = [...digest.html.matchAll(/href="([^"]+)"/g)].map((match) => new URL(match[1].replace(/&amp;/g, "&")));
  assert.ok(links.every((link) => link.origin === "https://health.example.test"));
  assert.doesNotMatch(digest.html, /<(?:img|script|link)\b|url\s*\(/i);
  assert.match(digest.html, /style="[^"]+"/);
  assert.match(digest.text, /DATA-QUALITY ISSUES/);
});

test("without SMTP_URL, digest files are written to the supplied temporary outbox and no sender is created", async () => {
  const apiData = sampleApiData();
  const outbox = fs.mkdtempSync(path.join(os.tmpdir(), "health-digest-no-smtp-"));
  const previousSmtp = process.env.SMTP_URL;
  let transportCreations = 0;
  delete process.env.SMTP_URL;
  try {
    await generateDigests({
      date: options.date,
      outboxDirectory: outbox,
      apiData,
      config: testConfig(apiData),
      transporterFactory: () => { transportCreations += 1; throw new Error("No SMTP transport should be created."); }
    });
    assert.equal(transportCreations, 0);
    assert.equal(fs.readdirSync(outbox).filter((name) => name.endsWith(".html")).length, 3);
    assert.equal(fs.readdirSync(outbox).filter((name) => name.endsWith(".txt")).length, 3);
    assert.equal(fs.existsSync(path.join(outbox, ".last-sent.json")), false);
  } finally {
    if (previousSmtp === undefined) delete process.env.SMTP_URL;
    else process.env.SMTP_URL = previousSmtp;
    fs.rmSync(outbox, { recursive: true, force: true });
  }
});

test("repeated digest generation sends only once per team and date", async () => {
  const apiData = sampleApiData();
  const outbox = fs.mkdtempSync(path.join(os.tmpdir(), "health-digest-smtp-"));
  const previousSmtp = process.env.SMTP_URL;
  let sent = 0;
  process.env.SMTP_URL = "smtp://stub.invalid";
  const transporterFactory = () => ({ sendMail: async () => { sent += 1; } });
  try {
    const args = { date: options.date, outboxDirectory: outbox, apiData, config: testConfig(apiData), transporterFactory };
    await generateDigests(args);
    assert.equal(sent, 3);
    await generateDigests(args);
    assert.equal(sent, 3);
  } finally {
    if (previousSmtp === undefined) delete process.env.SMTP_URL;
    else process.env.SMTP_URL = previousSmtp;
    fs.rmSync(outbox, { recursive: true, force: true });
  }
});
