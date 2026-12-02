const fs = require("node:fs");
const path = require("node:path");
const nodemailer = require("nodemailer");
const { cleanUsageData } = require("../src/cleanData");
const { buildUsageResponse } = require("../src/createApp");
const { validateEscalationConfig } = require("../src/routing");
const { buildDigest } = require("../src/digest");
const { dateInTimeZone } = require("../src/digestScheduler");
const { resolveDashboardBaseUrl } = require("../src/dashboardUrl");

const root = path.join(__dirname, "..");
const sampleEscalationConfig = require("../config/escalation.json");

function readApplicationData(config = sampleEscalationConfig) {
  const rawRows = JSON.parse(fs.readFileSync(path.join(root, "data", "service-usage.json"), "utf8"));
  const cleanedData = cleanUsageData(rawRows);
  const validatedConfig = validateEscalationConfig(config, cleanedData.services);
  const result = buildUsageResponse(cleanedData, {}, validatedConfig);
  if (result.status !== 200) throw new Error("Could not build API data for the daily digest.");
  return result.body;
}

function teamRecipients(config) {
  const teams = new Map();
  for (const entry of config) {
    if (!teams.has(entry.team)) teams.set(entry.team, entry.teamEmail);
    else if (teams.get(entry.team) !== entry.teamEmail) {
      throw new Error(`Digest team ${entry.team} has more than one recipient email.`);
    }
  }
  return [...teams.entries()].map(([team, email]) => ({ team, email }));
}

function teamSlug(team) {
  return team.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "team";
}

function saveLastSent(file, state) {
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(state, null, 2) + "\n", "utf8");
  fs.renameSync(temporary, file);
}

async function generateDigests({
  date,
  timeZone = process.env.DIGEST_TZ || "UTC",
  outboxDirectory,
  config = sampleEscalationConfig,
  apiData,
  transporterFactory = (url) => nodemailer.createTransport(url)
} = {}) {
  if (process.env.VERCEL) {
    throw new Error("Digest outbox generation is only available locally; use /digest/preview on Vercel.");
  }
  const reportDate = date || dateInTimeZone(new Date(), timeZone);
  const resolvedApiData = apiData || readApplicationData(config);
  const expectedServices = resolvedApiData.summary.map((summary) => summary.service);
  const validatedConfig = validateEscalationConfig(config, expectedServices);
  const baseUrl = resolveDashboardBaseUrl();
  const outbox = outboxDirectory || path.join(root, "outbox");
  fs.mkdirSync(outbox, { recursive: true });
  const stateFile = path.join(outbox, ".last-sent.json");
  let lastSent = {};
  try { lastSent = JSON.parse(fs.readFileSync(stateFile, "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }

  const transporter = process.env.SMTP_URL ? transporterFactory(process.env.SMTP_URL) : null;
  for (const { team, email } of teamRecipients(validatedConfig)) {
    const digest = buildDigest(resolvedApiData, { date: reportDate, dashboardBaseUrl: baseUrl, team });
    const basename = `${reportDate}-${teamSlug(team)}`;
    fs.writeFileSync(path.join(outbox, `${basename}.html`), digest.html, "utf8");
    fs.writeFileSync(path.join(outbox, `${basename}.txt`), digest.text, "utf8");
    if (transporter && lastSent[team] !== reportDate) {
      await transporter.sendMail({
        from: process.env.DIGEST_FROM || "Service Health Digest <service-health@example.com>",
        to: email,
        subject: digest.subject,
        html: digest.html,
        text: digest.text
      });
      lastSent[team] = reportDate;
      saveLastSent(stateFile, lastSent);
      process.stdout.write(`Sent ${team} digest to ${email}.\n`);
    } else if (transporter) {
      process.stdout.write(`Skipped ${team}; digest already sent for ${reportDate}.\n`);
    } else {
      process.stdout.write(`Wrote ${team} digest for ${email} to ${path.basename(outbox)}/${basename}.{html,txt}.\n`);
    }
  }
  return { date: reportDate, outbox };
}

if (require.main === module) {
  generateDigests().catch((error) => {
    console.error(`Daily digest failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { generateDigests, teamRecipients, readApplicationData };
