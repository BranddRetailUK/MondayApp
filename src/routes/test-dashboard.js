const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const { PHOTO_KEY, MAX_PHOTO_BYTES, embroideryCompletionScope, hasEmbroideryCompletionPhoto,
  embroideryPhotoRequired, prepareEmbroideryPhoto } = require('../services/embroideryCompletionPhoto');
const { fetchProductionLinks, productionLink, saveLinkedProductionJob, readyLinkedProductionParent } = require('../services/dashboardProductionJobs');
const pool = require('../db/pool');
const { fullName } = require('../services/hubAuth');
const {
  TEST_DASHBOARD_BOARD_ID,
  TEST_DASHBOARD_GROUPS,
  TEST_DASHBOARD_GROUP_IDS,
  TEST_DASHBOARD_COLUMNS,
  TEST_DASHBOARD_SUBITEM_COLUMNS,
  TEST_DASHBOARD_COLUMN_IDS,
  PRIVATE_DASHBOARD_TOTAL_COLUMN,
  AWAITING_APPROVAL_STATUS_COLOR,
  normalizeColumnTitle,
} = require('../services/testDashboardDefaults');
const {
  folderForColumn,
  publicIdForUpload,
  signUpload,
  uploadBuffer,
  destroyAsset,
  requireCloudinaryConfig,
} = require('../services/cloudinaryDashboard');
const {
  jobApprovedFromColumnValues,
  updateDatabaseJobDashboardFields,
} = require('../services/testDashboardDbFields');
const {
  resolveAuditedProductStyleAlias,
} = require('../services/productStyleAliases');
const {
  DASHBOARD_SPLIT_STATE_KEY,
  DASHBOARD_SPLIT_BRANCHES,
  DASHBOARD_SPLIT_READY_STATUS,
  DASHBOARD_SPLIT_COMPLETED_STATUS,
  dashboardSplitBranchCompleted,
  dashboardSplitBranchGroupId,
  dashboardSplitBranchStatus,
  dashboardSplitMissingTicks,
  parseSplitDashboardItemId,
  resolveDashboardSplitState,
  splitDashboardItemId,
  transitionDashboardSplitBranchStatus,
} = require('../services/dashboardSplitJobs');
const {
  VISUAL_UPLOAD_ERROR,
  isVisualProofColumn,
  isAllowedVisualUploadFilename,
  isAllowedVisualUploadMetadata,
} = require('../services/testDashboardFileValidation');
const {
  DASHBOARD_COMPLETION_BLOCK_MESSAGE,
  isDashboardCompletionBlocked,
} = require('../services/dashboardCompletionGuard');
const {
  SAMPLE_REQUIRED_MESSAGE,
  JOB_APPROVAL_REQUIRED_MESSAGE,
  dashboardSamplingState,
  rememberPrivateDashboardSampling,
  fetchDashboardSamplingHistory,
} = require('../services/dashboardSampling');
const {
  AWAITING_APPROVAL_LABEL,
  STOCK_ORDERED_LABEL,
  PRE_PRODUCTION_LABEL,
  READY_TO_PRINT_LABEL,
  CHECKED_IN_LABEL,
  COMPLETED_LABEL,
  applyDashboardAutomations: applyDashboardAutomationsShared,
  applyPrivateDashboardAutomations: applyPrivateDashboardAutomationsShared,
  deriveJobCategory,
  deriveTypeLabel,
  getColumnText,
  isAllowedUnapprovedManualStatus,
  normalizeStatusLookupLabel,
  resolveDashboardGroupId,
  resolveJobApproved,
  resolvePrivateDashboardGroupId,
  statusLabelForApprovedPreProduction,
  statusLabelForMoveGroup,
} = require('../services/dashboardAutomation');

const protectedRouter = express.Router();
const receiveEmbroideryPhoto = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PHOTO_BYTES, files: 1, fields: 0, parts: 2 },
}).single('photo');

function readEmbroideryPhoto(req, res, next) {
  receiveEmbroideryPhoto(req, res, error => {
    if (!error) return next();
    res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400)
      .json({ error: 'Choose one image no larger than 15 MB.' });
  });
}

const EDITABLE_STATUS_TITLES = new Set(['STATUS', 'PRIORITY']);
const EDITABLE_TEXT_TITLES = new Set(['NOTES']);
const DEFAULT_OFFICE_GROUP_ID = TEST_DASHBOARD_GROUP_IDS.OFFICE;
const APPROVAL_REQUIREMENTS_MESSAGE = 'Please add design number and/or Visual Proof.';
const SPLIT_JOB_TICKS_REQUIRED_MESSAGE = 'Tick both TRANS and JAQ before continuing.';
const DESIGN_POSITION_LOCK_KEY = 71060217;
const STITCH_REFERENCE_LABEL = String.raw`(?:STITCH[\s._/-]*COUNT|STITCHES?|S[\s._/-]*T(?:[\s._/-]*(?:S|C))?)`;
const PSG_REFERENCE_PATTERN = new RegExp(
  String.raw`\bP[\s._/-]*S[\s._/-]*G(?:[\s:._#/-]*(?:NO\.?|NUM(?:BER)?)?[\s:._#/-]*)?(\d+\s*[A-Z]?)\b` +
    String.raw`(?:\s*(?:[,;/|+&-]\s*)?(?:${STITCH_REFERENCE_LABEL}[\s:._#/-]*(\d[\d,\s]*\d)|(\d[\d,\s]*\d)))?`,
  'gi'
);
const STITCH_REFERENCE_PATTERN = new RegExp(
  String.raw`\b${STITCH_REFERENCE_LABEL}(?:[\s:._#/-]*(?:NO\.?|NUM(?:BER)?)?[\s:._#/-]*)?(\d[\d,\s]*\d)\b`,
  'gi'
);

const readDashboardBoard = require('../services/dashboardReads').coalesceReads(buildTestDashboardBoardPayload);

protectedRouter.get('/api/test-dashboard/board', async (req, res) => {
  try {
    const payload = structuredClone(await readDashboardBoard(req.query?.fresh === '1'));
    await require('../services/artworkExportStatus').decorateArtworkStatus(pool,payload,req.hubUser);
    const body = JSON.stringify(payload);
    const etag = `"${crypto.createHash('sha256').update(body).digest('hex')}"`;
    res.set('Cache-Control', 'private, no-cache');
    res.set('Vary', 'Cookie');
    res.set('ETag', etag);
    // GET validators use weak comparison: the compression proxy can add W/.
    const validators = (req.get('If-None-Match') || '').split(',').map(value => value.trim().replace(/^W\//, ''));
    if (validators.includes(etag) || validators.includes('*')) return res.status(304).end();
    res.type('json').send(body);
  } catch (err) {
    console.error('GET /api/test-dashboard/board', err);
    res.status(500).json({ error: 'Failed to fetch Tuesday Dashboard board' });
  }
});

protectedRouter.post('/api/test-dashboard/private-jobs', async (req, res) => {
  try {
    const columns = await fetchDashboardColumns(false);
    const job = await createPrivateDashboardJob({
      groupId: normalizeMoveTargetGroupId(req.body?.groupId) || TEST_DASHBOARD_GROUP_IDS.OFFICE,
      title: clean(req.body?.title),
      columns,
      user: req.hubUser,
    });
    res.status(201).json({ ok: true, item: buildPrivateBoardItem(job, columns) });
  } catch (err) {
    console.error('POST /api/test-dashboard/private-jobs', err);
    res.status(500).json({ error: 'Failed to create private dashboard job' });
  }
});

protectedRouter.delete('/api/test-dashboard/private-jobs/:jobId', async (req, res) => {
  const jobId = clean(req.params.jobId);
  if (!isPrivateDashboardJobId(jobId)) return res.status(400).json({ error: 'Invalid private dashboard job id' });

  try {
    const job = await fetchPrivateDashboardJob(jobId);
    if (!job) return res.status(404).json({ error: 'Private dashboard job not found' });

    if (await productionLink(pool, jobId)) return res.status(409).json({ error: 'Linked production jobs cannot be deleted independently of their order' });
    const deleted = await pool.query(
      `DELETE FROM test_dashboard_private_jobs
       WHERE id = $1
       RETURNING id`,
      [jobId]
    );
    if (!deleted.rowCount) return res.status(404).json({ error: 'Private dashboard job not found' });

    for (const asset of privateDashboardFileAssets(job)) {
      destroyAsset(asset.publicId, asset.resourceType).catch((err) => {
        console.warn('[test-dashboard] Cloudinary private job cleanup failed:', err?.message || err);
      });
    }

    res.json({ ok: true, itemId: jobId });
  } catch (err) {
    console.error('DELETE /api/test-dashboard/private-jobs/:jobId', err);
    res.status(500).json({ error: 'Failed to delete private dashboard job' });
  }
});

protectedRouter.put('/api/test-dashboard/items/:jobId/name', async (req, res) => {
  const jobId = clean(req.params.jobId);
  if (!isPrivateDashboardJobId(jobId)) return res.status(400).json({ error: 'Only private dashboard jobs can be renamed here' });
  const title = clean(req.body?.name || req.body?.title).slice(0, 300);

  try {
    const job = await fetchPrivateDashboardJob(jobId);
    if (!job) return res.status(404).json({ error: 'Private dashboard job not found' });
    const saved = await updatePrivateDashboardJob(job.id, {
      group_id: job.group_id || TEST_DASHBOARD_GROUP_IDS.OFFICE,
      item_name: title,
      column_values: job.column_values || {},
      archived: Boolean(job.archived),
    });
    res.json({ ok: true, itemId: saved.id, name: saved.item_name });
  } catch (err) {
    console.error('PUT /api/test-dashboard/items/:jobId/name', err);
    res.status(500).json({ error: 'Failed to rename private dashboard job' });
  }
});

protectedRouter.put('/api/test-dashboard/items/:jobId/group', async (req, res) => {
  const jobId = clean(req.params.jobId);
  const privateJob = isPrivateDashboardJobId(jobId);
  const sourceOrderId = Number.parseInt(jobId, 10);
  if (!privateJob && !Number.isFinite(sourceOrderId)) return res.status(400).json({ error: 'Invalid job id' });

  const groupId = normalizeMoveTargetGroupId(req.body?.groupId || req.body?.group);
  if (!groupId) return res.status(400).json({ error: 'Unsupported Tuesday Dashboard group' });

  try {
    const [job, columns] = await Promise.all([
      privateJob ? fetchPrivateDashboardJob(jobId) : fetchDashboardJob(sourceOrderId),
      fetchDashboardColumns(false),
    ]);
    if (!job) return res.status(404).json({ error: privateJob ? 'Private dashboard job not found' : 'Database job not found' });

    const state = privateJob ? job : await fetchJobState(job.source_order_id);
    const columnValues = { ...(state?.column_values || {}) };
    const currentStatus = privateJob
      ? getColumnText(columnValues[TEST_DASHBOARD_COLUMN_IDS.STATUS])
      : (job.dashboard_status || getColumnText(columnValues[TEST_DASHBOARD_COLUMN_IDS.STATUS]));
    const statusLabel = statusLabelForMoveGroup(groupId, currentStatus);
    if (!privateJob) delete columnValues[DASHBOARD_SPLIT_STATE_KEY];
    const jobApproved = privateJob
      ? jobApprovedFromColumnValues(columnValues) === true
      : resolveJobApproved(job, columnValues);
    if (groupId === TEST_DASHBOARD_GROUP_IDS.PRE_PRODUCTION && !jobApproved) {
      return res.status(400).json({ error: 'Job approval is required before moving to Pre-Production' });
    }
    const statusColumn = columnById(columns, TEST_DASHBOARD_COLUMN_IDS.STATUS);
    if (statusColumn && statusLabel) {
      const status = statusValueByLabel(columns, TEST_DASHBOARD_COLUMN_IDS.STATUS, statusLabel);
      if (status) columnValues[TEST_DASHBOARD_COLUMN_IDS.STATUS] = status;
    }
    if (groupId === TEST_DASHBOARD_GROUP_IDS.OFFICE) {
      delete columnValues[TEST_DASHBOARD_COLUMN_IDS.PRIORITY];
      delete columnValues[TEST_DASHBOARD_COLUMN_IDS.DATE];
    }

    const nextState = {
      group_id: groupId,
      item_name: privateJob ? job.item_name || '' : (state?.item_name || formatJobName(job)),
      column_values: columnValues,
      archived: false,
    };
    const saved = privateJob
      ? await updatePrivateDashboardJob(job.id, nextState)
      : await upsertJobState(job.source_order_id, nextState);

    if (!privateJob) {
      const labels = {
        status: statusLabel,
      };
      if (groupId === TEST_DASHBOARD_GROUP_IDS.OFFICE) labels.priority = '';
      await updateDatabaseJobDashboardFields(pool, job.source_order_id, labels);
    }

    res.json({
      ok: true,
      itemId: privateJob ? job.id : String(job.source_order_id),
      groupId: saved.group_id,
      status: statusLabel,
    });
  } catch (err) {
    console.error('PUT /api/test-dashboard/items/:jobId/group', err);
    res.status(500).json({ error: 'Failed to move Tuesday Dashboard job' });
  }
});

protectedRouter.put('/api/test-dashboard/items/:jobId/date-column', async (req, res) => {
  const jobId = clean(req.params.jobId);
  const privateJob = isPrivateDashboardJobId(jobId);
  const sourceOrderId = Number.parseInt(jobId, 10);
  if (!privateJob && !Number.isFinite(sourceOrderId)) return res.status(400).json({ error: 'Invalid job id' });

  const columnId = clean(req.body?.columnId);
  const rawDate = clean(req.body?.date);
  if (!columnId) return res.status(400).json({ error: 'columnId is required' });
  const parsedDate = rawDate ? parseDashboardDateInput(rawDate) : null;
  if (rawDate && !parsedDate) return res.status(400).json({ error: 'Invalid date' });

  try {
    const [job, columns] = await Promise.all([
      privateJob ? fetchPrivateDashboardJob(jobId) : fetchDashboardJob(sourceOrderId),
      fetchDashboardColumns(false),
    ]);
    if (!job) return res.status(404).json({ error: privateJob ? 'Private dashboard job not found' : 'Database job not found' });
    if (!privateJob && isTruthyDatabaseValue(job.customer_date_required)) {
      return res.status(409).json({ error: 'This job uses a customer date from DATABASE' });
    }

    const column = columns.find(col => col.id === columnId);
    if (!column || column.type !== 'date') return res.status(400).json({ error: 'Column is not a Tuesday Dashboard date column' });

    const state = privateJob ? job : await fetchJobState(job.source_order_id);
    const columnValues = { ...(state?.column_values || {}) };
    if (parsedDate) {
      columnValues[column.id] = dateValue(column, parsedDate);
      const priorityLabel = priorityLabelForDate(parsedDate);
      columnValues[TEST_DASHBOARD_COLUMN_IDS.PRIORITY] = statusValueByLabel(columns, TEST_DASHBOARD_COLUMN_IDS.PRIORITY, priorityLabel);
    } else {
      delete columnValues[column.id];
      delete columnValues[TEST_DASHBOARD_COLUMN_IDS.PRIORITY];
    }

    const nextState = {
      group_id: state?.group_id || (privateJob ? TEST_DASHBOARD_GROUP_IDS.OFFICE : resolveDashboardGroupId(job, state)),
      item_name: privateJob ? state?.item_name || '' : state?.item_name || formatJobName(job),
      column_values: columnValues,
      archived: Boolean(state?.archived),
    };
    const saved = privateJob
      ? await updatePrivateDashboardJob(job.id, nextState)
      : await upsertJobState(job.source_order_id, nextState);

    const priorityLabel = getColumnText(columnValues[TEST_DASHBOARD_COLUMN_IDS.PRIORITY]);
    if (!privateJob) {
      await updateDatabaseJobDashboardFields(pool, job.source_order_id, {
        priority: priorityLabel,
      });
    }

    res.json({
      ok: true,
      itemId: privateJob ? job.id : String(job.source_order_id),
      columnId: column.id,
      date: parsedDate || '',
      priority: priorityLabel,
      groupId: saved.group_id,
    });
  } catch (err) {
    console.error('PUT /api/test-dashboard/items/:jobId/date-column', err);
    res.status(500).json({ error: 'Failed to update Tuesday Dashboard date' });
  }
});

protectedRouter.put('/api/test-dashboard/items/:jobId/status-column', async (req, res) => {
  const jobId = clean(req.params.jobId);
  const privateJob = isPrivateDashboardJobId(jobId);
  const splitItem = privateJob ? null : parseSplitDashboardItemId(jobId);
  const sourceOrderId = splitItem?.sourceOrderId ?? Number.parseInt(jobId, 10);
  if (!privateJob && !Number.isFinite(sourceOrderId)) return res.status(400).json({ error: 'Invalid job id' });
  const columnId = clean(req.body?.columnId);
  const requestedLabel = clean(req.body?.label);
  const clearRequested = req.body?.clear === true;
  if (!columnId) return res.status(400).json({ error: 'columnId is required' });

  try {
    const [job, columns] = await Promise.all([
      privateJob ? fetchPrivateDashboardJob(jobId) : fetchDashboardJob(sourceOrderId),
      fetchDashboardColumns(false),
    ]);
    if (!job) return res.status(404).json({ error: privateJob ? 'Private dashboard job not found' : 'Database job not found' });

    const column = columns.find(col => col.id === columnId);
    if (!column || column.type !== 'status') {
      return res.status(400).json({ error: 'Column is not a Tuesday Dashboard status column' });
    }
    const columnTitle = normalizeColumnTitle(column.title);
    if (!EDITABLE_STATUS_TITLES.has(columnTitle) && !(privateJob && columnTitle === 'TYPE')) {
      return res.status(400).json({ error: 'Only Tuesday Dashboard STATUS and PRIORITY columns can be updated; TYPE is editable only for private dashboard jobs' });
    }
    if (isDashboardCompletionBlocked({
      user: req.hubUser,
      columnTitle: column.title,
      label: requestedLabel,
      clearRequested,
    })) {
      return res.status(403).json({
        error: DASHBOARD_COMPLETION_BLOCK_MESSAGE,
        code: 'dashboard_completed_status_blocked',
      });
    }

    const statusLabel = normalizeColumnTitle(requestedLabel);
    const completing = columnTitle === 'STATUS' && !clearRequested &&
      ['COMPLETED', 'INVOICED'].includes(statusLabel);
    const checkOnly = req.body?.checkOnly === true;
    const skipEmbroideryPhoto = completing && statusLabel === 'COMPLETED' &&
      !checkOnly && req.body?.skipEmbroideryPhoto === true;
    if (checkOnly && !completing) return res.status(400).json({ error: 'This check only applies to completion' });
    let hasLinkedJobs = false;
    if (!privateJob && !splitItem && completing) {
      const children = await pool.query(`SELECT COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE UPPER(d.column_values->$2->>'text')='COMPLETED')::int AS completed
        FROM dashboard_production_jobs p JOIN test_dashboard_private_jobs d ON d.id=p.dashboard_job_id
        WHERE p.source_order_id=$1`, [job.source_order_id, TEST_DASHBOARD_COLUMN_IDS.STATUS]);
      const { total, completed } = children.rows[0];
      hasLinkedJobs = total > 0;
      if (completed < total) return res.status(409).json({ error: 'Complete all linked production jobs before completing this order' });
    }

    const state = privateJob ? job : await fetchJobState(job.source_order_id);
    const columnValues = { ...(state?.column_values || {}) };
    let selectedOption = null;
    if (
      !privateJob &&
      !splitItem &&
      normalizeColumnTitle(column.title) === 'STATUS' &&
      completing &&
      resolveDashboardSplitState(job, columnValues)
    ) {
      return res.status(409).json({
        error: 'Complete the Print and Embroidery split rows separately',
      });
    }

    if (clearRequested) {
      if (normalizeColumnTitle(column.title) !== 'PRIORITY') {
        return res.status(400).json({ error: 'Only PRIORITY can be cleared' });
      }
      delete columnValues[columnId];
    } else {
      selectedOption = findStatusOption(column, requestedLabel);
      if (!selectedOption) {
        return res.status(400).json({ error: 'Status label is not configured on that Tuesday Dashboard column' });
      }
    }

    if (
      !splitItem && !clearRequested &&
      normalizeColumnTitle(column.title) === 'STATUS' &&
      normalizeColumnTitle(requestedLabel) === READY_TO_PRINT_LABEL
    ) {
      const sampling = await getDashboardSamplingState(job, state, privateJob);
      if (sampling.blocked) {
        return res.status(400).json({ error: SAMPLE_REQUIRED_MESSAGE, code: 'sample_required' });
      }
      if (!privateJob && !resolveJobApproved(job, columnValues)) {
        return res.status(400).json({ error: JOB_APPROVAL_REQUIRED_MESSAGE, code: 'job_approval_required' });
      }
      if (!privateJob) {
        const released = await readyLinkedProductionParent(pool, job.source_order_id);
        if (released) return res.json({
          ok: true, itemId: String(job.source_order_id), columnId, columnTitle: column.title,
          label: READY_TO_PRINT_LABEL, cleared: false, groupId: released.group_id,
          archived: released.archived, releasedChildren: released.releasedChildren,
        });
      }
    }

    if (
      !privateJob &&
      !splitItem &&
      normalizeColumnTitle(column.title) === 'STATUS' &&
      normalizeColumnTitle(requestedLabel) === DASHBOARD_SPLIT_READY_STATUS &&
      deriveJobCategory(job) === 'print_embroidery'
    ) {
      const missingTicks = dashboardSplitMissingTicks(job, columnValues);
      if (missingTicks.length) {
        return res.status(400).json({
          error: SPLIT_JOB_TICKS_REQUIRED_MESSAGE,
          code: 'split_job_ticks_required',
          missing: missingTicks,
        });
      }
    }

    if (completing && !splitItem && !skipEmbroideryPhoto) {
      const link = privateJob ? await productionLink(pool, jobId) : null;
      const previous = getColumnText(columnValues[TEST_DASHBOARD_COLUMN_IDS.STATUS]) || job.dashboard_status;
      const scope = privateJob
        ? (link && embroideryCompletionScope({ state, linkedJobId: jobId }))
        : embroideryCompletionScope({ job, state, hasLinkedJobs });
      if (scope && !['COMPLETED', 'INVOICED'].includes(normalizeColumnTitle(previous)) &&
          !await hasEmbroideryCompletionPhoto(pool, link?.source_order_id || job.source_order_id, scope)) {
        throw embroideryPhotoRequired();
      }
    }

    if (
      splitItem &&
      normalizeColumnTitle(column.title) === 'STATUS' &&
      !clearRequested
    ) {
      const result = await updateDashboardSplitBranchStatus({
        job,
        columns,
        column,
        branch: splitItem.branch,
        selectedOption,
        checkOnly,
        skipEmbroideryPhoto,
      });
      if (!result) {
        return res.status(409).json({ error: 'This split job is no longer active' });
      }
      return res.json(result);
    }

    if (checkOnly) return res.json({ ready: true });

    if (selectedOption) {
      columnValues[columnId] = statusValue(column, selectedOption.label, selectedOption.index);
    }

    const nextState = privateJob
      ? applyPrivateDashboardAutomations({
        currentJob: job,
        column,
        columnValues,
        changedLabel: clearRequested ? '' : requestedLabel,
        clearRequested,
      })
      : applyDashboardAutomations({
        job,
        currentState: state,
        column,
        columnValues,
        changedLabel: clearRequested ? '' : requestedLabel,
        clearRequested,
      });
    if (!privateJob && normalizeColumnTitle(column.title) === 'STATUS' && !clearRequested) {
      if (normalizeColumnTitle(requestedLabel) === DASHBOARD_SPLIT_READY_STATUS) {
        const splitState = resolveDashboardSplitState(
          { ...job, dashboard_status: requestedLabel },
          nextState.column_values
        );
        if (splitState) nextState.column_values[DASHBOARD_SPLIT_STATE_KEY] = splitState;
      } else {
        delete nextState.column_values[DASHBOARD_SPLIT_STATE_KEY];
      }
    }

    const effectiveLabel = getColumnText(nextState.column_values[columnId]);
    const labels = dashboardLabelsForChangedColumn(column,effectiveLabel);
    const sampling = !privateJob && Number(job.customer_id) === 3446 && normalizeColumnTitle(labels.status) === 'TO SAMPLE';
    let saved;
    if (sampling) {
      saved = await require('../services/madebluntPipeline').activateForSampling(pool,job.source_order_id,async client=>{
        const result=await upsertJobState(job.source_order_id,nextState,client);
        await updateDatabaseJobDashboardFields(client,job.source_order_id,labels);
        return result;
      });
    } else {
      saved = privateJob ? await updatePrivateDashboardJob(job.id,nextState) : await upsertJobState(job.source_order_id,nextState);
      if (!privateJob) await updateDatabaseJobDashboardFields(pool,job.source_order_id,labels);
    }
    res.json({
      ok: true,
      itemId: privateJob ? job.id : String(job.source_order_id),
      columnId,
      columnTitle: column.title,
      label: effectiveLabel,
      cleared: clearRequested,
      groupId: saved.group_id,
      archived: saved.archived,
    });
  } catch (err) {
    if (err.code === 'embroidery_photo_required') return res.status(err.statusCode).json({ error: err.message, code: err.code });
    console.error('PUT /api/test-dashboard/items/:jobId/status-column', err);
    if (err.code === 'production_release_blocked') return res.status(err.statusCode).json({ error: err.message, code: err.code });
    res.status(500).json({ error: 'Failed to update Tuesday Dashboard status column' });
  }
});

protectedRouter.put('/api/test-dashboard/items/:jobId/checkbox-column', async (req, res) => {
  const jobId = clean(req.params.jobId);
  const privateJob = isPrivateDashboardJobId(jobId);
  const sourceOrderId = Number.parseInt(jobId, 10);
  if (!privateJob && !Number.isFinite(sourceOrderId)) return res.status(400).json({ error: 'Invalid job id' });
  const columnId = clean(req.body?.columnId);
  if (!columnId) return res.status(400).json({ error: 'columnId is required' });
  const checked = req.body?.checked === true || req.body?.checked === 'true' || req.body?.checked === 1 || req.body?.checked === '1';

  try {
    const [job, columns] = await Promise.all([
      privateJob ? fetchPrivateDashboardJob(jobId) : fetchDashboardJob(sourceOrderId),
      fetchDashboardColumns(false),
    ]);
    if (!job) return res.status(404).json({ error: privateJob ? 'Private dashboard job not found' : 'Database job not found' });

    const column = columns.find(col => col.id === columnId);
    if (!column || column.type !== 'checkbox') {
      return res.status(400).json({ error: 'Column is not a Tuesday Dashboard checkbox column' });
    }

    const state = privateJob ? job : await fetchJobState(job.source_order_id);
    const columnValues = { ...(state?.column_values || {}) };
    const isApprovalCheckbox = isProofApprovalCheckbox(column);
    let nextState = null;
    let databaseJob = null;
    let approvalLabels = null;
    const printExports = require('../services/printExports');

    if (isApprovalCheckbox) {
      if (!privateJob) delete columnValues[DASHBOARD_SPLIT_STATE_KEY];
      if (checked) {
        const sampling = await getDashboardSamplingState(job, state, privateJob);
        if (sampling.blocked) {
          return res.status(400).json({ error: SAMPLE_REQUIRED_MESSAGE, code: 'sample_required' });
        }
        const requirements = privateJob
          ? getPrivateApprovalRequirements(columnValues)
          : await getApprovalRequirements(job, columnValues);
        if (!requirements.ok) {
          return res.status(400).json({
            error: APPROVAL_REQUIREMENTS_MESSAGE,
            code: 'approval_requirements_missing',
            missing: requirements.missing,
          });
        }
        columnValues[column.id] = checkboxValue(column, true);
        applyApprovedDashboardColumnValues(columns, columnValues, job);
        const approvedStatusLabel = approvedDashboardStatusLabel(job, columnValues);
        nextState = {
          group_id: TEST_DASHBOARD_GROUP_IDS.PRE_PRODUCTION,
          item_name: privateJob ? state?.item_name || '' : state?.item_name || formatJobName(job),
          column_values: columnValues,
          archived: false,
        };
        if (!privateJob) {
          approvalLabels = {
            status: approvedStatusLabel,
            priority: '',
            jobApproved: true,
          };
        }
      } else {
        columnValues[column.id] = checkboxValue(column, false);
        if (privateJob) {
          applyPrivateAwaitingApprovalColumnValues(columns, columnValues);
        } else {
          applyAwaitingApprovalColumnValues(job, columns, columnValues);
        }
        nextState = {
          group_id: TEST_DASHBOARD_GROUP_IDS.OFFICE,
          item_name: privateJob ? state?.item_name || '' : state?.item_name || formatJobName(job),
          column_values: columnValues,
          archived: false,
        };
        if (!privateJob) {
          approvalLabels = {
            status: AWAITING_APPROVAL_LABEL,
            priority: '',
            jobApproved: false,
          };
        }
      }
    } else {
      columnValues[column.id] = checkboxValue(column, checked);
      nextState = {
        group_id: state?.group_id || (privateJob ? TEST_DASHBOARD_GROUP_IDS.OFFICE : resolveDashboardGroupId(job, state)),
        item_name: privateJob ? state?.item_name || '' : state?.item_name || formatJobName(job),
        column_values: columnValues,
        archived: Boolean(state?.archived),
      };
    }

    let saved;
    if (!privateJob && approvalLabels) {
      ({ saved, databaseJob } = await printExports.saveApproval(pool, {
        sourceOrderId: job.source_order_id, labels: approvalLabels, nextState,
        saveState: db => upsertJobState(job.source_order_id, nextState, db),
      }));
    } else {
      saved = privateJob ? await updatePrivateDashboardJob(job.id, nextState)
        : await upsertJobState(job.source_order_id, nextState);
    }

    res.json({
      ok: true,
      itemId: privateJob ? job.id : String(job.source_order_id),
      columnId: column.id,
      columnTitle: column.title,
      checked,
      groupId: saved.group_id,
      archived: saved.archived,
      databaseJob,
    });
  } catch (err) {
    console.error('PUT /api/test-dashboard/items/:jobId/checkbox-column', err);
    res.status(500).json({ error: 'Failed to update Tuesday Dashboard checkbox column' });
  }
});

protectedRouter.put('/api/test-dashboard/items/:jobId/text-column', async (req, res) => {
  const jobId = clean(req.params.jobId);
  const privateJob = isPrivateDashboardJobId(jobId);
  const sourceOrderId = Number.parseInt(jobId, 10);
  if (!privateJob && !Number.isFinite(sourceOrderId)) return res.status(400).json({ error: 'Invalid job id' });
  const columnId = clean(req.body?.columnId);
  const hasValue = Object.prototype.hasOwnProperty.call(req.body || {}, 'value');
  const value = clean(req.body?.value).slice(0, 2000);
  if (!columnId) return res.status(400).json({ error: 'columnId is required' });
  if (!hasValue) return res.status(400).json({ error: 'Text value is required' });

  try {
    const [job, columns] = await Promise.all([
      privateJob ? fetchPrivateDashboardJob(jobId) : fetchDashboardJob(sourceOrderId),
      fetchDashboardColumns(false),
    ]);
    if (!job) return res.status(404).json({ error: privateJob ? 'Private dashboard job not found' : 'Database job not found' });

    const privateTotal = privateJob && columnId === PRIVATE_DASHBOARD_TOTAL_COLUMN.id;
    const column = privateTotal ? PRIVATE_DASHBOARD_TOTAL_COLUMN : columns.find(col => col.id === columnId);
    if (!column || !['text', 'long_text'].includes(column.type)) {
      return res.status(400).json({ error: 'Column is not a Tuesday Dashboard text column' });
    }
    if (privateTotal && value !== '' && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))) {
      return res.status(400).json({ error: 'TOTAL must be a whole number of zero or more, or blank' });
    }
    if (!privateJob && !EDITABLE_TEXT_TITLES.has(normalizeColumnTitle(column.title))) {
      return res.status(400).json({ error: 'Only the Tuesday Dashboard NOTES column can be updated' });
    }

    const state = privateJob ? job : await fetchJobState(job.source_order_id);
    const columnValues = { ...(state?.column_values || {}) };
    columnValues[column.id] = textValue(column, value);

    const nextState = {
      group_id: state?.group_id || (privateJob ? TEST_DASHBOARD_GROUP_IDS.OFFICE : resolveDashboardGroupId(job, state)),
      item_name: privateJob ? state?.item_name || '' : state?.item_name || formatJobName(job),
      column_values: columnValues,
      archived: Boolean(state?.archived),
    };
    const saved = privateJob
      ? await updatePrivateDashboardJob(job.id, nextState)
      : await upsertJobState(job.source_order_id, nextState);

    res.json({
      ok: true,
      itemId: privateJob ? job.id : String(job.source_order_id),
      columnId: column.id,
      columnTitle: column.title,
      value,
      groupId: saved.group_id,
      archived: saved.archived,
    });
  } catch (err) {
    console.error('PUT /api/test-dashboard/items/:jobId/text-column', err);
    res.status(500).json({ error: 'Failed to update Tuesday Dashboard text column' });
  }
});

protectedRouter.put('/api/test-dashboard/items/:jobId/design-column', async (req, res) => {
  const jobId = clean(req.params.jobId);
  const privateJob = isPrivateDashboardJobId(jobId);
  const sourceOrderId = Number.parseInt(jobId, 10);
  if (!privateJob && !Number.isFinite(sourceOrderId)) return res.status(400).json({ error: 'Invalid job id' });
  const columnId = clean(req.body?.columnId);
  const hasValue = Object.prototype.hasOwnProperty.call(req.body || {}, 'value');
  const rawValue = cleanDesignColumnText(req.body?.value);
  if (!hasValue) return res.status(400).json({ error: 'Design / PSG value is required' });

  try {
    if (privateJob) {
      const [job, column] = await Promise.all([
        fetchPrivateDashboardJob(jobId),
        columnId ? fetchDashboardColumn(columnId) : Promise.resolve(columnById(TEST_DASHBOARD_COLUMNS, TEST_DASHBOARD_COLUMN_IDS.DESIGN)),
      ]);
      if (!job) return res.status(404).json({ error: 'Private dashboard job not found' });
      if (!isDesignDashboardColumn(column)) {
        return res.status(400).json({ error: 'Column is not the Tuesday Dashboard DES/PSG column' });
      }
      const columnValues = { ...(job.column_values || {}) };
      columnValues[column.id] = textValue(column, rawValue);
      const saved = await updatePrivateDashboardJob(job.id, {
        group_id: job.group_id || TEST_DASHBOARD_GROUP_IDS.OFFICE,
        item_name: job.item_name || '',
        column_values: columnValues,
        archived: Boolean(job.archived),
      }, { designChanged: true });
      return res.json({
        ok: true,
        itemId: job.id,
        columnId: column.id,
        inserted: false,
        insertedCount: 0,
        updatedCount: 1,
        removedCount: rawValue ? 0 : 1,
        designText: designDisplayTextFromRawValue(getColumnText(saved.column_values?.[column.id])),
        positions: [],
      });
    }

    const [job, column] = await Promise.all([
      fetchDashboardJob(sourceOrderId),
      columnId ? fetchDashboardColumn(columnId) : Promise.resolve(columnById(TEST_DASHBOARD_COLUMNS, TEST_DASHBOARD_COLUMN_IDS.DESIGN)),
    ]);
    if (!job) return res.status(404).json({ error: 'Database job not found' });
    if (!isDesignDashboardColumn(column)) {
      return res.status(400).json({ error: 'Column is not the Tuesday Dashboard DES/PSG column' });
    }

    const result = await appendDashboardDesignPosition(job, rawValue);
    res.json({
      ok: true,
      itemId: String(job.source_order_id),
      columnId: column.id,
      inserted: result.inserted,
      insertedCount: result.insertedCount || 0,
      updatedCount: result.updatedCount || 0,
      removedCount: result.removedCount || 0,
      designText: designTextFromPositions(result.positions, job),
      positions: result.positions,
    });
  } catch (err) {
    console.error('PUT /api/test-dashboard/items/:jobId/design-column', err);
    res.status(500).json({ error: 'Failed to save Tuesday Dashboard design / PSG value' });
  }
});

protectedRouter.post('/api/test-dashboard/items/:jobId/label-printed', async (req, res) => {
  const jobId = clean(req.params.jobId);
  const privateJob = isPrivateDashboardJobId(jobId);
  const splitItem = privateJob ? null : parseSplitDashboardItemId(jobId);
  const sourceOrderId = splitItem?.sourceOrderId ?? Number.parseInt(jobId, 10);
  if (!privateJob && !Number.isFinite(sourceOrderId)) return res.status(400).json({ error: 'Invalid job id' });

  try {
    const [job, columns] = await Promise.all([
      privateJob ? fetchPrivateDashboardJob(jobId) : fetchDashboardJob(sourceOrderId),
      fetchDashboardColumns(false),
    ]);
    if (!job) return res.status(404).json({ error: privateJob ? 'Private dashboard job not found' : 'Database job not found' });

    const state = privateJob ? job : await fetchJobState(job.source_order_id);
    const columnValues = { ...(state?.column_values || {}) };
    const statusColumn = columnById(columns, TEST_DASHBOARD_COLUMN_IDS.STATUS);
    if (!statusColumn) return res.status(500).json({ error: 'Tuesday Dashboard STATUS column is not configured' });

    const previousStatus = normalizeColumnTitle(
      privateJob
        ? getColumnText(columnValues[TEST_DASHBOARD_COLUMN_IDS.STATUS])
        : (job.dashboard_status || getColumnText(columnValues[TEST_DASHBOARD_COLUMN_IDS.STATUS]))
    );
    const currentGroupId = privateJob
      ? resolvePrivateDashboardGroupId(job)
      : resolveDashboardGroupId(job, state);
    const statusPreserved = shouldPreserveStatusAfterLabelPrint(previousStatus, currentGroupId);
    let saved = state;

    if (!statusPreserved) {
      const option = findStatusOption(statusColumn, CHECKED_IN_LABEL);
      if (!option) return res.status(500).json({ error: 'CHECKED IN is not configured on the Tuesday Dashboard STATUS column' });
      columnValues[TEST_DASHBOARD_COLUMN_IDS.STATUS] = statusValue(statusColumn, option.label, option.index);

      const nextState = {
        group_id: currentGroupId,
        item_name: privateJob ? (state?.item_name || '') : (state?.item_name || formatJobName(job)),
        column_values: columnValues,
        archived: Boolean(state?.archived),
      };
      saved = privateJob
        ? await updatePrivateDashboardJob(job.id, nextState)
        : await upsertJobState(job.source_order_id, nextState);

      if (!privateJob) {
        await updateDatabaseJobDashboardFields(pool, job.source_order_id, { status: CHECKED_IN_LABEL });
      }
    }

    res.json({
      ok: true,
      itemId: privateJob ? job.id : String(job.source_order_id),
      previousStatus,
      status: statusPreserved ? previousStatus : CHECKED_IN_LABEL,
      statusUpdated: !statusPreserved,
      statusPreserved,
      groupId: saved?.group_id || currentGroupId,
    });
  } catch (err) {
    console.error('POST /api/test-dashboard/items/:jobId/label-printed', err);
    res.status(500).json({ error: 'Failed to prepare the label and update Tuesday Dashboard status' });
  }
});

protectedRouter.post('/api/test-dashboard/items/:jobId/embroidery-photo', readEmbroideryPhoto, async (req, res) => {
  const jobId = clean(req.params.jobId);
  const split = parseSplitDashboardItemId(jobId);
  let asset;
  try {
    if (isDashboardCompletionBlocked({ user: req.hubUser, columnTitle: 'STATUS', label: 'COMPLETED' })) {
      return res.status(403).json({ error: DASHBOARD_COMPLETION_BLOCK_MESSAGE });
    }
    let job, state, scope;
    if (isPrivateDashboardJobId(jobId)) {
      const [link, child] = await Promise.all([productionLink(pool, jobId), fetchPrivateDashboardJob(jobId)]);
      if (link && child) {
        job = await fetchDashboardJob(link.source_order_id);
        scope = embroideryCompletionScope({ state: child, linkedJobId: jobId });
      }
    } else if (split || /^\d+$/.test(jobId)) {
      job = await fetchDashboardJob(split?.sourceOrderId ?? Number(jobId));
      if (job) {
        state = await fetchJobState(job.source_order_id);
        const activeSplit = resolveDashboardSplitState(job, state?.column_values || {});
        const { rows } = await pool.query('SELECT 1 FROM dashboard_production_jobs WHERE source_order_id=$1 LIMIT 1', [job.source_order_id]);
        if (!rows.length && Boolean(split) === Boolean(activeSplit)) {
          scope = embroideryCompletionScope({ job, state, splitBranch: split?.branch });
        }
      }
    }
    if (!job || !scope) return res.status(409).json({ error: 'This row is not an active embroidery job. Refresh the dashboard.' });
    if (await hasEmbroideryCompletionPhoto(pool, job.source_order_id, scope)) return res.json({ saved: true });

    let photo;
    try { photo = await prepareEmbroideryPhoto(req.file?.buffer); }
    catch (error) { return res.status(400).json({ error: error.message }); }
    const column = { id: TEST_DASHBOARD_COLUMN_IDS.FILES, title: 'FILES' };
    const filename = `Embroidery swatch - ${job.order_no || job.source_order_id}.jpg`;
    asset = await uploadBuffer(photo, {
      folder: folderForColumn(column, job.order_no || job.source_order_id),
      publicId: `embroidery-swatch-${crypto.randomUUID()}`,
      filename,
      resourceType: 'image',
    });
    if (!asset?.secure_url || !asset?.public_id || asset.resource_type !== 'image' ||
        !['jpg', 'jpeg'].includes(asset.format)) throw new Error('Photo storage did not return a JPEG');
    const result = await pool.query(
      `INSERT INTO test_dashboard_files (source_order_id, column_id, column_title,
         public_id, secure_url, resource_type, format, original_filename, bytes, width, height,
         metadata, created_by_user_id, created_by_name, updated_at)
       VALUES ($1,$2,$3,$4,$5,'image',$6,$7,$8,$9,$10,$11,$12,$13,NOW()) RETURNING *`,
      [job.source_order_id, column.id, column.title, asset.public_id, asset.secure_url, asset.format,
        filename, asset.bytes, asset.width, asset.height, { [PHOTO_KEY]: scope },
        req.hubUser?.id || null, req.hubUser ? fullName(req.hubUser) : null]
    );
    asset = null;
    return res.status(201).json({ saved: true, file: dbFileToApi(result.rows[0]) });
  } catch (err) {
    if (asset?.public_id) await destroyAsset(asset.public_id, 'image').catch(() => {});
    console.error('Embroidery completion photo could not be saved', err);
    return res.status(500).json({ error: 'Photo could not be saved. The job is still open. Please try again.' });
  }
});

protectedRouter.post('/api/test-dashboard/uploads/signature', async (req, res) => {
  const jobId = clean(req.body?.jobId);
  const privateJob = isPrivateDashboardJobId(jobId);
  const sourceOrderId = Number.parseInt(jobId, 10);
  const columnId = clean(req.body?.columnId);
  const filename = clean(req.body?.filename) || 'file';
  if (!privateJob && !Number.isFinite(sourceOrderId)) return res.status(400).json({ error: 'Invalid job id' });
  if (!columnId) return res.status(400).json({ error: 'columnId is required' });

  try {
    requireCloudinaryConfig();
    const [job, column] = await Promise.all([
      privateJob ? fetchPrivateDashboardJob(jobId) : fetchDashboardJob(sourceOrderId),
      fetchDashboardColumn(columnId),
    ]);
    if (!job) return res.status(404).json({ error: privateJob ? 'Private dashboard job not found' : 'Database job not found' });
    if (!column || column.type !== 'file') return res.status(400).json({ error: 'Column is not a file/image column' });
    if (isVisualProofColumn(column) && !isAllowedVisualUploadFilename(filename)) {
      return res.status(400).json({ error: VISUAL_UPLOAD_ERROR });
    }

    const folder = folderForColumn(column, privateJob ? `private-${job.id}` : (job.order_no || sourceOrderId));
    const publicId = publicIdForUpload({ filename, source: privateJob ? `private-${job.id}` : `job-${job.order_no || sourceOrderId}` });
    res.json(signUpload({ folder, publicId }));
  } catch (err) {
    console.error('POST /api/test-dashboard/uploads/signature', err);
    res.status(500).json({ error: err.message || 'Failed to sign Cloudinary upload' });
  }
});

protectedRouter.post('/api/test-dashboard/items/:jobId/files', async (req, res) => {
  const jobId = clean(req.params.jobId);
  const privateJob = isPrivateDashboardJobId(jobId);
  const sourceOrderId = Number.parseInt(jobId, 10);
  if (!privateJob && !Number.isFinite(sourceOrderId)) return res.status(400).json({ error: 'Invalid job id' });

  const columnId = clean(req.body?.columnId);
  const publicId = clean(req.body?.publicId || req.body?.public_id);
  const secureUrl = clean(req.body?.secureUrl || req.body?.secure_url);
  if (!columnId || !publicId || !secureUrl) {
    return res.status(400).json({ error: 'columnId, publicId, and secureUrl are required' });
  }

  let fileClient;
  try {
    const [job, column] = await Promise.all([
      privateJob ? fetchPrivateDashboardJob(jobId) : fetchDashboardJob(sourceOrderId),
      fetchDashboardColumn(columnId),
    ]);
    if (!job) return res.status(404).json({ error: privateJob ? 'Private dashboard job not found' : 'Database job not found' });
    if (!column || column.type !== 'file') return res.status(400).json({ error: 'Column is not a file/image column' });
    const originalFilename = clean(req.body?.originalFilename || req.body?.original_filename);
    const uploadFormat = clean(req.body?.format);
    if (
      isVisualProofColumn(column) &&
      !isAllowedVisualUploadMetadata({ filename: originalFilename, format: uploadFormat })
    ) {
      return res.status(400).json({ error: VISUAL_UPLOAD_ERROR });
    }

    if (privateJob) {
      const file = privateUploadFileFromBody(req.body, column, {
        publicId,
        secureUrl,
        createdByName: req.hubUser ? fullName(req.hubUser) : '',
      });
      const columnValues = { ...(job.column_values || {}) };
      const currentFiles = privateFilesFromColumnValue(columnValues[column.id]);
      columnValues[column.id] = fileColumnPayloadFromFiles(column, [...currentFiles, file]);
      await updatePrivateDashboardJob(job.id, {
        group_id: job.group_id || TEST_DASHBOARD_GROUP_IDS.OFFICE,
        item_name: job.item_name || '',
        column_values: columnValues,
        archived: Boolean(job.archived),
      });
      return res.status(201).json({ file: privateFileToApi(file, column.id) });
    }

    fileClient = await pool.connect();
    await fileClient.query('BEGIN');
    await fileClient.query('SELECT source_order_id FROM database_jobs WHERE source_order_id=$1 FOR UPDATE',[sourceOrderId]);

    const inserted = await fileClient.query(
      `INSERT INTO test_dashboard_files (
         source_order_id,
         column_id,
         column_title,
         public_id,
         secure_url,
         resource_type,
         format,
         original_filename,
         bytes,
         width,
         height,
         metadata,
         created_by_user_id,
         created_by_name,
         updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NOW())
       ON CONFLICT (source_order_id, public_id) DO UPDATE SET
         secure_url = EXCLUDED.secure_url,
         resource_type = EXCLUDED.resource_type,
         format = EXCLUDED.format,
         original_filename = EXCLUDED.original_filename,
         bytes = EXCLUDED.bytes,
         width = EXCLUDED.width,
         height = EXCLUDED.height,
         metadata = EXCLUDED.metadata,
         updated_at = NOW()
       WHERE NOT (COALESCE(test_dashboard_files.metadata, '{}'::jsonb) ? '${PHOTO_KEY}')
       RETURNING *`,
      [
        sourceOrderId,
        column.id,
        column.title,
        publicId,
        secureUrl,
        clean(req.body?.resourceType || req.body?.resource_type) || null,
        uploadFormat || null,
        originalFilename || null,
        nullableInt(req.body?.bytes),
        nullableInt(req.body?.width),
        nullableInt(req.body?.height),
        req.body?.metadata && typeof req.body.metadata === 'object'
          ? Object.fromEntries(Object.entries(req.body.metadata).filter(([key]) => key !== PHOTO_KEY))
          : {},
        req.hubUser?.id || null,
        req.hubUser ? fullName(req.hubUser) : null,
      ]
    );

    await fileClient.query('COMMIT');
    if (!inserted.rows.length) return res.status(409).json({ error: 'An embroidery completion photo cannot be replaced through Files.' });
    res.status(201).json({ file: dbFileToApi(inserted.rows[0]) });
  } catch (err) {
    if(fileClient)await fileClient.query('ROLLBACK').catch(()=>{});
    console.error('POST /api/test-dashboard/items/:jobId/files', err);
    res.status(500).json({ error: 'Failed to save Tuesday Dashboard file metadata' });
  } finally {
    fileClient?.release();
  }
});

protectedRouter.delete('/api/test-dashboard/items/:jobId/proof-files', async (req, res) => {
  const jobId = clean(req.params.jobId);
  const privateJob = isPrivateDashboardJobId(jobId);
  const sourceOrderId = Number.parseInt(jobId, 10);
  if (!privateJob && !Number.isFinite(sourceOrderId)) return res.status(400).json({ error: 'Invalid job id' });

  try {

    if (privateJob) {
      const job = await fetchPrivateDashboardJob(jobId);
      if (!job) return res.status(404).json({ error: 'Private dashboard job not found' });

      const columnValues = { ...(job.column_values || {}) };
      const files = privateFilesFromColumnValue(columnValues[TEST_DASHBOARD_COLUMN_IDS.PROOF]);
      delete columnValues[TEST_DASHBOARD_COLUMN_IDS.PROOF];
      await updatePrivateDashboardJob(job.id, {
        group_id: job.group_id || TEST_DASHBOARD_GROUP_IDS.OFFICE,
        item_name: job.item_name || '',
        column_values: columnValues,
        archived: Boolean(job.archived),
      });

      destroyPrivateFileAssets(files, 'proof cleanup');
      return res.json({ ok: true, itemId: job.id, removed: files.length });
    }

    const job = await fetchDashboardJob(sourceOrderId);
    if (!job) return res.status(404).json({ error: 'Database job not found' });

    const deleted = await pool.query(
      `DELETE FROM test_dashboard_files
       WHERE source_order_id = $1
         AND column_id = $2
       RETURNING *`,
      [sourceOrderId, TEST_DASHBOARD_COLUMN_IDS.PROOF]
    );

    destroyUnreferencedDatabaseFileAssets(deleted.rows, 'proof cleanup');

    res.json({ ok: true, itemId: String(sourceOrderId), removed: deleted.rowCount });
  } catch (err) {
    console.error('DELETE /api/test-dashboard/items/:jobId/proof-files', err);
    res.status(500).json({ error: 'Failed to remove Tuesday Dashboard proof' });
  }
});

protectedRouter.delete('/api/test-dashboard/items/:jobId/files/:fileId', async (req, res) => {
  const jobId = clean(req.params.jobId);
  const requestedFileId = clean(req.params.fileId);
  const privateJob = isPrivateDashboardJobId(jobId);
  const sourceOrderId = Number.parseInt(jobId, 10);
  const fileId = Number.parseInt(requestedFileId, 10);
  if (!requestedFileId || (!privateJob && (!Number.isFinite(sourceOrderId) || !Number.isFinite(fileId)))) {
    return res.status(400).json({ error: 'Invalid job or file id' });
  }

  try {
    if (privateJob) {
      const job = await fetchPrivateDashboardJob(jobId);
      if (!job) return res.status(404).json({ error: 'Private dashboard job not found' });

      const columnValues = { ...(job.column_values || {}) };
      let removedFile = null;
      for (const [columnId, value] of Object.entries(columnValues)) {
        const files = privateFilesFromColumnValue(value);
        const fileIndex = files.findIndex(file => (
          clean(file?.dashboardPrivateFileId || file?.id) === requestedFileId
        ));
        if (fileIndex < 0) continue;

        removedFile = files[fileIndex];
        const remainingFiles = files.filter((_file, index) => index !== fileIndex);
        if (remainingFiles.length) {
          columnValues[columnId] = fileColumnPayloadFromFiles({ id: columnId }, remainingFiles);
        } else {
          delete columnValues[columnId];
        }
        break;
      }

      if (!removedFile) {
        return res.status(404).json({ error: 'Tuesday Dashboard file not found' });
      }

      await updatePrivateDashboardJob(job.id, {
        group_id: job.group_id || TEST_DASHBOARD_GROUP_IDS.OFFICE,
        item_name: job.item_name || '',
        column_values: columnValues,
        archived: Boolean(job.archived),
      });
      destroyPrivateFileAssets([removedFile], 'file cleanup');
      return res.json({ ok: true, itemId: job.id, fileId: requestedFileId });
    }

    const deleted = await pool.query(
      `DELETE FROM test_dashboard_files
       WHERE id = $1 AND source_order_id = $2 AND NOT (COALESCE(metadata, '{}'::jsonb) ? '${PHOTO_KEY}')
       RETURNING *`,
      [fileId, sourceOrderId]
    );
    if (!deleted.rowCount) {
      const retained = await pool.query('SELECT 1 FROM test_dashboard_files WHERE id=$1 AND source_order_id=$2', [fileId, sourceOrderId]);
      if (retained.rowCount) return res.status(409).json({ error: 'The embroidery completion photo is retained with the order.' });
      return res.status(404).json({ error: 'Tuesday Dashboard file not found' });
    }

    destroyUnreferencedDatabaseFileAssets(deleted.rows, 'file cleanup');
    res.json({ ok: true, fileId });
  } catch (err) {
    console.error('DELETE /api/test-dashboard/items/:jobId/files/:fileId', err);
    res.status(500).json({ error: 'Failed to delete Tuesday Dashboard file' });
  }
});

async function buildTestDashboardBoardPayload() {
  const [columns, subitemColumns, groups, jobs, privateJobs, productionLinks] = await Promise.all([
    fetchDashboardColumns(false),
    fetchDashboardColumns(true),
    fetchDashboardGroups(),
    fetchOpenDashboardJobs(),
    fetchPrivateDashboardJobs(),
    fetchProductionLinks(pool),
  ]);
  const candidateJobs = jobs.filter(job => deriveJobCategory(job) !== 'gifts');
  const sourceOrderIds = candidateJobs.map(job => job.source_order_id);
  const [states, lineItems, initialPositions, files, samplingHistory] = await Promise.all([
    fetchStateMap(sourceOrderIds),
    fetchLineItemMap(sourceOrderIds),
    fetchPositionMap(sourceOrderIds),
    fetchFileMap(sourceOrderIds),
    fetchDashboardSamplingHistory(pool, sourceOrderIds),
  ]);
  const positions = initialPositions;

  const linksById = new Map(productionLinks.map(link => [link.dashboard_job_id, link]));
  const productionParentIds = new Set(productionLinks.map(link => link.source_order_id));
  const grouped = new Map(groups.map(group => [group.id, []]));
  for (const job of candidateJobs) {
    const state = states.get(job.source_order_id) || null;
    if (!shouldRenderDashboardJob(job, state)) continue;
    const itemArgs = {
      job,
      state,
      columns,
      subitemColumns,
      lineItems: lineItems.get(job.source_order_id) || [],
      positions: positions.get(job.source_order_id) || [],
      files: files.get(job.source_order_id) || new Map(),
      samplingHistory: samplingHistory.get(job.source_order_id),
    };
    const splitState = resolveDashboardSplitState(job, state?.column_values || {});
    if (splitState && !productionParentIds.has(job.source_order_id)) {
      const baseItem = buildBoardItem(itemArgs);
      for (const branch of DASHBOARD_SPLIT_BRANCHES) {
        const splitItem = buildDashboardSplitBoardItem({
          item: baseItem,
          splitState,
          branch,
          columns,
        });
        const splitGroupId = dashboardSplitBranchGroupId(branch);
        if (!grouped.has(splitGroupId)) grouped.set(splitGroupId, []);
        grouped.get(splitGroupId).push(splitItem);
      }
      continue;
    }
    const item = buildBoardItem(itemArgs);
    item.dashboard_production_parent = productionParentIds.has(job.source_order_id);
    const groupId = resolveDashboardGroupId(job, state);
    if (!grouped.has(groupId)) grouped.set(groupId, []);
    grouped.get(groupId).push(item);
  }
  for (const privateJob of privateJobs) {
    if (privateJob.archived) continue;
    const link = linksById.get(privateJob.id);
    if (link && (link.invoice_printed || link.pf_invoice_printed || (link.invoice_required === false && (link.closed_without_invoice || ['COMPLETED', 'INVOICED'].includes(normalizeColumnTitle(link.dashboard_status)))))) continue;
    const item = buildPrivateBoardItem(privateJob, columns);
    if (link) {
      item.dashboard_private_job = false;
      item.dashboard_production_job = true;
      item.dashboard_production_parent_id = String(link.source_order_id);
      item.database_job = { source_order_id: link.source_order_id, order_no: link.order_no,
        customer_name: link.customer_name, job_title: link.colour_notes || link.position_name };
      item.subitems = [buildSubitem(link.line, subitemColumns)];
      item.column_values = item.column_values.filter(value => value.id !== TEST_DASHBOARD_COLUMN_IDS.DESIGN);
      item.column_values.push(textValue(columnById(columns, TEST_DASHBOARD_COLUMN_IDS.DESIGN), designDisplayTextFromRawValue(link.design_ref)));
    }
    const groupId = resolvePrivateDashboardGroupId(privateJob);
    if (!grouped.has(groupId)) grouped.set(groupId, []);
    grouped.get(groupId).push(item);
  }

  return {
    boards: [{
      id: TEST_DASHBOARD_BOARD_ID,
      name: 'Tuesday Dashboard',
      columns,
      subitemColumns,
      groups: groups.map(group => ({
        id: group.id,
        title: group.title,
        color: group.color,
        position: group.position,
        items_page: { items: grouped.get(group.id) || [] },
      })),
    }],
  };
}

function shouldRenderDashboardJob(job, state) {
  if (deriveJobCategory(job) === 'gifts') return false;
  if (state?.archived) return false;
  const stateValues = state?.column_values || {};
  const statusText = normalizeColumnTitle(
    job.dashboard_status || getColumnText(stateValues[TEST_DASHBOARD_COLUMN_IDS.STATUS]) || ''
  );
  if ((statusText === 'INVOICED' || statusText === 'COMPLETED')
    && isDashboardJobCompleted(job, statusText)
    && isDashboardJobFinalized(job)) {
    return false;
  }
  return hasDashboardIdentity(job, state);
}

function isDashboardJobFinalized(job) {
  return Boolean(
    job?.invoice_printed
    || job?.pf_invoice_printed
    || job?.invoice_required === false
  );
}

function isDashboardJobCompleted(job, statusText = '') {
  return Boolean(
    job?.is_complete
    || ['COMPLETED', 'INVOICED'].includes(normalizeColumnTitle(statusText))
  );
}

function hasDashboardIdentity(job, state) {
  const stateValues = state?.column_values || {};
  return Boolean(
    clean(job.dashboard_status) ||
    clean(job.dashboard_priority) ||
    Boolean(state) ||
    clean(state?.group_id) ||
    clean(getColumnText(stateValues[TEST_DASHBOARD_COLUMN_IDS.STATUS])) ||
    clean(getColumnText(stateValues[TEST_DASHBOARD_COLUMN_IDS.PRIORITY]))
  );
}

function buildBoardItem({ job, state, columns, subitemColumns, lineItems, positions, files, samplingHistory }) {
  const stateValues = state?.column_values || {};
  const values = new Map();
  const itemName = state?.item_name || formatJobName(job);
  const groupId = resolveDashboardGroupId(job, state);
  const typeLabel = deriveTypeLabel(job);
  const designText = designTextFromPositions(positions, job);
  const fallbackDesignText = designDisplayTextFromRawValue(
    getColumnText(stateValues[TEST_DASHBOARD_COLUMN_IDS.DESIGN])
  );
  const jobApproved = resolveJobApproved(job, stateValues);

  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.PRIORITY, jobApproved
    ? statusValueFromJobOrState(columns, TEST_DASHBOARD_COLUMN_IDS.PRIORITY, job.dashboard_priority, stateValues)
    : stateValues[TEST_DASHBOARD_COLUMN_IDS.PRIORITY] || null);
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.JOB, checkboxValue(columnById(columns, TEST_DASHBOARD_COLUMN_IDS.JOB), jobApproved));
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.DATE, customerDateValue(job, columns) || stateValues[TEST_DASHBOARD_COLUMN_IDS.DATE] || null);
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.TRANS, stateValues[TEST_DASHBOARD_COLUMN_IDS.TRANS] || checkboxValue(columnById(columns, TEST_DASHBOARD_COLUMN_IDS.TRANS), false));
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.JAQ, stateValues[TEST_DASHBOARD_COLUMN_IDS.JAQ] || checkboxValue(columnById(columns, TEST_DASHBOARD_COLUMN_IDS.JAQ), Boolean(job.has_screens || job.screen_numbers)));
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.STATUS, jobApproved
    ? statusValueFromJobOrState(columns, TEST_DASHBOARD_COLUMN_IDS.STATUS, job.dashboard_status, stateValues)
    : unapprovedStatusValue(columns, job, stateValues));
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.TYPE, statusValueByLabel(columns, TEST_DASHBOARD_COLUMN_IDS.TYPE, typeLabel) || stateValues[TEST_DASHBOARD_COLUMN_IDS.TYPE] || statusValueByLabel(columns, TEST_DASHBOARD_COLUMN_IDS.TYPE, job.dashboard_type));
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.DESIGN, textValue(columnById(columns, TEST_DASHBOARD_COLUMN_IDS.DESIGN), designText || fallbackDesignText));
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.NOTES, stateValues[TEST_DASHBOARD_COLUMN_IDS.NOTES] || textValue(columnById(columns, TEST_DASHBOARD_COLUMN_IDS.NOTES), job.comments || ''));
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.CHECKED_IN, stateValues[TEST_DASHBOARD_COLUMN_IDS.CHECKED_IN] || checkboxValue(columnById(columns, TEST_DASHBOARD_COLUMN_IDS.CHECKED_IN), false));
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.JOB_OWNER, stateValues[TEST_DASHBOARD_COLUMN_IDS.JOB_OWNER] || textValue(columnById(columns, TEST_DASHBOARD_COLUMN_IDS.JOB_OWNER), job.order_owner_name || job.order_taken_by || ''));

  for (const column of columns) {
    if (column.type === 'file') {
      putIfColumn(values, columns, column.id, fileColumnValue(column, files.get(column.id) || []));
    } else if (stateValues[column.id] && !values.has(column.id)) {
      values.set(column.id, stateValues[column.id]);
    }
  }

  return {
    id: String(job.source_order_id),
    name: itemName,
    dashboard_sampling: dashboardSamplingState(job, state, samplingHistory),
    group: {
      id: groupId,
      title: '',
      color: null,
    },
    database_job: {
      source_order_id: job.source_order_id,
      order_no: job.order_no,
      customer_name: job.customer_name || '',
      job_title: job.job_title || job.order_type || '',
      customer_date_required: Boolean(job.customer_date_required),
    },
    column_values: Array.from(values.values()).filter(Boolean),
    subitems: lineItems
      .filter(isDashboardVisibleLineItem)
      .map(line => buildSubitem(line, subitemColumns)),
  };
}

function buildDashboardSplitBoardItem({ item, splitState, branch, columns }) {
  const statusColumn = columnById(columns, TEST_DASHBOARD_COLUMN_IDS.STATUS);
  const branchStatus = dashboardSplitBranchStatus(splitState, branch);
  const branchStatusValue = statusValueByLabel(
    columns,
    TEST_DASHBOARD_COLUMN_IDS.STATUS,
    branchStatus
  ) || (statusColumn ? statusValue(statusColumn, branchStatus, null) : null);
  const columnValues = (item.column_values || [])
    .filter(value => value?.id !== TEST_DASHBOARD_COLUMN_IDS.STATUS);
  if (branchStatusValue) columnValues.push(branchStatusValue);

  const groupId = dashboardSplitBranchGroupId(branch);
  return {
    ...item,
    id: splitDashboardItemId(item.database_job?.source_order_id || item.id, branch),
    group: {
      id: groupId,
      title: '',
      color: null,
    },
    dashboard_split_job: true,
    dashboard_split_branch: branch,
    dashboard_split_completed: dashboardSplitBranchCompleted(splitState, branch),
    column_values: columnValues,
  };
}

function buildPrivateBoardItem(job, columns) {
  const stateValues = job?.column_values || {};
  const values = new Map();
  const jobApproved = jobApprovedFromColumnValues(stateValues) === true;

  if (stateValues[PRIVATE_DASHBOARD_TOTAL_COLUMN.id]) {
    values.set(PRIVATE_DASHBOARD_TOTAL_COLUMN.id, stateValues[PRIVATE_DASHBOARD_TOTAL_COLUMN.id]);
  }

  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.PRIORITY, stateValues[TEST_DASHBOARD_COLUMN_IDS.PRIORITY] || null);
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.JOB, stateValues[TEST_DASHBOARD_COLUMN_IDS.JOB] || checkboxValue(columnById(columns, TEST_DASHBOARD_COLUMN_IDS.JOB), jobApproved));
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.DATE, stateValues[TEST_DASHBOARD_COLUMN_IDS.DATE] || null);
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.TRANS, stateValues[TEST_DASHBOARD_COLUMN_IDS.TRANS] || checkboxValue(columnById(columns, TEST_DASHBOARD_COLUMN_IDS.TRANS), false));
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.JAQ, stateValues[TEST_DASHBOARD_COLUMN_IDS.JAQ] || checkboxValue(columnById(columns, TEST_DASHBOARD_COLUMN_IDS.JAQ), false));
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.STATUS, stateValues[TEST_DASHBOARD_COLUMN_IDS.STATUS] || awaitingApprovalStatusValue(columns));
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.TYPE, stateValues[TEST_DASHBOARD_COLUMN_IDS.TYPE] || null);
  putIfColumn(
    values,
    columns,
    TEST_DASHBOARD_COLUMN_IDS.DESIGN,
    textValue(
      columnById(columns, TEST_DASHBOARD_COLUMN_IDS.DESIGN),
      designDisplayTextFromRawValue(getColumnText(stateValues[TEST_DASHBOARD_COLUMN_IDS.DESIGN]))
    )
  );
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.NOTES, stateValues[TEST_DASHBOARD_COLUMN_IDS.NOTES] || textValue(columnById(columns, TEST_DASHBOARD_COLUMN_IDS.NOTES), ''));
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.CHECKED_IN, stateValues[TEST_DASHBOARD_COLUMN_IDS.CHECKED_IN] || checkboxValue(columnById(columns, TEST_DASHBOARD_COLUMN_IDS.CHECKED_IN), false));
  putIfColumn(values, columns, TEST_DASHBOARD_COLUMN_IDS.JOB_OWNER, stateValues[TEST_DASHBOARD_COLUMN_IDS.JOB_OWNER] || textValue(columnById(columns, TEST_DASHBOARD_COLUMN_IDS.JOB_OWNER), job.created_by_name || ''));

  for (const column of columns) {
    if (stateValues[column.id] && !values.has(column.id)) {
      values.set(column.id, stateValues[column.id]);
    }
  }

  return {
    id: job.id,
    name: job.item_name || '',
    group: {
      id: resolvePrivateDashboardGroupId(job),
      title: '',
      color: null,
    },
    database_job: null,
    dashboard_private_job: true,
    dashboard_sampling: dashboardSamplingState({}, job),
    column_values: Array.from(values.values()).filter(Boolean),
    subitems: [],
  };
}

function isDashboardVisibleLineItem(line) {
  if (!line) return false;
  if (isTruthyDatabaseValue(line.is_non_deliverable) || isTruthyDatabaseValue(line.is_internal)) return false;

  const description = clean(line.line_description || line.style_name || '');
  return !/^delivery\b/i.test(description);
}

function isTruthyDatabaseValue(value) {
  if (value === true || value === 1) return true;
  const text = clean(value).toLowerCase();
  return text === 'true' || text === 't' || text === 'yes' || text === 'y' || text === '1';
}

function buildSubitem(line, columns) {
  const values = [
    textValue(columnByTitle(columns, 'SIZE'), line.size || ''),
    textValue(columnByTitle(columns, 'QTY'), line.quantity == null ? '' : String(line.quantity)),
    textValue(columnByTitle(columns, 'CODE'), line.style_code || line.alt_style_code || ''),
    textValue(columnByTitle(columns, 'COLOUR'), line.colour || ''),
    textValue(columnByTitle(columns, 'REF'), line.item_reference || ''),
  ].filter(Boolean);
  return {
    id: String(line.source_order_item_id),
    name: line.line_description || line.style_name || line.style_code || `Line ${line.source_order_item_id}`,
    brand: clean(line.product_brand),
    column_values: values,
  };
}

function auditedAliasStyleCodeForLine(line) {
  for (const candidate of [
    line?.style_code,
    line?.alt_style_code,
    line?.supplier_style_code,
  ]) {
    const styleCode = resolveAuditedProductStyleAlias(candidate);
    if (styleCode) return styleCode;
  }
  return '';
}

function lineItemBrandWithAuditedAliasFallback(line, aliasBrandMap) {
  const directBrand = clean(line?.product_brand);
  if (directBrand) return directBrand;
  const styleCode = auditedAliasStyleCodeForLine(line);
  return styleCode ? clean(aliasBrandMap?.get(styleCode)) : '';
}

function customerDateValue(job, columns) {
  if (!isTruthyDatabaseValue(job?.customer_date_required)) return null;
  return dateValue(columnById(columns, TEST_DASHBOARD_COLUMN_IDS.DATE), job?.delivery_date);
}

function awaitingApprovalStatusValue(columns) {
  return statusValueByLabel(columns, TEST_DASHBOARD_COLUMN_IDS.STATUS, AWAITING_APPROVAL_LABEL);
}

function unapprovedStatusValue(columns, job, stateValues = {}) {
  const label = clean(job?.dashboard_status) || getColumnText(stateValues[TEST_DASHBOARD_COLUMN_IDS.STATUS]);
  if (isAllowedUnapprovedManualStatus(label)) {
    return statusValueByLabel(columns, TEST_DASHBOARD_COLUMN_IDS.STATUS, label);
  }
  return awaitingApprovalStatusValue(columns);
}

function applyAwaitingApprovalColumnValues(job, columns, columnValues) {
  delete columnValues[TEST_DASHBOARD_COLUMN_IDS.PRIORITY];

  const dueDateValue = customerDateValue(job, columns);
  if (dueDateValue) {
    columnValues[TEST_DASHBOARD_COLUMN_IDS.DATE] = dueDateValue;
  } else {
    delete columnValues[TEST_DASHBOARD_COLUMN_IDS.DATE];
  }

  const status = awaitingApprovalStatusValue(columns);
  if (status) columnValues[TEST_DASHBOARD_COLUMN_IDS.STATUS] = status;
}

function applyPrivateAwaitingApprovalColumnValues(columns, columnValues) {
  delete columnValues[TEST_DASHBOARD_COLUMN_IDS.PRIORITY];
  delete columnValues[TEST_DASHBOARD_COLUMN_IDS.DATE];

  const status = awaitingApprovalStatusValue(columns);
  if (status) columnValues[TEST_DASHBOARD_COLUMN_IDS.STATUS] = status;
}

function applyApprovedDashboardColumnValues(columns, columnValues, job = {}) {
  delete columnValues[TEST_DASHBOARD_COLUMN_IDS.PRIORITY];

  const dueDate = dateValue(columnById(columns, TEST_DASHBOARD_COLUMN_IDS.DATE), addDaysFromTodayIso(14));
  if (dueDate) columnValues[TEST_DASHBOARD_COLUMN_IDS.DATE] = dueDate;

  const nextStatusLabel = approvedDashboardStatusLabel(job, columnValues);
  const status = statusValueByLabel(columns, TEST_DASHBOARD_COLUMN_IDS.STATUS, nextStatusLabel);
  if (status) columnValues[TEST_DASHBOARD_COLUMN_IDS.STATUS] = status;
}

function approvedDashboardStatusLabel(job = {}, columnValues = {}) {
  const statusText = normalizeColumnTitle(
    job?.dashboard_status || getColumnText(columnValues[TEST_DASHBOARD_COLUMN_IDS.STATUS])
  );
  return statusLabelForApprovedPreProduction(statusText);
}

async function getApprovalRequirements(job, stateValues = {}) {
  const [positions, hasProof] = await Promise.all([
    fetchPositionsForApproval(job.source_order_id),
    hasProofFile(job.source_order_id),
  ]);
  const designText = designTextFromPositions(positions, job) ||
    designDisplayTextFromRawValue(getColumnText(stateValues[TEST_DASHBOARD_COLUMN_IDS.DESIGN]));
  const missing = [];
  if (!designText) missing.push('design');
  if (!hasProof) missing.push('proof');
  return {
    ok: missing.length === 0,
    missing,
  };
}

async function getDashboardSamplingState(job, state, privateJob) {
  const history = privateJob ? new Map()
    : await fetchDashboardSamplingHistory(pool, [job.source_order_id]);
  return dashboardSamplingState(privateJob ? {} : job, state, history.get(job.source_order_id));
}

function getPrivateApprovalRequirements(stateValues = {}) {
  const designText = designDisplayTextFromRawValue(
    getColumnText(stateValues[TEST_DASHBOARD_COLUMN_IDS.DESIGN])
  );
  const proofFiles = privateFilesFromColumnValue(stateValues[TEST_DASHBOARD_COLUMN_IDS.PROOF]);
  const proofText = getColumnText(stateValues[TEST_DASHBOARD_COLUMN_IDS.PROOF]);
  const missing = [];
  if (!designText) missing.push('design');
  if (!proofFiles.length && !proofText) missing.push('proof');
  return {
    ok: missing.length === 0,
    missing,
  };
}

async function fetchPositionsForApproval(sourceOrderId) {
  const result = await pool.query(
    `SELECT *
     FROM database_job_positions
     WHERE source_order_id = $1
     ORDER BY COALESCE(position_sort_order, source_order_position_id), source_order_position_id`,
    [sourceOrderId]
  );
  return result.rows;
}

async function hasProofFile(sourceOrderId) {
  const result = await pool.query(
    `SELECT 1
     FROM test_dashboard_files
     WHERE source_order_id = $1
       AND column_id = $2
     LIMIT 1`,
    [sourceOrderId, TEST_DASHBOARD_COLUMN_IDS.PROOF]
  );
  return result.rowCount > 0;
}

// Runs before listen(), never from a board read or mutation request.
async function initializeDashboardData() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(71060218)');
    await client.query(`CREATE TABLE IF NOT EXISTS hub_data_migrations (
      version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    const applied = await client.query("SELECT version FROM hub_data_migrations WHERE version = 'dashboard-defaults-v1'");
    if (!applied.rowCount) {
      await ensureTestDashboardDefaults(client);
      await client.query("INSERT INTO hub_data_migrations(version) VALUES ('dashboard-defaults-v1')");
    }
    const filesPositionApplied = await client.query("SELECT version FROM hub_data_migrations WHERE version = 'dashboard-files-after-visual-v1'");
    if (!filesPositionApplied.rowCount) {
      await client.query(`WITH ordered AS (
        SELECT id, ROW_NUMBER() OVER (ORDER BY
          CASE WHEN id = $1 THEN
            (SELECT position FROM test_dashboard_columns WHERE id = $2 AND is_subitem = FALSE) + 0.5
          ELSE position END, id) AS new_position
        FROM test_dashboard_columns
        WHERE is_subitem = FALSE
      )
      UPDATE test_dashboard_columns c
      SET position = ordered.new_position, updated_at = NOW()
      FROM ordered WHERE c.id = ordered.id AND c.is_subitem = FALSE`,
      [TEST_DASHBOARD_COLUMN_IDS.FILES, TEST_DASHBOARD_COLUMN_IDS.PROOF]);
      await client.query("INSERT INTO hub_data_migrations(version) VALUES ('dashboard-files-after-visual-v1')");
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
  // Legacy/imported design state can arrive between deployments; repair at startup.
  const jobs = await fetchOpenDashboardJobs();
  const ids = jobs.map(job => job.source_order_id);
  const [states, positions] = await Promise.all([fetchStateMap(ids), fetchPositionMap(ids)]);
  await backfillDashboardDesignPositions(jobs, states, positions, { strict: true });
}

async function ensureTestDashboardDefaults(db) {
  for (const group of TEST_DASHBOARD_GROUPS) {
    await db.query(
      `INSERT INTO test_dashboard_groups (id, title, color, position, sort_order, updated_at)
       VALUES ($1,$2,$3,$4,$5,NOW())
       ON CONFLICT (id) DO UPDATE SET
         title = COALESCE(test_dashboard_groups.title, EXCLUDED.title),
         color = COALESCE(test_dashboard_groups.color, EXCLUDED.color),
         position = COALESCE(test_dashboard_groups.position, EXCLUDED.position),
         sort_order = COALESCE(test_dashboard_groups.sort_order, EXCLUDED.sort_order),
         updated_at = NOW()`,
      [group.id, group.title, group.color, group.position, group.sort_order]
    );
  }

  for (const column of TEST_DASHBOARD_COLUMNS) {
    await upsertColumnDefault(db, column, false);
  }
  for (const column of TEST_DASHBOARD_SUBITEM_COLUMNS) {
    await upsertColumnDefault(db, column, true);
  }
  await migrateItemReferenceSubitemColumnPosition(db);
  await migrateStockOrderedStatusLabel(db);
  await removePreProductionStatusOption(db);
  await migrateAwaitingApprovalStatusColor(db);
  await migratePreProductionGroupColor(db);
}

async function migrateItemReferenceSubitemColumnPosition(db) {
  await db.query(
    `WITH positions AS (
       SELECT MAX(position) FILTER (WHERE id = $1)::int AS colour_position,
              MAX(position) FILTER (WHERE id = $2)::int AS reference_position
       FROM test_dashboard_columns
       WHERE is_subitem = TRUE
     ),
     target AS (
       SELECT colour_position + 1 AS target_position,
              reference_position,
              colour_position IS NOT NULL
                AND (
                  reference_position IS DISTINCT FROM colour_position + 1
                  OR EXISTS (
                    SELECT 1
                    FROM test_dashboard_columns duplicate
                    WHERE duplicate.is_subitem = TRUE
                      AND duplicate.id <> $2
                      AND duplicate.position = colour_position + 1
                  )
                ) AS needs_migration
       FROM positions
     ),
     shifted AS (
       UPDATE test_dashboard_columns column_to_shift
       SET position = column_to_shift.position + 1,
           updated_at = NOW()
       FROM target
       WHERE target.needs_migration
         AND column_to_shift.is_subitem = TRUE
         AND column_to_shift.id <> $2
         AND column_to_shift.position >= target.target_position
       RETURNING column_to_shift.id
     )
     UPDATE test_dashboard_columns reference_column
     SET position = target.target_position,
         updated_at = NOW()
     FROM target
     WHERE target.needs_migration
       AND reference_column.id = $2
       AND reference_column.is_subitem = TRUE`,
    ['text_mkxdv9nk', 'text_item_reference']
  );
}

async function upsertColumnDefault(db, column, isSubitem) {
  await db.query(
    `INSERT INTO test_dashboard_columns (id, title, type, settings_str, is_subitem, position, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,NOW())
     ON CONFLICT (id, is_subitem) DO UPDATE SET
       title = COALESCE(test_dashboard_columns.title, EXCLUDED.title),
       type = COALESCE(test_dashboard_columns.type, EXCLUDED.type),
       settings_str = COALESCE(NULLIF(test_dashboard_columns.settings_str, ''), EXCLUDED.settings_str),
       position = COALESCE(test_dashboard_columns.position, EXCLUDED.position),
       updated_at = NOW()`,
    [column.id, column.title, column.type, column.settings_str || '', isSubitem, column.position || null]
  );
}

async function migrateStockOrderedStatusLabel(db) {
  await db.query(
    `UPDATE test_dashboard_columns
     SET settings_str = jsonb_set(settings_str::jsonb, '{labels,10}', to_jsonb($3::text), true)::text,
         updated_at = NOW()
     WHERE id = $1
       AND is_subitem = $2
       AND COALESCE(settings_str, '') <> ''
       AND settings_str::jsonb #>> '{labels,10}' = 'ORDERED'`,
    [TEST_DASHBOARD_COLUMN_IDS.STATUS, false, STOCK_ORDERED_LABEL]
  );
}

async function removePreProductionStatusOption(db) {
  await db.query(
    `UPDATE test_dashboard_columns
     SET settings_str = ((settings_str::jsonb #- '{labels,4}') #- '{labels_colors,4}')::text,
         updated_at = NOW()
     WHERE id = $1
       AND is_subitem = $2
       AND COALESCE(settings_str, '') <> ''
       AND settings_str::jsonb #>> '{labels,4}' = $3`,
    [TEST_DASHBOARD_COLUMN_IDS.STATUS, false, PRE_PRODUCTION_LABEL]
  );
}

async function migrateAwaitingApprovalStatusColor(db) {
  await db.query(
    `UPDATE test_dashboard_columns
     SET settings_str = jsonb_set(
           settings_str::jsonb,
           '{labels_colors,5}',
           jsonb_build_object('color', $3::text, 'border', $3::text, 'var_name', 'board-background'),
           true
         )::text,
         updated_at = NOW()
     WHERE id = $1
       AND is_subitem = $2
       AND COALESCE(settings_str, '') <> ''
       AND UPPER(TRIM(settings_str::jsonb #>> '{labels,5}')) IN ('AWAITING APPROVAL', 'WAITING APPROVAL')
       AND COALESCE(settings_str::jsonb #>> '{labels_colors,5,color}', '') <> $3`,
    [TEST_DASHBOARD_COLUMN_IDS.STATUS, false, AWAITING_APPROVAL_STATUS_COLOR]
  );
}

async function migratePreProductionGroupColor(db) {
  await db.query(
    `UPDATE test_dashboard_groups
     SET color = $2,
         updated_at = NOW()
     WHERE id = $1
       AND color IS DISTINCT FROM $2`,
    [TEST_DASHBOARD_GROUP_IDS.PRE_PRODUCTION, '#0471f7']
  );
}

async function fetchDashboardGroups() {
  const result = await pool.query(
    `SELECT id, title, color, position
     FROM test_dashboard_groups
     ORDER BY COALESCE(sort_order, 999999), position NULLS LAST, title`
  );
  return result.rows.length ? result.rows : TEST_DASHBOARD_GROUPS;
}

async function fetchDashboardColumns(isSubitem) {
  const result = await pool.query(
    `SELECT id, title, type, COALESCE(settings_str, '') AS settings_str
     FROM test_dashboard_columns
     WHERE is_subitem = $1
     ORDER BY COALESCE(position, 999999), title`,
    [Boolean(isSubitem)]
  );
  const fallback = isSubitem ? TEST_DASHBOARD_SUBITEM_COLUMNS : TEST_DASHBOARD_COLUMNS;
  return result.rows.length ? result.rows : fallback;
}

async function fetchDashboardColumn(columnId) {
  const result = await pool.query(
    `SELECT id, title, type, COALESCE(settings_str, '') AS settings_str
     FROM test_dashboard_columns
     WHERE id = $1 AND is_subitem IS FALSE
     LIMIT 1`,
    [columnId]
  );
  return result.rows[0] || TEST_DASHBOARD_COLUMNS.find(column => column.id === columnId) || null;
}

async function fetchOpenDashboardJobs() {
  const result = await pool.query(`
    SELECT j.*
    FROM database_jobs j
    LEFT JOIN test_dashboard_job_state td_state ON td_state.source_order_id = j.source_order_id
    WHERE (
        (
          j.is_complete IS NOT TRUE
          AND j.invoice_printed IS NOT TRUE
          AND j.pf_invoice_printed IS NOT TRUE
        )
        OR j.dashboard_status IS NOT NULL
        OR j.dashboard_priority IS NOT NULL
        OR td_state.source_order_id IS NOT NULL
      )
    ORDER BY COALESCE(order_date, created_at_source, updated_at_source) DESC NULLS LAST,
             order_no DESC
  `);
  return result.rows;
}

async function fetchDashboardJob(sourceOrderId) {
  const result = await pool.query(
    `SELECT *
     FROM database_jobs
     WHERE source_order_id = $1 OR order_no = $1
     ORDER BY CASE WHEN source_order_id = $1 THEN 0 ELSE 1 END
     LIMIT 1`,
    [sourceOrderId]
  );
  return result.rows[0] || null;
}

async function fetchPrivateDashboardJobs() {
  const result = await pool.query(
    `SELECT *
     FROM test_dashboard_private_jobs
     WHERE archived IS NOT TRUE
     ORDER BY created_at ASC, id ASC`
  );
  return result.rows.map(rememberPrivateDashboardSampling);
}

async function fetchPrivateDashboardJob(jobId) {
  const result = await pool.query(
    `SELECT *
     FROM test_dashboard_private_jobs
     WHERE id = $1
     LIMIT 1`,
    [jobId]
  );
  return rememberPrivateDashboardSampling(result.rows[0]) || null;
}

async function createPrivateDashboardJob({ groupId, title, columns, user }) {
  const id = `private_${crypto.randomUUID()}`;
  const columnValues = {};
  applyPrivateAwaitingApprovalColumnValues(columns, columnValues);
  const result = await pool.query(
    `INSERT INTO test_dashboard_private_jobs (
       id,
       group_id,
       item_name,
       column_values,
       archived,
       created_by_user_id,
       created_by_name,
       updated_at
     ) VALUES ($1,$2,$3,$4,FALSE,$5,$6,NOW())
     RETURNING *`,
    [
      id,
      groupId || TEST_DASHBOARD_GROUP_IDS.OFFICE,
      title || '',
      columnValues,
      user?.id || null,
      user ? fullName(user) : null,
    ]
  );
  return result.rows[0];
}

async function updatePrivateDashboardJob(jobId, state, options = {}) {
  state = rememberPrivateDashboardSampling(state);
  return saveLinkedProductionJob(pool, jobId, state, async db => {
  const result = await db.query(
    `UPDATE test_dashboard_private_jobs
     SET group_id = $2,
         item_name = $3,
         column_values = $4,
         archived = $5,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      jobId,
      state.group_id || TEST_DASHBOARD_GROUP_IDS.OFFICE,
      state.item_name || '',
      state.column_values || {},
      Boolean(state.archived),
    ]
  );
  return result.rows[0];
  }, options);
}

async function fetchJobState(sourceOrderId) {
  const result = await pool.query(
    'SELECT * FROM test_dashboard_job_state WHERE source_order_id = $1 LIMIT 1',
    [sourceOrderId]
  );
  return result.rows[0] || null;
}

async function updateDashboardSplitBranchStatus({
  job,
  columns,
  column,
  branch,
  selectedOption,
  checkOnly = false,
  skipEmbroideryPhoto = false,
}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const jobResult = await client.query(
      `SELECT *
       FROM database_jobs
       WHERE source_order_id = $1
       FOR UPDATE`,
      [job.source_order_id]
    );
    const stateResult = await client.query(
      `SELECT *
       FROM test_dashboard_job_state
       WHERE source_order_id = $1
       FOR UPDATE`,
      [job.source_order_id]
    );
    const currentJob = jobResult.rows[0] || job;
    const currentState = stateResult.rows[0] || null;
    const columnValues = { ...(currentState?.column_values || {}) };
    const splitState = resolveDashboardSplitState(currentJob, columnValues);
    if (!splitState) {
      await client.query('ROLLBACK');
      return null;
    }

    if (!skipEmbroideryPhoto &&
        normalizeColumnTitle(selectedOption.label) === DASHBOARD_SPLIT_COMPLETED_STATUS &&
        !dashboardSplitBranchCompleted(splitState, branch) &&
        !await hasEmbroideryCompletionPhoto(client, currentJob.source_order_id,
          embroideryCompletionScope({ splitBranch: branch }))) {
      throw embroideryPhotoRequired();
    }

    const transition = transitionDashboardSplitBranchStatus(
      splitState,
      branch,
      selectedOption.label
    );
    if (!transition) {
      await client.query('ROLLBACK');
      return null;
    }

    if (checkOnly) {
      await client.query('ROLLBACK');
      return { ready: true };
    }

    let nextState;
    if (transition.allCompleted) {
      delete columnValues[DASHBOARD_SPLIT_STATE_KEY];
      columnValues[TEST_DASHBOARD_COLUMN_IDS.STATUS] = statusValue(
        column,
        selectedOption.label,
        selectedOption.index
      );
      nextState = applyDashboardAutomations({
        job: currentJob,
        currentState,
        column,
        columnValues,
        changedLabel: DASHBOARD_SPLIT_COMPLETED_STATUS,
        clearRequested: false,
      });
    } else {
      columnValues[DASHBOARD_SPLIT_STATE_KEY] = transition.splitState;
      const readyStatus = statusValueByLabel(
        columns,
        TEST_DASHBOARD_COLUMN_IDS.STATUS,
        DASHBOARD_SPLIT_READY_STATUS
      );
      if (readyStatus) columnValues[TEST_DASHBOARD_COLUMN_IDS.STATUS] = readyStatus;
      nextState = {
        group_id: currentState?.group_id || resolveDashboardGroupId(
          { ...currentJob, dashboard_status: DASHBOARD_SPLIT_READY_STATUS },
          currentState
        ),
        item_name: currentState?.item_name || formatJobName(currentJob),
        column_values: columnValues,
        archived: false,
      };
    }

    const saved = await upsertJobState(currentJob.source_order_id, nextState, client);
    const databaseJob = await updateDatabaseJobDashboardFields(
      client,
      currentJob.source_order_id,
      { status: transition.aggregateStatus }
    );
    await client.query('COMMIT');

    return {
      ok: true,
      itemId: transition.allCompleted
        ? String(currentJob.source_order_id)
        : splitDashboardItemId(currentJob.source_order_id, branch),
      columnId: column.id,
      columnTitle: column.title,
      label: selectedOption.label,
      cleared: false,
      groupId: transition.allCompleted
        ? saved.group_id
        : dashboardSplitBranchGroupId(branch),
      archived: saved.archived,
      splitJob: !transition.allCompleted,
      splitBranch: branch,
      splitBranchCompleted: transition.branchCompleted,
      splitResolved: transition.allCompleted,
      aggregateStatus: transition.aggregateStatus,
      databaseJob,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function fetchStateMap(sourceOrderIds) {
  const map = new Map();
  if (!sourceOrderIds.length) return map;
  const result = await pool.query(
    'SELECT * FROM test_dashboard_job_state WHERE source_order_id = ANY($1::int[])',
    [sourceOrderIds]
  );
  for (const row of result.rows) map.set(row.source_order_id, row);
  return map;
}

async function fetchLineItemMap(sourceOrderIds) {
  const map = new Map();
  if (!sourceOrderIds.length) return map;
  const result = await pool.query(
    `SELECT li.*,
            COALESCE(
              NULLIF(BTRIM(catalog_style.brand), ''),
              NULLIF(BTRIM(legacy_style.brand), '')
            ) AS product_brand
     FROM database_job_line_items li
     LEFT JOIN database_products product
       ON product.source_product_id = li.source_product_id
     LEFT JOIN database_ralawise_catalog_variants catalog_variant
       ON catalog_variant.id = COALESCE(
         li.ralawise_catalog_variant_id,
         product.ralawise_catalog_variant_id
       )
     LEFT JOIN database_ralawise_catalog_styles catalog_style
       ON catalog_style.id = catalog_variant.style_id
     LEFT JOIN database_ralawise_catalog_styles legacy_style
       ON legacy_style.database_product_style_id = COALESCE(li.style_id, product.style_id)
     WHERE li.source_order_id = ANY($1::int[])
     ORDER BY li.source_order_id,
              COALESCE(li.line_sort_order, li.source_order_item_id),
              li.source_order_item_id`,
    [sourceOrderIds]
  );
  const aliasBrandMap = await fetchAuditedAliasBrandMap(result.rows);
  for (const row of result.rows) {
    row.product_brand = lineItemBrandWithAuditedAliasFallback(row, aliasBrandMap);
    if (!map.has(row.source_order_id)) map.set(row.source_order_id, []);
    map.get(row.source_order_id).push(row);
  }
  return map;
}

async function fetchAuditedAliasBrandMap(lines) {
  const styleCodes = Array.from(new Set(
    (Array.isArray(lines) ? lines : [])
      .filter(line => !clean(line?.product_brand))
      .map(auditedAliasStyleCodeForLine)
      .filter(Boolean)
  ));
  if (!styleCodes.length) return new Map();

  const result = await pool.query(
    `SELECT UPPER(BTRIM(style_code)) AS style_code,
            NULLIF(BTRIM(brand), '') AS brand
     FROM database_ralawise_catalog_styles
     WHERE UPPER(BTRIM(style_code)) = ANY($1::text[])`,
    [styleCodes]
  );
  return new Map(
    result.rows
      .filter(row => clean(row.brand))
      .map(row => [clean(row.style_code).toUpperCase(), clean(row.brand)])
  );
}

async function fetchPositionMap(sourceOrderIds) {
  const map = new Map();
  if (!sourceOrderIds.length) return map;
  const result = await pool.query(
    `SELECT *
     FROM database_job_positions
     WHERE source_order_id = ANY($1::int[])
     ORDER BY source_order_id, COALESCE(position_sort_order, source_order_position_id), source_order_position_id`,
    [sourceOrderIds]
  );
  for (const row of result.rows) {
    if (!map.has(row.source_order_id)) map.set(row.source_order_id, []);
    map.get(row.source_order_id).push(row);
  }
  return map;
}

async function fetchFileMap(sourceOrderIds) {
  const map = new Map();
  if (!sourceOrderIds.length) return map;
  const result = await pool.query(
    `SELECT *
     FROM test_dashboard_files
     WHERE source_order_id = ANY($1::int[])
     ORDER BY source_order_id, column_id, created_at, id`,
    [sourceOrderIds]
  );
  for (const row of result.rows) {
    if (!map.has(row.source_order_id)) map.set(row.source_order_id, new Map());
    const byColumn = map.get(row.source_order_id);
    if (!byColumn.has(row.column_id)) byColumn.set(row.column_id, []);
    byColumn.get(row.column_id).push(row);
  }
  return map;
}

async function upsertJobState(sourceOrderId, state, db = pool) {
  const result = await db.query(
    `INSERT INTO test_dashboard_job_state (
       source_order_id,
       group_id,
       item_name,
       column_values,
       archived,
       updated_at
     ) VALUES ($1,$2,$3,$4,$5,NOW())
     ON CONFLICT (source_order_id) DO UPDATE SET
       group_id = EXCLUDED.group_id,
       item_name = COALESCE(EXCLUDED.item_name, test_dashboard_job_state.item_name),
       column_values = EXCLUDED.column_values,
       archived = EXCLUDED.archived,
       updated_at = NOW()
     RETURNING *`,
    [
      sourceOrderId,
      state.group_id || DEFAULT_OFFICE_GROUP_ID,
      state.item_name || null,
      state.column_values || {},
      Boolean(state.archived),
    ]
  );
  return result.rows[0];
}

function applyDashboardAutomations(args) {
  return applyDashboardAutomationsShared({
    ...args,
    applyAwaitingApprovalColumnValues: (job, columnValues) => {
      applyAwaitingApprovalColumnValues(job, TEST_DASHBOARD_COLUMNS, columnValues);
    },
    formatJobName,
    defaultGroupId: DEFAULT_OFFICE_GROUP_ID,
  });
}

function applyPrivateDashboardAutomations(args) {
  return applyPrivateDashboardAutomationsShared({
    ...args,
    applyAwaitingApprovalColumnValues: (columnValues) => {
      applyPrivateAwaitingApprovalColumnValues(TEST_DASHBOARD_COLUMNS, columnValues);
    },
  });
}

function shouldPreserveStatusAfterLabelPrint(statusText, groupId) {
  const normalizedStatus = normalizeColumnTitle(statusText);
  if (normalizedStatus === COMPLETED_LABEL) return true;
  return normalizedStatus === READY_TO_PRINT_LABEL &&
    groupId !== TEST_DASHBOARD_GROUP_IDS.PRE_PRODUCTION;
}

function formatJobName(job) {
  return [
    job.order_no,
    job.customer_name,
    job.job_title || job.order_type,
  ].filter(Boolean).join(' - ');
}

function designTextFromPositions(positions, job) {
  return formatDesignColumnText(designPartsFromSources(positions, job));
}

function designDisplayTextFromRawValue(value) {
  const rawValue = cleanDesignColumnText(value);
  if (!rawValue) return '';
  return designTextFromPositions([{ design_ref: rawValue }], {});
}

async function backfillDashboardDesignPositions(jobs, states, positionMap, { strict = false } = {}) {
  const candidates = [];
  const stateOnlyCleanupIds = [];
  for (const job of jobs || []) {
    const state = states.get(job.source_order_id) || null;
    if (!shouldRenderDashboardJob(job, state)) continue;
    const stateValues = state?.column_values || {};
    const stateDesignText = cleanDesignColumnText(getColumnText(stateValues[TEST_DASHBOARD_COLUMN_IDS.DESIGN]));
    if (!stateDesignText) continue;
    const positions = positionMap.get(job.source_order_id) || [];
    const databaseDesignText = designTextFromPositions(positions, job);
    if (databaseDesignText) {
      stateOnlyCleanupIds.push(job.source_order_id);
      continue;
    }
    candidates.push({ job, value: stateDesignText });
  }
  if (!candidates.length && !stateOnlyCleanupIds.length) return false;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [DESIGN_POSITION_LOCK_KEY]);
    for (const sourceOrderId of stateOnlyCleanupIds) {
      await clearDashboardDesignStateValueWithClient(client, sourceOrderId);
    }
    let insertedCount = 0;
    for (const candidate of candidates) {
      const result = await appendDashboardDesignPositionWithClient(client, candidate.job, candidate.value);
      insertedCount += result.insertedCount || (result.inserted ? 1 : 0);
    }
    await client.query('COMMIT');
    return insertedCount > 0;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[test-dashboard] DES/PSG backfill failed:', err);
    if (strict) throw err;
    return false;
  } finally {
    client.release();
  }
}

async function appendDashboardDesignPosition(job, rawValue) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [DESIGN_POSITION_LOCK_KEY]);
    const result = await appendDashboardDesignPositionWithClient(client, job, rawValue);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function appendDashboardDesignPositionWithClient(client, job, rawValue) {
  const value = cleanDesignColumnText(rawValue);

  const lockedJob = await client.query(
    `SELECT *
     FROM database_jobs
     WHERE source_order_id = $1
     LIMIT 1
     FOR UPDATE`,
    [job.source_order_id]
  );
  if (!lockedJob.rowCount) throw new Error('Database job not found');

  const currentJob = lockedJob.rows[0] || job;
  const positions = await fetchPositionsForUpdate(client, currentJob.source_order_id);
  const saveResult = await reconcileDashboardDesignPositionsWithClient(client, currentJob, positions, value);
  await clearDashboardDesignStateValueWithClient(client, currentJob.source_order_id);

  return {
    inserted: saveResult.insertedCount > 0,
    insertedCount: saveResult.insertedCount,
    updatedCount: saveResult.updatedCount,
    removedCount: saveResult.removedCount,
    positions: await fetchPositionsForUpdate(client, currentJob.source_order_id),
  };
}

async function reconcileDashboardDesignPositionsWithClient(client, currentJob, positions, rawValue) {
  const desiredRefs = designPositionDesiredReferences(rawValue, currentJob);
  const protectedKeys = protectedDashboardDesignKeys(currentJob);
  const entries = designPositionRowEntries(positions);
  const assignments = new Map();
  const usedDesiredIndexes = new Set();
  let updatedCount = 0;
  let removedCount = 0;

  for (const entry of entries) {
    const desiredIndex = desiredRefs.findIndex((desired, index) => (
      !usedDesiredIndexes.has(index) &&
      entry.refs.some((current) => current.kind === desired.kind && current.key === desired.key)
    ));
    if (desiredIndex < 0) continue;
    assignments.set(entry.row.source_order_position_id, desiredRefs[desiredIndex]);
    usedDesiredIndexes.add(desiredIndex);
  }

  for (const entry of entries) {
    if (assignments.has(entry.row.source_order_position_id)) continue;
    const currentKind = entry.refs[0]?.kind || 'design';
    const desiredIndex = desiredRefs.findIndex((desired, index) => (
      !usedDesiredIndexes.has(index) &&
      desired.kind === currentKind &&
      !protectedKeys.has(desired.key)
    ));
    if (desiredIndex < 0) continue;
    assignments.set(entry.row.source_order_position_id, desiredRefs[desiredIndex]);
    usedDesiredIndexes.add(desiredIndex);
  }

  for (const entry of entries) {
    const desired = assignments.get(entry.row.source_order_position_id);
    if (!desired) {
      await clearOrDeleteDashboardDesignPositionWithClient(client, entry.row);
      removedCount += 1;
      continue;
    }
    if (cleanDesignColumnText(entry.row.design_ref) !== desired.value || entry.refs.length !== 1) {
      await updateDashboardDesignPositionValueWithClient(client, entry.row, desired.value);
      updatedCount += 1;
    }
  }

  const valuesToInsert = desiredRefs
    .filter((desired, index) => !usedDesiredIndexes.has(index) && !protectedKeys.has(desired.key))
    .map((desired) => desired.value);
  const insertedCount = await insertDashboardDesignPositionsWithClient(client, currentJob.source_order_id, valuesToInsert);

  return { insertedCount, updatedCount, removedCount };
}

async function clearDashboardDesignStateValueWithClient(client, sourceOrderId) {
  await client.query(
    `UPDATE test_dashboard_job_state
     SET column_values = column_values - $2,
         updated_at = NOW()
     WHERE source_order_id = $1
       AND column_values ? $2`,
    [sourceOrderId, TEST_DASHBOARD_COLUMN_IDS.DESIGN]
  );
}

async function fetchPositionsForUpdate(client, sourceOrderId) {
  const result = await client.query(
    `SELECT *
     FROM database_job_positions
     WHERE source_order_id = $1
     ORDER BY COALESCE(position_sort_order, source_order_position_id), source_order_position_id
     FOR UPDATE`,
    [sourceOrderId]
  );
  return result.rows;
}

function splitDesignPositionRows(value) {
  return cleanDesignColumnText(value)
    .split('/')
    .map((segment) => cleanDesignColumnText(segment))
    .filter(Boolean);
}

function designPositionReferencesFromSegment(segment) {
  const references = [];
  const designText = displayDesignReference(segment);
  for (const reference of splitReferenceList(designText)) {
    references.push({ kind: 'design', value: reference });
  }
  for (const reference of extractOrderDesignReferences(segment)) {
    references.push({ kind: 'psg', value: reference });
  }
  return references;
}

function designPositionDesiredReferences(rawValue, job) {
  const designRefs = [];
  const psgRefs = [];
  const designSeen = new Set();
  const psgSeen = new Set();

  for (const segment of splitDesignPositionRows(rawValue)) {
    for (const reference of designPositionReferencesFromSegment(segment)) {
      const normalized = normalizeDashboardDesignReference(reference);
      if (!normalized) continue;
      const seen = normalized.kind === 'psg' ? psgSeen : designSeen;
      const values = normalized.kind === 'psg' ? psgRefs : designRefs;
      if (seen.has(normalized.key)) continue;
      seen.add(normalized.key);
      values.push(normalized);
    }
  }

  return [...designRefs, ...psgRefs];
}

function designPositionRowEntries(positions) {
  return (positions || [])
    .map((row) => ({
      row,
      refs: designPositionReferencesFromSegment(row.design_ref)
        .map(normalizeDashboardDesignReference)
        .filter(Boolean),
    }))
    .filter((entry) => entry.refs.length > 0);
}

function normalizeDashboardDesignReference(reference) {
  const kind = reference?.kind === 'psg' ? 'psg' : 'design';
  const value = cleanDesignColumnText(reference?.value);
  const key = normalizeReferenceKey(value);
  if (!key) return null;
  return { kind, value, key };
}

function protectedDashboardDesignKeys(job) {
  return new Set(
    extractOrderDesignReferences(job?.screen_numbers)
      .map(normalizeReferenceKey)
      .filter(Boolean)
  );
}

async function updateDashboardDesignPositionValueWithClient(client, row, value) {
  await client.query(
    `UPDATE database_job_positions
     SET design_ref = $3,
         updated_at_source = NOW(),
         imported_at = NOW()
     WHERE source_order_id = $1
       AND source_order_position_id = $2`,
    [row.source_order_id, row.source_order_position_id, value]
  );
}

async function clearOrDeleteDashboardDesignPositionWithClient(client, row) {
  if (!clean(row.position_name) && !clean(row.colour_notes)) {
    await client.query(
      `DELETE FROM database_job_positions
       WHERE source_order_id = $1
         AND source_order_position_id = $2`,
      [row.source_order_id, row.source_order_position_id]
    );
    return;
  }

  await updateDashboardDesignPositionValueWithClient(client, row, null);
}

async function insertDashboardDesignPositionsWithClient(client, sourceOrderId, values) {
  if (!values.length) return 0;

  const nextId = await client.query(`
    SELECT (COALESCE(MAX(source_order_position_id), 0) + 1)::int AS next_id
    FROM database_job_positions
  `);
  const nextSort = await client.query(
    `SELECT (COALESCE(MAX(COALESCE(position_sort_order, source_order_position_id)), 0) + 1)::int AS next_sort_order
     FROM database_job_positions
     WHERE source_order_id = $1`,
    [sourceOrderId]
  );

  const firstId = Number(nextId.rows[0].next_id) || 1;
  const firstSort = Number(nextSort.rows[0].next_sort_order) || 1;
  for (let index = 0; index < values.length; index += 1) {
    await client.query(
      `INSERT INTO database_job_positions (
         source_order_position_id,
         source_order_id,
         position_sort_order,
         position_name,
         colour_notes,
         design_ref,
         created_at_source,
         updated_at_source
       ) VALUES ($1, $2, $3, NULL, NULL, $4, NOW(), NOW())`,
      [
        firstId + index,
        sourceOrderId,
        firstSort + index,
        values[index],
      ]
    );
  }

  return values.length;
}

function designPartsFromSources(positions, job) {
  const parts = createDesignParts();
  addPsgReferencesFromText(parts, job?.screen_numbers, { fallbackRaw: true });
  for (const row of positions || []) {
    addDesignReferencesFromText(parts, row.design_ref);
    addPsgReferencesFromText(parts, `${row.position_name || ''} ${row.colour_notes || ''} ${row.design_ref || ''}`);
  }
  return parts;
}

function createDesignParts() {
  return {
    designRefs: [],
    psgRefs: [],
    designSeen: new Set(),
    psgSeen: new Set(),
  };
}

function addDesignReferencesFromText(parts, value) {
  const designText = displayDesignReference(value);
  for (const reference of splitReferenceList(designText)) {
    addUniqueReference(parts.designRefs, parts.designSeen, reference);
  }
}

function addPsgReferencesFromText(parts, value, options = {}) {
  const beforeCount = parts.psgRefs.length;
  for (const reference of extractOrderDesignReferences(value)) {
    if (!/^PSG/i.test(reference)) continue;
    addUniqueReference(parts.psgRefs, parts.psgSeen, reference);
  }
  if (options.fallbackRaw && parts.psgRefs.length === beforeCount) {
    const withoutStitchReferences = displayDesignReference(value);
    for (const reference of splitReferenceList(withoutStitchReferences)) {
      addUniqueReference(parts.psgRefs, parts.psgSeen, reference);
    }
  }
}

function formatDesignColumnText(parts) {
  const designText = (parts.designRefs || []).join(', ');
  const psgText = (parts.psgRefs || []).join(', ');
  if (designText && psgText) return `${designText} / ${psgText}`;
  return designText || psgText;
}

function extractOrderDesignReferences(value) {
  const psgReferences = [];
  const stitchReferences = [];
  const seen = new Set();
  const text = String(value || '');
  PSG_REFERENCE_PATTERN.lastIndex = 0;
  STITCH_REFERENCE_PATTERN.lastIndex = 0;

  let match;
  while ((match = PSG_REFERENCE_PATTERN.exec(text))) {
    addOrderDesignReference(psgReferences, seen, 'PSG', match[1]);
    addOrderDesignReference(stitchReferences, seen, 'ST', match[2] || match[3]);
  }

  while ((match = STITCH_REFERENCE_PATTERN.exec(text))) {
    addOrderDesignReference(stitchReferences, seen, 'ST', match[1]);
  }

  return [...psgReferences, ...stitchReferences];
}

function addOrderDesignReference(references, seen, prefix, rawValue) {
  const value = prefix === 'PSG'
    ? String(rawValue || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
    : String(rawValue || '').replace(/\D/g, '');
  if (!value) return;

  const reference = `${prefix}${value}`;
  if (seen.has(reference)) return;
  seen.add(reference);
  references.push(reference);
}

function displayDesignReference(value) {
  PSG_REFERENCE_PATTERN.lastIndex = 0;
  STITCH_REFERENCE_PATTERN.lastIndex = 0;
  const withoutReferences = String(value || '')
    .replace(PSG_REFERENCE_PATTERN, ' ')
    .replace(STITCH_REFERENCE_PATTERN, ' ');
  PSG_REFERENCE_PATTERN.lastIndex = 0;
  STITCH_REFERENCE_PATTERN.lastIndex = 0;

  return withoutReferences
    .replace(/\s+/g, ' ')
    .replace(/^[,;:/|._\-\s]+|[,;:/|._\-\s]+$/g, '')
    .trim();
}

function splitReferenceList(value) {
  return String(value || '')
    .split(/[,;\n|]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function addUniqueReference(values, seen, value) {
  const reference = clean(value).replace(/\s+/g, ' ');
  const key = normalizeReferenceKey(reference);
  if (!key || seen.has(key)) return;
  seen.add(key);
  values.push(reference);
}

function normalizeReferenceKey(value) {
  return String(value || '').replace(/[^A-Za-z0-9]+/g, '').toUpperCase();
}

function cleanDesignColumnText(value) {
  return clean(value).replace(/\s+/g, ' ').slice(0, 500);
}

function isDesignDashboardColumn(column) {
  if (!column || column.type !== 'text') return false;
  if (column.id === TEST_DASHBOARD_COLUMN_IDS.DESIGN) return true;
  const compactTitle = normalizeColumnTitle(column.title).replace(/[^A-Z0-9]/g, '');
  return compactTitle === 'DESPSG' || compactTitle === 'DESNOPSG';
}

function isPrivateDashboardJobId(value) {
  return /^private_[0-9a-f-]{36}$/i.test(clean(value));
}

function normalizeMoveTargetGroupId(value) {
  const raw = clean(value);
  const normalized = normalizeColumnTitle(raw).replace(/[^A-Z0-9]/g, '');
  if (raw === TEST_DASHBOARD_GROUP_IDS.HOLD || normalized === 'HOLD') return TEST_DASHBOARD_GROUP_IDS.HOLD;
  if (raw === TEST_DASHBOARD_GROUP_IDS.OFFICE || normalized === 'OFFICE') return TEST_DASHBOARD_GROUP_IDS.OFFICE;
  if (raw === TEST_DASHBOARD_GROUP_IDS.PRE_PRODUCTION || normalized === 'PREPRODUCTION') return TEST_DASHBOARD_GROUP_IDS.PRE_PRODUCTION;
  return '';
}

function parseDashboardDateInput(value) {
  const raw = clean(value);
  if (!raw) return '';
  let match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) return validLocalDateIso(Number(match[1]), Number(match[2]), Number(match[3]));
  match = raw.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2}|\d{4})$/);
  if (!match) return '';
  const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
  return validLocalDateIso(year, Number(match[2]), Number(match[1]));
}

function validLocalDateIso(year, month, day) {
  if (![year, month, day].every(Number.isFinite)) return '';
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return '';
  }
  return localDateIso(date);
}

function priorityLabelForDate(isoDate) {
  const date = parseDate(isoDate);
  if (!date) return 'Low';
  const due = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const days = Math.round((due - today) / 86400000);
  if (days <= 1) return 'Critical';
  if (days <= 3) return 'High';
  if (days <= 7) return 'Medium';
  return 'Low';
}

function privateFilesFromColumnValue(value) {
  const parsed = parseJsonMaybe(value?.value);
  return Array.isArray(parsed?.files) ? parsed.files : [];
}

function privateDashboardFileAssets(job) {
  const assets = [];
  const values = job?.column_values || {};
  for (const value of Object.values(values)) {
    for (const file of privateFilesFromColumnValue(value)) {
      const asset = privateFileAsset(file);
      if (asset) assets.push(asset);
    }
  }
  return assets;
}

function privateFileAsset(file) {
  const publicId = clean(file?.publicId || file?.public_id);
  if (!publicId) return null;
  return {
    publicId,
    resourceType: clean(file?.resourceType || file?.resource_type) || 'image',
  };
}

function destroyPrivateFileAssets(files, context = 'cleanup') {
  for (const file of files || []) {
    const asset = privateFileAsset(file);
    if (!asset) continue;
    destroyAsset(asset.publicId, asset.resourceType).catch((err) => {
      console.warn(`[test-dashboard] Cloudinary private file ${context} failed:`, err?.message || err);
    });
  }
}

function destroyUnreferencedDatabaseFileAssets(rows, context = 'cleanup') {
  const assets = new Map();
  for (const row of rows || []) {
    const publicId = clean(row?.public_id);
    if (!publicId || assets.has(publicId)) continue;
    assets.set(publicId, {
      publicId,
      resourceType: clean(row?.resource_type) || 'image',
    });
  }
  if (!assets.size) return;

  const publicIds = Array.from(assets.keys());
  pool.query(
    `SELECT DISTINCT public_id
     FROM test_dashboard_files
     WHERE public_id = ANY($1::text[])`,
    [publicIds]
  ).then((result) => {
    const stillReferenced = new Set(result.rows.map(row => clean(row.public_id)).filter(Boolean));
    for (const asset of assets.values()) {
      if (stillReferenced.has(asset.publicId)) continue;
      destroyAsset(asset.publicId, asset.resourceType).catch((err) => {
        console.warn(`[test-dashboard] Cloudinary ${context} failed:`, err?.message || err);
      });
    }
  }).catch((err) => {
    console.warn(`[test-dashboard] Cloudinary ${context} reference check failed:`, err?.message || err);
  });
}

function privateUploadFileFromBody(body, column, { publicId, secureUrl, createdByName }) {
  const originalFilename = clean(body?.originalFilename || body?.original_filename) || publicId || 'File';
  return {
    dashboardPrivateFileId: crypto.randomUUID(),
    publicId,
    public_id: publicId,
    name: originalFilename,
    url: secureUrl,
    public_url: secureUrl,
    secure_url: secureUrl,
    mime: mimeFromPrivateUpload(body, originalFilename),
    resourceType: clean(body?.resourceType || body?.resource_type),
    resource_type: clean(body?.resourceType || body?.resource_type),
    format: clean(body?.format),
    bytes: nullableInt(body?.bytes),
    width: nullableInt(body?.width),
    height: nullableInt(body?.height),
    columnId: column?.id || '',
    columnTitle: column?.title || '',
    createdByName: createdByName || '',
    createdAt: new Date().toISOString(),
  };
}

function mimeFromPrivateUpload(body, filename) {
  const format = clean(body?.format).toLowerCase();
  if (format === 'pdf' || /\.pdf$/i.test(filename || '')) return 'application/pdf';
  const resourceType = clean(body?.resourceType || body?.resource_type).toLowerCase();
  if (resourceType === 'image' && format) return `image/${format === 'jpg' ? 'jpeg' : format}`;
  return '';
}

function fileColumnPayloadFromFiles(column, files) {
  const normalized = Array.isArray(files) ? files : [];
  return {
    id: column.id,
    text: normalized.map(file => file.name || file.publicId || file.public_id).filter(Boolean).join(', '),
    type: 'file',
    value: JSON.stringify({ files: normalized }),
  };
}

function privateFileToApi(file, columnId) {
  return {
    id: file.dashboardPrivateFileId,
    private: true,
    column_id: columnId,
    public_id: file.publicId || file.public_id,
    secure_url: file.secure_url || file.url,
    resource_type: file.resourceType || file.resource_type,
    format: file.format,
    original_filename: file.name,
    bytes: file.bytes,
    width: file.width,
    height: file.height,
  };
}

function parseDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function putIfColumn(map, columns, columnId, value) {
  if (!value) return;
  const column = columnById(columns, columnId);
  if (!column) return;
  map.set(columnId, value);
}

function columnById(columns, columnId) {
  return (columns || []).find(column => column.id === columnId) || null;
}

function columnByTitle(columns, title) {
  const wanted = normalizeColumnTitle(title);
  return (columns || []).find(column => normalizeColumnTitle(column.title) === wanted) || null;
}

function textValue(column, text) {
  if (!column) return null;
  return {
    id: column.id,
    text: clean(text),
    type: column.type || 'text',
    value: clean(text),
  };
}

function dateValue(column, rawDate) {
  if (!column || !rawDate) return null;
  const date = parseDate(rawDate);
  if (!date) return null;
  const iso = date.toISOString().slice(0, 10);
  return {
    id: column.id,
    text: iso,
    type: 'date',
    value: JSON.stringify({ date: iso }),
  };
}

function checkboxValue(column, checked) {
  if (!column) return null;
  return {
    id: column.id,
    text: checked ? 'v' : '',
    type: 'checkbox',
    value: checked ? JSON.stringify({ checked: 'true' }) : JSON.stringify({}),
  };
}

function statusValueByLabel(columns, columnId, label) {
  const column = Array.isArray(columns)
    ? columnById(columns, columnId)
    : TEST_DASHBOARD_COLUMNS.find(col => col.id === columnId);
  if (!column || !label) return null;
  const option = findStatusOption(column, label);
  return option ? statusValue(column, option.displayLabel || option.label, option.index) : null;
}

function statusValueFromJobOrState(columns, columnId, label, stateValues) {
  if (label) return statusValueByLabel(columns, columnId, label);
  return stateValues?.[columnId] || null;
}

function statusValue(column, label, index) {
  return {
    id: column.id,
    text: label || '',
    type: 'status',
    value: label ? JSON.stringify({ index: normalizeStatusIndex(index) }) : JSON.stringify({}),
  };
}

function fileColumnValue(column, files) {
  const normalized = (files || []).map(dbFileToPayloadFile);
  return {
    id: column.id,
    text: normalized.map(file => file.name).filter(Boolean).join(', '),
    type: 'file',
    value: JSON.stringify({ files: normalized }),
  };
}

function dbFileToPayloadFile(row) {
  return {
    dashboardFileId: row.id,
    publicId: row.public_id,
    name: row.original_filename || row.public_id || 'File',
    url: row.secure_url,
    public_url: row.secure_url,
    secure_url: row.secure_url,
    mime: mimeFromCloudinary(row),
    resourceType: row.resource_type || '',
    format: row.format || '',
  };
}

function dbFileToApi(row) {
  return {
    id: row.id,
    source_order_id: row.source_order_id,
    column_id: row.column_id,
    column_title: row.column_title,
    public_id: row.public_id,
    secure_url: row.secure_url,
    resource_type: row.resource_type,
    format: row.format,
    original_filename: row.original_filename,
    bytes: row.bytes,
    width: row.width,
    height: row.height,
  };
}

function mimeFromCloudinary(row) {
  const format = clean(row.format).toLowerCase();
  if (format === 'pdf' || /\.pdf$/i.test(row.original_filename || '')) return 'application/pdf';
  if (!format) return '';
  if (row.resource_type === 'image') return `image/${format === 'jpg' ? 'jpeg' : format}`;
  return '';
}

function findStatusOption(column, requestedLabel) {
  const settings = parseJsonMaybe(column?.settings_str) || {};
  const labels = settings.labels || {};
  const wanted = normalizeStatusLookupLabel(requestedLabel);
  for (const [index, label] of Object.entries(labels)) {
    const cleanLabel = clean(label);
    if (cleanLabel && normalizeStatusLookupLabel(cleanLabel) === wanted) {
      return {
        index,
        label: cleanLabel,
        displayLabel: clean(requestedLabel) || cleanLabel,
      };
    }
  }
  return null;
}

function dashboardLabelsForChangedColumn(column, label) {
  const title = normalizeColumnTitle(column?.title || '');
  if (title === 'STATUS') {
    const labels = { status: label };
    if (normalizeColumnTitle(label) === COMPLETED_LABEL) labels.priority = '';
    return labels;
  }
  if (title === 'PRIORITY') return { priority: label };
  if (title === 'TYPE') return { type: label };
  return {};
}

function isProofApprovalCheckbox(column) {
  const title = normalizeColumnTitle(column?.title || '');
  return column?.id === TEST_DASHBOARD_COLUMN_IDS.JOB || title.includes('APPROVED') || title.includes('JOB');
}

function normalizeStatusIndex(index) {
  const numeric = Number(index);
  return Number.isFinite(numeric) ? numeric : index;
}

function addDaysFromTodayIso(days) {
  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + Number(days || 0));
  return localDateIso(date);
}

function localDateIso(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseJsonMaybe(raw) {
  if (!raw || typeof raw !== 'string') return raw && typeof raw === 'object' ? raw : null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function nullableInt(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function clean(value) {
  return String(value || '').trim();
}

module.exports = {
  protectedRouter,
  initializeDashboardData,
  ensureTestDashboardDefaults,
  buildTestDashboardBoardPayload,
  buildDashboardSplitBoardItem,
  buildSubitem,
  auditedAliasStyleCodeForLine,
  lineItemBrandWithAuditedAliasFallback,
  designDisplayTextFromRawValue,
  designTextFromPositions,
  shouldPreserveStatusAfterLabelPrint,
};
