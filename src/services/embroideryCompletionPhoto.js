const { deriveJobCategory, getColumnText } = require('./dashboardAutomation');
const { TEST_DASHBOARD_COLUMN_IDS: C } = require('./testDashboardDefaults');

const PHOTO_KEY = 'embroideryCompletionScope';
const PHOTO_REQUIRED = 'Add a photo of the finished embroidery before completing this job.';
const MAX_PHOTO_BYTES = 15 * 1024 * 1024;

function embroideryCompletionScope({ job, state, splitBranch, linkedJobId, hasLinkedJobs }) {
  if (splitBranch) return splitBranch === 'embroidery' ? 'split:embroidery' : null;
  const type = getColumnText(state?.column_values?.[C.TYPE]).toUpperCase();
  if (linkedJobId) return /\bEMB(?:ROIDERY)?\b/.test(type) ? `linked:${linkedJobId}` : null;
  if (hasLinkedJobs) return null;
  const category = deriveJobCategory(job);
  return category === 'embroidery' || category === 'print_embroidery' ||
    (category === 'other' && /\bEMB(?:ROIDERY)?\b/.test(type || String(job?.dashboard_type || '').toUpperCase()))
    ? 'order:embroidery' : null;
}

async function hasEmbroideryCompletionPhoto(db, orderId, scope) {
  if (!scope) return true;
  const { rows } = await db.query(
    `SELECT 1 FROM test_dashboard_files
     WHERE source_order_id=$1 AND column_id=$2 AND resource_type='image'
       AND metadata->>'${PHOTO_KEY}'=$3 LIMIT 1`,
    [orderId, C.FILES, scope]
  );
  return rows.length > 0;
}

function embroideryPhotoRequired() {
  return Object.assign(new Error(PHOTO_REQUIRED), { statusCode: 409, code: 'embroidery_photo_required' });
}

async function prepareEmbroideryPhoto(input) {
  const sharp = require('sharp');
  if (!Buffer.isBuffer(input) || !input.length || input.length > MAX_PHOTO_BYTES) {
    throw new Error('Choose a photo no larger than 15 MB.');
  }
  try {
    const pipeline = sharp(input, { limitInputPixels: 60_000_000, failOn: 'warning' });
    const { format } = await pipeline.metadata();
    if (!['jpeg', 'png', 'webp', 'heif'].includes(format)) throw new Error('unsupported photo');
    return await pipeline.rotate().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 88 }).toBuffer();
  } catch {
    throw new Error('Could not read that photo. Retake it or choose a JPEG, PNG or WebP image.');
  }
}

module.exports = { PHOTO_KEY, MAX_PHOTO_BYTES, embroideryCompletionScope, hasEmbroideryCompletionPhoto,
  embroideryPhotoRequired, prepareEmbroideryPhoto };
