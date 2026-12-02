const fs = require("node:fs");
const path = require("node:path");
const { cleanUsageData } = require("./src/cleanData");
const { validateEscalationConfig } = require("./src/routing");
const { createApp } = require("./src/app");
const { startDigestScheduler, nextCronRun, formatScheduledRun } = require("./src/digestScheduler");
const { generateDigests } = require("./scripts/digest");

const dataPath = path.join(__dirname, "data", "service-usage.json");
const rawRows = JSON.parse(fs.readFileSync(dataPath, "utf8"));
const cleanedData = cleanUsageData(rawRows);
const escalationPath = path.join(__dirname, "config", "escalation.json");
const escalationConfig = validateEscalationConfig(
  JSON.parse(fs.readFileSync(escalationPath, "utf8")),
  cleanedData.services
);
const app = createApp(cleanedData, escalationConfig);
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || "127.0.0.1";

app.listen(port, host, () => {
  console.log(`Service health dashboard listening at http://${host}:${port}`);
  console.log(`Loaded ${cleanedData.rows.length} cleaned rows; recorded ${cleanedData.dataQuality.length} data-quality findings.`);
  if (process.env.DIGEST_SCHEDULE) {
    const timeZone = process.env.DIGEST_TZ || "UTC";
    try {
      const nextRun = nextCronRun(new Date(), process.env.DIGEST_SCHEDULE, timeZone);
      startDigestScheduler({
        cronExpression: process.env.DIGEST_SCHEDULE,
        timeZone,
        run: (date) => generateDigests({ date, timeZone })
      });
      console.log(`Daily digest scheduler enabled: ${process.env.DIGEST_SCHEDULE} (${timeZone}).`);
      console.log(`Next daily digest run: ${formatScheduledRun(nextRun, timeZone)}.`);
    } catch (error) {
      console.error(`Daily digest scheduler not started: ${error.message}`);
      process.exitCode = 1;
    }
  }
});
