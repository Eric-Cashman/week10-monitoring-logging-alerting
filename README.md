# Week 10: Telemetry, Observability Pipelines, and Actionable Alerting

A small Node.js/Express service instrumented with structured JSON logging (Pino),
Prometheus metrics (prom-client), and symptom-based alert rules, run locally with
Docker Compose.

## Observability Topology

```
                        +---------------------------+
   curl / browser ----> |  Express app  (:3000)     |
   error-load.ps1       |  /api/fast /api/slow      |
                        |  /api/error  /metrics     |
                        +------+----------+---------+
                               |          |
                  JSON logs    |          | GET /metrics every 5s
                  (stdout)     v          v
                  docker compose logs   +------------------------+
                  (log "aggregator" =   | Prometheus (:9090)     |
                   container stdout)    |  - scrape web-app      |
                                        |  - evaluate alerts.yml |
                                        |  - /targets  /alerts   |
                                        +------------------------+
```

- **Metrics exposer:** `/metrics` on the app (prom-client).
- **Log aggregator:** none; logs are JSON on stdout, read with `docker compose logs app`.
- **Alerting engine:** Prometheus rule evaluation, viewed on the `/alerts` page.
  No Alertmanager or Grafana is used, so alerts are visible in the UI but do not notify anyone.

## Prerequisites & Run Guide

Requires Docker Desktop (Compose v2). Commands shown for PowerShell.

```powershell
# Launch the app and Prometheus
docker compose up -d --build

# Generate some traffic
curl.exe -i http://127.0.0.1:3000/api/fast
curl.exe -i http://127.0.0.1:3000/api/slow
curl.exe -i http://127.0.0.1:3000/api/error

# View structured logs
docker compose logs app
```

- App: http://localhost:3000
- Metrics: http://localhost:3000/metrics
- Prometheus: http://localhost:9090 (`/targets`, `/alerts`)

**Trigger the synthetic incident:**

```powershell
.\scripts\error-load.ps1            # default: 120 seconds of requests to /api/error
```

Watch http://localhost:9090/alerts: `HighErrorRate` goes INACTIVE -> PENDING -> FIRING.
(If PowerShell blocks the script: `powershell -ExecutionPolicy Bypass -File .\scripts\error-load.ps1`.)

Stop everything with `docker compose down`.

> Port note: if host port 3000 is already in use, change the left side of the `ports`
> mapping in `docker-compose.yml` (e.g. `"3001:3000"`). Prometheus scrapes `app:3000`
> over the Docker network, so `prometheus.yml` does not change.

## What was built

| Area | Implementation |
|---|---|
| Logging | Pino, one JSON line per request: `timestamp`, `level`, `correlationId`, `method`, `path`, `route`, `status_code`, `duration_ms`; 5xx lines include `err` with stack trace. `x-request-id` is reused or generated and returned as a response header. |
| Metrics | `http_requests_total` (labels: method, route, status_code), `http_request_duration_seconds` histogram (buckets 0.05-5s), `http_active_requests` gauge, plus default Node process metrics. |
| Alerts | `HighErrorRate`: 5xx ratio > 5% over 1m, `for: 30s`. `HighLatency`: p95 > 0.5s over 1m, `for: 30s`. |

## AI Disclosure & Prompt Appendix

**AI tool used:** Claude (Anthropic), for the initial scaffolding and for help
reviewing output. Commit history shows the unmodified draft ("Raw AI draft (unaudited)")
followed by separate audit-fix commits.

**Prompt submitted (exact):**

```text
Act as a senior Site Reliability Engineer (SRE) and observability architect. I need to instrument a web application with structured logging, Prometheus metrics, and automated alerting.

The project must include:

Web Service (Node.js/Express):
- Structured JSON Logging (using Pino):
  * Logs must include timestamp, level, method, path, status, and a unique correlation/request ID.
- Prometheus Metrics (/metrics endpoint, using prom-client):
  * HTTP request counter (total requests partitioned by method, route, status code).
  * HTTP request duration histogram (latency percentiles: p50, p95, p99).
  * Active requests gauge.
- Endpoints:
  * GET /api/fast: Returns 200 OK immediately.
  * GET /api/slow: Simulates high latency (e.g., 800ms sleep).
  * GET /api/error: Simulates intermittent 500 Internal Server Errors to test alert triggers.

Monitoring & Alerting Infrastructure (Docker Compose):
- Prometheus instance configured to scrape the web app's /metrics endpoint every 5s.
- An alerting rule file (alerts.yml) defining an alert (e.g., 'HighErrorRate' if 5xx errors exceed 5% of traffic over 1 minute, or 'HighLatency' if p95 latency > 500ms).
- No Grafana; I will use the Prometheus UI (/targets and /alerts) to verify scraping and alert state.

Provide the application code, logger middleware, Prometheus scrape config, alerting rule YAML, and docker-compose.yml setup.
```

### Audit against the checklist

**What the AI got right**
- Valid JSON logs with ISO timestamps, uppercase levels, and a unique `correlationId` per request.
- Stack traces on 500 errors.
- Bounded label cardinality: it used the route pattern, and an unknown path like `/nope-123` was recorded as `route="unmatched"` (verified in `/metrics`).
- A histogram with buckets around the 500 ms threshold (not an average), and `for:` clauses on both alerts.
- Symptom-based alerts (error ratio, p95 latency) rather than CPU or memory blips.

**Flaws I found and patched** (commit: "Audit fixes...")
1. **Self-scrape pollution.** The middleware logged and counted every Prometheus
   scrape of `/metrics`: a log line every 5 seconds, and those requests inflated the
   denominator of the `HighErrorRate` ratio, diluting the alert. Fix: skip `/metrics`
   in the logging/metrics middleware.
2. **Errors logged twice.** Each 500 produced an `"unhandled error"` line (stack trace,
   but no status or duration) plus a separate `"request completed"` line. Fix: the error
   handler now attaches the error to `res.locals` and the single request-completed line
   carries the stack trace, status, and duration together.
3. **Field naming.** Pino's default timestamp key is `time`; changed to `timestamp`
   to match the requirement.
4. **Noise.** Removed `pid` and `hostname` from every log line.

**Limitations that remain**
- No Alertmanager, so firing alerts notify nobody.
- `for: 30s` is deliberately short so the alert can be demonstrated live; production
  alerts would typically use a longer window.
- Error rate is simulated (`ERROR_RATE=0.5`), not real failure behaviour.

## QA Test Summary

- [X] **1. Structured logging:** `/api/fast`, `/api/slow`, `/api/error` invoked; stdout is valid JSON with `timestamp`, `level`, `route`, `status_code`, `correlationId`; 500s log ERROR with a stack trace.
- [X] **2. Metrics & scrape health:** `/metrics` shows HELP/TYPE lines, counters, and histogram buckets; Prometheus `/targets` shows `web-app` UP.
- [X] **3. Alert lifecycle:** `error-load.ps1` run against `/api/error`; `HighErrorRate` moved INACTIVE -> PENDING -> FIRING (observed value about 0.53 against the 0.05 threshold).
- [X] **4. Browser console & dashboard health:** DevTools Network shows 200 and 500 responses. (Grafana not used.)

Video link: https://youtu.be/AmGC7L1ORf4