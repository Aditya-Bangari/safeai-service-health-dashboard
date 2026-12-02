# Service health dashboard

This is a first screen for an on-call engineer, service owner, or engineering manager reviewing 30 days of usage across eight services. In a few seconds, it should show what is broken, where to look first, and whether the underlying data is trustworthy. It turns daily usage records into service-level signals and reports corrections instead of hiding them.

## Quick start

Requires Node.js 22 or newer. The `.nvmrc` file selects Node 24.

~~~sh
npm start
~~~

Open <http://localhost:3000>. The prestart check installs project dependencies when `node_modules` is missing; it never installs Node.js or global tools. Run the tests with `npm test`. Build digest files with `npm run digest`.

On macOS/Linux with nvm, run `nvm install` and `nvm use`. On Windows with nvm-windows, run `nvm install 24` and `nvm use 24`; switching Node versions may require an Administrator terminal.

## Stack

- **Node.js and Express 5:** one small server provides static assets and the JSON API.
- **Plain HTML, CSS, and JavaScript:** the dashboard has no frontend build step or framework runtime.
- **Chart.js, Lato, and Barlow served locally:** charts and typography work without a CDN.
- **node:test:** tests use the Node built-in runner without a separate test framework.
- **Nodemailer:** used only when `SMTP_URL` is explicitly configured; otherwise digests are written to disk.

## Project layout

~~~text
server.js                 startup, data loading, Express app, optional scheduler
src/
  app.js                  API, preview route, request validation
  cleanData.js            one-time startup cleaning and data-quality report
  digest.js               pure daily digest renderer
  digestScheduler.js      timezone-aware cron matching and scheduling
  metrics.js              summaries, trends, baselines, health and anomalies
  routing.js              escalation validation and simulated routing payloads
public/
  index.html              single-page dashboard
  app.js                  browser rendering and interactions
  styles.css              responsive light and dark themes
  urlState.js             shareable dashboard state
config/
  escalation.json        sample service/team routing configuration
scripts/
  digest.js               digest outbox generation and optional email delivery
  preflight.js            Node version and dependency check
test/                     node:test suites
data/
  service-usage.json      take-home input data
~~~

## What’s in the brief

- **Small API and page:** Express serves `/api/services`, `/api/usage`, and the single dashboard page (`src/app.js`, `public/`).
- **Imperfect-data handling:** `src/cleanData.js` cleans once at startup and returns both cleaned rows and a `dataQuality` report.
- **Decision-support numbers:** the page summarizes requests, weighted error rate, cost, and service-level latest readings against each service’s own baseline (`src/metrics.js`).
- **Service and date filters:** filters affect summaries and trends, while health status stays as of the latest dataset date.
- **Tests and run instructions:** `node:test` covers data handling, API behavior, routing, URL state, and digest behavior; `npm start` is the one-command run path.

## Data cleaning decisions

The input contains 241 rows. The cleaner deduplicates and corrects the service label, leaving 240 rows across the expected eight services. Every change is represented in `dataQuality`, exposed by the API, and grouped in the dashboard by affected service. Suggested actions identify who should correct the source.

1. **Exact duplicate:** the identical `payments-api` row on Oct 12 is kept once. The duplicate is reported so the upstream export can be fixed. If same-day rows differ, the source needs an explicit conflict rule rather than arbitrary deduplication.
2. **`Payments-API` on Oct 19:** the cleaner compares requests, error rate, p95, and cost with each service’s median profile. The row has 588,035 requests, 0.125% errors, 46 ms p95, and $147.03 cost. Those values are close to `web-gateway` medians (583,390 requests, 0.100% errors, 44 ms, $144.96) and far from `payments-api` medians (90,260 requests, 0.420% errors, 179 ms, $88.53). `web-gateway` is missing Oct 19 while `payments-api` has another row that day, so the row is reassigned to `web-gateway` for display. Both owners are notified to correct the source label. An unclear future mismatch would be excluded and reported rather than guessed.
3. **Missing service-day:** gaps are detected across the dataset calendar and reported. The dashboard leaves them absent instead of inventing zero-usage rows. The Oct 19 `web-gateway` gap is reported as resolved by the documented reassignment.
4. **Null p95:** keep requests and errors, exclude null latency from the average, and report the missing measurement. Null is never treated as 0 ms.
5. **Negative cost:** `search` has `-130.28` on Oct 9. This value is invalid for usage billing, so only cost is excluded; requests and errors remain. The sign is not flipped. If it is a credit, the suggested action asks the owner to send it in a separate `credit_usd` field.

The issue list tells people what to investigate; this take-home does not alter the source file or send data-quality notifications.

## Metrics and health

- **Error rate:** total errors divided by total requests in the selected period, not an average of daily error rates.
- **Average p95:** arithmetic average of valid daily p95 values. It is an approximation; a true 30-day p95 requires the underlying request timings. Null daily values are excluded.
- **Cost per 1,000 requests:** valid cost divided by requests from those same cost-valid days, multiplied by 1,000. Requests from the Oct 9 invalid-cost row do not enter the denominator.
- **Health baseline:** each service is compared with its own median from days before the latest seven-day evaluation window, excluding flagged anomaly days where possible. The evaluation window is Oct 24–30.
- **Anomaly seed baseline:** the detector uses Oct 1–7 as a fixed seed baseline. Those seed days cannot themselves be flagged, and an incident during them could skew the reference. In production, I’d use a rolling baseline that excludes flagged days.
- **Early warning and health severity:** a 1.5× baseline sustained for at least three days marks an anomaly range so the page can surface a developing incident early. The separate 2× and 3× thresholds determine degraded and critical health status, reserving stronger levels for greater operational severity.

These thresholds are starting points to tune per service:

- **Healthy:** latest error rate and p95 are within 2× their service baseline.
- **Degraded:** either latest metric is above 2× baseline.
- **Critical:** either latest metric is at least 3× baseline, or either metric stays at least 2× baseline for two or more consecutive days in the evaluation window.
- **Unknown:** no row exists for the service on the latest dataset date. This is a coverage issue, not a healthy status.

## What the data shows

`search` is critical on Oct 30: its latest error rate is about 5.7× baseline and p95 is about 5.6× baseline. The decline starts gradually around Oct 21 and becomes sharp from Oct 26; the detector marks a sustained run beginning Oct 22. The other seven services remain healthy against their own baselines. `reports` has roughly one-second p95 latency as its normal profile, which is why a global latency threshold would mislead.

There are seven reported data-quality findings: one exact duplicate, the Oct 19 service-name mismatch and resulting missing-day resolution, two null latency readings, one negative cost, and the associated affected-owner reports. Search’s latency and errors rise while its cost remains in its usual range. Daily cost also shows a weekday/weekend pattern (about $628 per weekday versus $381 per weekend); Oct 9 is marked incomplete because invalid search cost was excluded.

Thirty days can show daily movement and a few weekly patterns. It cannot establish month-over-month growth, seasonality, or a reliable long-term forecast. Daily p95 averages also cannot replace request-level latency distributions.

## Beyond the brief

- **Triage:** service cards and a table provide severity ordering, latest readings, baselines, ratios, and service detail.
- **Shareable views:** filters, chart metric, section, service detail, and card/table choice are encoded as validated URL state; theme preference is local.
- **Date range presets:** common 7- and 14-day ranges are relative to the dataset’s latest date and serialize as absolute dates.
- **Incident routing simulation:** service ownership, escalation contacts, cumulative L1/L2/L3 timing, and a PagerDuty Events API-style payload are displayed or built for inspection. Nothing is paged or sent.
- **Daily digest:** team-specific HTML and text previews/files summarize status, latest readings, issues, and links. Scheduling is opt-in, and SMTP delivery only runs when configured; active critical incidents route immediately rather than waiting for a digest.
- **Local security defaults:** loopback binding, a self-only CSP, escaped text, validated filters, masked phone numbers, and generic JSON errors.

## API

- `GET /api/services` returns service names, dataset date range, cleaned row count, and data-quality issue count.
- `GET /api/usage?service=&from=&to=` returns summaries, the `trend` series, health, anomalies, routing information, and `dataQuality`. Trend points are included once.
- `GET /digest/preview?team=Search%20Platform&date=2026-10-30` renders a team's digest. Both parameters are optional; unknown, repeated, and invalid parameters return a plain-text 400 response.
- `GET /vendor/chart.js` and `/vendor/fonts/...` serve local dependencies.

## Configuration

| Variable | Purpose | Default |
| --- | --- | --- |
| `PORT` | HTTP port | `3000` |
| `HOST` | Bind address | `127.0.0.1` |
| `DASHBOARD_BASE_URL` | Base URL used in digest links | local dashboard URL |
| `SMTP_URL` | Nodemailer transport URL; enables delivery | unset (outbox only) |
| `DIGEST_FROM` | Sender address for digest email | sample service-health address |
| `DIGEST_SCHEDULE` | Five-field cron expression; enables scheduler | unset (off) |
| `DIGEST_TZ` | Time zone for schedule and report date | `UTC` |

## Security note

There is no authentication by design for this local take-home. The server binds to `127.0.0.1` by default, disables Express’s version header, sets a `default-src 'self'` content security policy, and returns generic JSON for server errors. If this became a multi-team dashboard, the service parameter would need server-side authorization for every request; otherwise users could change it to access another team’s service (an IDOR risk).

## One thing I’d change

Stop fixing data downstream. Validate rows at ingest (non-negative cost, non-null p95, known service names, and no duplicate service/date pairs), quarantine failures, and notify the owning team through a service-to-owner mapping. This dataset has no owner field, so that mapping must come from a service catalog. Send one alert per issue type per service per day to avoid spam. Owners can mark legitimate negatives as credits, ideally in a separate `credit_usd` field.

## Next steps

- **Access control:** add SSO with OIDC through the company identity provider and server-enforced roles for team members, on-call engineers, and SRE admins. A user requesting another team’s service should receive 403, and “all services” should return only services they can access. Apply the same authorization to summaries, trends, anomalies, data quality, routing, and digests; this closes the IDOR risk described above.
- Connect real PagerDuty and Slack delivery.
- Define per-service SLOs and error budgets.
- Add runbook links and deploy markers.
- Use minute-level metrics for faster incident diagnosis.
- With more history, add month-over-month cost trends and forecasts rather than projecting from one month.

## Timebox

The core dashboard was built within the take-home timebox; the routing and digest additions were follow-on extensions.
