const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../public/database.js'), 'utf8');

test('Order list navigation separates customer clicks from order rows and leaves native button Enter alone', async () => {
  const calls = [];
  const context = vm.createContext({
    flushOrderAutosaves: async () => {},
    openInvoiceFromOrderList: id => calls.push(['invoice', id]),
    openCustomer: key => calls.push(['customer', key]),
    openOrder: id => calls.push(['order', id]),
  });
  vm.runInContext(source.slice(source.indexOf('  async function handleOrderListRowClick('),
    source.indexOf('  async function openInvoiceFromOrderList(')), context);
  const row = { dataset: { jobId: '42' } };
  const button = { dataset: { dbOpenOrderCustomer: '7' } };
  const event = { key: 'Enter', target: { closest: selector =>
    selector === 'tr[data-job-id]' ? row : selector.includes('[data-db-open-order-customer]') ? button : null } };
  await context.handleOrderListRowKeydown(event);
  await context.handleOrderListRowClick(event);
  event.target.closest = selector => selector === 'tr[data-job-id]' ? row : null;
  await context.handleOrderListRowClick(event);
  await context.handleOrderListRowKeydown(event);
  event.target.closest = selector => selector.includes('[data-db-invoice-job]')
    ? { dataset: { dbInvoiceJob: '42' } } : null;
  await context.handleOrderListRowKeydown(event);
  await context.handleOrderListRowClick(event);
  assert.deepEqual(calls, [['customer', '7'], ['order', '42'], ['order', '42'], ['invoice', '42']]);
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

test('All Orders, Open Orders and To Invoice render the same customer link', () => {
  const context = vm.createContext({
    state: {}, listCellText: String, escapeAttr: String, escapeHtml: String,
    categoryForJob: () => 'print', typeAbbr: () => 'P', formatDate: () => '',
    outstandingDashboardStatusLabel: () => '', normalizeDashboardStatusLabel: String,
    outstandingDeliveryLabel: () => '', outstandingTakenByFirstName: () => '',
    renderOutstandingStatusCell: () => '', renderInvoiceNumberCell: () => '',
  });
  for (const fn of ['customerKeyForRecord', 'renderOrderListCustomer', 'renderOutstandingRow', 'renderToInvoiceRow']) {
    const start = source.indexOf('  function ' + fn + '(');
    vm.runInContext(source.slice(start, source.indexOf('\n  }', start) + 4), context);
  }
  for (const mode of ['open', 'all', 'to-invoice']) {
    context.state.orderMode = mode;
    const render = mode === 'to-invoice' ? context.renderToInvoiceRow : context.renderOutstandingRow;
    assert.match(render({customer_id: 7, customer_name: 'Studio'}), /data-db-open-order-customer="7">Studio<\/button>/);
    assert.match(render({customer_name: 'Studio'}), /data-db-open-order-customer="name:Studio"/);
    assert.doesNotMatch(render({}), /data-db-open-order-customer/);
  }
});
