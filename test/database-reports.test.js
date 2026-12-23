const test = require('node:test');
const assert = require('node:assert/strict');
const {groupWeeks,bucketEnd,totals,filterOrders,margin,csv} = require('../public/database-reports');
const order = (changes={}) => ({orderNo:1,salesAt:'2026-09-01T12:00:00',customerName:'A & B',jobTitle:'Shirts',orderType:'Printing',grossSales:120,netSales:100,costOfGoods:60,grossProfit:40,unitsSold:5,missingCostLines:0,missingPriceLines:0,...changes});
test('calendar weeks preserve partial edges and every penny/order through DST',()=>{
  const series=Array.from({length:9},(_,i)=>({bucketStart:`2026-03-${String(25+i).padStart(2,'0')}T00:00:00`,netSales:100,orderCount:1})).slice(0,7);
  const weeks=groupWeeks(series);
  assert.equal(weeks.length,2);
  assert.equal(weeks[0].bucketStart,'2026-03-25T00:00:00');
  assert.equal(weeks[0].bucketEnd,'2026-03-30T00:00:00');
  assert.equal(weeks[1].bucketEnd,'2026-04-01T00:00:00');
  assert.equal(weeks.reduce((n,w)=>n+w.netSales,0),700);
  assert.equal(weeks.reduce((n,w)=>n+w.orderCount,0),7);
});
test('date drilldowns use exclusive ends and hourly/monthly calendar boundaries',()=>{
  assert.equal(bucketEnd('2026-12-01T00:00:00','month'),'2027-01-01T00:00:00');
  assert.equal(bucketEnd('2026-01-01T00:00:00','year'),'2027-01-01T00:00:00');
  assert.equal(bucketEnd('2026-09-01T23:00:00','hour'),'2026-09-02T00:00:00');
  const rows=[order(),order({salesAt:'2026-09-02T00:00:00'}),order({salesAt:null})];
  assert.equal(filterOrders(rows,{bucket:{bucketStart:'2026-09-01T00:00:00'},grain:'day'}).length,1);
  assert.equal(filterOrders(rows).length,3);
});
test('missing prices/costs never masquerade as reliable low margins',()=>{
  const rows=[order(),order({grossProfit:10}),order({missingCostLines:1,grossProfit:0}),order({missingPriceLines:1,grossProfit:-60}),order({netSales:0,grossProfit:-60})];
  assert.equal(filterOrders(rows,{mode:'low'}).length,1);
  assert.equal(filterOrders(rows,{mode:'missing'}).length,2);
  assert.equal(margin(rows[4]),null);
  assert.equal(totals(rows).orderCount,5);
});
test('complete order list is uncapped, with composable customer/type filters',()=>{
  const rows=Array.from({length:205},(_,i)=>order({orderNo:i}));
  assert.equal(filterOrders(rows).length,205);
  assert.equal(filterOrders(rows,{query:'a & b',type:'Printing'}).length,205);
  assert.equal(filterOrders(rows,{query:'absent'}).length,0);
});
test('CSV retains every order, quotes customer text and neutralizes formula cells',()=>{
  const output=csv([order({customerName:'=SUM(1,2)',jobTitle:'a "quoted" job'})]);
  assert.ok(output.includes('"\'=SUM(1,2)"'));
  assert.ok(output.includes('"a ""quoted"" job"'));
  assert.ok(output.includes('Missing cost lines'));
  assert.equal(output.split('\r\n').length,2);
  assert.ok(csv([order({grossProfit:-10})]).includes('"-10"'));
  assert.ok(csv([order({customerName:'  =1+1'})]).includes('"\'  =1+1"'));
});
test('reports endpoint keeps the financial basis and returns order drilldown fields',async()=>{
  const poolPath=require.resolve('../src/db/pool'),routePath=require.resolve('../src/routes/database');
  const oldPool=require.cache[poolPath],oldRoute=require.cache[routePath];
  let query;
  require.cache[poolPath]={id:poolPath,filename:poolPath,loaded:true,exports:{query:async sql=>{if(sql.includes('WITH bounds'))query=sql;return {rows:[{orders:[order()],summary:{orderCount:1},series:[],period_start:'2026-09-01',period_end:'2026-09-30'}]};}}};
  delete require.cache[routePath];
  try {
    const router=require('../src/routes/database');
    const handler=router.stack.find(l=>l.route?.path==='/api/database/reports').route.stack[0].handle;
    let body; const res={status(){return this;},json(value){body=value;}};
    await handler({query:{range:'custom-month',period:'2026-09'}},res);
    assert.equal(body.orders.length,1);
    assert.ok(query.includes("'salesAt', TO_CHAR(sales_at"));
    assert.ok(query.includes("'missingCostLines', missing_cost_lines"));
    assert.ok(query.includes('WHERE li.is_internal IS NOT TRUE'));
    assert.ok(query.includes('COUNT(*) FILTER (WHERE fl.cost_missing)'));
    assert.ok(!query.includes('LIMIT 100'));
  } finally {
    if(oldPool)require.cache[poolPath]=oldPool;else delete require.cache[poolPath];
    if(oldRoute)require.cache[routePath]=oldRoute;else delete require.cache[routePath];
  }
});

test('invoice reporting uses invoice month, excludes proformas and separates uninvoiced orders',async()=>{
 const {PGlite}=require('@electric-sql/pglite');const db=new PGlite();
 const poolPath=require.resolve('../src/db/pool'),routePath=require.resolve('../src/routes/database');const oldPool=require.cache[poolPath],oldRoute=require.cache[routePath];
 try{
  await db.exec(`CREATE TABLE database_jobs(source_order_id int,order_no int,customer_name text,job_title text,order_type text,order_type_abbr text,order_date timestamp,created_at_source timestamp,invoice_date timestamp,invoice_no int,closed_without_invoice boolean);
  CREATE TABLE database_job_line_items(source_order_id int,quantity numeric,unit_price numeric,unit_cost numeric,vat_rate numeric,size text,line_description text,style_name text,product_type text,style_code text,alt_style_code text,is_internal boolean);
  INSERT INTO database_jobs VALUES
  (1,1,'A','Earlier order','Printing','P','2026-08-15',NULL,'2026-09-10',101,false),
  (2,2,'B','Later invoice','Printing','P','2026-09-15',NULL,'2026-10-10',102,false),
  (3,3,'C','Uninvoiced','Printing','P','2026-09-16',NULL,NULL,NULL,false),
  (4,4,'D','Missing invoice date','Printing','P','2026-08-16',NULL,NULL,103,false);
  INSERT INTO database_job_line_items(source_order_id,quantity,unit_price,unit_cost,vat_rate,is_internal) VALUES(1,1,100,50,20,false),(2,1,200,100,20,false),(3,1,300,150,20,false),(4,1,400,200,20,false),(1,1,999,0,20,true);`);
  require.cache[poolPath]={id:poolPath,filename:poolPath,loaded:true,exports:db};delete require.cache[routePath];
  const router=require('../src/routes/database');const handler=router.stack.find(l=>l.route?.path==='/api/database/reports').route.stack[0].handle;
  let body,status=200;await handler({query:{range:'custom-month',period:'2026-09'}},{status(n){status=n;return this;},json(value){body=value;}});
  assert.equal(status,200);assert.equal(body.summary.netSales,500);assert.equal(body.invoiced.summary.netSales,100);assert.equal(body.invoiced.summary.vat,20);assert.equal(body.uninvoiced.summary.netSales,300);assert.equal(body.missingInvoiceDates,1);
  assert.equal(body.invoiced.orders[0].sourceOrderId,1);assert.equal(body.invoiced.orders[0].salesAt,'2026-09-10T00:00:00');assert.equal(body.invoiced.series.reduce((n,p)=>n+p.netSales,0),100);
 }finally{if(oldPool)require.cache[poolPath]=oldPool;else delete require.cache[poolPath];if(oldRoute)require.cache[routePath]=oldRoute;else delete require.cache[routePath];await db.close();}
});

test('customer reports scope all figures and invoice bases by exact identity, with fixed rolling figures and latest order',async()=>{
 const {PGlite}=require('@electric-sql/pglite');const db=new PGlite();
 const poolPath=require.resolve('../src/db/pool'),routePath=require.resolve('../src/routes/database');const oldPool=require.cache[poolPath],oldRoute=require.cache[routePath];
 try{
  await db.exec(`
  CREATE TABLE database_jobs(source_order_id int,order_no int,customer_id int,customer_name text,customer_code text,job_title text,order_type text,order_type_abbr text,order_date timestamp,created_at_source timestamp,invoice_date timestamp,invoice_no int,closed_without_invoice boolean);
  CREATE TABLE database_job_line_items(source_order_id int,quantity numeric,unit_price numeric,unit_cost numeric,vat_rate numeric,size text,line_description text,style_name text,product_type text,style_code text,alt_style_code text,is_internal boolean);
  INSERT INTO database_jobs VALUES
  (1,1001,11,'Shared name','CODE1','Historical','Printing','P','2026-01-02',NULL,'2026-01-05',101,false),
  (2,1002,11,'Renamed customer','CODE1','Latest','Printing','P',CURRENT_DATE-1,NULL,CURRENT_DATE-1,102,false),
  (3,1003,22,'Shared name','CODE2','Other account','Printing','P','2026-01-03',NULL,'2026-01-06',103,false),
  (4,1004,NULL,' Shared name ','LEGACY','Legacy','Printing','P','2026-01-04',NULL,NULL,NULL,false),
  (5,1005,11,'Renamed customer','CODE1','No invoice date','Printing','P','2026-01-05',NULL,NULL,105,false),
  (6,1006,22,'Shared name','CODE2','Other no invoice date','Printing','P','2026-01-06',NULL,NULL,106,false);
  INSERT INTO database_job_line_items(source_order_id,quantity,unit_price,unit_cost,vat_rate,is_internal) VALUES(1,2,100,50,20,false),(2,1,300,100,20,false),(3,1,999,1,20,false),(4,1,77,20,20,false),(5,1,20,10,20,false),(6,1,900,1,20,false),(1,1,8000,0,20,true);
  `);
  require.cache[poolPath]={id:poolPath,filename:poolPath,loaded:true,exports:db};delete require.cache[routePath];
  const router=require('../src/routes/database');
  async function call(path,query={}){
    const handler=router.stack.find(l=>l.route?.path===path).route.stack[0].handle;
    let body,status=200;await handler({query},{status(n){status=n;return this;},json(value){body=value;}});
    return {status,body};
  }
  const dir=await call('/api/database/reports/customers');
  assert.equal(dir.status,200);
  assert.equal(dir.body.customers.length,3);
  assert.equal(dir.body.customers.find(c=>c.key==='11').name,'Renamed customer');
  assert.ok(dir.body.customers.some(c=>c.key==='name:shared name'));
  const jan=await call('/api/database/reports',{range:'custom-month',period:'2026-01',customer:'11'});
  assert.equal(jan.status,200);
  assert.equal(jan.body.customerKey,'11');
  assert.equal(jan.body.summary.netSales,220);
  assert.equal(jan.body.invoiced.summary.netSales,220);
  assert.equal(jan.body.invoiced.summary.invoiceDateFallbackCount,1);
  assert.equal(jan.body.invoiced.orders.find(o=>o.orderNo===1005).invoiceDateFallback,true);
  assert.equal(jan.body.uninvoiced.summary.netSales,0);
  assert.equal(jan.body.missingInvoiceDates,1);
  assert.deepEqual(jan.body.orders.map(o=>o.sourceOrderId),[1,5]);
  assert.equal(jan.body.customerOverview.latestOrder.orderNo,1002);
  assert.equal(jan.body.customerOverview.customerName,'Renamed customer');
  const rolling=await call('/api/database/reports',{range:'last12',customer:'11'});
  assert.equal(rolling.status,200);
  assert.deepEqual(jan.body.customerOverview.last12,rolling.body.summary);
  assert.equal(rolling.body.customerOverview.latestOrder.orderNo,1002);
  const legacy=await call('/api/database/reports',{range:'custom-month',period:'2026-01',customer:'name:Shared name'});
  assert.equal(legacy.status,200);
  assert.equal(legacy.body.summary.netSales,77);
  assert.equal(legacy.body.uninvoiced.summary.netSales,77);
  assert.deepEqual(legacy.body.orders.map(o=>o.sourceOrderId),[4]);
  const none=await call('/api/database/reports',{range:'custom-month',period:'2026-02',customer:'11'});
  assert.equal(none.body.summary.orderCount,0);
  assert.equal(none.body.customerOverview.latestOrder.orderNo,1002);
  const invalid=await call('/api/database/reports',{range:'last12',customer:'11 OR 1=1'});
  assert.equal(invalid.status,400);
  const all=await call('/api/database/reports',{range:'custom-month',period:'2026-01'});
  assert.equal(all.body.summary.netSales,2196);
  assert.equal(all.body.customerOverview,null);
  // Lifetime reporting aligns booked/invoiced years and never leaks other customers' history.
  await db.exec(`
   INSERT INTO database_jobs VALUES
    (7,1007,11,'Shared name','CODE1','Old order','Printing','P','2021-06-14',NULL,NULL,NULL,false),
    (8,1008,22,'Shared name','CODE2','Other old order','Printing','P','2019-07-01',NULL,NULL,NULL,false),
    (9,1009,11,'Shared name','CODE1','Invoice-only history','Printing','P',NULL,NULL,'2020-02-03',109,false),
    (10,1010,11,'Shared name','CODE1','Future order','Printing','P','2099-01-01',NULL,NULL,NULL,false),
    (11,1011,11,'Shared name','CODE1','Fallback date order','Printing','P',NULL,'2022-08-03',NULL,NULL,false);
   INSERT INTO database_job_line_items(source_order_id,quantity,unit_price,unit_cost,vat_rate,is_internal) VALUES
    (7,1,125,40,20,false),(8,1,300,100,20,false),(9,1,80,10,20,false),(10,1,9999,0,20,false),(11,1,50,10,20,false);
  `);
  const lifetime = await call('/api/database/reports',{range:'alltime',customer:'11'});
  assert.equal(lifetime.status,200);
  const l=lifetime.body;
  assert.equal(l.range,'alltime');assert.equal(l.grain,'year');
  assert.equal(l.periodStart,'2020-02-03');
  assert.equal(l.summary.netSales,695);
  assert.equal(l.summary.grossSales,834);
  assert.equal(l.summary.orderCount,5);
  assert.equal(l.invoiced.summary.netSales,600);
  assert.equal(l.invoiced.summary.invoiceDateFallbackCount,1);
  assert.equal(l.uninvoiced.summary.netSales,175);
  assert.equal(l.customerOverview.latestOrder.orderNo,1002);
  assert.equal(l.series[0].bucketStart,'2020-01-01T00:00:00');
  assert.deepEqual(l.series.map(p=>p.bucketStart),l.invoiced.series.map(p=>p.bucketStart));
  assert.equal(l.series.find(p=>p.bucketStart.startsWith('2023')).grossSales,0);
  assert.equal(l.series.reduce((n,p)=>n+p.netSales,0),l.summary.netSales);
  assert.deepEqual(filterOrders(l.orders,{grain:'year',bucket:l.series.find(p=>p.bucketStart.startsWith('2021'))}).map(o=>o.orderNo),[1007]);
  const company=await call('/api/database/reports',{range:'alltime'});
  assert.equal(company.status,200);
  assert.equal(company.body.periodStart,'2019-07-01');
  assert.ok(company.body.summary.netSales>l.summary.netSales);
  assert.ok(!company.body.orders.some(o=>o.orderNo===1010));
  await db.exec(`INSERT INTO database_jobs VALUES (12,1012,22,'Shared name','CODE2','Early legacy record','Printing','P','1931-01-01',NULL,NULL,NULL,false);
    INSERT INTO database_job_line_items(source_order_id,quantity,unit_price,unit_cost,vat_rate,is_internal) VALUES(12,1,100,10,20,false);`);
  const compact=await call('/api/database/reports',{range:'alltime',detail:'summary'});
  assert.equal(compact.status,200);assert.equal(compact.body.ordersDeferred,true);
  assert.equal(compact.body.periodStart,'1931-01-01');
  assert.equal(compact.body.chartStart,'1999-01-01');
  assert.equal(compact.body.earlierChartActivity.bookedNet,100);
  assert.equal(compact.body.summary.netSales,company.body.summary.netSales+100);
  assert.equal(compact.body.orders.length,0);
  assert.equal(compact.body.invoiced.orders.length,0);
  const details=await call('/api/database/reports',{range:'alltime',detail:'orders'});
  assert.equal(details.status,200);
  assert.equal(details.body.orders.length,compact.body.summary.orderCount);
  assert.equal(details.body.invoiced.orders.length,compact.body.invoiced.summary.orderCount);
  assert.ok(details.body.orders.some(o=>o.orderNo===1012));
  assert.equal(details.body.orders.reduce((sum,o)=>sum+o.netSales,0),compact.body.summary.netSales);
  assert.equal(details.body.invoiced.orders.reduce((sum,o)=>sum+o.netSales,0),compact.body.invoiced.summary.netSales);
  const scopedDetails=await call('/api/database/reports',{range:'alltime',detail:'orders',customer:'11'});
  assert.equal(scopedDetails.body.customerKey,'11');assert.equal(scopedDetails.body.orders.length,l.summary.orderCount);
  assert.ok(!scopedDetails.body.orders.some(o=>o.orderNo===1012));

  const empty=await call('/api/database/reports',{range:'alltime',customer:'999'});
  assert.equal(empty.status,200);assert.equal(empty.body.summary.orderCount,0);assert.equal(empty.body.series.length,1);

 }finally{if(oldPool)require.cache[poolPath]=oldPool;else delete require.cache[poolPath];if(oldRoute)require.cache[routePath]=oldRoute;else delete require.cache[routePath];await db.close();}
});

test('customer picker defaults to All time and preserves selected identity through period requests',async()=>{
 const fs=require('node:fs'),vm=require('node:vm');
 const js=fs.readFileSync(require.resolve('../public/database.js'),'utf8');
 const html=fs.readFileSync(require.resolve('../public/index.html'),'utf8');
 assert.match(html,/data-db-report-customer-toggle/);
 assert.doesNotMatch(html,/data-db-report-range="last12"/);
 assert.match(html,/data-db-report-range="alltime">All time/);
 const fetches=[],steps=[];
 const c=vm.createContext({
  state:{reportsCustomerKey:'',reportsRange:'ytd',reportsCompareMode:'none',reportsComparisonData:null},
  DATABASE_REPORT_RANGES:new Set(['daily','weekly','monthly','yearly','mtd','ytd','alltime']),
  URLSearchParams, syncReportCustomerPicker:()=>{},syncReportComparisonControls:()=>{},
  persistDatabaseRoute:()=>steps.push('persist'),loadDatabaseReports:async()=>steps.push('load')
 });
 for(const name of ['normalizeDatabaseReportRange','selectReportCustomer','reportCustomerQuery']){
  const start=js.indexOf(name==='selectReportCustomer'?'  async function '+name+'(':'  function '+name+'(');
  vm.runInContext(js.slice(start,js.indexOf('\n  }',start)+4),c);
 }
 await c.selectReportCustomer('11');
 assert.equal(c.state.reportsRange,'alltime');
 assert.equal(c.normalizeDatabaseReportRange(c.state.reportsRange),'alltime');
 assert.equal(c.normalizeDatabaseReportRange('last12'),'alltime');
 assert.equal(c.reportCustomerQuery(new URLSearchParams({range:'alltime'})).toString(),'range=alltime&customer=11');
 c.state.reportsRange='monthly';
 await c.selectReportCustomer('name:a & b');
 assert.equal(c.state.reportsRange,'monthly');
 assert.equal(c.reportCustomerQuery(new URLSearchParams({range:'custom-month',period:'2026-09'})).get('customer'),'name:a & b');
 await c.selectReportCustomer('');
 assert.equal(c.reportCustomerQuery(new URLSearchParams({range:'daily'})).has('customer'),false);
 assert.deepEqual(steps,['persist','load','persist','load','persist','load']);
});

test('report autocomplete ranks matching names and codes, does not merge similar names, and tolerates spaced initials',()=>{
 const fs=require('node:fs'),vm=require('node:vm');
 const js=fs.readFileSync(require.resolve('../public/database.js'),'utf8');
 const html=fs.readFileSync(require.resolve('../public/index.html'),'utf8');
 const c=vm.createContext({});
 vm.runInContext(js.slice(js.indexOf('  function normalizeReportCustomerText('),js.indexOf('  function syncReportCustomerInput(')),c);
 const customers=[{key:'3',name:'Another Hartford Supplier',code:'A34'},{key:'1',name:'Hartford Offset',code:'HOF'},{key:'2',name:'Hartford Offset Limited',code:'HOF2'}, {key:'4',name:'Hertford Print',code:'HER7'}];
 const keys=q=>Array.from(c.matchReportCustomers(customers,q),x=>x.key);
 assert.deepEqual(keys('Hartford'),['1','2','3']);
 assert.deepEqual(keys('Hartford Offset'),['1','2']);
 assert.deepEqual(keys('HOF2'),['2']);
 assert.deepEqual(keys('H E R'),['4','3']);
 assert.deepEqual(keys('nonexistent'),[]);
 assert.deepEqual(keys(''),[]);
 assert.deepEqual(Array.from(c.matchReportCustomers([{key:'1',name:'Same title'},{key:'2',name:'Same title'}],'same'),x=>x.key),['1','2']);
 assert.match(html,/id="db-reports-period"[^>]+hidden/);
 assert.match(html,/role="combobox" aria-autocomplete="list" aria-controls="db-report-customer-results"/);
 assert.doesNotMatch(html,/id="db-report-customer-select"/);
 assert.match(html,/id="db-report-customer-clear"[^>]+hidden>Clear<\/button>/);
});

test('Clear returns to normal time view without resetting chosen period',async()=>{
 const fs=require('node:fs'),vm=require('node:vm');
 const js=fs.readFileSync(require.resolve('../public/database.js'),'utf8');
 const c=vm.createContext({
  state:{reportsCustomerKey:'42',reportsCustomerPanelOpen:true,reportsCustomerSearchOpen:true,reportsRange:'weekly',reportsCompareMode:'none'},
  els:{reportsCustomerToggle:{focus(){}}},
  syncReportCustomerPicker(){},syncReportComparisonControls(){},persistDatabaseRoute(){},loadDatabaseReports:async()=>{},
 });
 for(const name of ['selectReportCustomer','clearReportCustomer']){
  const start=js.indexOf('  async function '+name+'(');
  vm.runInContext(js.slice(start,js.indexOf('\n  }',start)+4),c);
 }
 await c.clearReportCustomer();
 assert.equal(c.state.reportsCustomerKey,'');
 assert.equal(c.state.reportsCustomerPanelOpen,false);
 assert.equal(c.state.reportsCustomerSearchOpen,false);
 assert.equal(c.state.reportsRange,'weekly');
});

test('chart hover is compact for hours/days/weeks and shows a little more for year-sized month buckets',()=>{
 const {hoverSummary}=require('../public/database-reports');
 const point={netSales:100,grossSales:120,vat:20,costOfGoods:40,grossProfit:60,orderCount:2,unitsSold:4,missingCostLines:3,missingPriceLines:0};
 for(const grain of ['hour','day','week']){
  const s=hoverSummary(point,{grain});
  assert.deepEqual(s.rows.map(r=>r.key),['netSales','orderCount']);
  assert.equal(s.rows[0].value,'£100.00');
  assert.equal(s.warning,''); // Unshown costs don't create noisy warnings.
 }
 const yearly=hoverSummary(point,{grain:'month'});
 assert.deepEqual(yearly.rows.map(r=>r.key),['netSales','orderCount','grossSales','averageNetOrder']);
 assert.equal(yearly.rows.find(r=>r.key==='averageNetOrder').value,'£50.00');
 assert.equal(yearly.warning,'');
 assert.deepEqual(hoverSummary(point,{grain:'month',invoiceOnly:true}).rows.map(r=>r.key),['netSales']);
});
test('hover always includes the selected graph metric with relevant warnings but never margin',()=>{
 const {hoverSummary}=require('../public/database-reports');
 const p={netSales:100,grossSales:120,vat:20,costOfGoods:45,grossProfit:55,orderCount:1,missingPriceLines:1,missingCostLines:2};
 for(const metric of ['grossSales','vat','costOfGoods','grossProfit','orderCount','netSales']){
  for(const grain of ['day','month']){
   const s=hoverSummary(p,{metric,grain});
   assert.equal(s.rows[0].key,metric);
   assert.ok(!s.rows.some(r=>/margin/i.test(r.label)));
   assert.ok(s.rows.length<=5);
   if(metric==='grossProfit'||metric==='costOfGoods') assert.match(s.warning,/Missing costs/);
   else assert.doesNotMatch(s.warning,/Missing costs/);
  }
 }
 assert.match(hoverSummary(p,{metric:'grossProfit'}).rows[0].label,/Est./);
 assert.doesNotMatch(hoverSummary(p,{metric:'grossSales'}).warning,/Missing prices/);
 assert.equal(hoverSummary(p,{metric:'costOfGoods',invoiceOnly:true}).warning,'Missing costs');
 assert.equal(hoverSummary(p,{metric:'orderCount',invoiceOnly:true}).warning,'');
 assert.deepEqual(hoverSummary(null),{rows:[],warning:''});
});

test('comparison KPI cards display both figures equally prominently with actual labels and preserve metric selection',()=>{
 const fs=require('node:fs'),vm=require('node:vm');
 const js=fs.readFileSync(require.resolve('../public/database.js'),'utf8');
 const escape=v=>String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');
 const c=vm.createContext({state:{reportsMetric:'netSales'},DATABASE_REPORT_METRICS:{netSales:{label:'Net sales',currency:true}},
  formatDatabaseReportMetricValue:v=>new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'}).format(Number(v)||0),
  reportNumber:Number,escapeHtml:escape,escapeAttr:escape});
 const start=js.indexOf('  function renderDatabaseReportKpi(');
 vm.runInContext(js.slice(start,js.indexOf('  function renderDatabaseReportsTopCustomer(',start)),c);
 const comparison={primary:{rangeLabel:'2025',summary:{netSales:123456.78}},secondary:{rangeLabel:'2026',summary:{netSales:987654.32}}};
 const card=c.renderDatabaseReportKpi('netSales',comparison.primary.summary,comparison);
 assert.match(card,/aria-pressed="true"/);
 assert.match(card,/data-db-report-metric="netSales"/);
 assert.match(card,/is-period-a[^]*2025[^]*class="db-report-kpi-value">£123,456.78/);
 assert.match(card,/is-period-b[^]*2026[^]*class="db-report-kpi-value">£987,654.32/);
 assert.doesNotMatch(card,/<small|Compared to/);
 const single=c.renderDatabaseReportKpi('netSales',{netSales:90},null);
 assert.match(single,/class="db-report-kpi-value">£90.00/);
 assert.doesNotMatch(single,/db-report-kpi-period/);
 const negative=c.renderDatabaseReportKpi('netSales',{netSales:50},{primary:{rangeLabel:'September 2025',summary:{netSales:50}},secondary:{rangeLabel:'November 2026',summary:{netSales:-20}}});
 assert.match(negative,/September 2025[^]*November 2026[^]*class="db-report-kpi-value is-negative-value">-£20.00/);
});

test('financial KPI chart axis stays the same for gross, net, VAT, costs and profit, with a separate order scale',()=>{
 const fs=require('node:fs'),vm=require('node:vm');
 const js=fs.readFileSync(require.resolve('../public/database.js'),'utf8');
 const currencyKeys=['grossSales','netSales','vat','costOfGoods','grossProfit'];
 const c=vm.createContext({DATABASE_REPORT_METRICS:Object.fromEntries([...currencyKeys.map(k=>[k,{currency:true}]),['orderCount',{currency:false}]]),reportNumber:v=>Number.isFinite(Number(v))?Number(v):0});
 const start=js.indexOf('  function reportMetricAxisBounds(');
 vm.runInContext(js.slice(start,js.indexOf('  function reportChartLabelIndexes(',start)),c);
 const gross={grossSales:30000,netSales:25000,vat:5000,costOfGoods:15000,grossProfit:10000,orderCount:100};
 const rows=[gross,{grossSales:1000,netSales:833,vat:167,costOfGoods:500,grossProfit:333,orderCount:4}];
 const bounds=key=>JSON.parse(JSON.stringify(c.reportMetricAxisBounds(key,rows)));
 assert.deepEqual(bounds('grossSales'),{min:0,max:30000});
 for(const key of currencyKeys) assert.deepEqual(bounds(key),bounds('grossSales'));
 assert.deepEqual(bounds('orderCount'),{min:0,max:100});
 assert.equal((gross.vat-bounds('vat').min)/(bounds('vat').max-bounds('vat').min),1/6);
 const compared=[{grossSales:45000,netSales:38000,vat:7000,costOfGoods:50000,grossProfit:-12000,orderCount:200}];
 const a=c.reportMetricAxisBounds('netSales',rows,compared),b=c.reportMetricAxisBounds('vat',rows,compared);
 assert.equal(a.max,b.max);assert.equal(a.min,b.min);assert.ok(a.max>=50000);assert.equal(a.min,0);
 assert.equal(c.reportMetricAxisBounds('orderCount',rows,compared).max,200);
 const cropped=c.reportMetricAxisBounds('vat',[rows[1]]);
 assert.ok(cropped.max<bounds('vat').max);
 assert.ok(c.reportMetricAxisBounds('vat',[]).max>0);
 assert.equal(c.reportMetricAxisBounds('grossProfit',[{grossProfit:-200}]).min,0);
 assert.match(js,/bounds.max - Math.max\(0, value\)/);
 const hover=require('../public/database-reports').hoverSummary({grossProfit:-200},{metric:'grossProfit',grain:'year'});
 assert.equal(hover.rows[0].value,'-£200.00');
 assert.match(hover.warning,/Negative value plotted at zero/);
 assert.match(js,/reportMetricAxisBounds\(normalizedMetricKey, series, invoiceSeries\)/);
 assert.match(js,/reportMetricAxisBounds\(normalizedMetricKey, primarySeries, secondarySeries\)/);
});

test('chart headings identify the period and daily axis labels omit repeated month names',()=>{
 const fs=require('node:fs'),vm=require('node:vm');
 const js=fs.readFileSync(require.resolve('../public/database.js'),'utf8');
 const c=vm.createContext({formatReportBucketLabel:(value,grain)=>grain==='month'?'Dec 26':'12:00'});
 vm.runInContext(js.slice(js.indexOf('  function reportChartHeading('),js.indexOf('  function reportMetricAxisBounds(')),c);
 assert.equal(c.reportChartHeading('Gross sales',{range:'custom-month',rangeLabel:'December 2026'}),'Gross sales · Monthly · December 2026');
 assert.equal(c.reportChartHeading('Net sales',{range:'weekly',rangeLabel:'Weekly',periodStart:'2026-12-28',periodEnd:'2027-01-03'}),'Net sales · Weekly · 28 Dec 2026 – 3 Jan 2027');
 assert.equal(c.reportChartHeading('VAT',{range:'daily',rangeLabel:'Daily',periodStart:'2026-12-23',periodEnd:'2026-12-23'}),'VAT · Daily · 23 Dec 2026');
 assert.equal(c.reportChartHeading('Orders',null,{primary:{rangeLabel:'2025'},secondary:{rangeLabel:'2026'}}),'Orders · 2025 vs 2026');
 assert.equal(c.reportChartHeading('Net sales',{range:'custom-year',rangeLabel:'2026'}),'Net sales · Yearly · 2026');
 assert.equal(c.reportChartHeading('Net sales',{range:'alltime',rangeLabel:'All time',periodStart:'1931-07-01',chartStart:'2019-01-01',periodEnd:'2026-12-23'}),'Net sales · All time · 2019 – 2026');
 const points=[{bucketStart:'2026-12-31T00:00:00'},{bucketStart:'2027-01-01T00:00:00'}];
 assert.equal(c.formatReportChartBucketLabel(points,0,'day'),'31');
 assert.equal(c.formatReportChartBucketLabel(points,1,'day'),'1');
 assert.equal(c.formatReportChartBucketLabel(points,0,'month'),'Dec 26');
 assert.equal(c.formatReportChartBucketLabel(points,0,'hour'),'12:00');
 const enhancement=fs.readFileSync(require.resolve('../public/database-reports.js'),'utf8');
 assert.doesNotMatch(enhancement,/db-report-group|Graph grouping/);
 assert.match(enhancement,/draw\(series, data.grain, data.invoiced\?\.series \|\| \[\]\)/);
});

test('customer latest order is an unboxed order number with an accessible clickable action',()=>{
 const fs=require('node:fs'),vm=require('node:vm');
 const js=fs.readFileSync(require.resolve('../public/database.js'),'utf8');
 const panel={innerHTML:'',hidden:true,replaceChildren(){this.innerHTML='';}};
 const c=vm.createContext({els:{reportsCustomerOverview:panel},escapeHtml:String,escapeAttr:String,formatCurrency:v=>'£'+v,formatNumber:String,reportNumber:Number});
 vm.runInContext(js.slice(js.indexOf('  function renderReportCustomerOverview('),js.indexOf('  function syncReportRangeButtons(')),c);
 c.renderReportCustomerOverview({customerOverview:{last12:{grossSales:120,netSales:100,orderCount:1},latestOrder:{sourceOrderId:123,orderNo:456,orderDate:'2026-12-23',jobTitle:'Shirts'}}});
 assert.match(panel.innerHTML,/class="db-control-link db-report-latest-order" data-db-report-latest-order="123" aria-label="Open order 456">456<\/button>/);
 assert.doesNotMatch(panel.innerHTML,/>#456</);
 const css=fs.readFileSync(require.resolve('../public/database-reports.css'),'utf8');
 assert.match(css,/\.db-report-latest-order\{[^}]*background:transparent;[^}]*border:0;[^}]*padding:0;[^}]*box-shadow:none/);
 c.renderReportCustomerOverview(null);
 assert.equal(panel.hidden,true);
 assert.equal(panel.innerHTML,'');
});

test('customer booked spend, order count and net spend follow the selected dates while latest order remains global',()=>{
 const fs=require('node:fs'),vm=require('node:vm');
 const js=fs.readFileSync(require.resolve('../public/database.js'),'utf8');
 const panel={innerHTML:'',hidden:true};
 const c=vm.createContext({els:{reportsCustomerOverview:panel},escapeHtml:String,escapeAttr:String,formatCurrency:v=>'£'+v,formatNumber:String,reportNumber:v=>Number(v)||0});
 vm.runInContext(js.slice(js.indexOf('  function renderReportCustomerOverview('),js.indexOf('  function syncReportRangeButtons(')),c);
 const customerOverview={last12:{grossSales:1200,netSales:1000,orderCount:10},latestOrder:{sourceOrderId:123,orderNo:456}};
 for(const [label,gross,net,count] of [['Last 12 months',1200,1000,10],['December 2026',240,200,2],['Last 7 days',120,100,1],['Today',0,0,0]]){
   c.renderReportCustomerOverview({customerOverview,rangeLabel:label,summary:{grossSales:gross,netSales:net,orderCount:count}});
   assert.ok(panel.innerHTML.includes('Booked spend · '+label+' (inc VAT)'));
   assert.ok(panel.innerHTML.includes('<strong>£'+gross+'</strong>'));
   assert.ok(panel.innerHTML.includes(count+' orders · £'+net+' ex VAT'));
   assert.match(panel.innerHTML,/aria-label="Open order 456">456<\/button>/);
 }
});

test('comparison buttons and customer mode are grouped with range controls and comparison inputs hide outside comparison',()=>{
 const fs=require('node:fs');
 const html=fs.readFileSync(require.resolve('../public/index.html'),'utf8');
 const top=html.slice(html.indexOf('class="db-reports-toolbar-controls"'),html.indexOf('id="db-report-compare-toolbar"'));
 assert.match(top,/class="db-report-time-group"[\s\S]*id="db-report-period-control"[\s\S]*data-db-report-range="daily"/);
 assert.match(top,/data-db-report-range="alltime"[\s\S]*class="db-report-customer-mode"[\s\S]*data-db-report-customer-toggle[\s\S]*data-db-report-compare-mode="month"[\s\S]*data-db-report-compare-mode="year"/);
 assert.match(html,/id="db-report-compare-toolbar" class="db-report-compare-toolbar" aria-label="Compare financial periods" hidden/);
 const js=fs.readFileSync(require.resolve('../public/database.js'),'utf8');
 assert.match(js,/els.reportsCompareToolbar.hidden = mode === 'none'/);
 assert.match(js,/els.reportsPeriodControl.hidden = !isEnabled/);
});
