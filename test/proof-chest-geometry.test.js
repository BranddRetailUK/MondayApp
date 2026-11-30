const test=require('node:test');
const assert=require('node:assert/strict');
const {gunzipSync}=require('node:zlib');
const {automaticGarmentProfile}=require('../src/services/proofArtwork');
const {fitsRegion,placementFor,prepareBrief}=require('../src/services/proofLayout');
const {chestGeometry}=require('../src/services/proofChestGeometry');
const fixtures=require('./fixtures/proof-chest-silhouettes.json').samples;
const asset={width:100.1,height:20.9};
function garment(f,product={},view='front'){
 const mask=gunzipSync(Buffer.from(f.maskGzip,'base64'));
 const base={width:f.width,height:f.height,mask,torsoMask:mask,confident:true};
 return {...base,...automaticGarmentProfile({name:f.name,...product},base,view),view,sourceHash:'fixture'};
}
const mark=extra=>({position:'left breast',widthMm:100.1,placementVersion:2,...extra});
test('all seven corrected silhouettes improve without product-code rules or the accidental resize',()=>{
 for(const f of fixtures){
  const g=garment(f),old=placementFor(mark({placementVersion:undefined}),asset,g),next=placementFor(mark(),asset,g);
  assert.deepEqual(placementFor(mark({placementVersion:3}),asset,g),next,f.label+' retains the approved anchor');
  assert.deepEqual(placementFor(mark({placementVersion:4}),asset,g),next,f.label+' keeps the chest anchor');
  assert.ok(Math.abs(old.x-f.originalX)<1e-9,f.label+' original reproduction');
  assert.ok(Math.abs(next.x-f.manual.x)<.025,f.label+' chest panel');
  assert.ok(Math.hypot(next.x-f.manual.x,next.y-f.manual.y)<Math.hypot(old.x-f.manual.x,old.y-f.manual.y)*.45,f.label+' improves overall position');
  assert.equal(next.width,old.width);assert.equal(next.height,old.height);assert.equal(next.size.width,100.1);
  if(/polo/i.test(f.name))assert.equal(next.y,old.y,'retain good polo height');
  const renamed=garment(f,{code:'UNSEEN-STYLE'});
  assert.deepEqual(placementFor(mark(),asset,renamed),next);
  const right=placementFor(mark({position:'right breast'}),asset,g);
  assert.ok(Math.abs((right.x+next.x)/2-(g.breastGeometry.body.left+g.breastGeometry.body.width/2))<1e-9);
 }
});
test('new geometry leaves manual, calibrated, offsets, other views and positions unchanged',()=>{
 for(const f of fixtures){
  const g=garment(f);
  for(const extra of [{placement:{x:.67,y:.24},manualScale:{view:'front',sourceHash:'fixture',widthPerMm:.0017}}, {anchor:'collar',offsetYmm:70}, {offsetXmm:5}, {position:'back'}, {position:'front'}, {position:'right sleeve'}]){
   assert.deepEqual(placementFor(mark(extra),asset,g),placementFor(mark({...extra,placementVersion:undefined}),asset,g));
  }
  for(const calibration of [{referenceMm:550,start:{x:0,y:.5},end:{x:1,y:.5}}, {regions:{'left breast':{x:.65,y:.2,left:.5,top:.1,width:.4,height:.4}}}])
   assert.deepEqual(placementFor(mark(),asset,g,calibration),placementFor(mark({placementVersion:undefined}),asset,g,calibration));
  assert.equal(garment(f,{measurements:{flatChestWidthMm:550}}).breastGeometry,null);
  for(const view of ['back','left','right'])assert.equal(garment(f,{},view).breastGeometry,null);
  for(const code of ['RX700','YK102','KK350'])assert.equal(garment(f,{code}).breastGeometry,null);
 }
});
test('uncertain, compact and fragmented silhouettes retain the fallback',()=>{
 const g=garment(fixtures[0]);
 assert.equal(chestGeometry({...g,confident:false},'front'),null);
 assert.equal(chestGeometry({...g,mask:new Uint8Array(g.width*g.height).fill(1),torsoMask:null},'front'),null);
 assert.equal(chestGeometry({...g,mask:new Uint8Array(g.width*g.height),torsoMask:null},'front'),null);
});
test('placement version persists and retained proofs are never silently migrated',()=>{
 const brief=extra=>({...extra,products:[{name:'Polo',decorations:[{position:'left breast',widthMm:100.1}]}]});
 const fresh=prepareBrief(brief({}));assert.equal(fresh.products[0].decorations[0].placementVersion,4);
 for(const extra of [{proofDesignId:'saved'},{testProofId:'test'}])assert.equal(prepareBrief(brief(extra)).products[0].decorations[0].placementVersion,undefined);
 const manual=brief({});manual.products[0].decorations[0].placement={x:.65,y:.25};assert.equal(prepareBrief(manual).products[0].decorations[0].placementVersion,undefined);
 fresh.proofDesignId='saved';assert.equal(prepareBrief(fresh).products[0].decorations[0].placementVersion,4);
 for(const version of [2,3]){
  fresh.products[0].decorations[0].placementVersion=version;
  assert.equal(prepareBrief(fresh).products[0].decorations[0].placementVersion,version);
 }
});

test('reviewed anchors adjust only the named positions on the matching photos',()=>{
 const cases=[
  {code:'JC011',name:'T-shirt',view:'front',hash:'a71ff8b00a9c742c07afc42dcbf79c7f58ac669e29c3eb2603a9934c8fa69dc3',position:'left breast',width:100,centreY:.253},
  {code:'180M',name:'T-shirt',view:'front',hash:'2b724119d3f549fa81dbe1f2dd91a6cb21325481f86f674c1c09c08aceb4deee',position:'right breast',width:80,centreY:.261},
  {code:'RS88',name:'Padded bodywarmer',view:'back',hash:'e90f40915df2d75a072774ac976fa78379f05e246b11003f7fdbc3bed6042483',position:'back',width:270,x:.489,top:.349},
  {code:'K986',name:'Training shorts',view:'front',hash:'d99c7afc294ab474dc625c377b42f59f5fb5c7c901cff4432f8e5331d54319cd',position:'right leg',width:100,x:.202,centreY:.303},
 ];
 for(const {code,name,view,hash,position,width,x,top,centreY} of cases){
  const base={width:320,height:640,confident:true,mask:new Uint8Array(320*640).fill(1),view,sourceHash:hash};
  const product={code,name};
  const g={...base,...automaticGarmentProfile(product,base,view)};
  const d={position,widthMm:width,placementVersion:3,scaleVersion:4};
  const art={width:100,height:53.5};
  const previous=placementFor({...d,placementVersion:2},art,g);
  const next=placementFor(d,art,g);
  assert.deepEqual(placementFor({...d,placementVersion:4},art,g),next,code);
  assert.ok(fitsRegion(next),code);
  assert.equal(next.x,x ?? previous.x,code);
  assert.ok(Math.abs(next.y-(top ?? (centreY-next.height/2)))<1e-9,code);
  assert.equal(next.width,previous.width,code);
  assert.equal(next.height,previous.height,code);
  for(const changed of [{...base,sourceHash:'different'},{...base,confident:false}]){
   const other={...changed,...automaticGarmentProfile(product,changed,view)};
   assert.equal(other.reviewedPlacements,undefined,code);
   assert.deepEqual(placementFor(d,art,other),placementFor({...d,placementVersion:2},art,other),code);
  }
  assert.equal(automaticGarmentProfile({...product,code:'OTHER'},base,view).reviewedPlacements,undefined,code);
  assert.equal(automaticGarmentProfile(product,base,view==='front'?'back':'front').reviewedPlacements,undefined,code);
  assert.equal(automaticGarmentProfile({...product,measurements:{flatChestWidthMm:550}},base,view).reviewedPlacements,undefined,code);
  for(const override of [{placement:{x:.53,y:.30}},{offsetYmm:5}]){
   assert.deepEqual(placementFor({...d,...override},art,g),placementFor({...d,...override,placementVersion:2},art,g),code);
  }
  const measurement={referenceMm:550,start:{x:.04,y:.5},end:{x:.95,y:.5}};
  assert.deepEqual(placementFor(d,art,g,measurement),placementFor({...d,placementVersion:2},art,g,measurement),code);
  const tooWide={...d,widthMm:1100};
  assert.deepEqual(placementFor(tooWide,art,g),placementFor({...tooWide,placementVersion:2},art,g),code);
 }
});

test('fresh medium crew-back prints follow the visible neckline where the silhouette supports them',()=>{
 const base={width:500,height:700,confident:true,view:'back'};
 const mask=new Uint8Array(base.width*base.height);
 for(let y=14;y<base.height;y++){
  const halfSpan=y<100?Math.min(210,65+(y-14)*2):150;
  mask.fill(1,y*base.width+250-halfSpan,y*base.width+250+halfSpan);
 }
 base.mask=mask;
 const p={code:'EXAMPLE',name:'Crew neck sweatshirt'};
 const g={...base,...automaticGarmentProfile(p,base,'back')};
 const d={position:'back',widthMm:'240',placementVersion:4,scaleVersion:4};
 const art={width:240,height:155};
 const previous=placementFor({...d,placementVersion:3},art,g);
 const next=placementFor(d,art,g);
 assert.ok(Math.abs(next.y-.174)<1e-9);
 assert.equal(next.x,previous.x);
 assert.equal(next.width,previous.width);
 assert.equal(next.height,previous.height);
 for(const widthMm of ['100','360']){
  assert.deepEqual(placementFor({...d,widthMm},art,g),placementFor({...d,widthMm,placementVersion:3},art,g));
 }
 for(const product of [{name:'Hooded sweatshirt'},{name:'Zip sweatshirt'},{name:'Polo shirt'},{...p,measurements:{flatChestWidthMm:550}}]){
  const garment={...base,...automaticGarmentProfile(product,base,'back')};
  assert.deepEqual(placementFor(d,art,garment),placementFor({...d,placementVersion:3},art,garment),product.name);
 }
 for(const override of [{placement:{x:.52,y:.24}},{offsetYmm:'15'}]){
  assert.deepEqual(placementFor({...d,...override},art,g),placementFor({...d,...override,placementVersion:3},art,g));
 }
 const poorUpperPanel=mask.slice();
 for(let y=100;y<140;y++)poorUpperPanel.fill(0,y*base.width+150,y*base.width+350);
 const awkward={...g,mask:poorUpperPanel};
 assert.deepEqual(placementFor(d,art,awkward),placementFor({...d,placementVersion:3},art,awkward));
});
