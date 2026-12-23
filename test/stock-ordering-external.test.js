const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../public/database.js'), 'utf8');
const html = fs.readFileSync(require.resolve('../public/index.html'), 'utf8');

function frontend({ jobs, selected = jobs.map(j => String(j.source_order_id)), confirm = true, fail = false, adding = [] }) {
  const requests = [], removed = [], updates = [], alerts = [];
  const elements = { stockOrderingClear: {}, stockOrderingCreate: {}, stockOrderingSummary: {} };
  const context = vm.createContext({
    state: { stockOrderingJobs: jobs, stockOrderingSelectedIds: new Set(selected), stockOrderingRalawiseAddingIds: new Set(adding), activeView: 'stock-ordering', stockOrderingStatusSaving: false },
    els: elements, formatNumber: String, STOCK_ORDERED_STATUS_LABEL: 'STOCK ORDERED',
    window: { confirm: () => confirm }, alert: msg => alerts.push(msg),
    fetchJson: async (url, opts) => {
      requests.push([url, JSON.parse(opts.body)]);
      if (fail) throw Error('Supplier conflict');
      return { updatedJobs: [{ source_order_id: 1 }] };
    },
    removeStockOrderedJobsFromStockOrderingList: j => removed.push(...j),
    updateCachedDashboardStatusForJobs: (j, s) => updates.push([j, s]),
  });
  context.renderStockOrderingJobs = () => context.updateStockOrderingControls();
  vm.runInContext(source.slice(source.indexOf('  function updateStockOrderingControls('), source.indexOf('  function stockOrderingLineItems(')), context);
  context.updateStockOrderingControls();
  return { context, elements, requests, removed, updates, alerts };
}
const pending = id => ({ source_order_id: id, ralawiseBasket: { status: 'pending' } });
test('Clear is available beside Create List and selected external jobs are marked only after confirmation', async () => {
  assert.match(html, /data-db-action="clear-stock-ordering"[^>]+disabled>Clear<\/button>/);
  assert.match(source, /if \(action === 'clear-stock-ordering'\) \{\s*await flushOrderAutosaves\(\);\s*await clearSelectedStockOrderingJobs\(\);/);
  const f = frontend({ jobs: [pending(1), pending(2)], selected: ['1'] });
  assert.equal(f.elements.stockOrderingClear.disabled, false);
  await f.context.clearSelectedStockOrderingJobs();
  assert.deepEqual(f.requests, [['/api/database/stock-ordering/mark-ordered', { sourceOrderIds: [1], external: true }]]);
  assert.deepEqual(f.removed, [{ source_order_id: 1 }]);
  assert.equal(f.updates[0][1], 'STOCK ORDERED');
  assert.equal(f.context.state.stockOrderingStatusSaving, false);
});
test('Clear does not submit empty, cancelled, mixed audited or in-flight selections', async () => {
  for (const options of [
    { jobs: [pending(1)], selected: [] },
    { jobs: [pending(1)], confirm: false },
    { jobs: [pending(1), { source_order_id: 2, ralawiseBasket: { status: 'basketed', alreadyBasketed: true } }] },
    { jobs: [{ source_order_id: 2, ralawiseBasket: { status: 'failed' } }] },
    { jobs: [pending(1)], adding: ['1'] },
  ]) {
    const f = frontend(options);
    if (options.confirm !== false) assert.equal(f.elements.stockOrderingClear.disabled, true);
    await f.context.clearSelectedStockOrderingJobs();
    assert.equal(f.requests.length, 0);
  }
});
test('Clear leaves selection and display intact on server failure', async () => {
  const f = frontend({ jobs: [pending(1)], fail: true });
  await f.context.clearSelectedStockOrderingJobs();
  assert.equal(f.removed.length, 0);
  assert.equal(f.updates.length, 0);
  assert.deepEqual(f.alerts, ['Supplier conflict']);
  assert.equal(f.context.state.stockOrderingSelectedIds.has('1'), true);
  assert.equal(f.elements.stockOrderingClear.disabled, false);
});

async function routeFixture({ rows, audits = [], stock = rows.map(r => r.source_order_id), external = true, ids = rows.map(r => r.source_order_id) }) {
  const poolPath = require.resolve('../src/db/pool');
  const schemaPath = require.resolve('../src/db/stockOrderingBasketSchema');
  const routePath = require.resolve('../src/routes/database');
  const original = new Map([poolPath, schemaPath, routePath].map(p => [p, require.cache[p]]));
  const queries = [];
  const client = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.includes('FOR UPDATE OF j')) return { rows, rowCount: rows.length };
      if (sql.includes('FROM database_ralawise_basket_jobs')) return { rows: audits.map(source_order_id => ({ source_order_id })) };
      if (sql.includes('SELECT DISTINCT source_order_id FROM database_job_line_items')) return { rows: stock.map(source_order_id => ({ source_order_id })) };
      if (sql.includes('UPDATE database_jobs')) return { rows: rows.map(r => ({ source_order_id: r.source_order_id, dashboard_status: 'STOCK ORDERED' })) };
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  for (const [p, exports] of [[poolPath, { connect: async () => client }], [schemaPath, { ensureStockOrderingBasketTables: async () => {} }]]) {
    require.cache[p] = { id: p, filename: p, loaded: true, exports };
  }
  delete require.cache[routePath];
  try {
    const router = require(routePath);
    const route = router.stack.find(l => l.route?.path === '/api/database/stock-ordering/mark-ordered');
    assert.ok(route);
    const res = { statusCode: 200, status(n) { this.statusCode = n; return this; }, json(body) { this.body = body; return this; } };
    await route.route.stack[0].handle({ body: { sourceOrderIds: ids, external } }, res);
    return { res, queries };
  } finally {
    for (const [p, mod] of original) {
      if (mod) require.cache[p] = mod;
      else delete require.cache[p];
    }
  }
}
const job = (id, patch = {}) => ({ source_order_id: id, order_no: String(id), dashboard_status: 'AWAITING APPROVAL', order_type: 'Print', ...patch });
test('External mark-ordered updates both job and dashboard atomically, leaves costs and supplier state untouched', async () => {
  const { res, queries } = await routeFixture({ rows: [job(1), job(2)] });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.updatedJobs.length, 2);
  const sql = queries.map(q => q.sql);
  assert.ok(sql.includes('COMMIT'));
  assert.ok(sql.some(s => s.includes('INSERT INTO test_dashboard_job_state')));
  assert.ok(sql.some(s => s.includes('UPDATE database_jobs')));
  assert.ok(sql.findIndex(s => s.includes('FOR UPDATE OF j')) < sql.findIndex(s => s.includes('FROM database_ralawise_basket_jobs')));
  assert.ok(!sql.some(s => /(?:INSERT INTO|UPDATE) database_(?:ralawise|job_line_items)/.test(s)));
});
test('External mark-ordered rejects entire selection if missing, closed, archived, nonstock, gift or supplier audit exists', async () => {
  for (const opts of [
    { rows: [job(1), job(2)], audits: [2] },
    { rows: [job(1), job(2, { dashboard_status: 'CHECKED IN' })] },
    { rows: [job(1), job(2, { is_complete: true })] },
    { rows: [job(1), job(2, { archived: true })] },
    { rows: [job(1), job(2)], stock: [1] },
    { rows: [job(1), job(2, { order_type: 'Gift' })] },
    { rows: [job(1)], ids: [1, 2] },
  ]) {
    const { res, queries } = await routeFixture(opts);
    assert.ok([404, 409].includes(res.statusCode));
    assert.ok(queries.some(q => q.sql === 'ROLLBACK'));
    assert.ok(!queries.some(q => q.sql === 'COMMIT' || q.sql.includes('INSERT INTO test_dashboard_job_state')));
  }
});
test('Legacy PDF action is unchanged and does not run external-only guards', async () => {
  const { res, queries } = await routeFixture({ rows: [job(1)], audits: [1], external: false });
  assert.equal(res.statusCode, 200);
  assert.ok(queries.some(q => q.sql === 'COMMIT'));
  assert.ok(!queries.some(q => q.sql.includes('FROM database_ralawise_basket_jobs')));
});
