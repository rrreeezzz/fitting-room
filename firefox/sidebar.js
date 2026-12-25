'use strict';
const el=id=>document.getElementById(id);
const categories={tops:'Top', bottoms:'Bottoms', 'one-pieces':'One-piece'};
let view='studio', previous='studio', selected=null, category='tops', draft={}, jobs=[], saved=[];
let online=false, submitting=false, grabbing=false, polling=false, seqKey, epoch=0, choice=0;
let windowId, grabTimeout;
const previews=new Map();
const MAX_AGE=45*60*1000;
const busy=()=>jobs.some(j=>['processing','queued'].includes(j.status));

function notice(text='', good=false){
  el('message').textContent=text;
  el('message').hidden=!text;
  el('message').classList.toggle('good',good);
}
function report(err){
  show('studio');
  notice(err?.message || 'Unable to save this image. Check Firefox storage.');
}
function show(next) {
  view=next;
  for(const name of ['studio','wardrobe','settings','look'])el(name).hidden=next!==name;
  el('studioTab').setAttribute('aria-pressed',String(next==='studio'||next==='look'&&previous==='studio'));
  el('wardrobeTab').setAttribute('aria-pressed',String(next==='wardrobe'||next==='look'&&previous==='wardrobe'));
  window.scrollTo(0,0);
}
function categoryUI(value) {
  category=Object.hasOwn(categories,value)?value:'tops';
  for(const b of document.querySelectorAll('[data-category]')) b.setAttribute('aria-pressed',String(b.dataset.category===category));
}
function updateButtons(){
  el('pick').disabled=windowId===undefined;
  el('pick').setAttribute('aria-pressed',String(!!grabbing));
  el('pickLabel').textContent=grabbing?'Cancel selection':'Pick from tab';
  el('pickKey').hidden=!!grabbing;
  el('generate').disabled=!draft.person || !draft.garment || submitting || !!grabbing || !online;
  el('cta').textContent=submitting?'Adding…':busy()?'Add to queue':'Try it on';
}
function paint(){
  for(const [which,image,remove] of [['person','portrait','removePerson'],['garment','product','removeGarment']]){
    const full=Boolean(draft[which]);
    if(full)el(image).src=draft[which];else el(image).removeAttribute('src');
    el(image).hidden=el(remove).hidden=!full;
    el(which).classList.toggle('full',full);
    el(which).querySelector('.placeholder').hidden=full;
    el(which).querySelector('.change').hidden=!full;
  }
  el('samples').hidden=!!draft.garment;
  el('samplePerson').hidden=!draft.garment || !!draft.person;
  el('hint').classList.toggle('prompt',!!grabbing);
  el('hint').textContent=grabbing?.mode==='pick'?'Click a highlighted photo or drag to crop. Esc cancels.':
    grabbing?.mode==='area'?'Drag a box around the garment. Esc cancels.':
    grabbing?'Reading the product photo…':
    !draft.garment?'On a new page, press ⌥⇧G or click the Fitting Room toolbar icon. Then click a photo.':
    !draft.person?'Add a photo of one person. Include your hips for tops and knees for longer looks.':
    (draft.method || 'Garment selected')+' · Check the picture and category before rendering.';
  categoryUI(draft.category);
  updateButtons();
}
async function setDraft(change){
  draft={...draft,...change};
  paint();
  await Local.put('photos','current',draft);
}
async function input(which,file){
  const n=++choice;
  try {
    if(which==='garment' && grabbing)await pickFromTab();
    const image=await Fit.normalise(file);
    if(n!==choice)return;
    notice();
    await setDraft(which==='person'?{person:image}:{garment:image,url:'',method:'Your image'});
  } catch(e){ report(e); }
}
async function sample(name){
  const n=++choice;
  if(name!=='model' && grabbing)await pickFromTab();
  const read=async s=>{
    const blob=await (await fetch(browser.runtime.getURL('samples/'+s+'.jpg'))).blob();
    return new Promise((resolve,reject)=>{
      const r=new FileReader(); r.onload=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.readAsDataURL(blob);
    });
  };
  if(name==='model'){
    const person=await read(name);
    if(n===choice) await setDraft({person});
    return;
  }
  const [person,garment]=await Promise.all([draft.person || read('model'),read(name)]);
  if(n!==choice)return;
  notice();
  await setDraft({person,garment,url:'',method:'Sample garment',category:name==='dress'?'one-pieces':'tops'});
}
async function pickFromTab(){
  const task=grabbing;
  const reply=await browser.runtime.sendMessage(task
    ? {type:'cancel-picker',windowId,seq:task.seq}
    : {type:'pick',windowId});
  if(task && grabbing===task)await receive({cancelled:true});
  if(reply?.needsAccess || reply?.restricted){
    el('hint').classList.add('prompt');
    el('hint').textContent=reply.restricted
      ? 'Open a store page in this tab, then press ⌥⇧G to pick a photo.'
      : 'Press ⌥⇧G or click the Fitting Room toolbar icon to give access to this page. Then click the garment.';
  }
}
async function receive(value){
  if(!value)return;
  clearTimeout(grabTimeout);
  grabbing=value.busy?value:false;
  if(grabbing){
    // An unloaded page or restarted extension can leave a stale busy message.
    const remaining=40000-(Date.now()-value.at);
    if(remaining>0)grabTimeout=setTimeout(()=>receive({cancelled:true}),remaining);
    else grabbing=false;
  }
  paint();
  if (value.busy){if(grabbing){show('studio');notice();}return;}
  if(value.cancelled)return;
  if(value.error){show('studio');notice(value.error);return;}
  if(value.image){
    choice++;
    notice();
    show('studio');
    await setDraft({garment:value.image,url:value.url,method:value.method,seq:value.seq});
  }
}
function confirmAction(title,text){
  const dlg=el('confirm');
  el('question').textContent=title;
  el('consequence').textContent=text;
  dlg.returnValue='cancel';
  return new Promise(resolve=>{
    dlg.addEventListener('close',()=>resolve(dlg.returnValue==='yes'),{once:true});
    dlg.showModal();
  });
}
function make(tag,content){
  const item=document.createElement(tag);
  if(content)item.textContent=content;
  return item;
}
function listJobs(){
  el('jobs').hidden=!jobs.length;
  const list=[];
  for(const job of jobs){
    const row=make('button');row.className='job';
    const img=make('img');img.src=job.garment;img.alt='';
    const details=make('span');
    const label=job.error || Fit.progressText(job.status,job);
    const sub=make('small',label);
    if(job.error)sub.className='fail';
    details.append(make('strong',categories[job.category]),sub);
    if(job.status==='processing'){
      const bar=make('progress');bar.max=job.progress?.steps||10;
      if(job.progress?.step)bar.value=job.progress.step;
      bar.setAttribute('aria-label','Image progress');
      details.append(bar);
    }
    row.append(img,details,make('span',job.error?'↻':job.status==='completed'?'›':'…'));
    row.disabled=!job.error && !previews.has(job.id);
    row.onclick=async()=>{
      if(job.error){
        choice++;
        await setDraft({person:job.person,garment:job.garment,category:job.category,url:job.url,method:'Previous selection'});
        await Local.drop('queue',job.id);
        jobs=jobs.filter(j=>j!==job);listJobs();
        notice('Choose a different image or try this pair again.',true);
        window.scrollTo(0,0);
      }else openLook({...job,result:previews.get(job.id)},'studio');
    };
    list.push(row);
  }
  el('jobList').replaceChildren(...list);
  updateButtons();
}
async function wardrobe(){
  saved=(await Local.list('wardrobe')).sort((a,b)=>b.savedAt-a.savedAt);
  el('savedCount').textContent=saved.length;
  el('empty').hidden=!!saved.length;
  el('clearSaved').hidden=!saved.length;
  el('collection').replaceChildren(...saved.map(look=>{
    const card=make('button');card.className='card';
    const img=make('img');img.src=look.result;img.alt=categories[look.category]+' preview';
    card.append(img,document.createTextNode(categories[look.category]+' · '+new Date(look.savedAt).toLocaleDateString(undefined,{day:'numeric',month:'short'})));
    card.onclick=()=>openLook(look,'wardrobe');
    return card;
  }));
}
function slide(n){
  el('slider').value=n;
  el('compare').style.setProperty('--split',n+'%');
  el('divider').hidden=n==0 || n==100;
}
function openLook(look,from){
  if(!look.result)return;
  previous=from;
  selected=look;
  el('before').src=look.person;
  el('after').src=look.result;
  el('reference').src=look.garment;
  el('categoryName').textContent=categories[look.category];
  el('productLink').hidden=!Fit.webURL(look.url);
  el('productLink').href=Fit.webURL(look.url);
  el('duration').textContent=look.ms?Math.round(look.ms/1000)+' s · including queue':'Preview';
  el('download').href=look.result;
  el('download').download='try-on-'+look.id.slice(0,8)+'.jpg';
  el('save').textContent=saved.some(l=>l.id===look.id)?'Unsave':'Save look';
  slide(0);show('look');
}
function forgetLook(){
  selected=null;
  for(const id of ['after','before','reference'])el(id).removeAttribute('src');
  for(const id of ['download','productLink'])el(id).removeAttribute('href');
}
async function save(){
  if(!selected)return;
  const look=selected;
  if(saved.some(l=>l.id===look.id)){
    if(!await confirmAction('Remove saved look?','This deletes the saved copy from your wardrobe.'))return;
    await Local.drop('wardrobe',look.id);
    if(view==='look'&&previous==='wardrobe'){show('wardrobe');forgetLook();}
  } else {
    await Local.put('wardrobe',look.id,{...look,savedAt:Date.now()});
  }
  await wardrobe();
  if(selected===look)el('save').textContent=saved.some(l=>l.id===look.id)?'Unsave':'Save look';
}
function connection(ok,reason){
  online=ok;
  el('status').classList.toggle('ready',ok);
  el('status').querySelector('span').textContent=ok?'Mac connected':'Mac offline';
  el('offline').hidden=ok;
  el('offlineText').textContent=reason || '';
  updateButtons();
}
async function generate(){
  if(el('generate').disabled)return;
  const snap={...draft,category}, rev=epoch;
  submitting=true; updateButtons();notice();
  try{
    const reply=await Engine.submit(snap.person,snap.garment,snap.category);
    if(rev!==epoch)return;
    const job={...snap,id:reply.id,created:Date.now(),status:'queued',position:reply.position};
    jobs.unshift(job);listJobs();
    await Local.put('queue',job.id,job);
    notice('Added. You can keep browsing while your Mac works.',true);
    el('jobs').scrollIntoView({block:'nearest'});
  }catch(e){notice(e.message);}
  finally{submitting=false;updateButtons();}
}
async function refresh(job,rev){
  let reply;
  try{reply=await Engine.job(job.id);}
  catch(e){if(e.code!==404)throw e;reply={status:'failed',error:{message:e.message}};}
  if(epoch!==rev || !jobs.includes(job))return;
  job.status=reply.status;job.position=reply.position;job.progress=reply.progress;
  if(reply.status==='completed'){
    if(!/^data:image\/(jpeg|png|webp);base64,/.test(reply.result_image)){
      job.status='failed';job.error='Invalid model output. Try again.';return;
    }
    job.ms=reply.ms;
    previews.set(job.id,reply.result_image);
    notice('Preview ready. Open it in Recent try-ons.',true);
    if(view==='studio' && jobs[0]===job && draft.garment===job.garment && draft.person===job.person && category===job.category && !grabbing){
      openLook({...job,result:reply.result_image},'studio');
    }
  }
  if(reply.status==='failed'){
    job.error=reply.error?.message || 'Could not render. Try another image.';
    notice(job.error);
  }
}
async function removeOldJobs(){
  const tooOld=jobs.filter(j=>Date.now()-j.created>MAX_AGE);
  if(!tooOld.length)return;
  jobs=jobs.filter(j=>!tooOld.includes(j));
  for(const old of tooOld){
    previews.delete(old.id);
    await Local.drop('queue',old.id);
  }
  listJobs();
}
async function poll(){
  if(polling)return;
  polling=true;
  const rev=epoch;
  try{
    await removeOldJobs();
    const info=await Engine.health();
    if(!info.ready || info.device!=='mps') throw Error('Start the local Apple GPU model.');
    connection(true);
    for(const job of [...jobs]){
      if(!job.error && !previews.has(job.id))await refresh(job,rev);
    }
  }catch(e){connection(false,e.message);}
  finally{
    polling=false;
    listJobs();
  }
}
async function clearQueue(){
  epoch++;
  jobs=[];previews.clear();forgetLook();
  await Local.clear('queue');
  listJobs();notice();
}
async function init(){
  const win=await browser.windows.getCurrent();
  windowId=win.id;
  seqKey='garment-'+win.id;
  draft=await Local.get('photos','current')||{};
  for(const record of await Local.list('queue')){
    if(Date.now()-record.created>MAX_AGE)await Local.drop('queue',record.id);
    else jobs.push(record);
  }
  jobs.sort((a,b)=>b.created-a.created);
  paint();listJobs();await wardrobe();
  browser.storage.onChanged.addListener((changes,area)=>{
    if(area==='session' && changes[seqKey]?.newValue)receive(changes[seqKey].newValue).catch(report);
  });
  const pending=(await browser.storage.session.get(seqKey))[seqKey];
  if(pending && pending.seq!==draft.seq)await receive(pending);
  el('pick').onclick=()=>pickFromTab().catch(report);
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape' && grabbing && !el('confirm').open){
      e.preventDefault();
      pickFromTab().catch(report);
    }
  });
  for(const which of ['person','garment']){
    const zone=el(which), file=el(which+'File');
    zone.onclick=()=>file.click();
    file.onchange=()=>{if(file.files[0])input(which,file.files[0]);file.value='';};
    zone.ondragover=e=>{e.preventDefault();zone.classList.add('drag');};
    zone.ondragleave=()=>zone.classList.remove('drag');
    zone.ondrop=e=>{
      e.preventDefault();zone.classList.remove('drag');
      const dropped=e.dataTransfer.files[0];
      if(dropped)input(which,dropped);else notice('Drop a file from Finder, or right-click the product photo.');
    };
  }
  document.addEventListener('paste',e=>{
    if(view!=='studio')return;
    const file=e.clipboardData?.files?.[0];
    if(file){e.preventDefault();input(document.activeElement===el('person')?'person':'garment',file);}
  });
  el('samplePerson').onclick=()=>sample('model').catch(report);
  el('removePerson').onclick=()=>{choice++;notice();setDraft({person:null}).catch(report);};
  el('removeGarment').onclick=async()=>{
    if(grabbing)await pickFromTab().catch(report);
    choice++;notice();
    browser.storage.session.remove(seqKey).catch(report);
    setDraft({garment:null,method:'',url:''}).catch(report);
  };
  for(const b of document.querySelectorAll('[data-category]'))b.onclick=()=>setDraft({category:b.dataset.category}).catch(report);
  for(const b of document.querySelectorAll('[data-example]'))b.onclick=()=>sample(b.dataset.example).catch(report);
  el('studioTab').onclick=()=>show('studio');
  el('wardrobeTab').onclick=()=>{wardrobe().catch(report);show('wardrobe');};
  el('options').onclick=()=>show(view==='settings'?'studio':'settings');
  el('closeOptions').onclick=()=>show('studio');
  el('generate').onclick=generate;
  el('status').onclick=el('retry').onclick=poll;
  el('slider').oninput=e=>slide(e.target.value);
  el('showBefore').onclick=()=>slide(100);
  el('showAfter').onclick=()=>slide(0);
  el('back').onclick=()=>{show(previous);forgetLook();};
  el('save').onclick=()=>save().catch(report);
  el('clearJobs').onclick=async()=>{
    if(await confirmAction('Clear recent try-ons?','This removes recent previews and job details. The Mac will finish jobs already submitted.'))await clearQueue();
  };
  el('clearSaved').onclick=async()=>{
    if(await confirmAction('Delete all saved looks?','This permanently clears your local wardrobe.')){
      await Local.clear('wardrobe');await wardrobe();forgetLook();
    }
  };
  el('reset').onclick=async()=>{
    if(!await confirmAction('Clear all fitting room data?','Delete photos, selections, recent jobs and saved looks in this Firefox profile. Jobs on the Mac will finish.'))return;
    if(grabbing)await pickFromTab().catch(report);
    choice++;draft={};grabbing=false;
    await clearQueue();await Local.clear('wardrobe');await Local.clear('photos');await browser.storage.session.clear();
    await wardrobe();paint();show('studio');notice('Local fitting room data cleared.',true);
  };
  await poll();
  let tick=0;
  setInterval(()=>{if(busy()||++tick%4===0)poll();},2000);
}
init().catch(report);
