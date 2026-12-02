const app = require("./src/app");
const { startDigestScheduler, nextCronRun, formatScheduledRun, isDigestSchedulerEnabled } = require("./src/digestScheduler");
const { generateDigests } = require("./scripts/digest");

const { cleanedData } = app.locals;
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || "127.0.0.1";

app.listen(port, host, () => {
  console.log(`Service health dashboard listening at http://${host}:${port}`);
  console.log(`Loaded ${cleanedData.rows.length} cleaned rows; recorded ${cleanedData.dataQuality.length} data-quality findings.`);
  if (isDigestSchedulerEnabled()) {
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
