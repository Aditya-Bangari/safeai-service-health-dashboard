const test = require("node:test");
const assert = require("node:assert/strict");
const { parseCronExpression, cronMatches, dateInTimeZone, nextCronRun, formatScheduledRun } = require("../src/digestScheduler");

test("daily digest cron schedule matches the configured time in its time zone", () => {
  const schedule = parseCronExpression("30 9 * * *");
  assert.equal(cronMatches(new Date("2026-12-02T04:00:00Z"), schedule, "Asia/Kolkata"), true);
  assert.equal(cronMatches(new Date("2026-12-02T03:59:00Z"), schedule, "Asia/Kolkata"), false);
  assert.equal(dateInTimeZone(new Date("2026-12-02T04:00:00Z"), "Asia/Kolkata"), "2026-12-02");
});

test("digest scheduler rejects malformed cron and timezone values", () => {
  assert.throws(() => parseCronExpression("30 9 * *"), /five cron fields/);
  assert.throws(() => cronMatches(new Date(), "30 9 * * *", "Unknown/Zone"), /time zone/i);
});

test("next scheduler run is logged in the configured timezone", () => {
  const next = nextCronRun(new Date("2026-12-02T03:59:00Z"), "30 9 * * *", "Asia/Kolkata");
  assert.equal(next.toISOString(), "2026-12-02T04:00:00.000Z");
  assert.match(formatScheduledRun(next, "Asia/Kolkata"), /Dec 2, 2026, 9:30 AM GMT\+5:30/);
});
