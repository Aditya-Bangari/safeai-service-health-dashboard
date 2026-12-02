const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { generateDigests } = require("../scripts/digest");
const { isDigestSchedulerEnabled } = require("../src/digestScheduler");
const { resolveDashboardBaseUrl } = require("../src/dashboardUrl");

function invokeRoute(app, routePath, request) {
  const layer = app.router.stack.find((item) => item.route && item.route.path === routePath);
  assert.ok(layer, `Express registers ${routePath}`);
  let statusCode = 200;
  let body;
  let contentType;
  const headers = {};
  const response = {
    setHeader(name, value) { headers[name] = value; },
    status(code) { statusCode = code; return this; },
    type(value) { contentType = value; return this; },
    json(value) { body = value; return this; },
    send(value) { body = value; return this; },
    sendFile(filePath) { body = fs.readFileSync(filePath, "utf8"); contentType = "text/html"; return this; }
  };
  layer.route.stack[0].handle(request, response);
  return { statusCode, body, contentType, headers };
}

test("src/app exports the Express app and serves services without opening a listener", () => {
  const entryPath = require.resolve("../src/app");
  const originalListen = http.Server.prototype.listen;
  let app;
  http.Server.prototype.listen = () => { throw new Error("The Vercel entry must not listen."); };
  try {
    delete require.cache[entryPath];
    app = require("../src/app");
  } finally {
    http.Server.prototype.listen = originalListen;
  }

  assert.equal(typeof app, "function");
  assert.equal(app.enabled("x-powered-by"), false);
  assert.equal(app.locals.cleanedData.rows.length, 240);

  const services = invokeRoute(app, "/api/services", {});
  assert.equal(services.statusCode, 200);
  assert.equal(services.body.services.length, 8);

  const home = invokeRoute(app, "/", {});
  assert.equal(home.statusCode, 200);
  assert.match(home.contentType, /text\/html/);
  assert.match(home.body, /Service health dashboard/i);

  const usage = invokeRoute(app, "/api/usage", { query: {} });
  assert.equal(usage.statusCode, 200);
  assert.equal(usage.body.summary.length, 8);
  const preview = invokeRoute(app, "/digest/preview", { query: { team: "Search Platform", date: "2026-10-30" } });
  assert.equal(preview.statusCode, 200);
  assert.match(preview.contentType, /text\/html/);
  assert.match(preview.body, /\[CRITICAL\]/);
  assert.match(preview.headers["Content-Security-Policy"], /style-src 'unsafe-inline'/);
});

test("Vercel config includes runtime data and sets a static-asset CSP", () => {
  const config = require("../vercel.json");
  const includeFiles = config.functions["src/app.js"].includeFiles;
  assert.match(includeFiles, /data/);
  assert.match(includeFiles, /config/);
  assert.match(includeFiles, /public/);
  assert.match(config.headers[0].headers[0].value, /default-src 'self'/);
  assert.doesNotMatch(config.headers[0].headers[0].value, /style-src/);
  assert.ok(fs.existsSync(path.join(__dirname, "..", "public", "index.html")));
});

test("Vercel public assets include Chart.js and all linked font styles and files", () => {
  const publicRoot = path.join(__dirname, "..", "public");
  assert.ok(fs.statSync(path.join(publicRoot, "vendor", "chart.js")).size > 100_000);
  for (const [family, weights] of [["lato", ["400", "700"]], ["barlow", ["300", "500", "600"]]]) {
    for (const weight of weights) {
      const cssPath = path.join(publicRoot, "vendor", "fonts", family, `${weight}.css`);
      const css = fs.readFileSync(cssPath, "utf8");
      assert.match(css, /@font-face/);
      for (const match of css.matchAll(/url\((['"]?)\.\/files\/([^'")]+)\1\)/g)) {
        assert.ok(fs.existsSync(path.join(path.dirname(cssPath), "files", match[2])), `${family} ${weight} includes ${match[2]}`);
      }
    }
  }
});

test("digest URL uses configured production URL, then Vercel URL, then local fallback", () => {
  assert.equal(resolveDashboardBaseUrl({ DASHBOARD_BASE_URL: "https://custom.example" }), "https://custom.example");
  assert.equal(resolveDashboardBaseUrl({ VERCEL_PROJECT_PRODUCTION_URL: "service-health.vercel.app" }), "https://service-health.vercel.app");
  assert.equal(resolveDashboardBaseUrl({ VERCEL_PROJECT_PRODUCTION_URL: "https://service-health.vercel.app" }), "https://service-health.vercel.app");
  assert.equal(resolveDashboardBaseUrl({ PORT: "4000" }), "http://127.0.0.1:4000");
});

test("Vercel disables local digest scheduling and outbox writes", async () => {
  assert.equal(isDigestSchedulerEnabled({ VERCEL: "1", DIGEST_SCHEDULE: "30 9 * * *" }), false);
  assert.equal(isDigestSchedulerEnabled({ DIGEST_SCHEDULE: "30 9 * * *" }), true);

  const temporaryRoot = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "service-health-vercel-readonly-"));
  const outboxDirectory = path.join(temporaryRoot, "outbox");
  const previousVercel = process.env.VERCEL;
  process.env.VERCEL = "1";
  try {
    await assert.rejects(generateDigests({ outboxDirectory }), /only available locally/);
    assert.equal(fs.existsSync(outboxDirectory), false);
  } finally {
    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
});
