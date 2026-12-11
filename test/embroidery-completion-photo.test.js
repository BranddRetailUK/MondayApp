const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const sharp = require('sharp');
const { PGlite } = require('@electric-sql/pglite');
const { embroideryCompletionScope, PHOTO_KEY } = require('../src/services/embroideryCompletionPhoto');
const { TEST_DASHBOARD_COLUMN_IDS: C } = require('../src/services/testDashboardDefaults');
const { defaultDashboardSplitState } = require('../src/services/dashboardSplitJobs');

test('embroidery scope follows the order, individual branch, or linked child', () => {
  assert.equal(embroideryCompletionScope({ job: { order_type_abbr: 'E' } }), 'order:embroidery');
  assert.equal(embroideryCompletionScope({ job: { order_type_abbr: 'P' } }), null);
  assert.equal(embroideryCompletionScope({ splitBranch: 'print' }), null);
  assert.equal(embroideryCompletionScope({ splitBranch: 'embroidery' }), 'split:embroidery');
  assert.equal(embroideryCompletionScope({ job: { order_type_abbr: 'E' }, hasLinkedJobs: true }), null);
  assert.equal(embroideryCompletionScope({ state: { column_values: { [C.TYPE]: { text: 'EMB' } } }, linkedJobId: 'private_1' }), 'linked:private_1');
  assert.equal(embroideryCompletionScope({ state: { column_values: { [C.TYPE]: { text: 'PRINT' } } }, linkedJobId: 'private_2' }), null);
});

test('embroidery completion requires a saved swatch or an explicit skip', async () => {
  const db = new PGlite();
  const dbPath = require.resolve('../src/db/pool');
  const cloudPath = require.resolve('../src/services/cloudinaryDashboard');
  const originalCloud = require(cloudPath);
  const pool = { query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) };
  let uploaded = 0, failUpload = true;
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: pool };
  require.cache[cloudPath].exports = { ...originalCloud, uploadBuffer: async (data, { publicId }) => {
    const info = await sharp(data).metadata();
    assert.equal(info.format, 'jpeg');
    assert.equal(info.exif, undefined);
    assert.equal(info.width, 40);
    if (failUpload) throw new Error('Synthetic storage failure');
    uploaded++;
    return { public_id: publicId, secure_url: 'https://example.test/synthetic.jpg',
      resource_type: 'image', format: 'jpg', width: info.width, height: info.height, bytes: data.length };
  } };
  const { protectedRouter } = require('../src/routes/test-dashboard');
  const app = express();
  app.use(express.json(), protectedRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await db.exec(`
      CREATE TABLE database_jobs(source_order_id int PRIMARY KEY, order_no int, job_title text, dashboard_status text,
        dashboard_priority text, dashboard_type text, proof_approved bool, proof_approved_at timestamp, order_type_abbr text,
        is_complete bool, complete_date timestamp, updated_at_source timestamp, imported_at timestamp, dashboard_status_updated_at timestamp);
      INSERT INTO database_jobs(source_order_id,order_no,order_type_abbr,dashboard_status,proof_approved)
        VALUES(1,51341,'E','READY TO PRINT',true),(2,51342,'PE','READY TO PRINT',true),(3,51343,'P','READY TO PRINT',true),
          (4,51344,'E','READY TO PRINT',true),(5,51345,'PE','READY TO PRINT',true),(6,51346,'E','READY TO PRINT',true);
      CREATE TABLE test_dashboard_files(id serial PRIMARY KEY, source_order_id int, column_id text, column_title text,
        public_id text, secure_url text, resource_type text, format text, original_filename text, bytes int, width int, height int,
        metadata jsonb, created_by_user_id int, created_by_name text, updated_at timestamp, UNIQUE(source_order_id,public_id));
      CREATE TABLE dashboard_production_jobs(dashboard_job_id text, source_order_id int);
      CREATE TABLE test_dashboard_private_jobs(id text, column_values jsonb, group_id text, item_name text, archived bool, updated_at timestamp);
      CREATE TABLE test_dashboard_job_state(source_order_id int PRIMARY KEY, group_id text, item_name text, column_values jsonb, archived bool, updated_at timestamp);
      CREATE TABLE test_dashboard_columns(id text, title text, type text, settings_str text, is_subitem bool, position int);
    `);
    await db.query('INSERT INTO test_dashboard_job_state(source_order_id,column_values) VALUES(2,$1),(5,$1)', [{ __split_job: defaultDashboardSplitState() }]);
    const linkedEmbroidery = 'private_12345678-1234-1234-1234-123456789012';
    await db.query('INSERT INTO test_dashboard_private_jobs(id,column_values) VALUES($1,$2)', [
      linkedEmbroidery, { [C.TYPE]: { text: 'EMB' }, [C.STATUS]: { text: 'READY TO PRINT' } },
    ]);
    await db.query('INSERT INTO dashboard_production_jobs(dashboard_job_id,source_order_id) VALUES($1,6)', [linkedEmbroidery]);
    const request = (id, path, method, data) => fetch(`http://127.0.0.1:${server.address().port}/api/test-dashboard/items/${id}/${path}`, {
      method, ...(data instanceof FormData ? { body:data } : { headers: { 'Content-Type':'application/json' }, body:data && JSON.stringify(data) }),
    });
    const complete = (id, options = {}) => request(id, 'status-column', 'PUT', { columnId: C.STATUS, label: 'COMPLETED', ...options });
    const failsWithoutPhoto = async (id, options) => {
      const r = await complete(id, options);
      assert.equal(r.status, 409);
      assert.equal((await r.json()).code, 'embroidery_photo_required');
    };
    await failsWithoutPhoto(1);
    const printCheck = await complete(3, { checkOnly: true });
    assert.equal(printCheck.status, 200);
    assert.deepEqual(await printCheck.json(), { ready: true });
    assert.equal((await db.query('SELECT dashboard_status FROM database_jobs WHERE source_order_id=3')).rows[0].dashboard_status, 'READY TO PRINT');
    assert.equal((await complete(3)).status, 200);
    assert.equal((await complete('2__split_print')).status, 200);
    assert.equal((await complete(2)).status, 409);
    await failsWithoutPhoto('2__split_embroidery');
    const simulateOrdinaryUpload = await request(1, 'files', 'POST', { columnId: C.FILES, publicId:'general',
      secureUrl:'https://example.test/image.jpg', resourceType:'image', metadata:{ [PHOTO_KEY]:'order:embroidery' } });
    assert.equal(simulateOrdinaryUpload.status, 201);
    await failsWithoutPhoto(1);
    const photo = await sharp({create:{ width:40,height:30,channels:3,background:'blue' }}).png().toBuffer();
    const upload = (id, bytes=photo) => {
      const form = new FormData();
      form.append('photo',new Blob([bytes],{type:'image/png'}),'camera.png');
      return request(id, 'embroidery-photo', 'POST', form);
    };
    assert.equal((await upload('2__split_print')).status, 409);
    assert.equal((await upload('2__split_embroidery',Buffer.from('invalid'))).status, 400);
    assert.equal((await upload('2__split_embroidery')).status, 500);
    await failsWithoutPhoto('2__split_embroidery');
    failUpload = false;
    const saved = await upload('2__split_embroidery');
    assert.equal(saved.status, 201);
    const { file } = await saved.json();
    assert.equal(file.source_order_id, 2);
    assert.equal(file.column_id, C.FILES);
    assert.match(file.original_filename, /Embroidery swatch/);
    await failsWithoutPhoto(1);
    assert.equal((await upload('2__split_embroidery')).status, 200);
    assert.equal(uploaded, 1);
    assert.equal((await complete('2__split_embroidery')).status, 200);
    assert.equal((await db.query('SELECT dashboard_status FROM database_jobs WHERE source_order_id=2')).rows[0].dashboard_status, 'COMPLETED');
    assert.equal((await request(2,`files/${file.id}`,'DELETE')).status,409);
    assert.equal((await upload(1)).status, 201);
    assert.equal((await complete(1)).status, 200);

    const skipPhoto = { skipEmbroideryPhoto: true };
    await failsWithoutPhoto(4, { skipEmbroideryPhoto: 'true' });
    await failsWithoutPhoto(4, { ...skipPhoto, checkOnly: true });
    await failsWithoutPhoto(4, { ...skipPhoto, label: 'INVOICED' });
    assert.equal((await complete(4, skipPhoto)).status, 200);
    assert.equal((await complete(5, skipPhoto)).status, 409);
    assert.equal((await complete('5__split_print')).status, 200);
    await failsWithoutPhoto('5__split_embroidery');
    assert.equal((await complete('5__split_embroidery', skipPhoto)).status, 200);
    assert.equal((await complete(6, skipPhoto)).status, 409);
    await failsWithoutPhoto(linkedEmbroidery);
    assert.equal((await complete(linkedEmbroidery, skipPhoto)).status, 200);
    const bypassedOrders = await db.query('SELECT dashboard_status FROM database_jobs WHERE source_order_id IN (4,5) ORDER BY source_order_id');
    assert.deepEqual(bypassedOrders.rows.map(row => row.dashboard_status), ['COMPLETED', 'COMPLETED']);
    const linkedRow = await db.query('SELECT column_values FROM test_dashboard_private_jobs WHERE id=$1', [linkedEmbroidery]);
    assert.equal(linkedRow.rows[0].column_values[C.STATUS].text, 'COMPLETED');
    assert.deepEqual((await db.query('SELECT id FROM test_dashboard_files WHERE source_order_id IN (4,5,6)')).rows, []);
    assert.equal(uploaded, 2);
  } finally {
    server.close();
    await db.close();
    require.cache[cloudPath].exports = originalCloud;
    delete require.cache[dbPath];
  }
});
