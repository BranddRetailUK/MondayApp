const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../public/proof-generator.js'), 'utf8');
const review = source.slice(source.indexOf('  async function reviewBrief()'), source.indexOf('  async function uploadForm('));
const http = source.slice(source.indexOf('  // Retry only reads:'),source.indexOf('  root.innerHTML'));
const history = source.slice(source.indexOf('  function historyState(job)'), source.indexOf('  function renderHistory()'));
function createContext(context){
  for(const [key,value] of Object.entries({uploadMode:'artwork',sandbox:false,localPreview:false,standalonePreview:false,historyEndpoint:'designs',generationRevision:4,createNew:{focus(){}},syncProofVisibility(){},updateGenerationProgress(){},closeGenerationProgress(){},startGenerationProgress(){}}))if(!(key in context))context[key]=value;
  vm.createContext(context);
}
function harness({ fail=false }={}) {
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const calls=[];
  const context={selectedLinkJob:null,busy:false,generatingProof:false,designId:'existing-design',design:{id:'existing-design',status:'saved',revision:4},localPreview:false,
    request:{value:'Print artwork'},customer:{value:'Customer'},jobTitle:{value:'Updated job'},instructions:{value:'Special instruction'},
    artworks:[{id:'art-1',file:{name:'art.png'},assignment:'front',notes:'Keep colour'}],
    currentBrief:{products:[{decorations:[{id:'mark',artworkId:'art-1',placement:{x:.37,y:.22},widthMm:125}]}]},currentPreview:null,
    progressMessage:'',setCreating(){},setFeedback(message){context.progressMessage=message;},
    showProofList(){calls.push('list');},showProofEditor(){calls.push('editor');},renderHistory(){},refreshHistory(){},
    preflightBrief:async()=>true,jobReservation(){return {};},
    async designRequest(){calls.push('reserve-request');await gate;if(fail)throw Error('Service unavailable');return {id:'existing-design',revision:4,status:'saved'};},
    async recordProgress(state){calls.push(state);},async prepareArtworkFile(){},async saveProofSource(){calls.push('source');},
    async prepareMissingViews(){calls.push('views');},
    async reserveDesign(brief){calls.push('identity');brief.proofDesignId=context.designId;brief.proofRevision=4;},
    async finishGenerationProgress(){calls.push('success');context.showProofList();},
    async updatePreview(){context.readyThisRun=true;calls.push('save');context.savedBrief=structuredClone(context.currentBrief);context.currentPreview={issues:[]};},
  };
  createContext(context);vm.runInContext(review+history+'\nthis.run=reviewBrief;this.rowState=historyState;',context);
  return {context,calls,release};
}
test('regeneration keeps the editor busy and returns to the list only after proof success',async()=>{
  const {context,calls,release}=harness();const pending=context.run();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,['reserve-request']);assert.equal(context.busy,true);
  assert.equal(context.rowState({id:'existing-design',status:'saved'})[0],'Pending');
  release();await pending;
  assert.equal(context.busy,false);assert.equal(context.generatingProof,false);
  assert.deepEqual(context.savedBrief.products[0].decorations[0].placement,{x:.37,y:.22});
  assert.equal(context.savedBrief.products[0].decorations[0].widthMm,125);
  assert.equal(context.savedBrief.proofDesignId,'existing-design');assert.equal(context.savedBrief.proofRevision,4);
  assert.ok(calls.indexOf('save')>calls.indexOf('source'));assert.deepEqual(calls.slice(-2),['success','list']);
});
test('regeneration failures return to the editor without a success tick',async()=>{
  const {context,release}=harness({fail:true});const pending=context.run();release();await pending;
  assert.equal(context.busy,false);assert.equal(context.rowState(context.design)[0],'Failed');
  assert.equal(context.rowState(context.design)[1],'Service unavailable');
  assert.equal(context.progressMessage,'Service unavailable');
});

function element(tag) {
  return {tag,children:[],dataset:{},listeners:{},className:'',append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},addEventListener(name,fn){this.listeners[name]=fn;},setAttribute(){}};
}
test('placement tiles share one grid across products without per-decoration dropdowns',()=>{
  const results=element('div');
  const context={designId:'saved',results,currentBrief:{products:[{code:'GD010',colour:'Grey',decorations:[]},{code:'GD001',colour:'Orange',decorations:[]}]},currentPreview:{issues:[],pages:[{productIndex:0,image:'front'},{productIndex:1,image:'front'}]},dirty:false,
    document:{createElement:element,createTextNode:text=>({textContent:text})},markDirty(){},colourName:x=>x,action:()=>element('button'),inputField:()=>element('label'),viewEditor:()=>element('canvas')};
  createContext(context);
  const render=source.slice(source.indexOf('  function renderEditor()'),source.indexOf('  function openProofPreview('));
  vm.runInContext(render+'\nrenderEditor();',context);
  const fallback=results.children.find(node=>node.className==='proof-fallback');
  const grid=fallback.children.find(node=>node.className==='proof-placement-views');
  assert.equal(grid.children.length,2);
  assert.equal(fallback.children[0].children[0].textContent,'Adjust artwork position');
  const checkbox=fallback.children[0].children[1].children[0];
  assert.equal(checkbox.checked,false);checkbox.checked=true;checkbox.listeners.change();assert.equal(context.currentBrief.keepPrintDimensions,true);
  assert.ok(grid.children.every(tile=>tile.children.length===1 && tile.children[0].tag==='canvas'));
});
for(const keepPrintDimensions of [false,true])test(`regeneration uses final dimension checkbox ${keepPrintDimensions} after resizing`,()=>{
  const canvas=element('canvas');let dirtyCount=0;
  Object.assign(canvas,{getContext:()=>({fillRect(){},drawImage(){},strokeRect(){}}),getBoundingClientRect:()=>({left:0,top:0,width:600,height:600}),setPointerCapture(){},hasPointerCapture:()=>false,focus(){}});
  const product={code:'GD001',decorations:[{id:'mark',widthMm:100}]};
  const page={view:'front',image:'garment',width:600,height:600,placements:[{id:'mark',x:.5,y:.3,width:.2,height:.1,size:{width:100,height:50},preview:'art'}]};
  const context={document:{createElement:tag=>tag==='canvas'?canvas:element(tag)},Image:class{complete=true;},currentBrief:{keepPrintDimensions:!keepPrintDimensions,products:[product]},busy:false,markDirty(){dirtyCount++;},product,page};
  createContext(context);
  const view=source.slice(source.indexOf('  function viewEditor('),source.indexOf('  const epsPreviews='));
  vm.runInContext(view+'\nviewEditor(product,page);',context);
  const event=(x,y)=>({clientX:x,clientY:y,button:0,pointerId:1,preventDefault(){}});
  canvas.listeners.pointerdown(event(300,210));canvas.listeners.pointermove(event(330,240));canvas.listeners.pointerup(event(330,240));
  assert.ok(Math.abs(product.decorations[0].placement.x-.55)<.0001);
  assert.ok(Math.abs(product.decorations[0].placement.y-.35)<.0001);
  canvas.listeners.pointerdown(event(390,270));canvas.listeners.pointermove(event(450,300));canvas.listeners.pointerup(event(450,300));
  const mark=product.decorations[0];
  assert.equal(mark.widthMm,100);assert.ok(mark.visualScale>1);
  const visualWidth=mark.widthMm*mark.visualScale;
  context.currentBrief.keepPrintDimensions=keepPrintDimensions;
  const {applyPendingResizes}=require('../src/services/proofLayout');
  applyPendingResizes(context.currentBrief);
  assert.equal(mark.widthMm,keepPrintDimensions?100:visualWidth);
  assert.ok(Math.abs(mark.widthMm*mark.visualScale-visualWidth)<1e-8);
  assert.equal(mark.pendingResize,undefined);
  applyPendingResizes(context.currentBrief);
  assert.equal(mark.widthMm,keepPrintDimensions?100:visualWidth);
  assert.equal(dirtyCount,2);assert.equal(mark.manualScale.widthPerMm,.002);assert.equal(mark.manualScale.view,'front');
});

test('customer and title edits retain manual geometry while updating the saved brief names',()=>{
  const brief={customer:'Old',jobTitle:'Old title',products:[{decorations:[{placement:{x:.4,y:.2},widthMm:140}]}]};
  let dirty=false;
  const context={currentBrief:brief,customer:{value:'New customer'},jobTitle:{value:'New title'},markDirty(){dirty=true;},setFeedback(){},sourceChanged(){throw Error('Metadata must not discard placements');}};
  createContext(context);
  const fn=source.slice(source.indexOf('  function metadataChanged()'),source.indexOf("  const customerResults="));
  vm.runInContext(fn+'\nmetadataChanged();',context);
  assert.equal(context.currentBrief,brief);assert.equal(brief.customer,'New customer');assert.equal(brief.jobTitle,'New title');
  assert.deepEqual(brief.products[0].decorations[0],{placement:{x:.4,y:.2},widthMm:140});assert.equal(dirty,true);
});

for(const sandbox of [false,true])test(`opening a saved ${sandbox?'test':'production'} proof restores the editor without generating or saving`,async()=>{
  const calls=[];
  const context={sandbox,localPreview:sandbox,historyEndpoint:sandbox?'tests':'designs',busy:false,designId:null,artworks:[],customer:{},jobTitle:{},request:{},instructions:{},reviewButton:{querySelector:()=>({})},results:element('div'),document:{createElement:element},sessionStorage:{setItem(){}},
    setUploadMode(){},startNewProof(){},showProofEditor(){calls.push('editor');},showDesign(){},setCreating(){},renderHistory(){},renderEditor(){calls.push('restore');},setFeedback(){},
    async fetch(url,options){calls.push([url,options]);return {ok:true,json:async()=>({source:{request:'Saved request',instructions:'Legacy instruction',brief:{products:[]}},artworks:[]})};},
    loadPlacementPreview:async()=>{calls.push('placement');},
    updatePreview(){throw Error('Opening must not save or generate garment views');}
  };
  createContext(context);
  const open=source.slice(source.indexOf('  async function openHistoryProof(job)'),source.indexOf('  async function loadPlacementPreview('));
  vm.runInContext(http+open+'\nthis.open=openHistoryProof;',context);
  await context.open({id:'saved-proof',revision:6,hasPreview:true});
  assert.equal(context.request.value,'Saved request\n\nLegacy instruction');assert.ok(calls.includes('placement'));assert.equal(context.currentBrief.proofRevision,sandbox?undefined:6);assert.equal(context.currentBrief.proofDesignId,sandbox?undefined:'saved-proof');if(sandbox)assert.equal(context.currentBrief.testProofId,'saved-proof');
  assert.equal(context.busy,false);assert.ok(calls.includes('restore'));
  const requests=calls.filter(Array.isArray);assert.equal(requests.length,1);
  assert.equal(requests[0][0],`/api/proof-generator/${sandbox?'tests':'designs'}/saved-proof/source${sandbox?'?test=1':''}`);assert.equal(requests[0][1].method,undefined);
  assert.equal(context.results.children[0].alt,'Previously saved proof');
});

test('dashboard linked proof context preserves the job without the removed reference picker',()=>{
  const fn=source.slice(source.indexOf('  function jobReservation()'),source.indexOf('  window.openLinkedProof='));
  const context={selectedLinkJob:null,design:null,existingReference:{value:'29123'}};createContext(context);
  vm.runInContext(fn+'\nthis.reservation=jobReservation;',context);
  assert.equal(JSON.stringify(context.reservation()),'{}');
  context.selectedLinkJob={source_order_id:50600};
  assert.equal(JSON.stringify(context.reservation()),JSON.stringify({sourceOrderId:50600}));
  context.design={sourceOrderId:50600};assert.equal(JSON.stringify(context.reservation()),'{}');
});

test('approved linked proofs reach the approval gate only when submitting regeneration',async()=>{
  const h=harness();h.context.design.sourceOrderId=50587;let resolveApproval;
  h.context.window={ProofLinks:{beginRegeneration:async(id,proofId)=>{
    assert.equal(id,50587);assert.equal(proofId,'existing-design');h.calls.push('approval');
    return new Promise(resolve=>{resolveApproval=resolve;});
  }}};
  const pending=h.context.run();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(h.calls,['approval']);assert.equal(h.context.busy,true);
  await h.context.run();assert.deepEqual(h.calls,['approval']); // Repeated clicks cannot start a second action.
  resolveApproval(true);h.release();await pending;
  assert.equal(h.calls[0],'approval');assert.ok(h.calls.includes('save'));assert.equal(h.context.busy,false);
});
for(const failed of [false,true])test(`regeneration ${failed?'approval-save failure':'cancel'} leaves the editor and saved proof alone`,async()=>{
  const h=harness();h.context.design.sourceOrderId=50587;
  h.context.window={ProofLinks:{beginRegeneration:async()=>{if(failed)throw Error('Approval save failed');return false;}}};
  await h.context.run();assert.deepEqual(h.calls,['editor']);assert.equal(h.context.busy,false);
  assert.equal(h.context.design.status,'saved');assert.equal(h.context.design.generationStatus,undefined);
  assert.equal(h.context.savedBrief,undefined);
  if(failed)assert.equal(h.context.progressMessage,'Approval save failed');
});

test('temporary gateway and network failures retry reads and recover the saved status',async()=>{
  for(const failure of [502,503,504,'network']){
    let count=0;
    const context={setTimeout:fn=>fn(),fetch:async()=>{count++;if(count===1){if(failure==='network')throw new TypeError('Failed to fetch');return new Response('upstream error',{status:failure});}return Response.json({design:{status:'saved'}});}};
    createContext(context);vm.runInContext(http,context);
    const response=await context.proofFetch('/api/proof-generator/designs/id');
    assert.equal((await context.proofJson(response)).design.status,'saved');assert.equal(count,2);
  }
});
test('gateway retries are bounded and save POSTs are never replayed',async()=>{
  for(const method of ['GET','POST']){
    let count=0;const context={setTimeout:fn=>fn(),fetch:async()=>{count++;return new Response('upstream error',{status:502});}};
    createContext(context);vm.runInContext(http,context);
    const response=await context.proofFetch('/api/proof-generator/save',{method});
    await assert.rejects(context.proofJson(response),/HTTP 502.*check whether saving completed/);
    assert.equal(count,method==='GET'?3:1);
  }
});
test('valid application errors are preserved and do not retry',async()=>{
  let count=0;const context={fetch:async()=>{count++;return Response.json({error:'Artwork needs attention'},{status:422});}};
  createContext(context);vm.runInContext(http,context);
  assert.equal((await context.proofJson(await context.proofFetch('/proof'))).error,'Artwork needs attention');assert.equal(count,1);
});
test('queued proof needs no further completion request before becoming available',async()=>{
  const h=harness();h.context.updatePreview=async()=>{h.context.readyThisRun=true;h.context.design={...h.context.design,designNumber:'29144',status:'save_queued',generationStatus:'complete',hasPdf:true};h.context.currentPreview={issues:[]};};
  h.context.recordProgress=async state=>{h.calls.push(state);if(state==='complete')throw Error('upstream error');};
  const pending=h.context.run();h.release();await pending;
  assert.equal(h.context.design.generationStatus,'complete');assert.ok(!h.calls.includes('error'));assert.ok(!h.calls.includes('complete'));assert.equal(h.context.busy,false);assert.equal(h.context.rowState(h.context.design)[0],'Proof ready');
});
test('cancelled requests are not retried',async()=>{
  let count=0;const error=new Error('Cancelled');error.name='AbortError';
  const context={fetch:async()=>{count++;throw error;}};
  createContext(context);vm.runInContext(http,context);
  await assert.rejects(context.proofFetch('/proof'),{name:'AbortError'});assert.equal(count,1);
});

 test('unresolved preflight stops before approval, reservation and source writes',async()=>{
  const h=harness();h.context.preflightBrief=async()=>false;
  h.context.design.sourceOrderId=50587;
  h.context.window={ProofLinks:{beginRegeneration(){throw Error('Preflight must happen first');}}};
  await h.context.run();assert.deepEqual(h.calls,['editor']);assert.equal(h.context.busy,false);assert.equal(h.context.design.status,'saved');
 });

test('real preflight collects review issues before allocation and retains manual edits',async()=>{
 const calls=[];
 const brief={products:[{code:'JH001',colour:'Black',decorations:[{position:'right sleeve',widthMm:'90',placement:{x:.4,y:.3}}]}]};
 const context={busy:false,request:{value:'Original request'},instructions:{value:''},customer:{value:'Everyone Active'},jobTitle:{value:'Westway'},artworks:[{id:'logo',file:{name:'logo.png'}}],currentBrief:brief,setCreating(){},setFeedback(){},prepareArtworkFile:async()=>{},uploadForm:async b=>b,
  proofFetch:async(url,options)=>{calls.push(url);return {ok:true,json:async()=>({brief:options.body,ready:false,issues:[{path:'products.0.colour',message:'Choose exact black'}]})};},proofJson:r=>r.json(),renderPreflight:issues=>calls.push(issues[0].message)};
 createContext(context);const fn=source.slice(source.indexOf('  async function preflightBrief()'),source.indexOf('  function renderPreflight('));vm.runInContext(fn+'\nthis.check=preflightBrief;',context);
 assert.equal(await context.check(),false);assert.deepEqual(calls,['/api/proof-generator/preflight','Choose exact black']);assert.equal(context.busy,false);assert.deepEqual(brief.products[0].decorations[0].placement,{x:.4,y:.3});assert.equal(brief.products[0].decorations[0].widthMm,'90');
});

for(const sandbox of [false,true])test(`restores editable placement data in ${sandbox?'sandbox':'production'} without saving`,async()=>{
 const brief={products:[{decorations:[{id:'mark',placement:{x:.4,y:.2}}]}]};
 const payload={brief,pages:[{image:'garment',placements:[{id:'mark'}]}],issues:[]};
 let rendered=false;
 const context={sandbox,currentBrief:brief,uploadForm:async b=>b,proofFetch:async(url,options)=>{assert.equal(url,'/api/proof-generator/placement-preview');assert.equal(options.body,brief);return {ok:true};},proofJson:async()=>payload,renderEditor(){rendered=true;}};
 createContext(context);
 const fn=source.slice(source.indexOf('  async function loadPlacementPreview()'),source.indexOf('  async function recordProgress('));
 vm.runInContext(fn+'\nthis.load=loadPlacementPreview;',context);await context.load();
 assert.equal(context.currentPreview,payload);assert.equal(rendered,true);
});

test('folder allocation overlaps view preparation and both finish before numbered rendering',async()=>{
 const h=harness();let releaseFolder,releaseViews;
 const folder=new Promise(resolve=>releaseFolder=resolve),views=new Promise(resolve=>releaseViews=resolve);
 h.context.reserveDesign=async brief=>{h.calls.push('folder-start');await folder;brief.proofDesignId='existing-design';brief.proofRevision=4;brief.reference='30001';h.calls.push('folder-end');};
 h.context.prepareMissingViews=async()=>{h.calls.push('views-start');await views;h.context.currentBrief=structuredClone(h.context.currentBrief);h.calls.push('views-end');};
 const pending=h.context.run();h.release();await new Promise(resolve=>setImmediate(resolve));
 assert.ok(h.calls.includes('folder-start'));assert.ok(h.calls.includes('views-start'));assert.ok(!h.calls.includes('save'));
 releaseFolder();await new Promise(resolve=>setImmediate(resolve));assert.ok(!h.calls.includes('save'));
 releaseViews();await pending;assert.equal(h.context.savedBrief.reference,'30001');assert.equal(h.context.savedBrief.proofRevision,4);
});
test('ready proofs remain accessible while saving and after background save failure',()=>{
 const h=harness();h.context.busy=false;
 for(const status of ['save_queued','saving'])assert.equal(h.context.rowState({id:'other',hasPdf:true,status,generationStatus:'generating'})[0],'Proof ready');
 assert.equal(h.context.rowState({id:'other',hasPdf:true,status:'error',message:'Worker offline'})[0],'Save needs attention');
});
test('the production render queues the proof once and never waits for the worker',async()=>{
 const calls=[];const brief={products:[]};
 const context={currentBrief:brief,designId:'id',design:{revision:2},localPreview:false,sandbox:false,generatingProof:true,selectedLinkJob:null,artworks:[],localStorage:{},crypto:{randomUUID:()=> 'save-key'},setFeedback(){},showDesign(){},renderEditor(){},uploadForm:async(b,originals)=>{assert.equal(originals,true);assert.equal(b.proofSaveKey,'save-key');return b;},proofFetch:async(url)=>{calls.push(url);return {ok:true};},proofJson:async()=>({brief,pages:[],issues:[],design:{id:'id',revision:3,designNumber:'30001',hasPdf:true,status:'save_queued'}}),awaitDesign(){throw Error('Do not wait for the worker');}};
 createContext(context);const fn=source.slice(source.indexOf('  async function updatePreview('),source.indexOf('  async function prepareMissingViews('));
 vm.runInContext(fn+'\nthis.run=()=>updatePreview(true,true,true);',context);await context.run();
 assert.deepEqual(calls,['/api/proof-generator/generate']);assert.equal(context.readyThisRun,true);assert.equal(context.generatingProof,false);assert.equal(context.design.status,'save_queued');
});

// Live regression: the cached editor retained its disabled button after the worker finished.
test('reopening the cached proof enables regeneration after background saving completes',async()=>{
  let creating=true;const preview={pages:[]};
  const context={busy:false,designId:'saved-proof',design:{status:'saving'},artworks:[{}],currentPreview:preview,showProofEditor(){},showDesign(){},setCreating(value){creating=value;}};
  createContext(context);
  const open=source.slice(source.indexOf('  async function openHistoryProof(job)'),source.indexOf('  async function loadPlacementPreview('));
  vm.runInContext(open+'\nthis.open=openHistoryProof;',context);
  const job={id:'saved-proof',status:'saved',revision:1};await context.open(job);
  assert.equal(context.design,job);assert.equal(creating,false);assert.equal(context.currentPreview,preview);
});

test('ADD TO LIVE cancellation never reads source or writes live state; confirmation resumes the same mapped proof',async()=>{
 const fn=source.slice(source.indexOf('  async function addTestToLive(job)'),source.indexOf('  async function saveProofSource()'));
 const requests=[];let confirm=false;
 const context={busy:false,confirmAddToLive:async()=>confirm,renderHistory(){},refreshHistory:async()=>{},historyStatus:{},window:{ProofLinks:{refresh(){}}},proofFetch:async(url,options)=>{requests.push({url,options});return {ok:true};},proofJson:async()=>({complete:true,design:{designNumber:'31001'}})};
 createContext(context);vm.runInContext(fn+'\nthis.promote=addTestToLive;',context);
 await context.promote({id:'test',liveDesignId:'live'});assert.equal(requests.length,0);assert.equal(context.busy,false);
 confirm=true;await context.promote({id:'test',liveDesignId:'live'});assert.equal(requests.length,1);assert.equal(requests[0].url,'/api/proof-generator/tests/test/promote');assert.equal(requests[0].options.body,'{}');assert.match(context.historyStatus.textContent,/31001 added to live/);assert.equal(context.busy,false);
 assert.ok(source.indexOf("promote.textContent='ADD TO LIVE'")<source.indexOf("else if(job.hasPdf){const download="));
 assert.match(source,/promote.className='proof-primary-button'/);
});

test('deletion cancellation makes no request; confirmation deletes and clears the active proof',async()=>{
 let confirm=false,cleared=0,refreshes=0;const requests=[];
 const context={busy:false,designId:'test',confirmAddToLive:async deleting=>{assert.equal(deleting,true);return confirm;},renderHistory(){},historyStatus:{},startNewProof(){cleared++;},showProofList(){},refreshHistory:async()=>{refreshes++;},proofFetch:async(url,options)=>{requests.push({url,options});return {ok:true};},proofJson:async()=>({})};
 createContext(context);
 const fn=source.slice(source.indexOf('  async function deleteTestProof('),source.indexOf('  async function addTestToLive('));
 vm.runInContext(fn+'\nthis.remove=deleteTestProof;',context);
 await context.remove({id:'test',updatedAt:'stamp'});assert.equal(requests.length,0);assert.equal(context.busy,false);
 confirm=true;await context.remove({id:'test',updatedAt:'stamp'});
 assert.equal(requests[0].url,'/api/proof-generator/tests/test');assert.equal(requests[0].options.method,'DELETE');assert.equal(JSON.parse(requests[0].options.body).updatedAt,'stamp');assert.equal(cleared,1);assert.equal(refreshes,1);assert.equal(context.historyStatus.textContent,'Proof deleted.');assert.equal(context.busy,false);
});

for (const [hasEmbroidery,psgNumbers,visible] of [[true,['PSG123'],true],[true,[],false],[false,['PSG123'],false],[false,[],false],[true,undefined,false]]) {
 test(`history PSG field visibility: embroidery=${hasEmbroidery}, numbers=${psgNumbers}`,()=>{
  const block=source.slice(source.indexOf('          if(job.hasEmbroidery'),source.indexOf('          info.append(references);'));
  const references=element('div');
  vm.runInNewContext(block,{job:{hasEmbroidery,psgNumbers},references,document:{createElement:element}});
  assert.equal(references.children.length,visible?1:0);
  if(visible){assert.equal(references.children[0].children[0].textContent,'PSG No');assert.equal(references.children[0].children[1].textContent,'PSG123');}
 });
}

test('placement loading indicator is separate from button feedback and clears on completion or error',()=>{
 const feedback={classList:{toggle(){}}},placementLoading={},historyScreen={hidden:true};
 const context={feedback,placementLoading,historyScreen,designId:'saved'};
 vm.runInNewContext(source.slice(source.indexOf('  function setFeedback('),source.indexOf('  function setCreating('))+';this.set=setFeedback;',context);
 context.set('Loading proof…');assert.equal(placementLoading.hidden,false);assert.equal(feedback.hidden,true);assert.equal(feedback.textContent,'');
 context.set('');assert.equal(placementLoading.hidden,true);
 context.set('Loading proof…');context.set('Preview unavailable',true);assert.equal(placementLoading.hidden,true);assert.equal(feedback.hidden,false);
});
test('placement loading waits for rendered image readiness',async()=>{
 let release;const ready=new Promise(resolve=>release=resolve),brief={products:[]};
 const context={currentBrief:brief,uploadForm:async()=>({}),proofFetch:async()=>({ok:true}),proofJson:async()=>({brief,pages:[]}),renderEditor:()=>ready};
 vm.runInNewContext(source.slice(source.indexOf('  async function loadPlacementPreview()'),source.indexOf('  async function recordProgress('))+';this.load=loadPlacementPreview;',context);
 let done=false;const pending=context.load().then(()=>done=true);await new Promise(resolve=>setImmediate(resolve));assert.equal(done,false);release();await pending;assert.equal(done,true);
});

test('replacing retained artwork refreshes its preview with the same assignment, method and manual geometry',async()=>{
 const item={id:'assigned-logo',file:new File(['old'],'logo.ai'),assignment:'Left breast',notes:'Keep placement',backgroundMode:'auto',url:'old-image'};
 const brief={products:[{decorations:[{artworkId:item.id,method:'transfer print',widthMm:'90',placement:{x:.64,y:.22}}]}]};
 const snapshot=structuredClone(brief);
 const events=[];
 const card={replaceWith:()=>events.push('card')};
 const context={File,busy:false,uploadMode:'artwork',artworks:[item],design:{hasSource:true},currentBrief:brief,currentPreview:{pages:[]},preflightDetails:{},
   setCreating(){},setFeedback(message,error){events.push([message,error]);},prepareArtworkFile:async()=>{},markDirty:()=>events.push('dirty'),
   URL:{revokeObjectURL:value=>events.push(value)},renderArtwork:()=>({querySelector:()=>({focus(){}})}),
   renderEditor(){},loadPlacementPreview:async()=>{events.push('preview');context.currentPreview={pages:[]};},
   sourceChanged:()=>{throw Error('Do not reparse an existing brief');}};
 const sourceBlock=source.slice(source.indexOf('  function artworkFileIssue('),source.indexOf('  function renderArtwork(item)'));
 vm.runInNewContext(sourceBlock+';this.replace=replaceArtwork;',context);
 await context.replace(item,new File(['new'],'logo.eps'),card);
 assert.equal(context.artworks[0].file.name,'logo.eps');
 assert.equal(context.artworks[0].id,item.id);
 assert.equal(context.artworks[0].assignment,item.assignment);
 assert.deepEqual(brief,snapshot);
 assert.deepEqual(events.slice(0,4),['card','old-image','dirty','preview']);
 assert.equal(context.busy,false);
 assert.equal(context.preflightDetails.hidden,true);
 const attached=context.artworks[0];
 await context.replace(attached,new File(['invalid'],'logo.ai'),card);
 assert.equal(context.artworks[0],attached);
 assert.match(events.at(-1)[0],/Create PDF Compatible File/);
 assert.equal(context.busy,false);
 context.crypto=require('node:crypto').webcrypto;
 await context.replace(attached,new File(['changed'],'logo.eps'),card);
 assert.match(context.artworks[0].file.name,/^logo - [a-f\d]{12}\.eps$/);
 assert.equal(await context.artworks[0].file.text(),'changed');
 assert.deepEqual(brief,snapshot);
});

test('regenerate stays busy in the editor during delayed preflight',async()=>{
 const h=harness();let releaseCheck;const check=new Promise(resolve=>releaseCheck=resolve);
 h.context.preflightBrief=()=>check;
 h.context.showProofList=()=>h.calls.push('list');
 const pending=h.context.run();
 assert.deepEqual(h.calls,[]);assert.equal(h.context.busy,true);assert.equal(h.context.rowState(h.context.design)[0],'Pending');
 releaseCheck(true);h.release();await pending;assert.equal(h.calls.filter(x=>x==='list').length,1);
});
test('linked regeneration cancellation returns to the editor without reservation or writes',async()=>{
 const h=harness();h.context.design.sourceOrderId=123;
 h.context.window={ProofLinks:{beginRegeneration:async()=>false}};
 await h.context.run();assert.deepEqual(h.calls,['editor']);assert.equal(h.context.busy,false);
});

test('failed proof history row visibly explains the failure with no pending thumbnail',()=>{
  const historyList=element('div');
  const document={createElement(tag){
    return {...element(tag),classList:{toggle(){}}};
  }};
  const context={document,historyList,design:null,designId:null,busy:false,progressMessage:'',progressError:false,
    historyRows:[{id:'failed',status:'folder_ready',generationStatus:'error',generationMessage:'R369X needs a reviewed template.'}],
    historyWaiting:false,nextOffset:null,historyLoading:false,createNew:{},loadMore:{},currentBrief:null,currentPreview:null,
    lastHistory:'',reviewMessage:value=>value};
  createContext(context);
  const render=source.slice(source.indexOf('  function renderHistory()'),source.indexOf('  async function openSavedProof('));
  vm.runInContext(history+render+'\nrenderHistory();',context);
  const [thumb,,state]=historyList.children[0].children;
  assert.equal(thumb.textContent,'Failed');
  assert.match(state.children[0].textContent,/R369X needs a reviewed template/);
});

test('progress dialog advances monotonically, blocks dismissal, then shows success before returning to the list',async()=>{
 const events=[],classes=new Set(),title={},message={},fill={style:{}},track={setAttribute(k,v){this[k]=v;},querySelector:()=>fill};
 const dialog={open:false,classList:{add:v=>classes.add(v),remove:v=>classes.delete(v)},querySelector:s=>s==='h2'?title:message,showModal(){this.open=true;events.push('open');},close(){this.open=false;events.push('close');}};
 let release;
 const context={progressValue:0,progressDialog:dialog,progressTrack:track,designId:null,showProofList(){events.push('list');},setTimeout(fn){release=fn;}};
 const code=source.slice(source.indexOf('  function startGenerationProgress()'),source.indexOf('  function syncProofVisibility()'));
 vm.runInNewContext(code,context);
 context.startGenerationProgress();assert.equal(dialog.open,true);assert.equal(track['aria-valuenow'],'5');
 context.updateGenerationProgress(55,'Product images ready');context.updateGenerationProgress(40,'Getting your proof number ready');
 assert.equal(fill.style.width,'55%');assert.equal(message.textContent,'Getting your proof number ready');
 const done=context.finishGenerationProgress();assert.equal(dialog.open,true);assert.ok(classes.has('is-complete'));assert.equal(track['aria-valuenow'],'100');assert.equal(title.textContent,'Your proof is ready');assert.deepEqual(events,['open']);
 release();await done;assert.deepEqual(events,['open','close','list']);
});

test('proof panel stays hidden without a preview and appears for generated or saved previews',()=>{
 const context={reviewColumn:{},currentPreview:null,design:null};
 const code=source.slice(source.indexOf('  function syncProofVisibility()'),source.indexOf('  const artworks ='));
 vm.runInNewContext(code,context);context.syncProofVisibility();assert.equal(context.reviewColumn.hidden,true);
 context.currentPreview={pages:[{image:'garment'}]};context.syncProofVisibility();assert.equal(context.reviewColumn.hidden,false);
 context.currentPreview=null;context.design={hasPreview:true};context.syncProofVisibility();assert.equal(context.reviewColumn.hidden,false);
});

test('slow brief reading advances two bounded stages and clears both timers on success or failure',async()=>{
 const code=source.slice(source.indexOf('  async function readBriefWithProgress('),source.indexOf('  // Parsing and preflight'));
 for(const fails of [false,true]){
  const timers=[],cleared=[],updates=[];let settle;
  const context={setTimeout(fn,delay){timers.push({fn,delay});return timers.length;},clearTimeout(id){cleared.push(id);},updateGenerationProgress:(...args)=>updates.push(args),proofFetch:()=>new Promise((resolve,reject)=>{settle=fails?reject:resolve;}),proofJson:r=>r.json()};
  vm.runInNewContext(code,context);const pending=context.readBriefWithProgress({});
  assert.deepEqual(timers.map(t=>t.delay),[4000,10000]);timers.forEach(t=>t.fn());
  assert.deepEqual(updates.map(u=>u[0]),[18,26]);
  if(fails){settle(Error('Parse failed'));await assert.rejects(pending,/Parse failed/);}
  else{settle({ok:true,json:async()=>({brief:{products:[]}})});assert.ok((await pending).brief);}
  assert.deepEqual(cleared,[1,2]);
 }
});
