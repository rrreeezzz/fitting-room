'use strict';
const TRY='try-garment', AREA='select-area';
browser.runtime.onInstalled.addListener(async () => {
  await browser.menus.removeAll();
  browser.menus.create({id:TRY, title:'Try it on', contexts:['image']});
  browser.menus.create({id:AREA, title:'Select garment area', contexts:['page','link','image']});
});

const active=new Map();
const currentTab=async windowId=>(await browser.tabs.query({active:true,windowId}))[0];
async function assertActive(tab){
  const current=await currentTab(tab.windowId);
  if(current?.id!==tab.id || (tab.url && tab.url!==current.url))throw Error('The shopping tab changed.');
}
async function inject(tabId,options,frameId=0){
  const [entry]=await browser.scripting.executeScript({
    target:{tabId,frameIds:[frameId]},func:selectGarment,args:[options]
  });
  if(!entry || entry.error || entry.result===undefined)throw Error('Page unavailable.');
  return entry.result;
}
async function capture(tab,rect){
  if(!rect || !Fit.cropBox(rect,rect.vw,rect.vh))throw Error('No visible garment.');
  await assertActive(tab);
  const data=await browser.tabs.captureVisibleTab(tab.windowId,{format:'png'});
  await assertActive(tab);
  return Fit.normalise(await (await fetch(data)).blob(),rect);
}
async function choose(task){
  const {tab,seq,mode,info}=task;
  const frame=mode==='menu' ? info.frameId || 0 : 0;
  const args={mode,seq};
  if(mode==='menu'){
    args.targetElementId=info.targetElementId;
    args.srcUrl=info.srcUrl;
  }else{
    // Let Firefox finish resizing the page when the sidebar first opens.
    if(task.opening)await new Promise(resolve=>setTimeout(resolve,350));
    if(task.cancelled)return null;
    await assertActive(tab);
  }
  if(task.cancelled)return null;
  let found;
  try{
    found=await inject(tab.id,args,frame);
  }catch(e){
    if(mode!=='menu')throw e;
    found={srcUrl:info.srcUrl};
  }
  if(!found || task.cancelled)return null;
  if(found.data)return {image:found.data,method:'Product photo'};
  if(found.area)return {image:await capture(tab,found.area),method:'Selected area'};

  // Fetch only the photo explicitly selected, without the store's credentials.
  const url=Fit.webURL(found.srcUrl);
  if(url.startsWith('https://')){
    try{
      const res=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(4500)});
      if(res.ok && Number(res.headers.get('Content-Length'))<=33554432){
        return {image:await Fit.normalise(await res.blob()),method:'Product photo'};
      }
    }catch{ /* A visible crop can still work when the store blocks a fetch. */ }
  }
  if(frame)throw Error('Select the area on the main page.');
  if(task.cancelled)return null;
  await assertActive(tab);
  // Re-check the photo under the pointer in case the gallery or scroll position changed.
  const locate={...args,mode:'locate',srcUrl:found.srcUrl};
  if(found.point)locate.point=found.point;
  const rect=await inject(tab.id,locate);
  if(task.cancelled)return null;
  return {image:await capture(tab,rect),method:'Visible crop'};
}

function stop(task){
  if(!task)return;
  task.cancelled=true;
  active.delete(task.tab.windowId);
  browser.tabs.sendMessage(task.tab.id,{type:'cancel-picker',seq:task.seq},{frameId:0}).catch(()=>{});
}
function cancel(task){
  stop(task);
  return browser.storage.session.set({[task.key]:{cancelled:true,seq:task.seq}});
}
async function start(tab,mode,info={},opening=false){
  const key='garment-'+tab.windowId, seq=crypto.randomUUID();
  stop(active.get(tab.windowId));
  const task={tab,seq,key,info,mode,opening};
  active.set(tab.windowId,task);
  const write=payload=>!task.cancelled && browser.storage.session.set({[key]:{...payload,seq}});
  try{
    await write({busy:true,at:Date.now(),mode});
    const result=await choose(task);
    if(!result || task.cancelled)return write({cancelled:true});
    if(mode!=='menu')await assertActive(tab);
    await write({...result,url:Fit.webURL(info.pageUrl || tab.url)});
  }catch{
    await write({error:mode==='pick'
      ? 'Couldn’t pick that photo. Try dragging a box on a store page, or paste a screenshot here.'
      : 'Couldn’t read this image. Right-click the page and choose “Select garment area”, or paste a screenshot.'});
  }finally{
    if(active.get(tab.windowId)===task)active.delete(tab.windowId);
  }
}

// The toolbar button and its shortcut grant activeTab on a fresh page.
// Opening a Firefox sidebar by itself does not grant that access.
browser.action.onClicked.addListener(tab=>{
  browser.sidebarAction.open().catch(()=>{});
  if(!tab?.id || !Fit.webURL(tab.url))return;
  return start(tab,'pick',{},true);
});
browser.menus.onClicked.addListener((info,tab)=>{
  if(![TRY,AREA].includes(info.menuItemId) || !tab?.id)return;
  browser.sidebarAction.open().catch(()=>{});
  return start(tab,info.menuItemId===TRY?'menu':'area',info,true);
});
browser.runtime.onMessage.addListener((message,sender)=>{
  if(sender.url!==browser.runtime.getURL('sidebar.html') || !Number.isInteger(message?.windowId))return;
  const id=message.windowId;
  if(message.type==='cancel-picker'){
    const task=active.get(id);
    if(task && task.seq===message.seq)return cancel(task);
  }
  if(message.type==='pick'){
    return currentTab(id).then(tab=>{
      if(!tab?.url)return {needsAccess:true};
      if(!Fit.webURL(tab.url))return {restricted:true};
      return start(tab,'pick');
    });
  }
});
browser.tabs.onActivated.addListener(({windowId,tabId})=>{
  const task=active.get(windowId);
  if(task && task.tab.id!==tabId)return cancel(task);
});
browser.tabs.onRemoved.addListener((tabId,{windowId})=>{
  const task=active.get(windowId);
  if(task?.tab.id===tabId)return cancel(task);
});
browser.windows.onRemoved.addListener(id=>{
  stop(active.get(id));
  browser.storage.session.remove('garment-'+id);
});
