const test = require("node:test");
const assert = require("node:assert/strict");
const { parseViewState, serializeViewState, presetViewState, daysOld } = require("../public/urlState");

const meta = {
  services: ["search", "reports"],
  dateRange: { from: "2026-10-01", to: "2026-10-30" }
};

test("view state round-trips through URL serialization", () => {
  const state = { service: "search", from: "2026-10-20", to: "2026-10-30", metric: "p95Ms", detail: "search", section: "trends", view: "table" };
  const parsed = parseViewState(serializeViewState(state), "#trends", meta);
  assert.deepEqual(parsed, { state, rejected: [] });
});

test("service view defaults to cards", () => {
  const parsed = parseViewState("", "", meta);
  assert.equal(parsed.state.view, "cards");
  assert.deepEqual(parsed.rejected, []);
});

test("invalid service view falls back to cards and is reported", () => {
  const parsed = parseViewState("view=grid", "", meta);
  assert.equal(parsed.state.view, "cards");
  assert.deepEqual(parsed.rejected, ["view"]);
});

test("invalid service and metric fall back to defaults and are reported", () => {
  const parsed = parseViewState("service=missing&metric=bogus", "", meta);
  assert.equal(parsed.state.service, "all");
  assert.equal(parsed.state.metric, "errorRate");
  assert.deepEqual(parsed.rejected, ["service", "metric"]);
});

test("from after to resets both dates to the full range", () => {
  const parsed = parseViewState("from=2026-10-25&to=2026-10-10", "", meta);
  assert.equal(parsed.state.from, meta.dateRange.from);
  assert.equal(parsed.state.to, meta.dateRange.to);
  assert.deepEqual(parsed.rejected, ["from", "to"]);
});

test("one invalid date resets both dates to the full range", () => {
  const parsed = parseViewState("from=not-a-date&to=2026-10-15", "", meta);
  assert.equal(parsed.state.from, meta.dateRange.from);
  assert.equal(parsed.state.to, meta.dateRange.to);
  assert.deepEqual(parsed.rejected, ["from", "to"]);
});

test("out-of-range dates are clamped to the dataset", () => {
  const parsed = parseViewState("from=2026-09-30&to=2026-11-01", "", meta);
  assert.equal(parsed.state.from, meta.dateRange.from);
  assert.equal(parsed.state.to, meta.dateRange.to);
  assert.deepEqual(parsed.rejected, ["from", "to"]);
});

test("last seven day preset writes absolute dates", () => {
  const state = { service: "all", from: "2026-10-01", to: "2026-10-30", metric: "errorRate", detail: null, section: null };
  const preset = presetViewState("last7", state, meta);
  assert.equal(preset.from, "2026-10-24");
  assert.equal(preset.to, "2026-10-30");
  assert.match(serializeViewState(preset), /from=2026-10-24/);
  assert.doesNotMatch(serializeViewState(preset), /last7/);
});

test("last fourteen day preset uses the dataset end and writes absolute dates", () => {
  const state = { service: "all", from: "2026-10-01", to: "2026-10-12", metric: "errorRate", detail: null, section: null };
  const preset = presetViewState("last14", state, meta);
  assert.equal(preset.from, "2026-10-17");
  assert.equal(preset.to, "2026-10-30");
  assert.match(serializeViewState(preset), /from=2026-10-17/);
});

test("data age uses whole UTC calendar days", () => {
  assert.equal(daysOld("2026-10-30", "2026-12-02"), 33);
});

test("date-range formatting uses a compact shared year", () => {
  const { formatDateRange } = require("../public/urlState");
  assert.equal(formatDateRange("2026-10-20", "2026-10-30"), "Oct 20 – Oct 30, 2026");
});

test("script-like service values are rejected", () => {
  const parsed = parseViewState("service=%3Cscript%3E", "", meta);
  assert.equal(parsed.state.service, "all");
  assert.deepEqual(parsed.rejected, ["service"]);
});
