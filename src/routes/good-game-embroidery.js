const express = require('express');
const { canAccessGoodGameEmbroidery } = require('../middleware/hubAuth');

const QUEUE_PATH = '/api/integrations/ultimate-hub/embroidery';
const TOKEN = /^[a-f0-9]{64}$/;
const FILE_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const MAX_DST_BYTES = 512 * 1024;
const MAX_SOURCE_BYTES = 4 * 1024 * 1024;

function createRouter({ fetchImpl = fetch, env = process.env } = {}) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    if (!req.hubUser) return res.status(401).json({ error: 'Login required.' });
    if (!canAccessGoodGameEmbroidery(req.hubUser)) return res.status(403).json({ error: 'Access denied.' });
    next();
  });

  async function requestGoodGame(path, upload) {
    const origin = new URL(env.GOOD_GAME_EMBROIDERY_ORIGIN);
    const token = env.ULTIMATE_HUB_EMBROIDERY_TOKEN || '';
    if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/' || !TOKEN.test(token)) {
      throw new Error('Embroidery integration configuration is invalid');
    }
    const headers = { Authorization: 'Bearer ' + token, 'Accept-Encoding': 'identity' };
    if (upload) headers['Content-Type'] = 'application/json';
    return fetchImpl(new URL(path, origin), {
      headers,
      ...(upload ? { method: 'POST', body: JSON.stringify(upload) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
  }

  const handle = action => async (req, res) => {
    try {
      return await action(req, res);
    } catch {
      console.warn('[good-game-embroidery] status=upstream_unavailable');
      return res.status(503).json({ error: 'Good Game Embroidery is temporarily unavailable. Try again shortly.' });
    }
  };

  router.get('/', handle(async (req, res) => {
    const completed = req.query.view === 'completed';
    const offset = req.query.offset ?? '0';
    if (completed && (typeof offset !== 'string' || !/^\d{1,9}$/.test(offset))) {
      return res.status(400).json({ error: 'Invalid history offset.' });
    }
    const response = await requestGoodGame(completed ? QUEUE_PATH + '?view=completed&offset=' + offset : QUEUE_PATH);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Queue unavailable');
    }
    const { rows, hasMore } = await response.json();
    if (!Array.isArray(rows) || (completed && typeof hasMore !== 'boolean')) throw new Error('Invalid queue response');
    return res.json(completed ? { rows, hasMore } : { rows });
  }));

  router.post('/files', (req, res, next) => {
    if (req.get('origin') !== req.protocol + '://' + req.get('host')) {
      return res.status(403).json({ error: 'Upload from Ultimate Hub.' });
    }
    if (!req.is('application/json')) return res.sendStatus(415);
    next();
  }, express.json({ limit: '6mb' }), handle(async (req, res) => {
    const { orderKey, lineId, filename, data, placement, replaceId, storage } = req.body || {};
    if (typeof filename !== 'string' || !/\.(pxf|pdf)$/i.test(filename) || typeof data !== 'string') {
      return res.status(400).json({ error: 'Choose a PXF source or PDF runsheet.' });
    }
    const operator = req.hubUser.email.trim().toLowerCase().split('@')[0];
    const response = await requestGoodGame(QUEUE_PATH + '/files', {
      orderKey, lineId, filename, data, placement, replaceId, storage, operator,
    });
    if ([400, 404, 409, 413].includes(response.status)) {
      const { error } = await response.json();
      return res.status(response.status).json({ error });
    }
    if (response.status !== 201) {
      await response.body?.cancel();
      throw new Error('Upload unavailable');
    }
    const { file } = await response.json();
    if (!FILE_ID.test(file?.id)) throw new Error('Invalid upload response');
    return res.status(201).json({ id: file.id });
  }));

  async function readFile(req, res, format = 'dst') {
    const { id } = req.params;
    const { orderKey, lineId } = req.query;
    if (!FILE_ID.test(id) || typeof orderKey !== 'string' || !orderKey || orderKey.length > 256 ||
        typeof lineId !== 'string' || !lineId || lineId.length > 256) return res.sendStatus(404);

    const query = new URLSearchParams({ orderKey, lineId });
    if (req.query.view === 'completed') query.set('view', 'completed');
    const isPdf = format === 'pdf';
    const download = !isPdf || req.query.download === '1';
    if (isPdf && download) query.set('download', '1');
    const attachmentPath = {
      dst: `/${id}/download`, pxf: `/pxf/${id}/download`, pdf: `/runsheets/${id}`,
    }[format];
    const response = await requestGoodGame(`${QUEUE_PATH}${attachmentPath}?${query}`);
    if (response.status === 404) {
      await response.body?.cancel();
      return res.status(404).json({ error: 'This file is no longer available. Refresh the queue.' });
    }
    const disposition = response.headers.get('content-disposition');
    const size = Number(response.headers.get('content-length'));
    const type = isPdf ? 'application/pdf' : 'application/octet-stream';
    if (!response.ok || !disposition?.startsWith(download ? 'attachment;' : 'inline;') ||
        response.headers.get('content-type') !== type ||
        !Number.isSafeInteger(size) || size < 1 || size > (format === 'dst' ? MAX_DST_BYTES : MAX_SOURCE_BYTES) ||
        response.headers.has('content-encoding')) {
      await response.body?.cancel();
      throw new Error('Invalid embroidery file response');
    }
    const file = Buffer.from(await response.arrayBuffer());
    if (file.length !== size) throw new Error('Incomplete embroidery file response');
    return res.set('Content-Disposition', disposition).type(type).send(file);
  }

  router.get('/:id/download', handle((req, res) => readFile(req, res)));
  router.get('/pxf/:id/download', handle((req, res) => readFile(req, res, 'pxf')));
  router.get('/runsheets/:id', handle((req, res) => readFile(req, res, 'pdf')));
  return router;
}

module.exports = { createRouter };
