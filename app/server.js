const express = require('express');
const pino = require('pino');
const client = require('prom-client');
const { randomUUID } = require('crypto');

const logger = pino({
  level: 'info',
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: { level: (label) => ({ level: label.toUpperCase() }) },
});

// ---- Metrics ----
const register = new client.Registry();
client.collectDefaultMetrics({ register });

const httpRequestsTotal = new client.Counter({
  name: 'http_requests_total',
  help: 'Total HTTP requests',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register],
});

const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5],
  registers: [register],
});

const httpActiveRequests = new client.Gauge({
  name: 'http_active_requests',
  help: 'Number of in-flight HTTP requests',
  registers: [register],
});

const app = express();

// ---- Correlation ID + logging + metrics middleware ----
app.use((req, res, next) => {
  const correlationId = req.headers['x-request-id'] || randomUUID();
  req.correlationId = correlationId;
  res.setHeader('x-request-id', correlationId);

  const start = process.hrtime.bigint();
  httpActiveRequests.inc();

  res.on('finish', () => {
    httpActiveRequests.dec();
    const durationSec = Number(process.hrtime.bigint() - start) / 1e9;

    // Use the route pattern, never the raw URL, to keep label cardinality bounded
    const route = req.route ? req.baseUrl + req.route.path : 'unmatched';
    const labels = { method: req.method, route, status_code: String(res.statusCode) };

    httpRequestsTotal.inc(labels);
    httpRequestDuration.observe(labels, durationSec);

    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    logger[level](
      {
        correlationId,
        method: req.method,
        path: req.originalUrl,
        route,
        status_code: res.statusCode,
        duration_ms: Math.round(durationSec * 1000),
      },
      'request completed'
    );
  });

  next();
});

// ---- Endpoints ----
app.get('/api/fast', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.get('/api/slow', async (req, res) => {
  await new Promise((resolve) => setTimeout(resolve, 800));
  res.status(200).json({ status: 'ok', note: 'slow response' });
});

const ERROR_RATE = parseFloat(process.env.ERROR_RATE || '0.5');
app.get('/api/error', (req, res) => {
  if (Math.random() < ERROR_RATE) {
    throw new Error('Simulated internal failure');
  }
  res.status(200).json({ status: 'ok', note: 'lucky request' });
});

app.get('/metrics', async (req, res) => {
  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
});

// ---- Error handler (logs stack trace) ----
app.use((err, req, res, next) => {
  logger.error(
    { correlationId: req.correlationId, err, method: req.method, path: req.originalUrl },
    'unhandled error'
  );
  res.status(500).json({ error: 'Internal Server Error', correlationId: req.correlationId });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => logger.info({ port: PORT }, 'server started'));