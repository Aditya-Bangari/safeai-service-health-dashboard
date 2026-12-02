# Service health dashboard

This is a first screen for an on-call engineer, service owner, or engineering manager reviewing 30 days of usage across eight services. In a few seconds, it should show what is broken, where to look first, and whether the underlying data is trustworthy. It turns daily usage records into service-level signals and reports corrections instead of hiding them.

![Dashboard](docs/screenshot.png)

## Quick start

~~~sh
git clone https://github.com/Aditya-Bangari/safeai-service-health-dashboard.git
cd safeai-service-health-dashboard
npm start
~~~

Open http://localhost:3000. The prestart check installs project dependencies with `npm install` when `node_modules` is missing. It never installs Node.js or global tools. Run `npm test` for the tests and `npm run digest` to build digest files.

Requires Node.js 22 or newer. The `.nvmrc` file selects Node 24. On macOS/Linux with nvm, run `nvm install` and `nvm use`. On Windows with nvm-windows, run `nvm install 24` and `nvm use 24`. Switching Node versions may require an Administrator terminal.

## What the data shows

`search` is critical on Oct 30. Its latest error rate is about 5.7x baseline, and p95 is about 5.6x baseline. The decline starts gradually around Oct 21 and becomes sharp from Oct 26. The detector marks a sustained run from Oct 22 through Oct 30. The other seven services are healthy against their own baselines. `reports` has roughly one-second p95 latency as its normal profile, so a global latency threshold would mislead.

There are seven data-quality findings:

- One exact duplicate: `payments-api` on Oct 12.
- Two entries for the `Payments-API` row on Oct 19. The row was reassigned to `web-gateway` and reported to both affected owners. It has 588,035 requests, 0.125% errors, 46 ms p95, and $147.03 cost. Those values are close to `web-gateway` medians (583,390 requests, 0.100% errors, 44 ms, $144.96) and far from `payments-api` medians (90,260 requests, 0.420% errors, 179 ms, $88.53).
- One `web-gateway` gap on Oct 19, filled by the reassigned row.
- Two missing p95 readings: `media-resize` on Oct 5 and `auth-api` on Oct 15.
- One invalid negative cost: `search` on Oct 9, with a value of -130.28.

Search latency and errors rise while its cost remains in its usual range. Daily cost also shows a weekday/weekend pattern: about $628 per weekday and $381 per weekend. Oct 9 is marked incomplete because invalid search cost was excluded.

Thirty days can show daily movement and a few weekly patterns. It cannot establish month-over-month growth, seasonality, or a reliable long-term forecast. Daily p95 averages also cannot replace request-level latency distributions.

## Stack

- **Node.js and Express 5:** one small server provides static assets and the JSON API.
- **Plain HTML, CSS, and JavaScript:** the dashboard has no frontend build step or framework runtime.
- **Chart.js, Lato, and Barlow served locally:** charts and typography work without a CDN.
- **node:test:** tests use the Node built-in runner without a separate test framework.
- **Nodemailer:** used only when `SMTP_URL` is set. Otherwise, digests are written to disk.

## Project layout

~~~text
server.js                 startup, data loading, Express app, optional scheduler
vercel.json               function file includes and static response headers
src/
  app.js                  cleaned-data Express app exported for Vercel
  createApp.js            API, preview route, request validation
  cleanData.js            one-time startup cleaning and data-quality report
  dashboardUrl.js         digest link base URL selection
  digest.js               builds the daily digest
  digestScheduler.js      timezone-aware cron matching and scheduling
  metrics.js              summaries, trends, baselines, health and anomalies
  routing.js              escalation validation and simulated routing payloads
public/
  index.html              single-page dashboard
  app.js                  browser rendering and interactions
  styles.css              responsive light and dark themes
  urlState.js             shareable dashboard state
config/
  escalation.json         sample service/team routing configuration
scripts/
  digest.js               digest outbox generation and optional email delivery
  preflight.js            Node version and dependency check
test/                     node:test suites
data/
  service-usage.json      take-home input data
docs/
  screenshot.png          dashboard screenshot
~~~

## What's in the brief

- **Small API and page:** Express serves `/api/services`, `/api/usage`, and the dashboard page (`src/createApp.js`, `public/`).
- **Cleaning the input data:** `src/cleanData.js` cleans once at startup and returns cleaned rows with a `dataQuality` report.
- **Numbers to act on:** the page summarizes requests, weighted error rate, cost, and each service's latest readings against its own baseline (`src/metrics.js`).
- **Service and date filters:** filters affect summaries and trends. Health status stays as of the latest dataset date.
- **Tests and run instructions:** `node:test` covers data handling, API behavior, routing, URL state, and digest behavior. `npm start` is the one-command run path.

## Data cleaning decisions

The input contains 241 rows. The cleaner deduplicates and corrects the service label, leaving 240 rows across the expected eight services. Every change appears in `dataQuality`, which the API exposes and the page groups by affected service. Suggested actions identify who should correct the source.

The `Payments-API` row was reassigned only after comparing its metrics with each service's median profile and confirming that `web-gateway` was missing that date. `payments-api` already had a separate row on Oct 19. If a future mismatch has no clear median match and matching service-day gap, the row is excluded and reported.

Gaps are reported and left absent. The dashboard does not invent zero-usage rows. The Oct 19 `web-gateway` gap is reported as resolved by the reassignment. Null p95 values keep the row's requests and errors, but are excluded from latency averages. Null is never treated as 0 ms.

The negative `search` cost on Oct 9 is invalid for usage billing. Only that cost value is excluded. Requests and errors remain, and the sign is not flipped. If the value is a credit, the owner should send it in a separate `credit_usd` field.

The issue list tells people what to investigate. This take-home does not alter the source file or send data-quality notifications.

## Metrics and health

- **Error rate:** total errors divided by total requests in the selected period, not an average of daily error rates.
- **Average p95:** arithmetic average of valid daily p95 values. It is an approximation. A true 30-day p95 requires the underlying request timings. Null daily values are excluded.
- **Cost per 1,000 requests:** valid cost divided by requests from those same cost-valid days, multiplied by 1,000. Requests from the Oct 9 invalid-cost row do not enter the denominator.
- **Health baseline:** each service is compared with its own median from days before the latest seven-day evaluation window, excluding flagged anomaly days where possible. The evaluation window is Oct 24-30.
- **Anomaly seed baseline:** the detector uses Oct 1-7 as a fixed seed baseline. Those seed days cannot themselves be flagged, and an incident during them could skew the reference. In production, I'd use a rolling baseline that excludes flagged days.
- **Early warning and health severity:** when both error rate and p95 are at least 1.5x baseline for three consecutive days, the page marks an anomaly range to surface a developing incident early. The separate 2x and 3x thresholds determine degraded and critical health status. These stronger levels represent greater operational severity.

These thresholds are starting points to tune per service:

- **Healthy:** latest error rate and p95 are within 2x their service baseline.
- **Degraded:** either latest metric is above 2x baseline.
- **Critical:** either latest metric is at least 3x baseline, or either metric stays at least 2x baseline for two or more consecutive days in the evaluation window.
- **Unknown:** no row exists for the service on the latest dataset date. This is a coverage issue, not a healthy status.

## Beyond the brief

- **Triage:** service cards and a table provide severity ordering, latest readings, baselines, ratios, and service detail.
- **Shareable views:** filters, chart metric, section, service detail, and card/table choice are encoded as validated URL state. Theme preference is local.
- **Date range presets:** 7- and 14-day ranges are relative to the dataset's latest date and serialize as absolute dates.
- **Incident routing simulation:** service ownership, escalation contacts, cumulative L1/L2/L3 timing, and a PagerDuty Events API-style payload are displayed or built for inspection. With the sample 15- and 30-minute relative delays, L1 is at 0, L2 at 15, and L3 at 45 minutes. Contacts use placeholder `example.com` emails and `+1-555-01xx` phone numbers. The API masks phone numbers. Nothing is paged or sent.
- **Daily digest:** team-specific HTML and text previews and files summarize status, latest readings, issues, and links. Scheduling is opt-in, and SMTP delivery runs only when configured. Critical incidents route immediately instead of waiting for a digest.
- **Local security defaults:** loopback binding, a self-only CSP, escaped text, validated filters, masked phone numbers, and generic JSON errors.

## API

- `GET /api/services` returns service names, dataset date range, cleaned row count, and data-quality issue count.
- `GET /api/usage?service=&from=&to=` returns summaries, the `trend` series, health, anomalies, routing information, and `dataQuality`. Trend points are included once.
- `GET /digest/preview?team=Search%20Platform&date=2026-10-30` renders a team's digest. Both parameters are optional. Unknown, repeated, and invalid parameters return a plain-text 400 response.
- `GET /vendor/chart.js` and `/vendor/fonts/...` serve local dependencies.

## Deploy

Run `vercel` for a preview deployment or `vercel --prod` for production. The hosted demo has no login. Access control is listed under [Next steps](#next-steps). The digest scheduler and outbox work locally only. Vercel Cron would replace the in-process scheduler if scheduled digests are needed there.

## Configuration

| Variable | Purpose | Default |
| --- | --- | --- |
| `PORT` | HTTP port | `3000` |
| `HOST` | Bind address | `127.0.0.1` |
| `DASHBOARD_BASE_URL` | Base URL used in digest links | local dashboard URL |
| `SMTP_URL` | Nodemailer transport URL, enables delivery | unset (outbox only) |
| `DIGEST_FROM` | Sender address for digest email | sample service-health address |
| `DIGEST_SCHEDULE` | Five-field cron expression; enables scheduler | unset (off) |
| `DIGEST_TZ` | Time zone for schedule and report date | `UTC` |

## Security note

There is no authentication by design for this local take-home. The server binds to `127.0.0.1` by default, disables Express's version header, sets a `default-src 'self'` content security policy, and returns generic JSON for server errors. If this became a multi-team dashboard, the service parameter would need server-side authorization for every request. Otherwise, users could change it to access another team's service (an IDOR risk).

The Vercel CSP stays at `default-src 'self'`. Accordion height animation updates `element.style.maxHeight` from JavaScript in `public/app.js`, so no inline-style exception is needed.

## One thing I'd change

Stop fixing data downstream. Validate rows at ingest (non-negative cost, non-null p95, known service names, and no duplicate service/date pairs), quarantine failures, and notify the owning team through a service-to-owner mapping. This dataset has no owner field, so that mapping must come from a service catalog. Send one alert per issue type per service per day to avoid spam. Owners can mark legitimate negatives as credits, ideally in a separate `credit_usd` field.

## Next steps

- **Access control:** add SSO with OIDC through the company identity provider and server-enforced roles for team members, on-call engineers, and SRE admins. A user requesting another team's service should receive 403, and "all services" should return only services they can access. Apply the same authorization to summaries, trends, anomalies, data quality, routing, and digests. This closes the IDOR risk described above.
- Connect real PagerDuty and Slack delivery.
- Define per-service SLOs and error budgets.
- Add runbook links and deploy markers.
- Use minute-level metrics for faster incident diagnosis.
- With more history, add month-over-month cost trends and forecasts instead of projecting from one month.

## Timebox

The core dashboard was built within the 60-minute timebox using OpenAI Codex. Routing and the daily digest were added afterwards as extensions.
