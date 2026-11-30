// Deterministic brief resolution and geometry. All coordinates refer to the
// visible garment bounds, not the supplier photograph's surrounding canvas.
const { randomUUID } = require('node:crypto');
const { automaticTop, garmentSizeProfile, placementProfile } = require('./proofPlacementProfiles');
const SHORTS_POSITIONS = ['left leg', 'right leg', 'bottom left leg', 'bottom right leg'];
const SHORTS_OPTIONS = SHORTS_POSITIONS.map((value,i)=>({value,label:['Left','Right','Bottom left','Bottom right'][i]}));
function positionOptions(product) { const family=placementProfile(product).family; return family==='armband' ? ['front'] : family === 'shorts' ? SHORTS_OPTIONS : POSITIONS.filter(p=>!SHORTS_POSITIONS.includes(p)); }
const POSITIONS = ['left breast', 'right breast', 'front', 'back', 'upper back', 'nape', 'left sleeve', 'right sleeve', 'left hem', 'right hem', ...SHORTS_POSITIONS];
const ALIASES = { 'left':'left leg', 'right':'right leg', 'bottom left':'bottom left leg', 'bottom right':'bottom right leg', 'left pocket':'left leg', 'right pocket':'right leg', 'bottom of left leg':'bottom left leg', 'bottom of right leg':'bottom right leg', 'front cuff':'front', 'front turn-up':'front', 'front turn up':'front', 'cuff':'front', 'turn up':'front', 'turn-up':'front', lb: 'left breast', rb: 'right breast', ls: 'left sleeve', rs: 'right sleeve', 'left chest': 'left breast', 'right chest': 'right breast', chest: 'front', 'centre chest': 'front', 'center chest': 'front', 'full chest': 'front', 'front chest': 'front', 'centre front': 'front', 'center front': 'front', 'full front': 'front', 'centre back': 'back', 'center back': 'back', 'full back': 'back', rear: 'back', 'back neck': 'nape' };
function normalise(value) { return String(value || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim(); }
function positionName(value, product) {
  const text = normalise(value);
  if (/^(?:left|right) pocket$/.test(text)) {
    const family = placementProfile(product).family;
    if (family === 'shorts') return text.replace('pocket', 'leg');
    const name = `${product?.name || ''} ${product?.requestedName || ''} ${product?.visual?.name || ''}`;
    if (/\b(?:waistcoat|vest|jacket|coat|shirt|polo|hoodie|sweatshirt|fleece|bodywarmer|gilet)\b/i.test(name)) return text.replace('pocket', 'breast');
    return text; // Unknown garment: retain the request for position review.
  }
  if (/^(?:left|right|bottom left|bottom right)$/.test(text) && placementProfile(product).family !== 'shorts') return text;
  return ALIASES[text] || text;
}
function dimension(value, { signed = false } = {}) {
  if (value === '' || value == null) return null;
  const match = String(value).trim().match(/^(-?\d+(?:\.\d+)?)\s*(mm|cm|inches|inch|in|")?$/i);
  if (!match) throw new Error(`Invalid dimension "${value}". Use a number with mm, cm or inches.`);
  const result = Number(match[1]) * (/^cm$/i.test(match[2]) ? 10 : /^(in|inch|inches|")$/i.test(match[2]) ? 25.4 : 1);
  if (!Number.isFinite(result) || (signed ? Math.abs(result) > 3000 : result <= 0 || result > 3000)) throw new Error('Dimensions must be positive and no greater than 3000 mm.');
  return result;
}

function dimensionsInText(value) {
  const text = String(value || '');
  const found = { width: [], height: [] };
  const unit = '(mm|millimetres?|millimeters?|cm|centimetres?|centimeters?|inches|inch|in|\")';
  const convert = (n, u) => Number(n) * (/^c/i.test(u) ? 10 : /^(in|\")/i.test(u) ? 25.4 : 1);
  const pair = new RegExp('(\\d+(?:\\.\\d+)?)\\s*' + unit + '?\\s*[x×]\\s*(\\d+(?:\\.\\d+)?)\\s*' + unit, 'gi');
  let rest = text.replace(pair, (_all, w, wu, h, hu) => { found.width.push(convert(w, wu || hu)); found.height.push(convert(h, hu)); return ''; });
  rest = rest.replace(new RegExp('\\b(width|height)\\s*[:=]?\\s*(\\d+(?:\\.\\d+)?)\\s*' + unit, 'gi'), (_all, axis, n, u) => {
    found[axis.toLowerCase()].push(convert(n, u)); return '';
  });
  rest = rest.replace(new RegExp('(\\d+(?:\\.\\d+)?)\\s*' + unit + '\\s*(wide|width|high|height|tall)\\b', 'gi'), (_all, n, u, axis) => {
    found[/^(wide|width)$/i.test(axis) ? 'width' : 'height'].push(convert(n, u)); return '';
  });
  // Unlabelled dimensions are intentionally not guessed (could be an offset).
  return found;
}

function textClauses(text) {
  const positions = [...POSITIONS, ...Object.keys(ALIASES)].sort((a,b) => b.length-a.length).join('|');
  return String(text || '').split(/[;\r\n]+/).flatMap(line => {
    const matches = [...line.matchAll(new RegExp('\\b(?:' + positions + ')\\b', 'gi'))];
    if (!matches.length) return [line.trim()].filter(Boolean);
    const prefix=line.slice(0,matches[0].index);
    return matches.map((match,i) => prefix+line.slice(match.index,matches[i+1]?.index ?? line.length).trim());
  });
}

function mentionsPosition(text, position, product) {
  const names = [...POSITIONS, ...Object.keys(ALIASES)].sort((a,b) => b.length-a.length).join('|');
  return [...String(text || '').matchAll(new RegExp('\\b(?:' + names + ')\\b', 'gi'))].some(match => positionName(match[0], product) === position);
}

function recoverDimensions(decoration, input = {}, product = {}, products = []) {
  if(decoration.dimensionSource==='user-confirmed')return;
  const assigned = (input.artworks || []).find(a => a.id && a.id === decoration.artworkId);
  const position = positionName(decoration.position, product);
  let scoped = textClauses([input.requestText,input.specialInstructions].filter(Boolean).join('\n')).filter(clause => {
    if (!mentionsPosition(clause, position, product)) return false;
    // Never recover another product's numbers into this product's decoration.
    const canonical=code=>String(code||'').toUpperCase().replace(/^([A-Z]+)0+(?=\d)/,'$1');
    const tokens=[...clause.matchAll(/\b[A-Z]*\d[A-Z0-9-]*\b/gi)].map(m=>canonical(m[0]));
    const codes = products.filter(p => p.code && tokens.includes(canonical(p.code)));
    return !codes.length || codes.some(p => canonical(p.code) === canonical(product.code));
  });
  const childClause=c=>/\b(kids?|children|child|youth|junior)\b/i.test(c);
  const canonicalCode=value=>String(value||'').toUpperCase().replace(/^([A-Z]+)0+(?=\d)/,'$1');
  const thisProduct=c=>[...c.matchAll(/\b[A-Z]+\d[A-Z0-9]*\b/gi)].some(m=>canonicalCode(m[0])===canonicalCode(product.code));
  scoped=scoped.filter(c=>!childClause(c) || garmentSizeProfile(product).sizeCategory==='child');
  const specific=scoped.filter(c=>thisProduct(c) || childClause(c));
  if(specific.some(c=>{const d=dimensionsInText(c);return d.width.length || d.height.length;})) scoped=specific;
  const assignedClauses=textClauses(assigned?.notes);
  const scopedNotes=assignedClauses.filter(clause=>mentionsPosition(clause, position, product));
  const notesHavePositions=assignedClauses.some(clause=>[...POSITIONS,...Object.keys(ALIASES)].some(p=>new RegExp('\\b'+p+'\\b','i').test(clause)));
  const sourceTexts = [...(notesHavePositions?scopedNotes:[assigned?.notes]), ...scoped];
  // The model may estimate the other axis from a thumbnail. Only user text can
  // authorize a second dimension; geometry must derive it from visible artwork.
  if(input.repairOnly && decoration.placement)return;
  if (input.enforceSuppliedAxis && !decoration.placement) {
    const suppliedAxes=['width','height'].map(axis=>[...new Set(sourceTexts.flatMap(t=>dimensionsInText(t)[axis]))]);
    const axis=suppliedAxes[0].length===1&&!suppliedAxes[1].length?'width':suppliedAxes[1].length===1&&!suppliedAxes[0].length?'height':null;
    if(input.repairOnly && !axis)return;
    if(axis) {
      const value=suppliedAxes[axis==='width'?0:1][0];
      const current=dimension(decoration[`${axis}Mm`]);
      if(input.repairOnly && (current==null || Math.abs(current-value)>=.001))return;
      // Preserve manual size changes; only repair dimensions matching the source.
      if(current==null || Math.abs(current-value)<.001)decoration[axis==='width'?'heightMm':'widthMm']='';
    }
  }
  const texts = input.enforceSuppliedAxis ? sourceTexts : [decoration.notes, ...sourceTexts];
  const issues = [];
  for (const axis of ['width','height']) {
    const field = `${axis}Mm`;
    const supplied = texts.flatMap(t => dimensionsInText(t)[axis]);
    const explicit = dimension(decoration[field]);
    const candidates = [...new Set([...supplied, ...(explicit == null ? [] : [explicit])].map(n => Math.round(n * 1000)/1000))];
    if (candidates.length > 1) issues.push(`Conflicting ${axis}s (${candidates.join(', ')} mm). Set the intended ${axis} in the review.`);
    if (explicit != null) decoration[field] = String(explicit);
    if (explicit == null && candidates.length === 1) decoration[field] = String(candidates[0]);
  }
  decoration.dimensionIssues = issues;
}

function resolveDecorations(brief, product) {
  const exceptions = product.decorations || [];
  const overridden = new Set(exceptions.map(d => positionName(d.position, product)));
  return [...(brief.sharedDecorations || []).filter(d => !overridden.has(positionName(d.position, product))), ...exceptions].filter(d => !d.omit);
}

function findArtwork(decoration, artworks) {
  if (decoration.artworkId) return artworks.find(a => a.id === decoration.artworkId) || null;
  const name = normalise(decoration.artwork).replace(/\.[a-z0-9]+$/, '');
  const exact = artworks.filter(a => normalise(a.file?.originalname || a.fileName).replace(/\.[a-z0-9]+$/, '') === name);
  // Only exact identity is a safe legacy migration. Position similarity is not identity.
  return exact.length === 1 ? exact[0] : null;
}

function recoverProductCodes(brief, input = {}) {
  const source=String(input.requestText || '');
  for(const product of brief.products || []) {
    const supplied=String(product.code || '').trim();
    if(/^[a-z0-9-]{2,24}$/i.test(supplied)) { product.code=supplied.toUpperCase(); continue; }
    // Recover only literal style tokens present in both the product name and
    // the supplied request. Never infer a code from a brand or garment type.
    const candidates=[...`${supplied} ${product.name || ''}`.matchAll(/\b([a-z]{1,6}\d[a-z0-9-]*|\d{4,8})\b/gi)]
      .map(match=>match[1].toUpperCase()).filter(code=>new RegExp('\\b'+code+'\\b','i').test(source));
    const unique=[...new Set(candidates)];
    product.code=unique.length===1 ? unique[0] : '';
  }
  return brief;
}

// Migrate historical inherited child dimensions; never scale preview artwork.
function applyChildBreastSize(d, product, input = {}, inherited = false) {
  delete d.childPreviewScale;
  if (garmentSizeProfile(product).sizeCategory !== 'child' || !/breast/.test(positionName(d.position)) || d.placement) return;
  const assigned=(input.artworks || []).find(a=>a.id===d.artworkId);
  const noteDimensions=dimensionsInText(assigned?.notes);
  if(noteDimensions.width.length || noteDimensions.height.length)return;
  const clauses=textClauses([input.requestText,input.specialInstructions].filter(Boolean).join('\n')).filter(c=>mentionsPosition(c,positionName(d.position, product),product));
  const canonical=value=>String(value||'').toUpperCase().replace(/^([A-Z]+)0+(?=\d)/,'$1');
  const explicit=clauses.filter(c=>/\b(kids?|children|child|youth|junior)\b/i.test(c) || [...c.matchAll(/\b[A-Z]+\d[A-Z0-9]*\b/gi)].some(m=>canonical(m[0])===canonical(product.code)));
  if(explicit.some(c=>{const dims=dimensionsInText(c);return dims.width.length || dims.height.length;}))return;
  const shared=clauses.filter(c=>/\b(all|every|each)\s+(?:the\s+)?(?:garments?|products?|items?)\b/i.test(c));
  if(!inherited && !shared.some(c=>dimensionsInText(c).width.includes(100)))return;
  if(d.childSizeAdjustment?.inheritedWidthMm===100 && dimension(d.widthMm)===80) {
    d.widthMm='100'; delete d.childSizeAdjustment;
  }
}

// Recognise explicit page instructions, not mentions like "one logo per sleeve".
function artworkPageRequest(request) {
  const numbered = /^(\d+|two|three|four|separate) versions?[\s,:—–-]+(?:one|1) (?:per|for each) (?:uploaded )?(?:artwork|logo|design file)\b/i;
  const perFile = /^(?:one|1) (?:version|proof|page|sheet) (?:per|for each) (?:uploaded )?(?:artwork|logo|design file)\b/i;
  for (const clause of String(request || '').split(/[\n.!?;]/)) {
    const line = clause.trim().replace(/^(?:please )?(?:create|make|produce)\s+/i,'');
    if (perFile.test(line)) return {count:null};
    const count = line.match(numbered)?.[1]?.toLowerCase();
    if (count) return {count:count === 'separate' ? null : ({two:2,three:3,four:4})[count] ?? Number(count)};
  }
  return null;
}

// Recover a merged group on fresh briefs only when the position and every
// assigned upload are unambiguous. Saved placements keep their existing sheets.
function separateArtworkVersions(brief, input) {
  if (brief.products.length !== 1 || brief.proofDesignId || brief.testProofId || brief.sharedDecorations?.length) return;
  const intent = artworkPageRequest([input.requestText,input.specialInstructions].filter(Boolean).join('\n'));
  const uploads = input.artworks || [];
  if (!intent || (intent.count !== null && intent.count !== uploads.length)) return;
  const product = brief.products[0], marks = product.decorations || [];
  const ids = new Set(uploads.map(a => a.id));
  if (product.personalisation || product.quantity || product.calibrations || marks.length < 2 || marks.length > 20) return;
  if (marks.length !== uploads.length || ids.size !== uploads.length || new Set(marks.map(d => d.artworkId)).size !== marks.length) return;
  const position = positionName(marks[0].position, product), view = marks[0].view || 'auto';
  if (!position || marks.some(d => !d.artworkId || !ids.has(d.artworkId) || d.text || d.omit || d.placement || d.manualScale ||
      (d.view || 'auto') !== view || positionName(d.position, product) !== position)) return;
  brief.products = marks.map(d => ({...structuredClone(product), instanceId:randomUUID(), decorations:[d]}));
}

function prepareBrief(brief, input = {}) {
  if (!Array.isArray(brief?.products) || !brief.products.length || brief.products.length > 20) throw new Error('A proof needs 1-20 products.');
  separateArtworkVersions(brief,input);
  brief.products.forEach((product, pi) => {
    product.decorations = resolveDecorations(brief, product).map((original, di) => {
      const d = JSON.parse(JSON.stringify(original));
      const savedManual=d.placement || d.manualScale || (d.anchor && d.anchor!=='region') || Number(d.offsetXmm) || Number(d.offsetYmm) || Object.values(product.calibrations || {}).some(c=>c.regions?.[positionName(d.position)]);
      if(!savedManual)d.scaleVersion=4;
      // Apply new placement rules only to fresh briefs. Retained automatic
      // geometry stays tied to the version that produced the proof.
      if(!savedManual && d.placementVersion == null && !brief.proofDesignId && !brief.testProofId)d.placementVersion=4;
      d.id = d.id || `product-${pi}-decoration-${di}`;
      d.position = positionName(d.position, product);
      d.method = d.method || product.method || brief.method || '';
      const artwork = findArtwork(d, input.artworks || []);
      if (artwork) {
        d.artworkId = artwork.id;
        // A supplied logo may contain lettering; it is not a request to typeset it.
        if(!/\.(ttf|otf)$/i.test(artwork.fileName || artwork.file?.originalname || ''))d.text='';
      }
      applyChildBreastSize(d,product,input,(brief.sharedDecorations || []).includes(original));
      recoverDimensions(d, {...input,enforceSuppliedAxis:true}, product, brief.products);
      applyChildBreastSize(d,product,input,(brief.sharedDecorations || []).includes(original));
      if(d.widthMm || d.heightMm)d.sizeTbc=false;
      require('./proofDstSize').applyNativeSize(d,artwork);
      return d;
    });
    if (product.decorations.length > 6) throw new Error(`${product.code || 'Product'} has more than six decorations.`);
  });
  brief.sharedDecorations = [];
  brief.questions = brief.products.flatMap(product => product.decorations.filter(d => !d.widthMm && !d.heightMm && d.sizeTbc!==true).map(d => ({id:d.id,question:`What width or height should ${d.artwork || d.position} at ${d.position} on ${product.code || product.name} be?`})));
  return brief;
}

// Resolve a canvas drag once per submitted generation. Placement previews may
// reopen a draft and must keep both choices available until regeneration.
function applyPendingResizes(brief) {
  for (const product of brief.products) {
    for (const mark of product.decorations || []) {
      const resize = mark.pendingResize;
      if (!resize) continue;
      if (brief.keepPrintDimensions !== true) {
        const width = dimension(resize.widthMm);
        if (!width || !Number.isFinite(resize.previousVisualScale) || resize.previousVisualScale <= 0 || resize.previousVisualScale > 30000) {
          throw new Error('The pending artwork resize is invalid. Reopen the proof and resize the artwork again.');
        }
        mark.widthMm = width;
        mark.heightMm = '';
        mark.dimensionIssues = [];
        mark.dimensionSource = 'user-confirmed';
        mark.visualScale = resize.previousVisualScale;
      }
      delete mark.pendingResize;
    }
  }
}

function repairRetainedDimensions(brief, source) {
  if(!source?.request)return;
  for(const product of brief.products || [])for(const d of product.decorations || []) {
    applyChildBreastSize(d,product,{requestText:source.request,specialInstructions:source.instructions});
    recoverDimensions(d,{requestText:source.request,specialInstructions:source.instructions,enforceSuppliedAxis:true,repairOnly:true},product,brief.products);
    applyChildBreastSize(d,product,{requestText:source.request,specialInstructions:source.instructions});
  }
}

function preferredView(d, views) {
  const position = positionName(d.position);
  const expected = /back|nape/.test(position) ? 'back' : position === 'left sleeve' ? 'left' : position === 'right sleeve' ? 'right' : 'front';
  const requested = d.view && d.view !== 'auto' ? d.view : expected;
  if (!['front','back','left','right'].includes(requested)) throw new Error('Select a front, back, left or right view.');
  if (views.some(v => v.view === requested)) return requested;
  // A front-facing sleeve may be used only when the relevant side is unavailable.
  if ((!d.view || d.view === 'auto') && /sleeve/.test(position) && views.some(v => v.view === 'front')) return 'front';
  return requested;
}

// Estimated regions for an upright top. A saved template/calibration supersedes these.
// x/y = artwork centre horizontally and top edge vertically; regions are safe boxes.
function regionFor(position, view, profile) {
  const p = positionName(position);
  if (profile?.printableRegions?.[p]) return {...profile.printableRegions[p]};
  if (profile?.family==='armband') return null;
  if (profile?.family==='shorts') {
    const leg = {'left hem':'bottom left leg','right hem':'bottom right leg'}[p] || p;
    if (!SHORTS_POSITIONS.includes(leg)) return null;
    const imageRight = leg.includes('left') !== (view==='back');
    return {x:imageRight ? .75 : .25,y:.25,left:imageRight ? .52 : .02,top:.12,width:.46,height:.85};
  }
  if (/sleeve/.test(p) && ['left','right'].includes(view)) return { x:.5,y:.30, left:.22,top:.16,width:.56,height:.43 };
  const presets = {
    'left breast': [.62,.25,.46,.12,.38,.40], 'right breast': [.38,.25,.16,.12,.38,.40],
    front: [.5,.20,.26,.12,.48,.76], back: [.5,.20,.24,.08,.52,.82],
    'upper back': [.5,.18,.24,.1,.52,.48], nape: [.5,.11,.35,.05,.3,.22],
    'left sleeve': [.87,.31,.75,.16,.24,.38], 'right sleeve': [.13,.31,.01,.16,.24,.38],
    'left hem': [.66,.8,.52,.68,.24,.25], 'right hem': [.34,.8,.24,.68,.24,.25],
  };
  const values = presets[p];
  if (!values) return null;
  const [x,y,left,top,width,height] = values;
  return {x,y,left,top,width,height};
}

function artworkSize(d, aspect) {
  let width = dimension(d.widthMm), height = dimension(d.heightMm);
  const confirmed = width != null || height != null;
  if (width && height && Math.abs(width / height / aspect - 1) > .025) throw new Error('Width and height conflict with the visible artwork proportions. Set one dimension or supply matching artwork.');
  if (!width && !height) width = 80;
  if (!width) width = height * aspect;
  if (!height) height = width / aspect;
  return {width,height,confirmed};
}

function placementFor(d, asset, garment, calibration = {}) {
  const position = positionName(d.position);
  const custom = calibration.regions?.[position];
  if(garment.headwear && !garment.headwearRegion && !(custom && calibration.referenceMm))throw new Error('Headwear requires a reviewed front template or a measured custom decoration region. Regenerate to prepare the garment view.');
  if(garment.headwearRegion && (position!=='front' || garment.view!=='front'))throw new Error('This headwear template supports front decoration only.');
  let region = custom || garment.headwearRegion || regionFor(position, garment.view, garment.placementProfile);
  // Automatic body prints use the detected torso's safe width, not a box
  // proportional to the sleeve-inclusive photograph. Never change custom/manual regions.
  if(!garment.placementProfile?.printableRegions?.[position] && garment.torsoRegion && !custom && !d.placement && !calibration.referenceMm && (!d.anchor || d.anchor==='region') && !Number(d.offsetXmm) && !Number(d.offsetYmm) && ['front','back','upper back'].includes(position))region={...region,...garment.torsoRegion};
  if(!garment.placementProfile?.printableRegions?.[position] && garment.chestPanels?.[position] && !custom && !d.placement && !calibration.referenceMm && (!d.anchor || d.anchor==='region') && !Number(d.offsetXmm) && !Number(d.offsetYmm))region={...region,...garment.chestPanels[position]};
  if (!region) throw new Error(`Unsupported position "${d.position}". Choose a supported position or define its printable region.`);
  for (const key of ['x','y','left','top','width','height']) if (!Number.isFinite(region[key]) || region[key] < 0 || region[key] > 1) throw new Error('Printable region coordinates must be between 0 and 1.');
  if (region.width <= 0 || region.height <= 0 || region.left+region.width>1.001 || region.top+region.height>1.001) throw new Error('Printable region must fit inside the garment.');
  const size = artworkSize(d, asset.width / asset.height);
  const armband=garment.placementProfile?.family==='armband';
  let pxPerMm = garment.estimatedPxPerMm || (armband ? null : garment.width / 700);
  let calibrated = false;
  if (calibration.referenceMm !== '' && calibration.referenceMm != null) {
    const mm = dimension(calibration.referenceMm);
    const a = calibration.start, b = calibration.end;
    if (![a?.x,a?.y,b?.x,b?.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) throw new Error('Select both calibration reference points on the garment.');
    const distance = Math.hypot((b.x-a.x)*garment.width,(b.y-a.y)*garment.height);
    if (distance < 5) throw new Error('Calibration reference points are too close together.');
    pxPerMm = distance/mm; calibrated = true;
  }
  const manual = d.placement || custom || (d.anchor && d.anchor !== 'region') || Number(d.offsetXmm) || Number(d.offsetYmm);
  if (!calibrated && manual) {
    const snapshot=d.manualScale;
    if(snapshot){
      if(snapshot.sourceHash!==garment.sourceHash || snapshot.view!==garment.view)throw new Error('Manual artwork scale belongs to a different garment image. Restore that view before regenerating.');
      if(!Number.isFinite(snapshot.widthPerMm) || snapshot.widthPerMm<=0 || snapshot.widthPerMm>1)throw new Error('Invalid saved manual artwork scale.');
      pxPerMm=snapshot.widthPerMm*garment.width;
    } else if(d.scaleVersion===2) pxPerMm=garment.unrefinedPxPerMm || pxPerMm;
    else if(d.scaleVersion===3) pxPerMm=garment.referencePxPerMm || pxPerMm;
    else if(d.scaleVersion!==4) pxPerMm=garment.legacyPxPerMm || pxPerMm;
  }
  if(armband && !pxPerMm)throw new Error('Armband scale needs review: supply an image calibration or a reviewed front photo with a known band depth.');
  const visualScale = d.visualScale ?? 1;
  if (!Number.isFinite(visualScale) || visualScale <= 0 || visualScale > 30000) throw new Error('Invalid visual artwork scale.');
  pxPerMm *= visualScale;
  const width = size.width * pxPerMm / garment.width;
  const height = size.height * pxPerMm / garment.height;
  const explicit = d.placement != null;
  if (explicit && ![d.placement.x,d.placement.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) throw new Error('Placement coordinates must be between 0 and 1.');
  let x = explicit ? d.placement.x : region.x;
  let y = explicit ? d.placement.y : region.y;
  if (!explicit && !custom && (!d.anchor || d.anchor === 'region')) {
    y = garment.headwearRegion ? region.y-height/2 : automaticTop(position, garment.view, height, garment.placementProfile) ?? y;
    if(garment.placementProfile?.family==='shorts'){
      const bottom=/bottom|hem/.test(position);
      const imageRight=position.includes('left') !== (garment.view==='back');
      x=bottom ? (imageRight ? .95-width/2 : .05+width/2) : (imageRight ? .75 : .25);
      y=bottom ? .92-height : .25-height/2;
    }
    if(/breast/.test(position) && !(garment.placementProfile?.fixedBreastAnchors && garment.placementProfile.printableRegions?.[position])){
      const edge=calibration.neckRight || garment.landmarks?.neckRight;
      const right=edge?.x ?? garment.placementProfile?.neckRight;
      if(Number.isFinite(right))x=position==='left breast'?right:1-right;
      const breastGeometry=d.placementVersion>=2 ? garment.breastGeometry : null;
      const bodyAnchor=(breastGeometry || garment.landmarks)?.[position==='left breast'?'leftBreast':'rightBreast'];
      if(!calibrated && !manual && Number.isFinite(bodyAnchor?.x)){
        x=bodyAnchor.x;
        const centre=breastGeometry?.breastCentre;
        const established=garment.placementProfile?.breastCentre;
        // Small differences are photographic noise. Bound larger corrections
        // to the accepted family guide; unknown/ambiguous shoulders fall back.
        // Collared/placket garments retain their established chest height:
        // their silhouette cannot identify the bottom of the placket.
        if(['tee','hoodie'].includes(garment.placementProfile?.family) && Number.isFinite(centre) && Number.isFinite(established) && Math.abs(centre-established)>.025 && Math.abs(centre-established)<=.10)y=centre-height/2;
        // Keep enlarged breast artwork on its own half of the torso, with a
        // small shared centre-line clearance (also protects zipped garments).
        const body=breastGeometry?.body || garment.torsoRegion;
        if(body){const centre=body.left+body.width/2,clearance=body.width*.02;
          x=position==='left breast'?Math.max(x,centre+clearance+width/2):Math.min(x,centre-clearance-width/2);
        }
      }
    }
    const reviewed = d.placementVersion >= 3 && !manual && !calibrated
      ? garment.reviewedPlacements?.[position] : null;
    if (reviewed) {
      const reviewedX = reviewed.x ?? x;
      const reviewedY = reviewed.centreY == null ? reviewed.top : reviewed.centreY - height / 2;
      if (fitsRegion({x:reviewedX,y:reviewedY,width,height,region})) {
        x = reviewedX;
        y = reviewedY;
      }
    }
    if (d.placementVersion >= 4 && position === 'back' && !reviewed && !manual && !calibrated &&
        garment.crewBackTop < y && height >= .18 && height <= .25) {
      const candidate = {x,y:garment.crewBackTop,width,height,region};
      if (fitsRegion(candidate) && require('./proofArtwork').coverage(garment,candidate) >= .96) y = candidate.y;
    }
  }
  if (!explicit && d.anchor && d.anchor !== 'region') {
    const landmark = calibration[d.anchor] || garment.landmarks?.[d.anchor];
    if (!['collar','hem'].includes(d.anchor) || !landmark || ![landmark.x,landmark.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) throw new Error(`Mark the ${d.anchor} landmark before applying this offset.`);
    x = landmark.x; y = landmark.y;
  }
  const offsetX = dimension(d.offsetXmm, {signed:true}) || 0;
  const offsetY = dimension(d.offsetYmm, {signed:true}) || 0;
  // Automatic proofs honour offsets against the labelled estimated scale. A
  // measured template makes these exact; the estimate never becomes calibration.
  x += offsetX * pxPerMm / garment.width;
  y += offsetY * pxPerMm / garment.height;
  return {x,y,width,height,size,region,calibrated,explicit,visualScale};
}

function fitsRegion(p) {
  return p.x-p.width/2 >= p.region.left-.001 && p.x+p.width/2 <= p.region.left+p.region.width+.001 && p.y >= p.region.top-.001 && p.y+p.height <= p.region.top+p.region.height+.001;
}
module.exports = {POSITIONS,SHORTS_POSITIONS,positionOptions,positionName,dimension,dimensionsInText,textClauses,recoverDimensions,resolveDecorations,findArtwork,recoverProductCodes,artworkPageRequest,prepareBrief,applyPendingResizes,repairRetainedDimensions,preferredView,regionFor,artworkSize,placementFor,fitsRegion};
