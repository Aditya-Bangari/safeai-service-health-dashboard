const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const { cleanUsageData } = require("./cleanData");
const { validateEscalationConfig } = require("./routing");
const { createApp } = require("./createApp");

const projectRoot = path.resolve(__dirname, "..");
const rawRows = JSON.parse(fs.readFileSync(path.join(projectRoot, "data", "service-usage.json"), "utf8"));
const cleanedData = cleanUsageData(rawRows);
const escalationConfig = validateEscalationConfig(
  JSON.parse(fs.readFileSync(path.join(projectRoot, "config", "escalation.json"), "utf8")),
  cleanedData.services
);

const app = createApp(cleanedData, escalationConfig, express);
app.locals.cleanedData = cleanedData;
app.locals.escalationConfig = escalationConfig;

module.exports = app;
