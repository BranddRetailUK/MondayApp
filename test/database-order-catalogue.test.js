const {test} = require('node:test');
const assert = require('node:assert/strict');
const {PGlite} = require('@electric-sql/pglite');
const {ensureDatabaseTables} = require('../src/db/databaseSchema');
const {ensureProofPencarrieTables} = require('../src/db/proofPencarrieSchema');
const {ensureOrderCatalogue,refreshOrderCatalogue} = require('../src/db/orderCatalogue');

test('one shared style prefers active Ralawise variants and retains distinct products with colliding codes', async () => {
  const db = new PGlite();
  try {
    const adapter = {query: sql => db.exec(sql)};
    await ensureDatabaseTables(adapter);
    await ensureProofPencarrieTables(adapter);
    await db.exec(`
      INSERT INTO database_ralawise_catalog_styles(id,style_code,manufacturer_style_code,brand,style_name)
      VALUES (1,'JH501','JH501','AWDis Just Hoods','College hoodie 2.0'),
             (2,'YK201','HVW066','Yoko','Armband');
      INSERT INTO database_ralawise_catalog_colours(id,style_id,colour_code,colour_name) VALUES (1,1,'BLACK','Black*†△');
      INSERT INTO database_ralawise_catalog_variants(sku_code,style_id,colour_id,size_name,is_active,sku_status)
      VALUES ('R-XXL',1,1,'2XL',true,'Live'),('R-S',1,1,'S',false,'Discontinued');
      INSERT INTO proof_pencarrie_imports VALUES ('00000000-0000-0000-0000-000000000001','test','hash',now(),'{}');
      INSERT INTO proof_pencarrie_styles SELECT code, name, brand,'','',model,id FROM proof_pencarrie_imports
      CROSS JOIN (VALUES ('JH501','Hoodie','Just Hoods','JH501'),('YK201','Bomber jacket','YOKO','HVP218')) p(code,name,brand,model);
      INSERT INTO proof_pencarrie_colours SELECT code,'BLK','Black','','[]',import_id FROM proof_pencarrie_styles;
      INSERT INTO proof_pencarrie_variants SELECT code||size,code,'BLK',size,'',10,false,false,true,import_id
      FROM proof_pencarrie_styles CROSS JOIN (VALUES ('XXL'),('S')) sizes(size);
    `);
    await ensureOrderCatalogue(adapter);
    const offers=async()=> (await db.query("SELECT sku_code FROM database_order_variants WHERE style_id=1 AND is_active ORDER BY sku_code")).rows.map(r=>r.sku_code);
    assert.deepEqual(await offers(), ['JH501S','R-XXL']);
    assert.equal((await db.query("SELECT id FROM database_order_styles WHERE style_code='JH501'")).rows.length,1);
    assert.equal((await db.query("SELECT id FROM database_order_styles WHERE style_code='YK201'")).rows.length,2);

    await db.exec("UPDATE database_ralawise_catalog_variants SET is_active=true WHERE sku_code='R-S'");
    await refreshOrderCatalogue({query:sql=>db.query(sql)});
    assert.deepEqual(await offers(),['R-S','R-XXL']);
  } finally {await db.close();}
});

test('saved PenCarrie lines resolve on any order using exact colour, manufacturer model and age', async () => {
  const { selectStockOrderingLines } = require('../src/db/stockOrderingLines');
  const {
    buildJobBasketPlan, basketAuditMatchesPlan, stockOrderingMatchingIssues,
  } = require('../src/services/stockOrderingRalawise');
  const db = new PGlite();
  try {
    const adapter = { query: sql => db.exec(sql) };
    await ensureDatabaseTables(adapter);
    await ensureProofPencarrieTables(adapter);
    await db.exec(`
      INSERT INTO database_jobs(source_order_id,order_no) VALUES (1,51472),(2,51473);
      INSERT INTO database_ralawise_catalog_styles(id,style_code,manufacturer_style_code,brand,style_name) VALUES
        (1,'JH01J','JH01J','AWDis Just Hoods','Kids hoodie'),
        (2,'JH50J','JH50J','AWDis Just Hoods','Kids zoodie'),
        (3,'JC01J','JC01J','AWDis Just Cool','Kids cool T'),
        (4,'JH001','JH001','AWDis Just Hoods','Adult hoodie'),
        (5,'JH501','JH501','AWDis Just Hoods','College hoodie 2.0');
      INSERT INTO database_ralawise_catalog_colours(id,style_id,colour_code,colour_name) VALUES
        (1,1,'PURP','Purple*'),(2,2,'PURP','Purple'),(3,3,'PURP','Purple'),
        (4,4,'PURP','Purple'),(5,5,'BLAC','Black'),(6,1,'DUPU','Dusty Purple');
      INSERT INTO database_ralawise_catalog_variants(sku_code,style_id,colour_id,size_name,is_active,sku_status) VALUES
        ('JH01JPURP1213',1,1,'12/13 Years',true,'Live'),
        ('JH01JPURP911',1,1,'9/11 Years',true,'Live'),
        ('JH01JDUPU1213',1,6,'12/13 Years',true,'Live'),
        ('JH50JPURP1213',2,2,'12/13 Years',true,'Live'),
        ('JC01JPURP1213',3,3,'12/13 Years',true,'Live'),
        ('JH001PURPXL',4,4,'XL',true,'Live'),
        ('JH501BLAC2XL',5,5,'2XL',true,'Live');
      INSERT INTO proof_pencarrie_imports VALUES ('00000000-0000-0000-0000-000000000001','test','hash',now(),'{}');
      INSERT INTO proof_pencarrie_styles SELECT code,code,brand,'','',model,id FROM proof_pencarrie_imports
      CROSS JOIN (VALUES ('JH001B','Just Hoods','JH001J'),('JH050B','Just Hoods','JH050J'),
                         ('JC001B','Just Cool','JC001J'),('JH501','Just Hoods','JH501'),
                         ('OTHER','Other Brand','JH001J')) p(code,brand,model);
      INSERT INTO proof_pencarrie_colours
        SELECT code,'COL',CASE WHEN code='JH501' THEN 'Black' ELSE 'Purple' END,'','[]',import_id
        FROM proof_pencarrie_styles;
      INSERT INTO proof_pencarrie_variants
        SELECT code||'-SKU',code,'COL',CASE WHEN code='JH501' THEN 'XXL' ELSE '1213' END,
               'Size:XL;Age:12-13;Chest (to fit):34',10,false,false,true,import_id
        FROM proof_pencarrie_styles;
      INSERT INTO database_job_line_items
        (source_order_item_id,source_order_id,pencarrie_sku,ralawise_sku,quantity,unit_cost,supplier_name)
      VALUES (1,1,'JH001B-SKU',NULL,1,10,'PenCarrie'),(2,1,'JH050B-SKU',NULL,2,10,'PenCarrie'),
             (3,1,NULL,'JH01JPURP1213',3,12,'Ralawise'),
             (4,2,'JC001B-SKU',NULL,1,10,'PenCarrie'),(5,2,'JH501-SKU',NULL,5,10,'PenCarrie'),
             (6,2,'OTHER-SKU','JH001PURPXL',1,10,'PenCarrie');
      UPDATE database_job_line_items SET style_code='JH01J' WHERE source_order_item_id=3;
    `);
    await ensureOrderCatalogue(adapter);

    const loadLines = async id => (await selectStockOrderingLines(db, [id])).rows;
    const lines = await loadLines(1);
    const job = { source_order_id: 1, order_no: 51472 };
    const plan = buildJobBasketPlan(job, lines);
    assert.equal(plan.eligible, true);
    assert.deepEqual(plan.items, [
      { code: 'JH01JPURP1213', quantity: 4, reference: '51472' },
      { code: 'JH50JPURP1213', quantity: 2, reference: '51472' },
    ]);
    assert.equal(lines[0].supplier_name, 'PenCarrie');
    assert.equal(lines[0].pencarrie_sku, 'JH001B-SKU');
    assert.equal(Number(lines[0].unit_cost), 10);

    const other = buildJobBasketPlan({ source_order_id: 2, order_no: 51473 }, await loadLines(2));
    assert.deepEqual(other.items.map(item => item.code), ['JC01JPURP1213', 'JH501BLAC2XL']);
    assert.equal(other.eligible, false);
    assert.equal(stockOrderingMatchingIssues(other)[0].code, 'ralawise_model_unresolved');

    await db.exec("UPDATE database_ralawise_catalog_variants SET is_active=false WHERE sku_code='JH50JPURP1213'");
    const inactive = buildJobBasketPlan(job, await loadLines(1));
    assert.equal(inactive.eligible, false);
    assert.equal(stockOrderingMatchingIssues(inactive)[0].code, 'ralawise_variant_unavailable');
    assert.equal(basketAuditMatchesPlan(plan.lines, inactive), false);

    await db.exec(`
      INSERT INTO database_ralawise_catalog_variants(sku_code,style_id,colour_id,size_name,is_active,sku_status)
      VALUES ('DUPLICATE-YOUTH-SKU',1,1,'12/13 Years',true,'Live');
      UPDATE database_job_line_items SET supplier_colour_code='MISMATCH' WHERE source_order_item_id=2;
    `);
    const ambiguous = buildJobBasketPlan(job, await loadLines(1));
    assert.deepEqual(stockOrderingMatchingIssues(ambiguous).map(issue => issue.code), [
      'ralawise_variant_ambiguous', 'pencarrie_sku_missing_or_changed',
    ]);
    assert.deepEqual(stockOrderingMatchingIssues(buildJobBasketPlan(job, [{ ...lines[0], quantity: 0 }])), []);

    const pool = require('../src/db/pool');
    const originalQuery = pool.query;
    pool.query = db.query.bind(db);
    try {
      const router = require('../src/routes/database');
      const route = router.stack.find(layer => layer.route?.path === '/api/database/stock-ordering/matching-issues/:reference');
      const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
      await route.route.stack[0].handle({ params: { reference: 'rw-1' } }, response);
      assert.equal(response.statusCode, 200);
      assert.equal(response.body.reference, 'RW-1');
      assert.equal(response.body.orderNo, 51472);
      assert.deepEqual(response.body.issues, stockOrderingMatchingIssues(ambiguous));
    } finally {
      pool.query = originalQuery;
    }
  } finally {
    await db.close();
  }
});
