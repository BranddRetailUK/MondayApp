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

  async function getGoodGame(path) {
    const origin = new URL(env.GOOD_GAME_EMBROIDERY_ORIGIN);
    const token = env.ULTIMATE_HUB_EMBROIDERY_TOKEN || '';
    if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/' || !TOKEN.test(token)) {
      throw new Error('Embroidery integration configuration is invalid');
    }
    return fetchImpl(new URL(path, origin), {
      headers: { Authorization: 'Bearer ' + token, 'Accept-Encoding': 'identity' },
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

  router.get('/', handle(async (_req, res) => {
    const response = await getGoodGame(QUEUE_PATH);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Queue unavailable');
    }
    const { rows } = await response.json();
    if (!Array.isArray(rows)) throw new Error('Invalid queue response');
    return res.json({ rows });
  }));

  async function readFile(req, res, format = 'dst') {
    const { id } = req.params;
    const { orderKey, lineId } = req.query;
    if (!FILE_ID.test(id) || typeof orderKey !== 'string' || !orderKey || orderKey.length > 256 ||
        typeof lineId !== 'string' || !lineId || lineId.length > 256) return res.sendStatus(404);

    const query = new URLSearchParams({ orderKey, lineId });
    const isPdf = format === 'pdf';
    const download = !isPdf || req.query.download === '1';
    if (isPdf && download) query.set('download', '1');
    const attachmentPath = {
      dst: `/${id}/download`, pxf: `/pxf/${id}/download`, pdf: `/runsheets/${id}`,
    }[format];
    const response = await getGoodGame(`${QUEUE_PATH}${attachmentPath}?${query}`);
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
