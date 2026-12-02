const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { cleanUsageData } = require("../src/cleanData");
const { summarizeByService } = require("../src/metrics");
const { countServiceDays } = require("../public/dashboardMetrics");

test("service-days card count follows the selected service and date-range rows", () => {
  const sourceRows = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", "service-usage.json"), "utf8"));
  const cleanedData = cleanUsageData(sourceRows);
  const dateRangeRows = cleanedData.rows.filter((row) => row.date >= "2026-10-01" && row.date <= "2026-10-30");
  const summaries = summarizeByService(dateRangeRows);

  assert.equal(countServiceDays(summaries, "search"), 30);
  assert.equal(countServiceDays(summaries, "all"), 240);
});
