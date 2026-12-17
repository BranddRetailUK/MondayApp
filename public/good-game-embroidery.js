(() => {
  const apiPath = '/api/good-game-embroidery';
  const page = document.getElementById('tab-good-game-embroidery');
  const status = page.querySelector('[role="status"]');
  const grid = page.querySelector('.gg-embroidery-grid');
  const refresh = page.querySelector('button');
  const dialog = page.querySelector('dialog');
  const runsheetSelect = dialog.querySelector('select');
  const runsheetPreview = dialog.querySelector('iframe');
  const runsheetDownload = dialog.querySelector('a');
  const runsheetClose = dialog.querySelector('button');
  let loading = false;

  function element(tag, className, label) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (label) node.textContent = label;
    return node;
  }

  function placementLabel(placement) {
    return String(placement || '').replaceAll('_', ' ');
  }

  function fileUrl(path, query) {
    return `${apiPath}/${path}?${query}`;
  }

  function fileButton(files, format, query) {
    const label = `Download ${format.toUpperCase()}`;
    if (!files.length) {
      const unavailable = element('button', 'gg-embroidery-download', label);
      unavailable.type = 'button';
      unavailable.disabled = true;
      return unavailable;
    }
    const linkFor = (file, text) => {
      const link = element('a', 'gg-embroidery-download', text);
      const filePath = (format === 'pxf' ? 'pxf/' : '') + encodeURIComponent(file.id) + '/download';
      link.href = fileUrl(filePath, query);
      link.download = file.filename;
      link.title = file.filename;
      return link;
    };
    if (files.length === 1) return linkFor(files[0], label);
    const list = element('details', 'gg-embroidery-file-list');
    list.append(element('summary', 'gg-embroidery-download', label));
    const links = element('div', 'gg-embroidery-file-links');
    for (const file of files) {
      const where = file.placement ? ` · ${placementLabel(file.placement)}` : '';
      links.append(linkFor(file, file.filename + where));
    }
    list.append(links);
    return list;
  }

  function openRunsheet(files, query) {
    const show = file => {
      const path = 'runsheets/' + encodeURIComponent(file.id);
      runsheetPreview.src = fileUrl(path, query);
      const downloadQuery = new URLSearchParams(query);
      downloadQuery.set('download', '1');
      runsheetDownload.href = fileUrl(path, downloadQuery);
      runsheetDownload.download = file.filename;
    };
    runsheetSelect.replaceChildren(...files.map((file, index) => new Option(file.filename, index)));
    runsheetSelect.hidden = files.length === 1;
    runsheetSelect.onchange = () => show(files[Number(runsheetSelect.value)]);
    show(files[0]);
    if (!dialog.open) dialog.showModal();
  }

  runsheetClose.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    runsheetPreview.removeAttribute('src');
    runsheetDownload.removeAttribute('href');
    runsheetSelect.onchange = null;
  });

  function uploadControls(order, line) {
    const panel = element('div', 'gg-embroidery-uploads');
    const feedback = element('span');
    feedback.setAttribute('role', 'status');
    const storage = line.productStorageAvailable ? 'product' : 'line';
    let placement;
    if (line.productStorageAvailable && line.placements.length > 1) {
      placement = element('select');
      placement.setAttribute('aria-label', 'PXF placement');
      placement.append(new Option('Choose PXF placement', ''));
      for (const value of line.placements) placement.append(new Option(placementLabel(value), value));
      panel.append(placement);
    }

    function addPicker(extension, label) {
      const input = element('input');
      input.type = 'file';
      input.accept = '.' + extension;
      input.hidden = true;
      const button = element('button', 'gg-embroidery-download', label);
      const choice = element('select');
      const type = extension === 'pxf' ? 'PXF' : 'runsheet';
      choice.setAttribute('aria-label', 'Choose ' + type + ' to replace');
      let matches;
      function updateTarget() {
        matches = extension === 'pdf' ? line.runsheets || [] :
          (line.sourceFiles || []).filter(file => file.placement === (placement ? placement.value : line.placements[0]));
        choice.hidden = matches.length < 2;
        choice.replaceChildren(new Option('Choose ' + type + ' to replace', ''));
        for (const [index, file] of matches.entries()) {
          choice.append(new Option((index + 1) + '. ' + file.filename, file.id));
        }
        button.textContent = matches.length && (!placement || placement.value || extension === 'pdf')
          ? label.replace('Upload', 'Replace') : label;
        button.title = matches.length === 1 ? matches[0].filename : '';
      }
      if (extension === 'pxf' && placement) placement.addEventListener('change', () => {
        feedback.textContent = '';
        updateTarget();
      });
      updateTarget();
      button.type = 'button';
      button.addEventListener('click', () => {
        if (loading) return;
        if (extension === 'pxf' && placement && !placement.value) {
          feedback.textContent = 'Choose a PXF placement first.';
          placement.focus();
          return;
        }
        if (!choice.hidden && !choice.value) {
          feedback.textContent = 'Choose the ' + type + ' to replace first.';
          choice.focus();
          return;
        }
        input.click();
      });
      input.addEventListener('change', async () => {
        const file = input.files[0];
        input.value = '';
        if (!file || loading) return;
        if (!file.name.toLowerCase().endsWith('.' + extension) || !file.size || file.size > 4 * 1024 * 1024) {
          feedback.textContent = 'Choose a non-empty ' + extension.toUpperCase() + ' file up to 4 MB.';
          return;
        }
        const replaceId = matches.length === 1 ? matches[0].id : choice.value || null;
        const target = extension === 'pxf' ? placement?.value || line.placements[0] : undefined;
        loading = true;
        refresh.disabled = true;
        setUploadBusy(true);
        feedback.textContent = 'Saving to Good Game…';
        try {
          const data = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result.split(',')[1]);
            reader.onerror = reject;
            reader.readAsDataURL(file);
          });
          const response = await fetch(apiPath + '/files', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ orderKey: order.orderKey, lineId: line.lineId,
              filename: file.name, placement: target, replaceId, storage, data }),
          });
          const result = await response.json();
          if (response.status !== 201 || !result.id) {
            feedback.textContent = result.error || 'Upload failed. Refresh and try again.';
            return;
          }
        } catch {
          feedback.textContent = 'Could not confirm the upload. Refresh to check before retrying.';
          return;
        } finally {
          loading = false;
          refresh.disabled = false;
          setUploadBusy(false);
        }
        feedback.textContent = storage === 'product' ? 'Saved to GG product.' : 'Saved to this order line.';
        await load({ orderKey: order.orderKey, lineId: line.lineId, message: feedback.textContent });
      });
      panel.insertBefore(choice, panel.querySelector('button'));
      panel.append(input, button);
    }
    if (line.productStorageAvailable) addPicker('pxf', 'Upload PXF');
    addPicker('pdf', line.productStorageAvailable ? 'Upload Runsheet PDF' : 'Upload Runsheet PDF · This line only');
    panel.append(feedback);
    return panel;
  }

  function setUploadBusy(busy) {
    for (const control of grid.querySelectorAll('.gg-embroidery-uploads button, .gg-embroidery-uploads select')) {
      control.disabled = busy;
    }
  }

  function renderCard(order, line, saved, completed = false) {
    const card = element('article', 'gg-embroidery-card');
    const missing = line.placements.length > 1
      ? line.placements.filter(placement => !line.files.some(file => file.placement === placement))
      : (line.files.length ? [] : [line.placements[0]]);
    card.classList.toggle('gg-embroidery-review', missing.length > 0);
    card.setAttribute('aria-label', `${missing.length ? 'DST needed' : 'DST ready'}: ${line.title}`);

    const orderNumber = element('span', 'gg-embroidery-order', String(order.orderNumber || order.orderKey));
    const title = element('h2', '', line.title);
    title.title = line.title;
    const meta = [line.variant, line.placements.map(placementLabel).join(', '), `Qty ${line.quantity}`]
      .filter(Boolean).join(' · ');
    const summary = element('div', 'gg-embroidery-summary');
    const detail = element('p', '', meta);
    detail.title = meta;
    summary.append(title, detail);

    const previews = element('div', 'gg-embroidery-previews');
    for (const preview of line.previews) {
      const url = new URL(preview.url);
      if (url.origin !== 'https://res.cloudinary.com') continue;
      const image = element('img');
      image.src = url.href;
      image.referrerPolicy = 'no-referrer';
      image.loading = 'lazy';
      image.alt = preview.placement ? `Embroidery preview: ${placementLabel(preview.placement)}` : 'Embroidery preview';
      const figure = element('figure');
      figure.append(image);
      previews.append(figure);
    }
    if (!previews.children.length) previews.append(element('span', '', 'No preview'));

    const actions = element('div', 'gg-embroidery-actions');
    const query = new URLSearchParams({ orderKey: order.orderKey, lineId: line.lineId });
    if (completed) query.set('view', 'completed');
    const runsheets = line.runsheets || [];
    const viewRunsheet = element('button', 'gg-embroidery-download gg-embroidery-runsheet', 'View Runsheet');
    viewRunsheet.type = 'button';
    viewRunsheet.disabled = !runsheets.length;
    viewRunsheet.addEventListener('click', () => openRunsheet(runsheets, query));
    actions.append(fileButton(line.files, 'dst', query), fileButton(line.sourceFiles || [], 'pxf', query), viewRunsheet);
    const heading = element('div', 'gg-embroidery-card-heading');
    heading.append(orderNumber);
    card.append(heading, summary, previews, actions);
    if (!completed && order.attachmentAllowed) {
      const uploads = uploadControls(order, line);
      if (saved?.orderKey === order.orderKey && saved.lineId === line.lineId) {
        uploads.querySelector('[role=status]').textContent = saved.message;
      }
      card.append(uploads);
    }
    if (missing.length) {
      const positions = missing.filter(Boolean).map(placementLabel);
      const needed = positions.length && line.placements.length > 1
        ? `DST needed · ${positions.join(', ')}` : 'DST needed';
      heading.append(element('span', 'gg-embroidery-missing', needed));
    }
    return card;
  }

  const historyPanel = page.querySelector('.gg-embroidery-history');
  const historyGrid = historyPanel.querySelector('.gg-embroidery-grid');
  const historyStatus = historyPanel.querySelector('[role=status]');
  const newer = historyPanel.querySelector('[data-newer]');
  const older = historyPanel.querySelector('[data-older]');
  let offset = 0;
  let historyRequest = 0;

  async function loadHistory(next = offset) {
    const request = ++historyRequest;
    newer.disabled = older.disabled = true;
    historyStatus.textContent = 'Loading completed jobs…';
    historyGrid.replaceChildren();
    try {
      const response = await fetch(apiPath + '?view=completed&offset=' + next, { cache: 'no-store' });
      if (!response.ok) throw new Error('History unavailable');
      const { rows, hasMore } = await response.json();
      if (request !== historyRequest) return;
      const cards = rows.flatMap(order => order.embroidery.map(line => renderCard(order, line, null, true)));
      historyGrid.replaceChildren(...cards);
      offset = next;
      older.disabled = !hasMore;
      newer.disabled = offset === 0;
      historyStatus.textContent = 'Page ' + (offset / 100 + 1) + ' · ' +
        (cards.length ? cards.length + (cards.length === 1 ? ' job' : ' jobs') : 'No embroidery jobs on this page');
    } catch {
      if (request === historyRequest) historyStatus.textContent = 'Could not load completed jobs. Select Refresh to retry.';
    }
  }

  historyPanel.addEventListener('toggle', () => {
    if (historyPanel.open) loadHistory();
  });
  newer.addEventListener('click', () => loadHistory(offset - 100));
  older.addEventListener('click', () => loadHistory(offset + 100));

  async function load(saved) {
    if (loading) return;
    loading = true;
    if (historyPanel.open) loadHistory();
    refresh.disabled = true;
    setUploadBusy(true);
    status.textContent = grid.childElementCount ? 'Refreshing embroidery jobs…' : 'Loading embroidery jobs…';
    status.hidden = false;
    try {
      const response = await fetch(apiPath, { cache: 'no-store' });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) grid.replaceChildren();
        throw new Error('Queue unavailable');
      }
      const { rows } = await response.json();
      const cards = rows.flatMap(order => order.embroidery.map(line => renderCard(order, line, saved)));
      grid.replaceChildren(...cards);
      status.textContent = cards.length ? '' : 'No embroidery jobs awaiting production.';
      status.hidden = cards.length > 0;
    } catch {
      status.textContent = grid.childElementCount
        ? 'Could not refresh. Showing the last checked embroidery jobs.'
        : 'Could not load embroidery jobs. Select Refresh to retry.';
    } finally {
      loading = false;
      refresh.disabled = false;
      setUploadBusy(false);
    }
  }

  refresh.addEventListener('click', load);
  window.loadGoodGameEmbroidery = load;
})();
