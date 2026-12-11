const express = require('express');
const { getConfig } = require('../config/env');

function createHealthApp({ getHealthSnapshot } = {}) {
  const app = express();

  app.get('/', (req, res) => {
    res.status(200).json({
      service: 'cav-catty',
      process: 'healthy',
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString()
    });
  });

  app.get('/live', (req, res) => {
    res.status(200).json({
      service: 'cav-catty',
      process: 'healthy',
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString()
    });
  });

  async function handleReadiness(req, res) {
    try {
      const snapshot = getHealthSnapshot
        ? await getHealthSnapshot({ refreshDb: false })
        : { status: 'unhealthy', ready: false, timestamp: new Date().toISOString() };
      const code = snapshot.ready ? 200 : 503;
      res.status(code).json(snapshot);
    } catch (err) {
      res.status(503).json({
        status: 'unhealthy',
        ready: false,
        error: err.message,
        timestamp: new Date().toISOString()
      });
    }
  }

  app.get('/health', handleReadiness);
  app.get('/ping', handleReadiness);

  return app;
}

function startWebServer({ getHealthSnapshot, port = null, logger = console } = {}) {
  let resolvedPort = port;
  if (!resolvedPort) {
    try {
      resolvedPort = getConfig({ requireDiscord: false, requireDb: false }).PORT;
    } catch {
      resolvedPort = Number(process.env.PORT) || 3000;
    }
  }

  const app = createHealthApp({ getHealthSnapshot });
  const server = app.listen(resolvedPort, () => {
    logger.log(`🌐 CAV Catty web/health server đang chạy trên port ${resolvedPort}`);
  });

  return { app, server, port: resolvedPort };
}

module.exports = {
  createHealthApp,
  startWebServer
};
