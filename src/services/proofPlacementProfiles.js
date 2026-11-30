// Approximate visual anchors measured from the supplied placement references.
// Fractions refer to the visible garment, including its collar/hood. These are
// placement guides, not physical calibration or inferred production dimensions.
// AC Solutions: RX350, AFP2, LV290, LV370, SS8, 03824 (all six pages).
// Opal, Rons March and AT&T: small breast, full chest/back and side sleeves.
const PROFILES = {
  tee: { sideSleeveAcross: 0.46, neckRight: 0.62, breastCentre: 0.26, sleeveCentre: 0.32, hoodClearance: 0 },
  polo: { neckRight: 0.62, breastCentre: 0.275, sleeveCentre: 0.35, hoodClearance: 0 },
  sweatshirt: { neckRight: 0.62, breastCentre: 0.275, sleeveCentre: 0.335, hoodClearance: 0 },
  fleece: { neckRight: 0.66, breastCentre: 0.295, sleeveCentre: 0.345, hoodClearance: 0 },
  hoodie: { neckRight: 0.60, breastCentre: 0.345, sleeveCentre: 0.37, hoodClearance: 0.13 },
  hoodedOuterwear: { neckRight: 0.62, breastCentre: 0.395, sleeveCentre: 0.415, hoodClearance: 0.18 },
  outerwear: { neckRight: 0.66, breastCentre: 0.295, sleeveCentre: 0.345, hoodClearance: 0 },
};
const STYLE_PROFILES = {
  GD57: 'hoodie', GD57B: 'hoodie', GD057: 'hoodie', GD057B: 'hoodie',
  RX350: 'hoodie', AFP2: 'hoodedOuterwear', LV290: 'tee',
  LV370: 'polo', SS8: 'sweatshirt', '03824': 'fleece',
};
// Reviewed placement coordinates are tied to the exact garment photograph.
// A different crop, colourway or generated view must use its regular anchors.
const REVIEWED_PHOTO_PLACEMENTS = {
  JC011: {
    front: {
      sourceHash: 'a71ff8b00a9c742c07afc42dcbf79c7f58ac669e29c3eb2603a9934c8fa69dc3',
      positions: {'left breast': {centreY: .253}, 'right breast': {centreY: .253}},
    },
  },
  '180M': {
    front: {
      sourceHash: '2b724119d3f549fa81dbe1f2dd91a6cb21325481f86f674c1c09c08aceb4deee',
      positions: {'left breast': {centreY: .261}, 'right breast': {centreY: .261}},
    },
  },
  RS88: {
    back: {
      sourceHash: 'e90f40915df2d75a072774ac976fa78379f05e246b11003f7fdbc3bed6042483',
      positions: {back: {x: .489, top: .349}},
    },
  },
  K986: {
    front: {
      sourceHash: 'd99c7afc294ab474dc625c377b42f59f5fb5c7c901cff4432f8e5331d54319cd',
      positions: {'right leg': {x: .202, centreY: .303}},
    },
  },
};

function reviewedPhotoPlacements(product, view, sourceHash) {
  const code = String(product.code || '').trim().toUpperCase();
  const photo = REVIEWED_PHOTO_PLACEMENTS[code]?.[view];
  return photo && photo.sourceHash === sourceHash ? photo.positions : undefined;
}

function garmentSizeProfile(product = {}) {
  const code = String(product.code || '').toUpperCase().replace(/^([A-Z]+)0+(?=\d)/,'$1');
  const names = `${product.name || ''} ${product.requestedName || ''} ${product.visual?.name || ''} ${product.visual?.gender || ''}`;
  const child = code === 'GD57B' || /\b(?:kids?|children|child(?:ren)?['’]?s?|juniors?|youth|boys?|girls?|toddlers?|infants?|bab(?:y|ies))\b/i.test(names);
  // Representative child garment dimensions are 20% smaller, not print dimensions.
  return {sizeCategory:child ? 'child' : 'adult', garmentScale:child ? 0.8 : 1};
}

function placementProfile(product = {}) {
  const armband = require('./proofArmband').armbandProfile(product);
  if(armband)return armband;
  const headwear = require('./proofHeadwear').headwearKind(product);
  if(headwear)return {family:'headwear',kind:headwear};
  const code = String(product.code || '').trim().toUpperCase();
  const name = `${product.name || ''} ${product.requestedName || ''} ${product.visual?.name || ''}`.toLowerCase();
  if (/\bshorts\b/.test(name)) return {family:'shorts'};
  const outer = /jacket|coat|padded|softshell|parka|bodywarmer|gilet/.test(name);
  const hood = /hood/.test(name);
  const family = STYLE_PROFILES[code] || (hood && outer ? 'hoodedOuterwear'
    : hood ? 'hoodie' : /fleece/.test(name) ? 'fleece'
    : /polo/.test(name) ? 'polo' : /sweatshirt|sweat shirt|sweat|crewneck/.test(name) ? 'sweatshirt'
    : outer ? 'outerwear' : 'tee');
  // Gildan's supplied hoodie images have a deeper hood/neck opening.
  const breast = /^GD0?57B?$/.test(code) ? {breastCentre:0.40} : {};
  if (family==='hoodie' && garmentSizeProfile(product).sizeCategory==='adult') Object.assign(breast,{neckRight:0.62,sideSleeveCentre:0.37});
  // Placement anchors are independent of physical artwork scale.
  if (family==='hoodie') {
    breast.breastCentre=(breast.breastCentre ?? PROFILES.hoodie.breastCentre)+0.02;
  }
  if (/bodywarmer|gilet/.test(name)) breast.neckRight=0.70;
  // RX700 reference: keep front marks below the V opening and all marks above
  // the first reflective band. These are indicative, style-specific guides.
  const hiVis = code === 'RX700' ? {
    breastCentre: .40, breastPanelFraction: .18, backTop: .11,
    printableRegions: {
      'right breast': {x:.34,y:.40,left:.20,top:.32,width:.26,height:.14},
      'left breast': {x:.66,y:.40,left:.54,top:.32,width:.26,height:.14},
      back: {x:.5,y:.11,left:.21,top:.08,width:.58,height:.37},
    },
  } : code === 'YK102' ? {
    fixedBreastAnchors: true,
    printableRegions: {
      'left breast': {x:.635,y:.29,left:.52,top:.25,width:.23,height:.11},
    },
  } : {};
  // Approved Oxford references expose wider chest panels than tees.
  const oxford = /^(?:KK|K)0?3(?:50|60)$/.test(code) ? {breastPanelFraction: .28} : {};
  const crewBackClearance = family==='tee' && /\b(?:t[- ]?shirt|tee|(?:cool|performance|pro) t)\b/.test(name)
    ? .145 : family==='sweatshirt' && !/zip|polo/.test(name) ? .154 : undefined;
  return { family, ...PROFILES[family], ...breast, ...oxford, ...hiVis, crewBackClearance };
}


function automaticTop(position, view, height, profile = PROFILES.tee) {
  if (profile.family==='armband') return profile.printableRegions.front.y-height/2;
  if (/breast/.test(position)) return (profile.fixedBreastAnchors && profile.printableRegions?.[position] ? profile.printableRegions[position].y : profile.breastCentre) - height / 2;
  if (/sleeve/.test(position)) {
    const centre = ['left', 'right'].includes(view) ? (profile.sideSleeveCentre ?? 0.335) : profile.sleeveCentre;
    return centre - height / 2;
  }
  if (position === 'front') return 0.20 + profile.hoodClearance;
  if (position === 'back') {
    if (profile.backTop != null) return profile.backTop;
    // Large/tall back compositions start nearer the neckline; a small back
    // wordmark sits lower. Preserve artwork size and keep a usable hem margin.
    const top = Math.max(0.10, 0.20 - Math.max(0, height - 0.30) * 0.20);
    return top + profile.hoodClearance;
  }
  if (position === 'upper back') return 0.18 + profile.hoodClearance;
  return null; // Nape and hem retain their existing explicit region defaults.
}

module.exports = { placementProfile, automaticTop, garmentSizeProfile, reviewedPhotoPlacements };
