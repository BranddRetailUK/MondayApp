const express = require('express');
const { canAccessGoodGameEmbroidery } = require('../middleware/hubAuth');

const QUEUE_PATH = '/api/integrations/ultimate-hub/embroidery';
const TOKEN = /^[a-f0-9]{64}$/;
const FILE_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const MAX_DST_BYTES = 512 * 1024;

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
      headers: { Authorization: 'Bearer ' + token },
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

  router.get('/:id/download', handle(async (req, res) => {
    const { id } = req.params;
    const { orderKey, lineId } = req.query;
    if (!FILE_ID.test(id) || typeof orderKey !== 'string' || !orderKey || orderKey.length > 256 ||
        typeof lineId !== 'string' || !lineId || lineId.length > 256) return res.sendStatus(404);

    const query = new URLSearchParams({ orderKey, lineId });
    const response = await getGoodGame(`${QUEUE_PATH}/${id}/download?${query}`);
    if (response.status === 404) {
      await response.body?.cancel();
      return res.status(404).json({ error: 'This DST is no longer available. Refresh the queue.' });
    }
    const disposition = response.headers.get('content-disposition');
    const size = Number(response.headers.get('content-length'));
    if (!response.ok || !disposition?.startsWith('attachment;') ||
        response.headers.get('content-type') !== 'application/octet-stream' ||
        !Number.isSafeInteger(size) || size < 1 || size > MAX_DST_BYTES ||
        response.headers.has('content-encoding')) {
      await response.body?.cancel();
      throw new Error('Invalid DST response');
    }
    const file = Buffer.from(await response.arrayBuffer());
    if (file.length !== size) throw new Error('Incomplete DST response');
    return res.set('Content-Disposition', disposition).type('application/octet-stream').send(file);
  }));
  return router;
}

module.exports = { createRouter };
