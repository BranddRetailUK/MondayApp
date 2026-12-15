// app.js
const path = require('path');
const express = require('express');
const app = express();
const publicDir = path.join(__dirname, '..', 'public');

const {
  attachHubUser,
  requireHubApiAuth,
  requireHubFullApiAccess,
  requireHubFullPageAccess,
  requireHubPageAuth,
} = require('./middleware/hubAuth');
const testDashboardRoutes = require('./routes/test-dashboard');
const dtfRoutes = require('./routes/dtf');

app.set('trust proxy', 1);

// Ordinary public assets do not need a session lookup. HTML and protected
// renderer/vendor routes still pass through their existing authorization.
const servePublicAsset = express.static(publicDir, { index: false });
app.use((req, res, next) => {
  if (/\.(?:js|css|png|jpe?g|gif|svg|webp|ico|woff2?|ttf)$/i.test(req.path)) {
    return servePublicAsset(req, res, next);
  }
  next();
});

app.use('/api/hamper-enquiries', require('./routes/hamper-enquiries').createRouter(require('./db/pool')));

const hamperRoutes = require('./routes/hamper-checkout').createRoutes(require('./db/pool'));
app.post('/api/hamper-checkout/webhook', express.raw({ type: 'application/json', limit: '256kb' }), hamperRoutes.webhook);
app.use('/api/hamper-checkout', express.json({ limit: '16kb' }), hamperRoutes.router);

const emailCampaignRoutes = require('./routes/email-campaigns');
app.post('/api/email-campaigns/webhook', express.raw({ type: 'application/json', limit: '1mb' }), emailCampaignRoutes.webhook(require('./db/pool')));

const siteAnalyticsRoutes = require('./routes/site-analytics');
app.use('/api/site-analytics/events', siteAnalyticsRoutes.createPublicRouter(require('./db/pool')));

// Authorize file uploads before the route-specific JSON parser.
app.use('/api/good-game-embroidery', attachHubUser, require('./routes/good-game-embroidery').createRouter());

// ---- parse JSON BEFORE routes
app.use(express.json());
app.use(attachHubUser);

app.use(require('./routes/hub-auth'));
app.use('/api/customer-groups', requireHubFullApiAccess, require('./routes/customer-groups').createRouter(require('./db/pool')));
app.use('/api/site-analytics', requireHubFullApiAccess, siteAnalyticsRoutes.createAdminRouter(require('./db/pool')));
app.use('/api/email-campaigns', requireHubFullApiAccess, emailCampaignRoutes.createRouter(require('./db/pool')));
app.get('/api/hamper-orders/:id/invoice', requireHubFullApiAccess, hamperRoutes.invoice);
app.get('/api/hamper-orders', requireHubFullApiAccess, hamperRoutes.admin);
app.get('/hamper-orders.html', requireHubFullPageAccess, (_req, res) => res.redirect(302, '/?tab=hamper-orders'));

app.get(['/', '/index.html'], requireHubPageAuth, (_req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});
app.get('/mobile', requireHubFullPageAccess, (_req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});
app.use('/api/hub-push', requireHubFullApiAccess, require('./routes/hub-push').createRouter(require('./db/pool')));
app.get('/database-job.html', requireHubFullPageAccess, (req, res) => {
  res.sendFile(path.join(publicDir, path.basename(req.path)));
});
app.get('/vendor/pdf-lib.min.js', requireHubPageAuth, (_req, res) => {
  res.sendFile(require.resolve('pdf-lib/dist/pdf-lib.min.js'));
});

app.use(require('./routes/file-viewer'));

// Static
app.use(express.static(publicDir, { index: false }));

// Health/status
app.get('/api/status', (_req, res) => {
  res.json({
    ok: true,
    hubAuthenticated: Boolean(_req.hubUser),
  });
});
app.get('/health', (_req, res) => res.json({ ok: true }));

// Worker routes authenticate with a scoped bearer token, not a browser session.
app.use(require('./routes/print-exports').createRouter(require('./db/pool')));
app.use('/api/proof-file-worker',require('./routes/proof-file-worker').createRouter(require('./db/pool')));
app.use(require('./routes/design-folders').createRouter(require('./db/pool')));
app.use('/api/digitising-studio', require('./routes/digitising-studio').createRouter({ history: require('./services/digitisingHistory').createHistory() }));
app.use('/api/proof-generator', require('./routes/proof-generator').createRouter());

// Routers
app.use(require('./routes/insights').createRouter());
app.use(requireHubApiAuth, dtfRoutes);
app.use(requireHubFullApiAccess, require('./routes/database'));
app.use(requireHubFullApiAccess, testDashboardRoutes.protectedRouter);

app.use('/api/holiday-board', requireHubFullApiAccess);
app.use(require('./routes/holiday-board').createRouter());

// 404
app.use((req, res) => res.status(404).json({ error: 'Not found' }));

// Error handler
app.use((err, _req, res, _next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Server error' });
});

module.exports = app;
