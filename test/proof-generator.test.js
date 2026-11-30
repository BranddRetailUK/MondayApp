const test=require('node:test');
const assert=require('node:assert/strict');
const sharp=require('sharp');
const {PDFDocument,rgb}=require('pdf-lib');
const layout=require('../src/services/proofLayout');
const artwork=require('../src/services/proofArtwork');
const {buildProof}=require('../src/services/proofPdfGenerator');
const {selectPencarrieVisual}=require('../src/services/proofProductVisuals');
const {createRouter}=require('../src/routes/proof-generator');
const express=require('express');

function mark(overrides={}){return {id:'mark',artworkId:'art',artwork:'logo.png',position:'left breast',widthMm:'100',heightMm:'',printColours:[],threadColours:[],...overrides};}
function brief(decorations=[mark()]){return {customer:'Local test',reference:'TEST',jobTitle:'Placement regression',sharedDecorations:[],products:[{code:'TEST',name:'Test shirt',colour:'Navy',decorations,visual:{matched:true,source:'PenCarrie',views:['front','back','left','right'].map(view=>({view,url:`https://www.pencarrie.com/storage/test-${view}.png`}))}}]};}
async function artFile({width=200,height=100,padding=0}={}){
 const buffer=await sharp({create:{width:width+padding*2,height:height+padding*2,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).composite([{input:await sharp({create:{width,height,channels:4,background:'#ef3324'}}).png().toBuffer(),left:padding,top:padding}]).png().toBuffer();
 return {id:'art',file:{originalname:'logo.png',buffer},backgroundMode:'auto'};
}
async function garmentBytes(colour='#263953'){
 return sharp(Buffer.from(`<svg width="700" height="850"><path fill="${colour}" d="M200 60 L290 30 Q350 100 410 30 L500 60 L680 160 L630 340 L530 290 L530 800 L170 800 L170 290 L70 340 L20 160 Z"/></svg>`)).png().toBuffer();
}
async function fixtureFetch(){const bytes=await garmentBytes();return async()=>({ok:true,arrayBuffer:async()=>bytes});}

test('normalises all audited aliases without guessing unknown positions',()=>{
 assert.equal(layout.positionName('RB'),'right breast');assert.equal(layout.positionName('LS'),'left sleeve');assert.equal(layout.positionName('back neck'),'nape');assert.equal(layout.regionFor('ankle','front'),null);
});
test('unit conversion and signed offsets are validated',()=>{
 assert.equal(layout.dimension('10 cm'),100);assert.equal(layout.dimension('2 in'),50.8);assert.equal(layout.dimension('-3 cm',{signed:true}),-30);
 for(const value of ['0','-1','Infinity','100 px','100 wide','3001'])assert.throws(()=>layout.dimension(value));
});
test('extracts dimensions by axis and never mistakes height or offsets for width',()=>{
 assert.deepEqual(layout.dimensionsInText('50 mm high, 100 mm wide'),{width:[100],height:[50]});
 assert.deepEqual(layout.dimensionsInText('30 mm below collar'),{width:[],height:[]});
 assert.deepEqual(layout.dimensionsInText('10 x 5 cm'),{width:[100],height:[50]});
 assert.deepEqual(layout.dimensionsInText('width: 4 inches height: 2 in'),{width:[101.6],height:[50.8]});
});
test('same-line positions recover their own sizes',()=>{
 const input={requestText:'Left breast 100 mm wide; right sleeve 80 mm wide'};
 const left=mark({widthMm:''}),right=mark({position:'right sleeve',widthMm:''});
 layout.recoverDimensions(left,input);layout.recoverDimensions(right,input);
 assert.equal(left.widthMm,'100');assert.equal(right.widthMm,'80');
});
test('conflicts are retained for review rather than first-match wins',()=>{
 const d=mark({notes:'80 mm wide'});layout.recoverDimensions(d,{});assert.match(d.dimensionIssues[0],/Conflicting widths/);
});
test('height-only sizing preserves actual proportions',()=>{
 const size=layout.artworkSize(mark({widthMm:'',heightMm:'40'}),2);assert.equal(size.width,80);assert.equal(size.height,40);
 assert.throws(()=>layout.artworkSize(mark({widthMm:'100',heightMm:'100'}),2),/proportions/);
});
test('large and tall artwork have no silent width or height caps',()=>{
 const g={width:700,height:850,view:'front'};const a={width:100,height:400};
 const p=layout.placementFor(mark(),a,g);assert.equal(p.width*700,100);assert.equal(p.height*850,400);assert.equal(p.size.width,100);
 const p2=layout.placementFor(mark({widthMm:'300'}),a,g);assert.ok(Math.abs(p2.width/p.width-3)<1e-9);
 assert.equal(layout.fitsRegion(p2),false);
});
test('calibration sets scale and landmarks apply signed physical offsets',()=>{
 const g={width:700,height:850,view:'front'},a={width:200,height:100};
 const c={start:{x:0,y:.5},end:{x:1,y:.5},referenceMm:'350',collar:{x:.5,y:.1}};
 const p=layout.placementFor(mark({anchor:'collar',offsetYmm:'30',offsetXmm:'-10'}),a,g,c);
 assert.equal(p.width*700,200);assert.equal(p.calibrated,true);assert.ok(Math.abs(p.y-(.1+60/850))<1e-8);assert.equal(p.x,.5-20/700);
 const estimated=layout.placementFor(mark({offsetYmm:'30'}),a,g);assert.equal(estimated.calibrated,false);assert.ok(estimated.y>.23);
});
test('ambiguous uploads do not depend on order and explicit ids are authoritative',()=>{
 const files=[{id:'a',fileName:'alpha.png',assignment:'left breast'},{id:'b',fileName:'beta.png',assignment:'left breast'}];
 assert.equal(layout.findArtwork(mark({artworkId:'',artwork:'crest'}),files),null);
 assert.equal(layout.findArtwork(mark({artworkId:'',artwork:'crest'}),files.reverse()),null);
 assert.equal(layout.findArtwork(mark({artworkId:'b'}),files).id,'b');
 assert.equal(layout.findArtwork(mark({artworkId:'missing'}),files),null);
});
test('product exceptions replace shared positions and allow explicit removal',()=>{
 const b=brief([mark({position:'LB',method:'Print',widthMm:'75'})]);b.sharedDecorations=[mark({method:'Embroidery'})];
 assert.equal(layout.resolveDecorations(b,b.products[0]).length,1);assert.equal(layout.resolveDecorations(b,b.products[0])[0].widthMm,'75');
 b.products[0].decorations[0].omit=true;assert.equal(layout.resolveDecorations(b,b.products[0]).length,0);
});
test('back and side views are selected independently and both supplier sides survive',()=>{
 const views=brief().products[0].visual.views;
 assert.equal(layout.preferredView(mark({position:'nape'}),views),'back');assert.equal(layout.preferredView(mark({position:'RS'}),views),'right');
 assert.equal(layout.preferredView(mark({position:'right sleeve'}),[{view:'front'}]),'front');
 const v=selectPencarrieVisual({brandcolour_details:[{id:1,name:'Navy'}],assets:['LEFT','RIGHT','BACK','FRONT'].map(type=>({brandColour:1,type:`IMAGE/${type}`,paths:{ProductCarouselMain:`/storage/${type}`}}))},'Navy');
 assert.equal(v.views.length,4);
});
test('transparent artwork padding does not change visible size',async()=>{
 const pdf=await PDFDocument.create();const a=await artwork.prepareArtwork(pdf,await artFile({padding:120}));assert.equal(a.width,200);assert.equal(a.height,100);
});
test('PDF visible bounds preserve vectors and ignore empty artboards',async()=>{
 const src=await PDFDocument.create();src.addPage([400,400]).drawRectangle({x:100,y:150,width:200,height:100,color:rgb(1,0,0)});
 const dest=await PDFDocument.create();const a=await artwork.prepareArtwork(dest,{file:{buffer:Buffer.from(await src.save())}});assert.equal(a.kind,'page');assert.equal(a.width,200);assert.equal(a.height,100);
});
test('multiple PDF pages are rejected rather than silently taking the first',async()=>{
 const src=await PDFDocument.create();src.addPage();src.addPage();
 const bytes=Buffer.from(await src.save());const dest=await PDFDocument.create();await assert.rejects(()=>artwork.prepareArtwork(dest,{file:{buffer:bytes}}),/one artwork per PDF/);
});
test('white garments on transparency have a usable mask',async()=>{
 const garment=await artwork.analyseGarment(await garmentBytes('#ffffff'));assert.equal(garment.confident,true);assert.ok(garment.mask.some(v=>v===1));assert.ok(garment.mask.some(v=>v===0));
});
test('side scale follows full garment height rather than treating depth as flat chest width',async()=>{
 const front=await artwork.analyseGarment(await garmentBytes());
 Object.assign(front,artwork.automaticGarmentProfile({name:'Hoodie'},front,'front'));
 const side={...front,width:Math.floor(front.width/2)};
 // Keep a valid side mask while narrowing the silhouette's width.
 side.mask=new Uint8Array(side.width*side.height).fill(1);
 const profile=artwork.automaticGarmentProfile({name:'Hoodie'},side,'right',front);
 assert.equal(profile.estimatedPxPerMm,front.estimatedPxPerMm);
 const resized={...side,height:side.height*2,mask:new Uint8Array(side.width*side.height*2).fill(1)};
 assert.equal(artwork.automaticGarmentProfile({name:'Hoodie'},resized,'right',front).estimatedPxPerMm,front.estimatedPxPerMm*2);
});
test('sleeve fitting never changes size and does not override manual positions',async()=>{
 const g=await artwork.analyseGarment(await garmentBytes());g.view='front';const p=layout.placementFor(mark({position:'RS',widthMm:'50'}),{width:200,height:100},g);
 const fitted=artwork.fitSleeve(g,p);assert.equal(fitted.width,p.width);assert.equal(fitted.height,p.height);
 const explicit={...p,explicit:true};assert.equal(artwork.fitSleeve(g,explicit),explicit);
});
test('front and back share one product sheet while keeping separate placement geometry',async()=>{
 const b=brief([mark(),mark({id:'back',position:'back',widthMm:'250'})]);
 const out=await buildProof(b,[await artFile({padding:100})],{fetchImpl:await fixtureFetch(),strict:true});
 assert.equal((await PDFDocument.load(out.bytes)).getPageCount(),1);assert.deepEqual(out.pages.map(p=>p.view),['front','back']);
 assert.equal(out.documents.length,1);assert.equal((await PDFDocument.load(out.documents[0].bytes)).getPageCount(),1);
 assert.equal(out.pages[1].placements[0].size.width,250);assert.equal(out.issues.some(i=>i.blocking),false);
});
test('each product gets one sheet and its own PDF, and the combined PDF preserves product order',async()=>{
 const b=brief([mark(),mark({id:'back',position:'back',widthMm:'250'}),mark({id:'sleeve',position:'right sleeve',widthMm:'50'})]);
 b.products.push({...structuredClone(b.products[0]),code:'SECOND',colour:'Red'});
 const out=await buildProof(b,[await artFile()],{fetchImpl:await fixtureFetch()});
 assert.equal((await PDFDocument.load(out.bytes)).getPageCount(),2);
 assert.deepEqual(out.documents.map(d=>d.code),['TEST','SECOND']);
 assert.deepEqual(out.pages.map(p=>p.pdfPageIndex),[0,0,0,1,1,1]);
 for(const document of out.documents){assert.equal((await PDFDocument.load(document.bytes)).getPageCount(),1);assert.equal(document.fileName,'TEST - Local test - Placement regression - PROOF.pdf');}

});
test('missing artwork, unsupported positions and oversize regions block final output',async()=>{
 const fetchImpl=await fixtureFetch();const files=[await artFile()];
 for(const d of [mark({artworkId:'unknown'}),mark({position:'ankle'}),mark({widthMm:'1000'})]){
  const out=await buildProof(brief([d]),files,{fetchImpl});assert.ok(out.issues.some(i=>i.blocking));
  await assert.rejects(()=>buildProof(brief([d]),files,{fetchImpl,strict:true}));
 }
});
test('stale image calibrations cannot be used',async()=>{
 const b=brief();b.products[0].calibrations={front:{sourceHash:'old',referenceMm:100,start:{x:0,y:0},end:{x:1,y:0}}};
 const out=await buildProof(b,[await artFile()],{fetchImpl:await fixtureFetch()});assert.ok(out.issues.some(i=>i.blocking&&/different supplier image/.test(i.message)));
});
test('route authorisation protects parse, preview and create',async()=>{
 const app=express();app.use(express.json());app.use('/api/proof-generator',createRouter());
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 try{const url=`http://127.0.0.1:${server.address().port}/api/proof-generator`;
  for(const route of ['parse','preview','create']){const res=await fetch(`${url}/${route}`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});assert.equal(res.status,401);}
 }finally{await new Promise(resolve=>server.close(resolve));}
});
test('preview route returns issues and PDF without production writes',async()=>{
 const app=express();app.use(express.json());const fetchImpl=await fixtureFetch();
 app.use('/api/proof-generator',createRouter({requireProduction:false,enrich:async b=>b,generateViews:(b,o)=>require('../src/services/proofGeneratedViews').ensureGeneratedViews(b,{...o,download:()=>garmentBytes()}),build:(b,a,o)=>buildProof(b,a,{...o,fetchImpl})}));
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 try{
  const file=await artFile();const form=new FormData();form.append('brief',JSON.stringify(brief()));form.append('artworkDetails',JSON.stringify([{id:'art'}]));form.append('artworks',new Blob([file.file.buffer],{type:'image/png'}),'logo.png');
  const res=await fetch(`http://127.0.0.1:${server.address().port}/api/proof-generator/preview`,{method:'POST',body:form});assert.equal(res.status,200);const body=await res.json();assert.equal(body.pages.length,1);assert.equal(Buffer.from(body.pdf,'base64').subarray(0,4).toString(),'%PDF');
 }finally{await new Promise(resolve=>server.close(resolve));}
});


test('automatic placement uses garment landmarks without operator input',async()=>{
 const g=await artwork.analyseGarment(await garmentBytes());g.view='front';Object.assign(g,artwork.automaticGarmentProfile({name:'T-shirt'},g,'front'));
 assert.ok(g.estimatedPxPerMm>0);assert.ok(g.landmarks.collar.y<.2);
 const p=layout.placementFor(mark({anchor:'collar',offsetYmm:'30'}),{width:200,height:100},g);
 assert.equal(p.calibrated,false);assert.ok(p.y>g.landmarks.collar.y);

});
test('recovery scopes artwork notes, garment codes and compound positions',()=>{
 const input={requestText:'AA1 left breast 100 mm wide; BB2 left breast 80 mm wide',artworks:[{id:'art',notes:'left breast 100 mm wide; back 250 mm wide'}]};
 const d=mark({widthMm:''});layout.recoverDimensions(d,input,{code:'AA1'},[{code:'AA1'},{code:'BB2'}]);assert.equal(d.widthMm,'100');assert.deepEqual(d.dimensionIssues,[]);
 const back=mark({position:'upper back',widthMm:''});layout.recoverDimensions(back,{requestText:'upper back 200 mm wide'});assert.equal(back.widthMm,'200');
});
test('automatic white margins are cropped and keep mode preserves the full canvas',async()=>{
 const bytes=await sharp({create:{width:100,height:100,channels:4,background:'#fff'}}).composite([{input:await sharp({create:{width:40,height:20,channels:4,background:'#222'}}).png().toBuffer(),left:30,top:40}]).png().toBuffer();
 const pdf=await PDFDocument.create();
 const clean=await artwork.prepareArtwork(pdf,{file:{buffer:bytes},backgroundMode:'auto'});assert.equal(clean.width,40);assert.equal(clean.height,20);assert.equal(clean.warnings.length,0);
 const keep=await artwork.prepareArtwork(pdf,{file:{buffer:bytes},backgroundMode:'keep'});assert.equal(keep.width,100);assert.equal(keep.height,100);
});
test('rotated PDFs retain the intended visible aspect ratio',async()=>{
 const {degrees}=require('pdf-lib');const src=await PDFDocument.create();const page=src.addPage([400,400]);page.drawRectangle({x:100,y:150,width:200,height:100,color:rgb(1,0,0)});page.setRotation(degrees(90));
 const dest=await PDFDocument.create();const asset=await artwork.prepareArtwork(dest,{file:{buffer:Buffer.from(await src.save())}});assert.equal(asset.width/asset.height,.5);assert.ok(asset.warnings.some(w=>/rasterised/.test(w)));
});
test('an explicit manual position is not moved by automatic anchors or sleeve fitting',async()=>{
 const g=await artwork.analyseGarment(await garmentBytes());g.view='front';
 const p=layout.placementFor(mark({position:'right sleeve',placement:{x:.2,y:.24}}),{width:200,height:100},g);
 assert.equal(p.x,.2);assert.equal(p.y,.24);assert.equal(artwork.fitSleeve(g,p),p);
});
test('unknown upload IDs and overlapping decorations cannot produce final proofs',async()=>{
 const files=[await artFile()];const fetchImpl=await fixtureFetch();
 await assert.rejects(()=>buildProof(brief(),[{...files[0],id:''}],{fetchImpl,strict:true}),/unique ID/);
 await assert.rejects(()=>buildProof(brief([mark(),mark({id:'second'})]),files,{fetchImpl,strict:true}),/overlap/);
});
test('literal garment codes survive an incomplete model extraction without guessing brands',()=>{
 const b={products:[{code:'',name:'RX350 hoodie'},{code:'',name:'Brand hoodie'},{code:'',name:'03824 fleece'},{code:'',name:'AA1 or BB2'}]};
 layout.recoverProductCodes(b,{requestText:'RX350 hoodie, Navy; 03824 fleece; AA1 or BB2'});
 assert.equal(b.products[0].code,'RX350');assert.equal(b.products[1].code,'');assert.equal(b.products[2].code,'03824');assert.equal(b.products[3].code,'');
});

test('automatic vertical anchors match the supplied reference proofs',()=>{
 const {placementProfile,automaticTop}=require('../src/services/proofPlacementProfiles');
 const refs=require('./fixtures/proof-placement-references.json');
 for(const sample of [...refs.smallMarks,...refs.compositions]){
  const h=sample.garmentY[1]-sample.garmentY[0];
  const artworkHeight=(sample.artworkY[1]-sample.artworkY[0])/h;
  const hoodieBreast=placementProfile(sample).family==='hoodie' && /breast/.test(sample.position);
  const expected=(sample.artworkY[0]-sample.garmentY[0])/h+(hoodieBreast?.02:0);
  const actual=automaticTop(sample.position,sample.view||'front',artworkHeight,placementProfile(sample));
  assert.ok(Math.abs(actual-expected)<=sample.tolerance,`${sample.source} ${sample.position}: ${actual} vs ${expected}`);
 }
});
test('breast logo centres stay aligned across artwork shapes and garment types',()=>{
 const {placementProfile}=require('../src/services/proofPlacementProfiles');
 const g={view:'front',width:700,height:850,placementProfile:placementProfile({code:'RX350'})};
 const wide=layout.placementFor(mark(),{width:200,height:50},g);
 const square=layout.placementFor(mark(),{width:100,height:100},g);
 assert.ok(Math.abs((wide.y+wide.height/2)-(square.y+square.height/2))<1e-10);
 assert.equal(wide.x,g.placementProfile.neckRight);assert.equal(square.x,wide.x);
 const manual=layout.placementFor(mark({placement:{x:.65,y:.23}}),{width:200,height:50},g);
 assert.equal(manual.y,.23);
 const custom=layout.placementFor(mark(),{width:200,height:50},g,{regions:{'left breast':{...layout.regionFor('left breast','front'),y:.25}}});
 assert.equal(custom.y,.25);
});
test('sleeve edge fitting cannot undo the reference height with a large upward move',async()=>{
 const {placementProfile}=require('../src/services/proofPlacementProfiles');
 const g=await artwork.analyseGarment(await garmentBytes());g.view='front';g.placementProfile=placementProfile({code:'RX350'});
 const p=layout.placementFor(mark({position:'right sleeve',widthMm:'50'}),{width:200,height:50},g);
 const fitted=artwork.fitSleeve(g,p);assert.equal(fitted.y,p.y);assert.equal(fitted.height,p.height);
});

test('descriptive or ambiguous model code fields cannot break supplier lookup',()=>{
 const b={products:[{code:'RX350 hoodie',name:'Hoodie'},{code:'rx350',name:'Hoodie'},{code:'AA1 or BB2',name:'Shirt'},{code:'RX350 hoodie',name:'Hoodie'}]};
 layout.recoverProductCodes(b,{requestText:'RX350 hoodie and AA1 or BB2'});
 assert.equal(b.products[0].code,'RX350');assert.equal(b.products[1].code,'RX350');assert.equal(b.products[2].code,'');
 const absent={products:[{code:'ZZ999 hoodie',name:'Hoodie'}]};layout.recoverProductCodes(absent,{requestText:'A navy hoodie'});assert.equal(absent.products[0].code,'');
});
test('supplier outage is one cause, not cascading colour and view errors',async()=>{
 const b=brief([mark(),mark({id:'back',position:'back',widthMm:'250'})]);
 b.products[0].visual={matched:false,views:[],lookupIssue:'supplier_unavailable'};
 const out=await buildProof(b,[await artFile()],{fetchImpl:await fixtureFetch()});
 const blocking=out.issues.filter(i=>i.blocking);
 assert.equal(blocking.length,1);assert.match(blocking[0].message,/supplier connection/);
 assert.equal(out.pages.every(p=>!p.image),true);
 await assert.rejects(()=>buildProof(b,[],{strict:true}),/supplier connection/);
});
test('an actual catalogue mismatch still reports missing views and colour',async()=>{
 const b=brief();b.products[0].visual={matched:false,views:[]};
 const out=await buildProof(b,[await artFile()],{fetchImpl:await fixtureFetch()});
 assert.ok(out.issues.some(i=>/No verified front/.test(i.message)));
 assert.ok(out.issues.some(i=>/colour/.test(i.message)));
});
test('supplier HTTP failure survives enrichment for actionable error reporting',async()=>{
 const {enrichProofProducts}=require('../src/services/proofProductVisuals');
 const b=brief();await enrichProofProducts(b,{fetchImpl:async()=>({ok:false,status:403})});
 assert.equal(b.products[0].visual.lookupIssue,'supplier_unavailable');
});

test('each garment view shows only its own print methods',async()=>{
 const b=brief([mark({method:'embroidery'}),mark({id:'back',position:'back',method:'print',widthMm:'250'})]);
 b.products[0].colour='Navy*';
 const out=await buildProof(b,[await artFile()],{fetchImpl:await fixtureFetch()});
 assert.deepEqual(out.pages.map(p=>[p.view,p.printMethods]),[['front',['Embroidery']],['back',['Transfer print']]]);
 assert.equal(b.products[0].colour,'Navy*');
});

test('PNG preparation preserves faint and disconnected marks at every canvas edge',async()=>{
 const width=80,height=60,data=Buffer.alloc(width*height*4);
 for(const [x,y,alpha] of [[0,0,1],[79,0,255],[0,59,255],[79,59,1],[40,30,255]]){
  const i=(y*width+x)*4;data[i]=228;data[i+1]=35;data[i+2]=19;data[i+3]=alpha;
 }
 const buffer=await sharp(data,{raw:{width,height,channels:4}}).png().toBuffer();
 const asset=await artwork.prepareArtwork(await PDFDocument.create(),{file:{originalname:'edge-marks.png',buffer}});
 assert.equal(asset.width,width);assert.equal(asset.height,height);
 const preview=Buffer.from(asset.preview.split(',')[1],'base64');
 assert.deepEqual(await sharp(preview).raw().toBuffer(),data);
});

test('combined and product PDFs omit stale Illustrator template data and retain generated text and images',async()=>{
 const b=brief();b.customer='Illustrator Customer';b.jobTitle='Illustrator Job';b.reference='29130';
 b.products.push({...structuredClone(b.products[0]),code:'SECOND'});
 const out=await buildProof(b,[await artFile()],{fetchImpl:await fixtureFetch(),strict:true});
 const {PDFName}=require('pdf-lib');
 const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');
 for(const bytes of [out.bytes,...out.documents.map(d=>d.bytes)]){
  const pdf=await PDFDocument.load(bytes);
  for(const page of pdf.getPages()){
   assert.equal(page.node.has(PDFName.of('PieceInfo')),false,'Old Illustrator document must not override generated PDF content');
   assert.equal(page.node.has(PDFName.of('Thumb')),false,'Do not retain the blank template thumbnail');
  }
  assert.equal(pdf.context.enumerateIndirectObjects().some(([,object])=>/AIPDFPrivateData|AIMetaData/.test(object.toString())),false);
  const rendered=await pdfjs.getDocument({data:new Uint8Array(bytes),isEvalSupported:false}).promise;
  try{for(let index=1;index<=rendered.numPages;index++){
   const page=await rendered.getPage(index);
   const text=(await page.getTextContent()).items.map(item=>item.str).join(' ');
   for(const expected of ['Illustrator Customer','Illustrator Job','29130'])assert.ok(text.includes(expected),expected);
   const operators=await page.getOperatorList();
   assert.ok(operators.fnArray.filter(op=>op===pdfjs.OPS.paintImageXObject).length>=3,'Retain garment, logo and artwork callout images');
  }}finally{await rendered.destroy();}
 }
});
test('chest aliases place artwork on the front of a generated proof and preserve left/right chest',async()=>{
 for(const name of ['chest','centre chest','center chest','full chest','front chest'])assert.equal(layout.positionName(name),'front');
 assert.equal(layout.positionName('left chest'),'left breast');assert.equal(layout.positionName('right chest'),'right breast');
 const out=await buildProof(brief([mark({position:'chest',widthMm:'200'})]),[await artFile()],{fetchImpl:await fixtureFetch(),strict:true});
 assert.equal(out.issues.filter(i=>i.blocking).length,0);
 assert.ok(out.documents.length>0);
 const placement=out.pages.find(page=>page.view==='front').placements[0];
 assert.equal(placement.artworkId,'art');
 const front=await buildProof(brief([mark({position:'front',widthMm:'200'})]),[await artFile()],{fetchImpl:await fixtureFetch(),strict:true});
 assert.deepEqual(placement,front.pages.find(page=>page.view==='front').placements[0]);
});

test('chest size recovery does not borrow left or right chest dimensions',()=>{
 const d=mark({position:'chest',widthMm:''});
 layout.recoverDimensions(d,{requestText:'left chest 80 mm wide; chest 200 mm wide; right chest 90 mm wide'});
 assert.equal(d.widthMm,'200');assert.deepEqual(d.dimensionIssues,[]);
});

test('global methods inherit across seven positions with garment and position exceptions',()=>{
 const b={method:'transfer print',sharedDecorations:[mark({method:''})],products:[
  {code:'GD01',decorations:[mark({position:'right sleeve',widthMm:'',heightMm:'70'})]},
  {code:'01436',method:'embroidery',decorations:[]},
  {code:'GD57',decorations:[mark({position:'right sleeve',widthMm:'',heightMm:'70'})]},
  {code:'GD57B',method:'embroidery',decorations:[mark({position:'back',widthMm:'250',method:'transfer print'})]}
 ]};
 layout.prepareBrief(b);
 assert.equal(b.products.flatMap(p=>p.decorations).length,7);
 assert.deepEqual(b.products.map(p=>p.decorations.map(d=>d.method)),[['transfer print','transfer print'],['embroidery'],['transfer print','transfer print'],['embroidery','transfer print']]);
 assert.deepEqual(b.products[3].decorations.map(d=>d.position),['left breast','back']);
 assert.equal(b.products[0].decorations[1].heightMm,'70');assert.equal(b.products[0].decorations[1].widthMm,'');
});

test('missing artwork size remains a question and blocks final export',async()=>{
 const b=brief([mark({widthMm:'',heightMm:''})]);layout.prepareBrief(b);
 assert.equal(b.questions.length,1);
 const file=await artFile(),fetchImpl=await fixtureFetch();
 await assert.rejects(()=>buildProof(b,[file],{fetchImpl,strict:true}),/specify the artwork width or height/);
});

test('kids classification uses supplier names and known codes even when the original name is generic',()=>{
 const {garmentSizeProfile}=require('../src/services/proofPlacementProfiles');
 for(const product of [{code:'GD057B',name:'Heavy Blend hoodie'},{requestedName:'Hoodie',name:'Kids hoodie'},{name:'Sweatshirt',visual:{name:'Youth sweatshirt'}},{name:"Children’s polo"},{name:'Junior jacket'},{name:'Girls T-shirt'}])assert.equal(garmentSizeProfile(product).garmentScale,.8);
 assert.equal(garmentSizeProfile({code:'GD057',name:'Adult hoodie'}).garmentScale,1);
 assert.equal(garmentSizeProfile({code:'OTHERB',name:'Unisex tee'}).garmentScale,1);
});

test('child mockups enlarge the relative print while preserving millimetres and adult back positioning rules',async()=>{
 const base=await artwork.analyseGarment(await garmentBytes());
 const adult={...base,view:'back',...artwork.automaticGarmentProfile({name:'Adult hoodie'},base,'back')};
 const child={...base,view:'back',...artwork.automaticGarmentProfile({code:'GD057B',requestedName:'Hoodie'},base,'back')};
 assert.equal(adult.estimatedTorsoMm,550);assert.equal(child.estimatedTorsoMm,440);
 const asset={width:200,height:100};
 const a=layout.placementFor(mark({position:'back',widthMm:'250'}),asset,adult,{});
 const c=layout.placementFor(mark({position:'back',widthMm:'250'}),asset,child,{});
 assert.equal(c.size.width,250);assert.ok(Math.abs(c.width/a.width-1.25)<1e-9);
 const proportionate=layout.placementFor(mark({position:'back',widthMm:String(200)}),asset,child,{});
 assert.ok(Math.abs(proportionate.width-a.width)<1e-9);assert.ok(Math.abs(proportionate.y-a.y)<1e-9);assert.equal(c.x,a.x);
 assert.ok(layout.fitsRegion(c));
 const calibration={referenceMm:500,start:{x:.2,y:.5},end:{x:.8,y:.5}};
 assert.equal(layout.placementFor(mark(),asset,adult,calibration).width,layout.placementFor(mark(),asset,child,calibration).width);
 const side=artwork.automaticGarmentProfile({code:'GD57B'},base,'right',child);
 assert.equal(side.estimatedPxPerMm,child.estimatedPxPerMm);
});

test('user single-axis dimensions discard model-estimated second axes across the exact four-product request',()=>{
 const input={requestText:`GD001 - Softstyle adult ringspun t-shirt, Royal
01436 – SOL’S Navy Bodywarmer – PenCarrie-only product
GD57 – Royal Blue Hoodies
GD57B – Kids Royal Blue Hoodie
Adventure Playground logo to the left breast of all garments, 100mm wide.
RS logo to the right sleeve of GD01 and GD57 only, 70mm tall.
APG youth artwork to the back of GD57B only, 250mm wide.
All decoration to be transfer print.`};
 const b={sharedDecorations:[mark({widthMm:'100',heightMm:'39.1'})],products:[
  {code:'GD001',decorations:[mark({position:'right sleeve',widthMm:'48.2',heightMm:'70'})]},
  {code:'01436',decorations:[]},
  {code:'GD057',decorations:[mark({position:'right sleeve',widthMm:'48.2',heightMm:'70'})]},
  {code:'GD57B',decorations:[mark({position:'back',widthMm:'250',heightMm:'140.6'})]}
 ]};layout.prepareBrief(b,input);
 assert.equal(b.products.flatMap(p=>p.decorations).length,7);
 for(const p of b.products)for(const d of p.decorations){
  if(d.position==='right sleeve'){assert.equal(d.widthMm,'');assert.equal(d.heightMm,'70');}
  else {assert.equal(d.heightMm,'');assert.equal(d.widthMm,d.position==='back'?'250':'100');}
  assert.deepEqual(d.dimensionIssues,[]);assert.doesNotThrow(()=>layout.artworkSize(d,3));
 }
});

test('retained brief repairs inferred dimensions without changing manual placement or explicitly supplied pairs',()=>{
 const source={request:'Logo left breast of all garments, 100mm wide.'};
 const b=brief([mark({widthMm:'100',heightMm:'39.1'})]);layout.repairRetainedDimensions(b,source);
 assert.equal(b.products[0].decorations[0].heightMm,'');
 const manual=brief([mark({widthMm:'120',heightMm:'40',dimensionIssues:[]})]);layout.repairRetainedDimensions(manual,source);
 assert.equal(manual.products[0].decorations[0].heightMm,'40');assert.deepEqual(manual.products[0].decorations[0].dimensionIssues,[]);
 const placed=brief([mark({widthMm:'100',heightMm:'40',placement:{x:.6,y:.3}})]);layout.repairRetainedDimensions(placed,source);assert.equal(placed.products[0].decorations[0].heightMm,'40');
 const pair=brief([mark({widthMm:'100',heightMm:'39.1'})]);layout.prepareBrief(pair,{requestText:'Logo left breast 100mm wide and 39.1mm tall.'});
 assert.equal(pair.products[0].decorations[0].heightMm,'39.1');assert.throws(()=>layout.artworkSize(pair.products[0].decorations[0],3),/proportions/);
});

test('repaired single-axis brief renders artwork and permits strict export',async()=>{
 const b=brief([mark({widthMm:'100',heightMm:'39.1'})]);layout.repairRetainedDimensions(b,{request:'Logo left breast of all garments 100mm wide.'});
 const out=await buildProof(b,[await artFile()],{fetchImpl:await fixtureFetch(),strict:true});
 assert.equal(out.pages[0].placements.length,1);assert.equal(out.pages[0].placements[0].size.width,100);assert.equal(out.pages[0].placements[0].size.height,50);
});

 test('automatic preview tuning preserves calibrated and manual sizing',()=>{
 const asset={width:100,height:100},g={width:700,height:850,view:'front'};
 for(const [position,factor] of [['left breast',1],['right sleeve',1]]){
  const auto=layout.placementFor(mark({position}),asset,g);
  const manual=layout.placementFor(mark({position,placement:{x:.6,y:.3}}),asset,g);
  assert.ok(Math.abs(auto.width/manual.width-factor)<1e-9);assert.equal(auto.size.width,100);
  const calibrated=layout.placementFor(mark({position}),asset,g,{start:{x:0,y:0},end:{x:1,y:0},referenceMm:700});
  assert.equal(calibrated.width,100/700);assert.equal(artwork.fitSleeve({...g,confident:true},calibrated),calibrated);
 }
 });
 test('side sleeve centres follow the sleeve portion without moving vertically',()=>{
 const g={width:100,height:100,view:'right',confident:true,mask:new Uint8Array(10000).fill(1)};
 const p={x:.5,y:.3,width:.1,height:.1,region:{left:0,top:0,width:1,height:1}};
 const fitted=artwork.fitSleeve(g,p);assert.ok(Math.abs(fitted.x-.4158)<1e-9);assert.equal(fitted.y,p.y);
 g.view='left';assert.ok(Math.abs(artwork.fitSleeve(g,p).x-.5742)<1e-9);
 });

 test('shared kids preview scaling preserves requested dimensions and explicit sizes',()=>{
 const requestText='Logo left breast of all garments 100mm wide.';
 const make=()=>({products:[{code:'AD1',name:'Adult tee',decorations:[]},{code:'KD1',name:'Kids tee',decorations:[]}],sharedDecorations:[mark()]});
 const b=make();layout.prepareBrief(b,{requestText});
 assert.equal(b.products[0].decorations[0].widthMm,'100');assert.equal(b.products[1].decorations[0].widthMm,'100');
 layout.prepareBrief(b,{requestText});layout.repairRetainedDimensions(b,{request:requestText});assert.equal(b.products[1].decorations[0].widthMm,'100');
 b.products[1].decorations[0].widthMm='100';layout.repairRetainedDimensions(b,{request:requestText});assert.equal(b.products[1].decorations[0].widthMm,'100');
 for(const scope of ['KD1','Kids']){
  const explicit=make();explicit.products[1].decorations=[mark({widthMm:'90'})];
  layout.prepareBrief(explicit,{requestText:requestText+'\n'+scope+' left breast 90mm wide.'});
  assert.equal(explicit.products[1].decorations[0].widthMm,'90');assert.deepEqual(explicit.products[1].decorations[0].dimensionIssues,[]);
  assert.equal(explicit.products[0].decorations[0].widthMm,'100');
 }
 const retained=make();retained.products[1].decorations=[mark()];layout.repairRetainedDimensions(retained,{request:requestText});assert.equal(retained.products[1].decorations[0].widthMm,'100');
 });
 test('approved garment references apply to future styles, not only the example codes',()=>{
 const {placementProfile,automaticTop}=require('../src/services/proofPlacementProfiles');
 const tee=placementProfile({code:'NEW1',name:'T-shirt'});assert.equal(tee.sideSleeveAcross,.46);assert.equal(tee.neckRight,.62);
 const vest=placementProfile({code:'NEW2',name:'Padded bodywarmer'});assert.equal(vest.neckRight,.70);
 const hoodie=placementProfile({code:'NEW3',name:'Adult hoodie'});assert.equal(hoodie.neckRight,.62);
 assert.equal(automaticTop('right sleeve','right',.1,hoodie),.32);
 const child=placementProfile({code:'NEW4',name:'Kids hoodie'});
 assert.ok(Math.abs(child.breastCentre-.365)<1e-9);
 assert.ok(Math.abs(placementProfile({code:'GD57B'}).breastCentre-.42)<1e-9);
 });

test('legacy child size adjustment restores requested millimetres without preview multipliers without changing explicit kids sizes',()=>{
 const b=brief([mark({widthMm:'80',childSizeAdjustment:{inheritedWidthMm:100,widthMm:80}})]);b.products[0].name='Kids hoodie';
 layout.repairRetainedDimensions(b,{request:'Logo left breast of all garments 100mm wide.'});
 const d=b.products[0].decorations[0];assert.equal(d.widthMm,'100');assert.equal(d.childPreviewScale,undefined);
 const g={view:'front',width:700,height:850};
 const scaled=layout.placementFor(d,{width:200,height:100},g),old=layout.placementFor(mark({widthMm:'100'}),{width:200,height:100},g);
 assert.ok(Math.abs(scaled.width-old.width)<1e-9);assert.equal(scaled.size.width,100);
 layout.repairRetainedDimensions(b,{request:'Kids left breast 100mm wide.'});assert.equal(d.childPreviewScale,undefined);
});
test('light artwork is detected for garment-colour callout backing',async()=>{
 const pdf=await PDFDocument.create();
 const buffer=await sharp(Buffer.from('<svg width="100" height="100"><rect x="10" y="10" width="80" height="80" fill="white"/></svg>')).png().toBuffer();
 assert.equal((await artwork.prepareArtwork(pdf,{file:{buffer}})).needsContrast,true);
 assert.equal((await artwork.prepareArtwork(pdf,await artFile())).needsContrast,false);
 const g=await artwork.analyseGarment(await garmentBytes('#123456'));
 assert.deepEqual(g.colour,[18/255,52/255,86/255]);
});
test('PDF shows view dimensions and wraps long garment names',async()=>{
 const b=brief();b.products[0].requestedName='Premium cotton adult ringspun shirt';
 const out=await buildProof(b,[await artFile()],{fetchImpl:await fixtureFetch()});
 const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');
 const doc=await pdfjs.getDocument({data:new Uint8Array(out.bytes),isEvalSupported:false,useSystemFonts:true}).promise;
 try{const page=await doc.getPage(1),content=await page.getTextContent();
 assert.ok(content.items.some(i=>i.str==='Dimensions: 100 x 50 mm'));
 assert.ok(content.items.some(i=>i.str.includes('ringspun shirt')));
 }finally{await doc.destroy();}
});

test('automatic artwork cleanup preserves edge-connected white lettering backgrounds',async()=>{
 const bytes=await sharp(Buffer.from('<svg width="100" height="100"><rect width="100" height="100" fill="white"/><rect x="10" y="10" width="80" height="80" fill="green"/><rect x="0" y="65" width="100" height="10" fill="white"/></svg>')).png().toBuffer();
 const pdf=await PDFDocument.create();
 const auto=await artwork.prepareArtwork(pdf,{file:{buffer:bytes},backgroundMode:'auto'});
 assert.equal(auto.width,80);assert.equal(auto.height,80);
 const raw=await sharp(Buffer.from(auto.preview.split(',')[1],'base64')).ensureAlpha().raw().toBuffer();
 assert.deepEqual([...raw.subarray((60*80+40)*4,(60*80+40)*4+4)],[255,255,255,255]);
 const explicit=await artwork.prepareArtwork(pdf,{file:{buffer:bytes},backgroundMode:'white'});
 const removed=await sharp(Buffer.from(explicit.preview.split(',')[1],'base64')).ensureAlpha().raw().toBuffer();
 assert.equal(removed[(60*80+40)*4+3],0);
});


test('shared flat-chest measurement gives every product and position the same mm conversion',async()=>{
 const base=await artwork.analyseGarment(await garmentBytes());
 const products=[{code:'JC001',name:'Cool T'},{code:'GD001',name:'T-shirt'},{code:'J265M',name:'Authentic hooded sweatshirt'},{code:'J441M',name:'Nano bodywarmer'},{code:'GD57B',name:'Kids hoodie'}];
 let expected;
 for(const product of products){
  const g={...base,view:'front',...artwork.automaticGarmentProfile({...product,measurements:{flatChestWidthMm:500}},base,'front')};
  assert.equal(g.scaleSource,'flat-chest-measurement');
  const small=layout.placementFor(mark(),{width:200,height:100},g);
  expected ??=small.width;assert.equal(small.width,expected);
  for(const position of ['back','right sleeve','front','upper back']){
   const p=layout.placementFor(mark({position,widthMm:'270',childPreviewScale:.8}),{width:200,height:100},g);
   assert.ok(Math.abs(p.width/small.width-2.7)<1e-10);assert.equal(p.size.width,270);
  }
  const calibration={referenceMm:250,start:{x:0,y:.5},end:{x:1,y:.5}};
  assert.equal(layout.placementFor(mark(),{width:200,height:100},g,calibration).width,.4);
 }
 for(const value of [0,-5,'abc',Infinity,149,1501])assert.throws(()=>artwork.automaticGarmentProfile({measurements:{flatChestWidthMm:value}},base,'front'),/Flat chest/);
 const uncertain=artwork.automaticGarmentProfile({measurements:{flatChestWidthMm:500}},{...base,confident:false},'front');assert.equal(uncertain.scaleSource,'estimated');
});

test('old manual outerwear sizing survives migration; new manual scale is image-bound and round-trips',async()=>{
 const base=await artwork.analyseGarment(await garmentBytes());
 const product={name:'Bodywarmer'};
 const g={...base,view:'front',sourceHash:'same',...artwork.automaticGarmentProfile(product,base,'front')};
 const d=mark({placement:{x:.7,y:.3}}),asset={width:200,height:100};
 const old=layout.placementFor(d,asset,g);
 assert.equal(old.width,100*g.legacyPxPerMm/g.width);
 const auto=layout.placementFor(mark({scaleVersion:2}),asset,g);
 const manual={...d,scaleVersion:2,manualScale:{widthPerMm:auto.width/100,sourceHash:'same',view:'front'}};
 assert.ok(Math.abs(layout.placementFor(manual,asset,g).width-auto.width)<1e-12);
 assert.ok(Math.abs(layout.placementFor({...manual,widthMm:'150'},asset,g).width-auto.width*1.5)<1e-12);
 assert.throws(()=>layout.placementFor(manual,asset,{...g,sourceHash:'changed'}),/different garment/);
 const b=brief([d]);b.products[0].name='Bodywarmer';
 const out=await buildProof(b,[await artFile()],{fetchImpl:await fixtureFetch(),strict:true});
 const again=await buildProof(JSON.parse(JSON.stringify(b)),[await artFile()],{fetchImpl:await fixtureFetch(),strict:true});
 assert.deepEqual(again.pages[0].placements,out.pages[0].placements);
 assert.equal(b.products[0].decorations[0].scaleVersion,4);assert.ok(b.products[0].decorations[0].manualScale.widthPerMm>0);
});

test('breast anchors follow torso centre instead of sleeve-inclusive image width',async()=>{
 const base=await artwork.analyseGarment(await garmentBytes());
 const g={...base,view:'front',...artwork.automaticGarmentProfile({name:'T-shirt'},base,'front')};
 const asset={width:200,height:100};
 const left=layout.placementFor(mark(),asset,g),right=layout.placementFor(mark({position:'right breast'}),asset,g);
 assert.ok(left.x<.62);assert.ok(left.x>.5);assert.ok(Math.abs(left.x+right.x-1)<.005);
 const manual=layout.placementFor(mark({placement:{x:.7,y:.25}}),asset,g);assert.equal(manual.x,.7);
 const calibrated=layout.placementFor(mark(),asset,g,{referenceMm:550,start:{x:0,y:.5},end:{x:1,y:.5},neckRight:{x:.68}});assert.equal(calibrated.x,.68);
});

test('enclosed white sleeve gaps are excluded from dark-garment torso measurement without changing legacy manual scale',async()=>{
 const bytes=await sharp(Buffer.from('<svg width="700" height="850"><path fill="#263953" d="M200 60 L290 30 Q350 100 410 30 L500 60 L680 160 L680 800 L20 800 L20 160 Z"/><rect x="130" y="300" width="40" height="460" fill="white"/><rect x="530" y="300" width="40" height="460" fill="white"/></svg>')).png().toBuffer();
 const base=await artwork.analyseGarment(bytes),g=artwork.automaticGarmentProfile({name:'Hoodie'},base,'front');
 assert.ok(Math.abs(g.unrefinedPxPerMm-360/550)<.01);
 assert.ok(g.legacyPxPerMm>g.unrefinedPxPerMm*1.5);
 const a=layout.placementFor(mark(),{width:200,height:100},{...base,...g,view:'front'});
 assert.ok(a.x<.60);
});

test('shared unmeasured reference moves both 29140 artwork widths closer without product/position exceptions',async()=>{
 // Normalised visible widths from the supplied screenshot, not physical garment measurements.
 for(const [view,width,height,torsoPx,printMm,target] of [['front',580,734,322,100,.135],['back',533,670,300,270,.313]]){
  const mask=new Uint8Array(width*height);const start=Math.floor((width-torsoPx)/2);
  for(let y=0;y<height;y++)mask.fill(1,y*width+start,y*width+start+torsoPx);
  const base={width,height,mask,confident:true,view};
  for(const code of ['JC001','GD001','J265M','J441M','NEW-CODE']){
   const g={...base,...artwork.automaticGarmentProfile({code},base,view)};
   const p=layout.placementFor(mark({position:view==='front'?'left breast':'back',widthMm:String(printMm)}),{width:2835,height:1345},g);
   const ratio=p.width*width/height,old=printMm*g.unrefinedPxPerMm/height;
   assert.ok(Math.abs(ratio-target)<Math.abs(old-target));assert.ok(Math.abs(ratio/target-1)<.10);assert.equal(p.size.width,printMm);
   assert.ok(Math.abs(g.estimatedPxPerMm/g.unrefinedPxPerMm-1.55)<1e-12);
   const existing=layout.placementFor(mark({scaleVersion:2,placement:{x:.6,y:.25}}),{width:200,height:100},g);
   assert.equal(existing.width,100*g.unrefinedPxPerMm/width);
   const measured=artwork.automaticGarmentProfile({code,measurements:{flatChestWidthMm:550}},base,view);
   assert.equal(measured.estimatedPxPerMm,g.unrefinedPxPerMm);
  }
 }
});

test('automatic body-print safety box follows torso width while manual regions stay unchanged',async()=>{
 const base={width:500,height:850,mask:new Uint8Array(500*850).fill(1),confident:true,view:'back'};
 const g={...base,...artwork.automaticGarmentProfile({},base,'back')};
 const d=mark({position:'back',widthMm:'270'}),asset={width:270,height:128};
 const p=layout.placementFor(d,asset,g);assert.ok(layout.fitsRegion(p));assert.equal(p.region.width,.9);
 const manual=layout.placementFor({...d,placement:{x:.5,y:.2}},asset,g);assert.equal(manual.region.width,.52);
});

test('enlarged automatic breast artwork clears the torso centre line without moving manual artwork',()=>{
 const g={width:500,height:800,view:'front',estimatedPxPerMm:1.4,torsoRegion:{left:.05,width:.9},landmarks:{leftBreast:{x:.65},rightBreast:{x:.35}}};
 const asset={width:200,height:100};
 const left=layout.placementFor(mark({widthMm:'120'}),asset,g),right=layout.placementFor(mark({position:'right breast',widthMm:'120'}),asset,g);
 assert.ok(left.x-left.width/2>=.518-1e-12);assert.ok(right.x+right.width/2<=.482+1e-12);
 assert.equal(layout.placementFor(mark({placement:{x:.6,y:.3},widthMm:'120'}),asset,g).x,.6);
});

test('confirmed 29140 tee/hoodie scales are unchanged; broad silhouettes use shared height guard and panel midpoint',()=>{
 for(const [width,height,torso,unchanged] of [[580,734,322,true],[533,670,300,true],[634,811,355,true],[534,691,291,true],[466,821,439,false],[415,793,381,false]]){
  const mask=new Uint8Array(width*height),left=Math.floor((width-torso)/2);
  for(let y=0;y<height;y++)mask.fill(1,y*width+left,y*width+left+torso);
  const base={width,height,mask,confident:true,view:'front'};
  for(const name of ['Unknown product','T-shirt','Bodywarmer']){
   const g={...base,...artwork.automaticGarmentProfile({name},base,'front')};
   const old=torso/550*1.55;
   if(unchanged)assert.equal(g.estimatedPxPerMm,old);
   else{
    assert.ok(g.estimatedPxPerMm<old);assert.ok(g.estimatedPxPerMm/old>.85);
    const p=layout.placementFor(mark(),{width:100,height:47.4},g);
    const centre=(left+torso/2)/width,edge=(left+torso)/width;
    assert.ok(Math.abs((p.x-p.width/2-centre)-(edge-p.x-p.width/2))<1e-12);
    assert.ok(p.x-p.width/2>centre);assert.ok(layout.fitsRegion(p));
   }
   const manual=layout.placementFor(mark({scaleVersion:3,placement:{x:.7,y:.3}}),{width:100,height:47.4},g);
   assert.ok(Math.abs(manual.width-100*old/width)<1e-12);assert.equal(manual.x,.7);
   const measured=artwork.automaticGarmentProfile({name,measurements:{flatChestWidthMm:550}},base,'front');
   assert.equal(measured.estimatedPxPerMm,torso/550);
  }
 }
});

test('user-confirmed 29140 preserves all six artwork sizes and positions',()=>{
 const fixture=require('./fixtures/proof-29140-confirmed.json');
 const {inflateSync}=require('node:zlib');
 const pdf=require('node:fs').readFileSync(require.resolve('../docs/proof-references/29140-confirmed.pdf'));
 assert.equal(require('node:crypto').createHash('sha256').update(pdf).digest('hex'),fixture.pdfSha256);
 assert.equal(fixture.views.length,6);
 for(const ref of fixture.views){
  const base={...ref.garment,mask:inflateSync(Buffer.from(ref.garment.mask,'base64')),torsoMask:inflateSync(Buffer.from(ref.garment.torsoMask,'base64'))};
  const garment={...base,view:ref.view,...artwork.automaticGarmentProfile(ref.product,base,ref.view)};
  const p=layout.placementFor(mark({position:ref.position,widthMm:ref.widthMm}),ref.artwork,garment);
  for(const key of ['x','y','width','height'])assert.ok(Math.abs(p[key]-ref.expected[key])<1e-9,`${ref.product.code} ${ref.view} ${key} changed from confirmed proof`);
  assert.ok(layout.fitsRegion(p));
  if(ref.view==='back')assert.deepEqual(
    layout.placementFor(mark({position:ref.position,widthMm:ref.widthMm,placementVersion:4}),ref.artwork,garment),
    p,`${ref.product.code} back is outside the new medium crew-back guide`);
 }
});

test('uploaded logo lettering wins over erroneous parsed typed text',async()=>{
 const {prepareBrief}=require('../src/services/proofLayout');
 const b=brief([{...mark(),text:'Everyone Active',fontArtworkId:'',textColour:''}]);
 const files=[await artFile()];
 const input={artworks:files.map(a=>({id:a.id,fileName:a.file.originalname}))};
 const prepared=prepareBrief(structuredClone(b),input);
 assert.equal(prepared.products[0].decorations[0].text,'');
 const result=await buildProof(b,files,{fetchImpl:async()=>({ok:true,arrayBuffer:async()=>await garmentBytes()})});
 assert.ok(result.bytes.length>0);
 assert.ok(!result.issues.some(i=>/font/.test(i.message)));
});

test('back and right-sleeve callouts follow their garment columns despite sleeve-first brief',async()=>{
 const b=brief([mark({id:'sleeve',position:'right sleeve',widthMm:'90'}),mark({id:'back',position:'back',widthMm:'240'})]);
 const out=await buildProof(b,[await artFile()],{fetchImpl:await fixtureFetch()});
 const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');
 const doc=await pdfjs.getDocument({data:new Uint8Array(out.bytes),isEvalSupported:false,useSystemFonts:true}).promise;
 try{
  const text=(await (await doc.getPage(1)).getTextContent()).items;
  const back=text.find(i=>/^01\s+BACK$/.test(i.str)),sleeve=text.find(i=>/^02\s+RIGHT SLEEVE$/.test(i.str));
  assert.ok(back&&sleeve);
  const backView=text.find(i=>i.str==='BACK VIEW'),rightView=text.find(i=>i.str==='RIGHT VIEW');
  assert.ok(Math.abs(back.transform[4]-backView.transform[4])<10);
  assert.ok(Math.abs(sleeve.transform[4]-rightView.transform[4])<10);
  assert.ok(back.transform[4]<sleeve.transform[4]);
 }finally{await doc.destroy();}
});

test('proof details retain quantity but omit garment sizes from visuals',async()=>{
 const b=brief();Object.assign(b.products[0],{quantity:'27',size:'Sizes: 13.5 x2, 14 x1, 15.5 x2, 16 x3, 16.5 x3, 17 x9, 17.5 x1, 18 x5, 18.5 x1',personalisation:''});
 const out=await buildProof(b,[await artFile()],{fetchImpl:await fixtureFetch(),strict:true});
 const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');
 for(const bytes of [out.bytes,out.documents[0].bytes]){
  const doc=await pdfjs.getDocument({data:new Uint8Array(bytes),isEvalSupported:false}).promise;
  try{const text=(await (await doc.getPage(1)).getTextContent()).items.map(i=>i.str).join(' ');
   assert.ok(text.includes('Qty 27'));assert.ok(!text.includes('18.5 x1'));
   for(const stale of ['00/00/25','GD01','TBC','240mm','Date Approved:'])assert.ok(!text.includes(stale),stale);
  }finally{await doc.destroy();}
 }
 assert.equal(out.pages[0].placements.length,1);assert.equal(b.products[0].personalisation,'');
});

test('long canonical garment names fit without losing gender, sleeve length or fit',async()=>{
 const b=brief();Object.assign(b.products[0],{code:'KK360',name:"Women's workplace Oxford blouse short-sleeved (tailored fit)",quantity:'15',size:'UK 6 x1, UK 8 x2',personalisation:'Team A'});
 const out=await buildProof(b,[await artFile()],{fetchImpl:await fixtureFetch(),strict:true});
 const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');const doc=await pdfjs.getDocument({data:new Uint8Array(out.bytes),isEvalSupported:false}).promise;
 try{const items=(await (await doc.getPage(1)).getTextContent()).items;
  const text=items.map(i=>i.str).join(' ');
  for(const part of ['KK360',"Women's",'short-sleeved','(tailored fit)','Qty 15','Team A'])assert.ok(text.includes(part),part);
  const garment=items.filter(i=>i.transform?.[4]>=694 && i.transform?.[5]>545);
  assert.ok(garment.length>=2);assert.ok(garment.every(i=>i.transform[4]+i.width<=822),JSON.stringify(garment));
 }finally{await doc.destroy();}
});

test('cropped legacy PDF excludes hidden job text while retaining visible artwork and original bytes',async()=>{
 const src=await PDFDocument.create(),page=src.addPage([400,400]);
 page.drawText('OLD ORDER 28778',{x:20,y:370,size:12});
 page.drawRectangle({x:100,y:200,width:200,height:50,color:rgb(1,0,0)});
 page.setCropBox(100,200,200,50);
 const buffer=Buffer.from(await src.save()),copy=Buffer.from(buffer);
 const a=await artwork.prepareArtwork(await PDFDocument.create(),{file:{buffer}});
 assert.equal(a.kind,'image');assert.equal(a.width/a.height,4);assert.equal(a.width,1600);assert.ok(a.warnings.some(w=>w.includes('hidden source text')));
 assert.deepEqual(buffer,copy);
 const pixels=await sharp(Buffer.from(a.preview.split(',')[1],'base64')).ensureAlpha().raw().toBuffer();
 assert.deepEqual([...pixels.subarray(0,4)],[255,0,0,255]);
 const out=await buildProof(brief(),[{id:'art',file:{originalname:'cropped.pdf',buffer}}],{fetchImpl:await fixtureFetch(),strict:true});
 const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');const doc=await pdfjs.getDocument({data:new Uint8Array(out.bytes),isEvalSupported:false}).promise;
 try{const text=(await (await doc.getPage(1)).getTextContent()).items.map(i=>i.str).join(' ');assert.ok(!text.includes('28778'));assert.ok(text.includes('100 x 25 mm'));}finally{await doc.destroy();}
});

test('ordinary PDF lettering retains vectors and searchable artwork text',async()=>{
 const src=await PDFDocument.create();src.addPage([200,100]).drawText('BRAND',{x:20,y:40,size:20});
 const asset=await artwork.prepareArtwork(await PDFDocument.create(),{file:{buffer:Buffer.from(await src.save())}});
 assert.equal(asset.kind,'page');assert.deepEqual(asset.warnings,[]);
});

test('Oxford short-sleeve correction is scoped and preserves measured and manual geometry',async()=>{
 const base=await artwork.analyseGarment(await garmentBytes());const asset={width:200,height:100};
 const g=code=>({...base,sourceHash:'same',view:'front',...artwork.automaticGarmentProfile({code},base,'front')});
 const generic=g('GD001'),old=layout.placementFor(mark(),asset,generic);
 for(const code of ['KK350','KK360','K350','K360']){
  const shirt=g(code),placed=layout.placementFor(mark(),asset,shirt);
  assert.ok(placed.x>old.x+.05);assert.equal(placed.width,old.width);assert.equal(placed.size.width,100);assert.ok(layout.fitsRegion(placed));
  const right=layout.placementFor(mark({position:'right breast'}),asset,shirt);assert.ok(Math.abs(placed.x+right.x-1)<.005);
  for(const manual of [mark({placement:{x:.67,y:.2},scaleVersion:2}),mark({placement:{x:.68,y:.21},manualScale:{widthPerMm:.00134,sourceHash:'same',view:'front'}}),mark({offsetXmm:'5'})]){
   assert.deepEqual(layout.placementFor(manual,asset,shirt),layout.placementFor(manual,asset,generic));
  }
  const calibration={referenceMm:550,start:{x:0,y:.5},end:{x:1,y:.5},neckRight:{x:.68}};
  assert.deepEqual(layout.placementFor(mark(),asset,shirt,calibration),layout.placementFor(mark(),asset,generic,calibration));
  const measured={...base,view:'front',...artwork.automaticGarmentProfile({code,measurements:{flatChestWidthMm:500}},base,'front')};
  const genericMeasured={...base,view:'front',...artwork.automaticGarmentProfile({code:'GD001',measurements:{flatChestWidthMm:500}},base,'front')};
  assert.deepEqual(layout.placementFor(mark(),asset,measured),layout.placementFor(mark(),asset,genericMeasured));
 }
 for(const code of ['KK351','KK361','GD001','UNKNOWN'])assert.deepEqual(layout.placementFor(mark(),asset,g(code)),old);
});

test('explicit TBC generates a strict proof with indicative geometry and no numeric size claim',async()=>{
 const b=brief([mark({widthMm:'',sizeTbc:true,method:'transfer print'})]);
 const out=await buildProof(b,[await artFile()],{fetchImpl:await fixtureFetch(),strict:true});
 assert.equal(out.pages[0].placements[0].size.confirmed,false);
 const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');
 const doc=await pdfjs.getDocument({data:new Uint8Array(out.bytes),isEvalSupported:false}).promise;
 try{const items=(await (await doc.getPage(1)).getTextContent()).items;assert.ok(items.some(i=>i.str==='Dimensions: TBC'));assert.ok(items.some(i=>i.str==='TBC'));assert.ok(!items.some(i=>/80.*mm/.test(i.str)));}finally{await doc.destroy();}
});
test('TBC shared sizing preserves explicit product overrides and does not spread scoped TBC',()=>{
 const input={requestText:'Artwork size TBC. GD001 front 120mm wide',artworks:[{id:'art',fileName:'logo.png'}]};
 const b={sharedDecorations:[mark({position:'front',widthMm:'',sizeTbc:true})],products:[{code:'GD001',decorations:[]},{code:'JH001',decorations:[]}]};
 layout.prepareBrief(b,input);assert.equal(b.products[0].decorations[0].widthMm,'120');assert.equal(b.products[0].decorations[0].sizeTbc,false);assert.equal(b.products[1].decorations[0].sizeTbc,true);assert.equal(b.questions.length,0);
 const scoped=brief([mark({widthMm:'',sizeTbc:true}),mark({id:'back',position:'back',widthMm:'',sizeTbc:false})]);
 layout.prepareBrief(scoped,{requestText:'Left breast size TBC; back logo',artworks:input.artworks});assert.equal(scoped.questions.length,1);assert.equal(scoped.questions[0].id,'back');
});

test('shorts anchors use pocket areas and outer hem edges, mirrored as worn',()=>{
 const profile=require('../src/services/proofPlacementProfiles').placementProfile({name:'Kids cycling shorts'});
 assert.equal(profile.family,'shorts');
 const g={width:700,height:850,view:'front',estimatedPxPerMm:1,placementProfile:profile},asset={width:200,height:100};
 const placements=Object.fromEntries(layout.SHORTS_POSITIONS.map(position=>[position,layout.placementFor(mark({position}),asset,g)]));
 assert.equal(placements['left leg'].x,.75);assert.equal(placements['right leg'].x,.25);
 assert.equal(placements['left leg'].y+placements['left leg'].height/2,.25);
 assert.equal(placements['bottom left leg'].x+placements['bottom left leg'].width/2,.95);
 assert.equal(placements['bottom right leg'].x-placements['bottom right leg'].width/2,.05);
 for(const p of Object.values(placements))assert.ok(layout.fitsRegion(p));
 for(const position of layout.SHORTS_POSITIONS){const back=layout.placementFor(mark({position}),asset,{...g,view:'back'});assert.ok(Math.abs(back.x-(1-placements[position].x))<1e-10);}
 assert.equal(layout.placementFor(mark({position:'left hem'}),asset,g).x,placements['bottom left leg'].x);
});

test('manual placements override automatic region, silhouette and overlap blocks without moving or resizing',async()=>{
 const files=[await artFile()],fetchImpl=await fixtureFetch();
 const b=brief([mark({placement:{x:.95,y:.8},scaleVersion:4}),mark({id:'second',placement:{x:.95,y:.8},scaleVersion:4})]);
 const result=await buildProof(b,files,{fetchImpl,strict:true});
 assert.equal(result.issues.some(i=>i.blocking),false);
 for(const p of result.pages[0].placements){assert.equal(p.x,.95);assert.equal(p.y,.8);assert.equal(p.size.width,100);assert.equal(p.explicit,true);}
 const invalid=brief([mark({placement:{x:NaN,y:.8}})]);
 await assert.rejects(()=>buildProof(invalid,files,{fetchImpl,strict:true}),/coordinates/);
});

test('RX700 automatic artwork stays in panels above the reflective bands',()=>{
 const {placementProfile}=require('../src/services/proofPlacementProfiles');
 const profile=placementProfile({code:'RX700',name:'Waistcoat'});
 const g={width:1000,height:1450,view:'front',estimatedPxPerMm:1.8,placementProfile:profile,
  torsoRegion:{left:.05,width:.9},chestPanels:{'right breast':{left:.05,width:.43}},
  landmarks:{rightBreast:{x:.34},leftBreast:{x:.66}}};
 const right=layout.placementFor(mark({position:'right breast',widthMm:'90'}),{width:1930,height:815},g);
 const left=layout.placementFor(mark({position:'left breast',widthMm:'70'}),{width:1400,height:1130},g);
 for(const p of [right,left]){assert.ok(layout.fitsRegion(p));assert.ok(p.y+p.height<.46);assert.ok(Math.abs(p.y+p.height/2-.40)<1e-9);}
 assert.equal(right.region.left,.20,'torso silhouette must not replace the panel boundary');
 const back=layout.placementFor(mark({position:'back',widthMm:'220'}),{width:2712,height:2941},{...g,view:'back'});
 assert.equal(back.y,.11);assert.ok(layout.fitsRegion(back));assert.ok(back.y+back.height<.45);
 const large=layout.placementFor(mark({position:'back',widthMm:'400'}),{width:2712,height:2941},{...g,view:'back'});
 assert.equal(layout.fitsRegion(large),false,'oversize artwork must not silently cross the tape or shrink');
 const manual=layout.placementFor(mark({position:'back',widthMm:'220',placement:{x:.5,y:.6}}),{width:2712,height:2941},{...g,view:'back'});
 assert.equal(manual.y,.6);assert.equal(manual.explicit,true,'renderer retains its existing explicit-placement override');
 assert.equal(placementProfile({code:'OTHER',name:'Waistcoat'}).printableRegions,undefined,'unverified styles must not inherit RX700 tape geometry');
});


test('visual resize retains print dimensions across regeneration and calibrated views',async()=>{
 const d=mark({placement:{x:.5,y:.3},visualScale:1.5});
 const b=brief([d]);b.keepPrintDimensions=true;
 const out=await buildProof(b,[await artFile()],{fetchImpl:await fixtureFetch(),strict:true});
 const saved=JSON.parse(JSON.stringify(b));
 const again=await buildProof(saved,[await artFile()],{fetchImpl:await fixtureFetch(),strict:true});
 assert.deepEqual(again.pages[0].placements,out.pages[0].placements);
 assert.equal(saved.keepPrintDimensions,true);
 assert.equal(Number(saved.products[0].decorations[0].widthMm),100);
 const p=out.pages[0].placements[0];assert.equal(p.size.width,100);assert.equal(p.size.height,50);assert.equal(p.visualScale,1.5);
 const garment={width:600,height:600,view:'front',sourceHash:'same'};
 const calibration={referenceMm:600,start:{x:0,y:0},end:{x:1,y:0}};
 const normal=layout.placementFor({...d,visualScale:1},{width:200,height:100},garment,calibration);
 const enlarged=layout.placementFor(d,{width:200,height:100},garment,calibration);
 assert.equal(enlarged.width,normal.width*1.5);assert.deepEqual(enlarged.size,normal.size);
 assert.throws(()=>layout.placementFor({...d,visualScale:-1},{width:200,height:100},garment,calibration),/Invalid visual/);
});

test('YK102 breast anchors stay in yellow chest panels without changing print scale',()=>{
 const {placementProfile}=require('../src/services/proofPlacementProfiles');
 const g={width:1000,height:1450,view:'front',estimatedPxPerMm:1.88,
  placementProfile:placementProfile({code:'YK102',name:'Waistcoat'}),
  landmarks:{leftBreast:{x:.75},rightBreast:{x:.25}},chestPanels:{'left breast':{left:.5,width:.5}}};
 const d=mark({position:'left breast',widthMm:100,heightMm:24});
 const p=layout.placementFor(d,{width:100,height:24},g);
 assert.equal(p.x,.635);assert.ok(layout.fitsRegion(p));
 assert.deepEqual(p.size,{width:100,height:24,confirmed:true});
 assert.equal(p.width,.188);assert.ok(p.x+p.width/2<.75);
 const huge=layout.placementFor({...d,widthMm:200,heightMm:48},{width:100,height:24},g);
 assert.equal(layout.fitsRegion(huge),false);assert.equal(huge.size.width,200);
 const manual=layout.placementFor({...d,placement:{x:.8,y:.5}},{width:100,height:24},g);
 assert.equal(manual.x,.8);assert.equal(manual.y,.5);
});


test('legacy decoration IDs survive rendering, editor moves and regeneration',async()=>{
 const b=brief([mark({id:undefined,placement:{x:.68,y:.25}}),mark({id:'existing-back',position:'back',widthMm:'240'})]);
 const files=[await artFile()],fetchImpl=await fixtureFetch();
 const first=await buildProof(b,files,{fetchImpl,strict:true});
 for(const page of first.pages)for(const placement of page.placements){
   const d=b.products[page.productIndex].decorations.find(d=>d.id===placement.id);
   assert.ok(d,'rendered placements must map back to editable decorations');
 }
 assert.equal(b.products[0].decorations[1].id,'existing-back');
 const front=b.products[0].decorations[0];assert.deepEqual(front.placement,{x:.68,y:.25});
 front.placement={x:.6,y:.3};
 const reopened=JSON.parse(JSON.stringify(b));
 const second=await buildProof(reopened,files,{fetchImpl,strict:true});
 const placed=second.pages.flatMap(p=>p.placements).find(p=>p.id===front.id);
 assert.equal(placed.x,.6);assert.equal(placed.y,.3);assert.equal(placed.size.width,100);
});
