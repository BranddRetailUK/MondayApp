const assert = require('node:assert/strict');
const test = require('node:test');
const { once } = require('node:events');
const express = require('express');
const { createRouter } = require('../src/routes/good-game-embroidery');

test('only Production and Lubos can read jobs, download files and upload PXF or PDF', async t => {
  const token = 'a'.repeat(64);
  const id = '11111111-1111-1111-1111-111111111111';
  const bytes = Buffer.from([76, 65, 58, 0, 255, 26]);
  const rows = [{ orderKey: '42', embroidery: [{ lineId: '13', files: [{ id }] }] }];
  const calls = [];
  const app = express();
  app.use((req, _res, next) => {
    const email = req.get('test-account');
    if (email) req.hubUser = { email, access_scope: req.get('test-scope') || 'full' };
    next();
  });
  app.use('/api/good-game-embroidery', createRouter({
    env: { GOOD_GAME_EMBROIDERY_ORIGIN: 'https://good-game.example', ULTIMATE_HUB_EMBROIDERY_TOKEN: token },
    async fetchImpl(url, options) {
      calls.push(url);
      assert.equal(url.origin, 'https://good-game.example');
      assert.equal(options.headers.Authorization, 'Bearer ' + token);
      assert.equal(options.redirect, 'error');
      if (options.method === 'POST') {
        assert.equal(url.pathname, '/api/integrations/ultimate-hub/embroidery/files');
        const body = JSON.parse(options.body);
        assert.equal(body.operator, body.filename === 'front.pxf' ? 'production' : 'lubos');
        assert.equal(body.promoteFileId, undefined);
        assert.equal(body.replaceId, id);
        assert.equal(body.data.length, 200000);
        if (body.lineId === 'missing') return Response.json({ error: 'Missing line.' }, { status: 404 });
        return Response.json({ file: { id } }, { status: 201 });
      }
      if (url.pathname.includes('/runsheets/')) {
        const disposition = url.searchParams.get('download') === '1' ? 'attachment' : 'inline';
        return new Response(bytes, { headers: { 'Content-Type': 'application/pdf',
          'Content-Disposition': disposition + '; filename="sample.pdf"', 'Content-Length': String(bytes.length) } });
      }
      if (url.pathname.endsWith('/download')) {
        const extension = url.pathname.includes('/pxf/') ? 'pxf' : 'dst';
        assert.equal(url.searchParams.get('orderKey'), '42');
        return url.searchParams.get('lineId') === '13'
          ? new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream',
            'Content-Disposition': 'attachment; filename="sample.' + extension + '"', 'Content-Length': String(bytes.length) } })
          : new Response(null, { status: 404 });
      }
      if (url.searchParams.get('view') === 'completed') return Response.json({ rows: [], hasMore: true });
      return Response.json({ rows });
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const queue = 'http://127.0.0.1:' + server.address().port + '/api/good-game-embroidery';
  const download = queue + '/' + id + '/download?orderKey=42&lineId=13';
  const production = { 'test-account': 'production@ultimatepromotions.co.uk' };
  const lubos = { 'test-account': 'lubos@ultimatepromotions.co.uk' };
  const source = queue + '/pxf/' + id + '/download?orderKey=42&lineId=13';
  const runsheet = queue + '/runsheets/' + id + '?orderKey=42&lineId=13';
  for (const url of [queue, download, source, runsheet, runsheet + '&download=1']) {
    assert.equal((await fetch(url)).status, 401);
    for (const headers of [
      { 'test-account': 'other@ultimatepromotions.co.uk' },
      { 'test-account': 'lubos@ultimatepromotions.co.uk.other.test' },
      { ...production, 'test-scope': 'dtf_only' },
    ]) assert.equal((await fetch(url, { headers })).status, 403);
  }
  assert.deepEqual(calls, []);
  const history = queue + '?view=completed&offset=100';
  assert.equal((await fetch(history)).status, 401);
  assert.equal((await fetch(history + '&offset=0', { headers: production })).status, 400);
  assert.deepEqual(await (await fetch(history, { headers: production })).json(), { rows: [], hasMore: true });
  assert.equal(calls.at(-1).search, '?view=completed&offset=100');
  for (const path of [download, source, runsheet + '&download=1']) {
    assert.equal((await fetch(path + '&view=completed', { headers: lubos })).status, 200);
    assert.equal(calls.at(-1).searchParams.get('view'), 'completed');
  }
  for (const headers of [production, lubos]) {
    const response = await fetch(queue, { headers });
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), { rows });
    const result = await fetch(download, { headers });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('content-disposition'), 'attachment; filename="sample.dst"');
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes);
    const pxf = await fetch(source, { headers });
    assert.equal(pxf.headers.get('content-disposition'), 'attachment; filename="sample.pxf"');
    for (const [url, disposition] of [[runsheet, 'inline'], [runsheet + '&download=1', 'attachment']]) {
      const pdf = await fetch(url, { headers });
      assert.equal(pdf.status, 200);
      assert.equal(pdf.headers.get('content-type'), 'application/pdf');
      assert.equal(pdf.headers.get('content-disposition'), disposition + '; filename="sample.pdf"');
      assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), bytes);
    }
  }
  assert.equal((await fetch(download.replace('lineId=13', 'lineId=99'), { headers: production })).status, 404);
  assert.equal((await fetch(queue, { headers: production, method: 'POST' })).status, 404);

  const origin = new URL(queue).origin;
  const send = (headers, changes = {}) => fetch(queue + '/files', {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ orderKey: '42', lineId: '13', filename: 'front.pxf', placement: 'front',
      storage: 'product', replaceId: id, data: 'YWFh'.repeat(50000), operator: 'fake', promoteFileId: id, ...changes }),
  });
  const before = calls.length;
  assert.equal((await send({})).status, 401);
  assert.equal((await send({ ...production, 'test-scope': 'dtf_only' })).status, 403);
  assert.equal((await send({ ...production, origin: 'https://other.example' })).status, 403);
  assert.equal((await send(production, { filename: 'replace.dst' })).status, 400);
  assert.equal(calls.length, before);
  assert.equal((await send(production)).status, 201);
  assert.deepEqual(await (await send(lubos, { filename: 'run.pdf' })).json(), { id });
  assert.equal((await send(production, { lineId: 'missing' })).status, 404);
});
