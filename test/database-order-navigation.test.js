const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../public/database.js'), 'utf8');

test('Open Orders separates customer clicks from order rows and leaves native button Enter alone', async () => {
  const calls = [];
  const context = vm.createContext({
    flushOrderAutosaves: async () => {},
    openCustomer: key => calls.push(['customer', key]),
    openOrder: id => calls.push(['order', id]),
  });
  vm.runInContext(source.slice(source.indexOf('  async function handleOutstandingRowClick('),
    source.indexOf('  async function openInvoiceFromOrderList(')), context);
  const row = { dataset: { jobId: '42' } };
  const button = { dataset: { dbOpenOrderCustomer: '7' } };
  const event = { key: 'Enter', target: { closest: selector =>
    selector === 'tr[data-job-id]' ? row : selector.includes('[data-db-open-order-customer]') ? button : null } };
  await context.handleOutstandingRowKeydown(event);
  await context.handleOutstandingRowClick(event);
  event.target.closest = selector => selector === 'tr[data-job-id]' ? row : null;
  await context.handleOutstandingRowClick(event);
  await context.handleOutstandingRowKeydown(event);
  assert.deepEqual(calls, [['customer', '7'], ['order', '42'], ['order', '42']]);
});

test('only the two dismissed stock notices are hidden and missing SKUs still block adding', () => {
  const context = vm.createContext({
    state: { stockOrderingSelectedIds: new Set(), stockOrderingRalawiseAddingIds: new Set() },
    stockOrderingLineItems: () => [], stockOrderingQuantity: () => 0,
    customerKeyForRecord: () => '7', categoryForJob: () => 'print', typeAbbr: () => 'P',
    escapeHtml: String, escapeAttr: String, formatNumber: String, listCellText: String,
  });
  vm.runInContext(source.slice(source.indexOf('  function renderStockOrderingParentRow('),
    source.indexOf('  async function handleStockOrderingRowClick(')), context);
  for (const order_no of [50333, '51151', 51234]) {
    const html = context.renderStockOrderingParentRow({ order_no, source_order_id: 1,
      ralawiseBasket: { matchingIssueReference: 'RW-1', unresolved: [{}], eligible: false } }, false);
    assert.equal(html.includes('Talk to Scott'), order_no === 51234);
    assert.match(html, /data-db-stock-ralawise="1"\s+disabled[^>]*>Needs SKU/);
  }
});
