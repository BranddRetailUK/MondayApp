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

  function renderCard(order, line) {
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
    const runsheets = line.runsheets || [];
    const viewRunsheet = element('button', 'gg-embroidery-download gg-embroidery-runsheet', 'View Runsheet');
    viewRunsheet.type = 'button';
    viewRunsheet.disabled = !runsheets.length;
    viewRunsheet.addEventListener('click', () => openRunsheet(runsheets, query));
    actions.append(fileButton(line.files, 'dst', query), fileButton(line.sourceFiles || [], 'pxf', query), viewRunsheet);
    card.append(orderNumber, summary, previews, actions);
    if (missing.length) {
      const positions = missing.filter(Boolean).map(placementLabel);
      const needed = positions.length && line.placements.length > 1
        ? `DST needed · ${positions.join(', ')}` : 'DST needed';
      card.append(element('span', 'gg-embroidery-missing', needed));
    }
    return card;
  }

  async function load() {
    if (loading) return;
    loading = true;
    refresh.disabled = true;
    status.textContent = grid.childElementCount ? 'Refreshing embroidery jobs…' : 'Loading embroidery jobs…';
    status.hidden = false;
    try {
      const response = await fetch(apiPath, { cache: 'no-store' });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) grid.replaceChildren();
        throw new Error('Queue unavailable');
      }
      const { rows } = await response.json();
      const cards = rows.flatMap(order => order.embroidery.map(line => renderCard(order, line)));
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
    }
  }

  refresh.addEventListener('click', load);
  window.loadGoodGameEmbroidery = load;
})();
