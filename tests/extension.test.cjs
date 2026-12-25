const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const dir = path.join(__dirname,'..','firefox');
const read = f=>fs.readFileSync(path.join(dir,f),'utf8');
const Fit = require('../firefox/common.js');

test('only the local model has persistent host permission',()=>{
  const m=JSON.parse(read('manifest.json'));
  assert.equal(m.manifest_version,3);
  assert.deepEqual(m.host_permissions,['http://127.0.0.1/*']);
  assert(!m.web_accessible_resources);
  assert(!m.content_scripts);
  assert.deepEqual(m.permissions,['activeTab','scripting','menus','storage']);
  assert.equal(m.commands._execute_action.suggested_key.default,'Alt+Shift+G');
  for(const name of [...m.background.scripts,m.action.default_icon,m.sidebar_action.default_panel]){
    assert(fs.existsSync(path.join(dir,name)));
  }
});
test('all controls have unique targets and packaged scripts',()=>{
  const html=read('sidebar.html');
  const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(ids).size,ids.length);
  for(const [,name] of read('sidebar.js').matchAll(/el\('([^']+)'\)/g))assert(ids.includes(name),name);
  for(const [,file] of html.matchAll(/(?:src|href)="([^"]+)"/g))assert(fs.existsSync(path.join(dir,file)),file);
  for(const name of ['sidebar.js','background.js','picker.js','store.js','common.js'])new vm.Script(read(name));
});
test('validates product links and rejects credential-bearing links',()=>{
  assert.equal(Fit.webURL('https://www.example.org/store?a=3#x'),'https://www.example.org/store?a=3');
  for(const url of ['javascript:evil()','data:,abc','blob://x','file:///c','http://user:pw@example.org',undefined])assert.equal(Fit.webURL(url),'');
});
test('scales and clips a retina crop without including surrounding pixels',()=>{
  const rect={vw:400,vh:300,x:-5,y:30,w:80,h:290};
  assert.deepEqual(Fit.cropBox(rect,800,600),{x:0,y:60,w:150,h:540});
  for(const invalid of [{...rect,x:405},{...rect,y:-400},{...rect,h:8},{...rect,x:NaN},null])
    assert.equal(Fit.cropBox(invalid,800,600),null);
});
test('links the correct extension menu and opens the sidebar synchronously',async()=>{
  let listener,installed,opened=false;
  const items=[],storage=[];
  const browser={runtime:{onInstalled:{addListener:fn=>installed=fn},onMessage:{addListener(){}}},
    tabs:{onActivated:{addListener(){}},onRemoved:{addListener(){}}},
    action:{onClicked:{addListener(){}}},windows:{onRemoved:{addListener(){}}},
    menus:{removeAll:async()=>{},create:x=>items.push(x),onClicked:{addListener:fn=>listener=fn}},
    sidebarAction:{open(){opened=true;return Promise.resolve();}},
    scripting:{executeScript:async()=>[{result:{data:'product-data'}}]},
    storage:{session:{set:async value=>storage.push(value)}}};
  const ctx=vm.createContext({browser,Fit,crypto,setTimeout});
  vm.runInContext(read('picker.js')+'\n'+read('background.js'),ctx);
  await installed();assert.equal(items.length,2);
  listener({menuItemId:items[0].id,targetElementId:9,pageUrl:'https://shop.example/item'},{id:7,windowId:3});
  assert.equal(opened,true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(storage[0]['garment-3'].busy,true);
  assert.equal(storage[1]['garment-3'].image,'product-data');
  assert.equal(storage[1]['garment-3'].url,'https://shop.example/item');
});
function api(){
  let status=200;
  const calls=[];
  class Response {
    constructor(data,code){this.ok=code>=200&&code<300;this.status=code;this.json=async()=>data;}
  }
  const ctx=vm.createContext({browser:{runtime:{getURL:f=>'moz-extension://sample/'+f}},
    indexedDB:{open:()=>({})},AbortSignal,fetch:async(url,opt)=>{
      if(url==='moz-extension://sample/connection.json')return new Response({token:'a'.repeat(64)},200);
      calls.push({url,opt});
      return new Response({id:'b'.repeat(32),status:'queued'},status);
    }});
  vm.runInContext(read('store.js')+'\nglobalThis.engine=Engine;',ctx);
  return {calls,engine:ctx.engine,reply:code=>status=code};
}
test('submits exactly two photos to authenticated loopback with measured settings',async()=>{
  const {calls,engine}=api();
  const {id}=await engine.submit('portrait','garment','tops');
  await engine.job(id);
  assert.equal(calls[0].url,'http://127.0.0.1:7861/v1/tryon');
  assert.equal(calls[1].url,calls[0].url+'/'+id);
  for (const {opt} of calls){
    assert.equal(opt.headers.Authorization,'Bearer '+'a'.repeat(64));
    assert.equal(opt.redirect,'error');
    assert.equal(opt.credentials,'omit');
  }
  assert.deepEqual(JSON.parse(calls[0].opt.body),{person_image:'portrait',garment_image:'garment',category:'tops',garment_photo_type:'auto',num_timesteps:10,seed:42});
});
test('provides actionable error messages for connection and queue problems',async()=>{
  const {engine,reply}=api();
  for(const [code,detail] of [[401,/Reload/],[404,/expired/],[429,/queue is full/]]){
    reply(code);
    await assert.rejects(engine.job('b'.repeat(32)),detail);
  }
  assert.equal(Fit.progressText('processing',{progress:{step:4,steps:10}}),'Rendering · 4 / 10');
});

// Lightweight DOM and browser stand-ins exercise the real sidebar event handlers.
function harness(){
  const tables={photos:new Map(),queue:new Map(),wardrobe:new Map()};
  const Local={
    get:async(t,k)=>structuredClone(tables[t].get(k)),list:async t=>structuredClone([...tables[t].values()]),
    put:async(t,k,v)=>tables[t].set(k,structuredClone(v)),
    drop:async(t,k)=>tables[t].delete(k),clear:async t=>tables[t].clear()
  };
  let reply={status:'processing',progress:{step:3,steps:10}};
  const Engine={health:async()=>({ready:true,device:'mps'}),submit:async()=>({id:'c'.repeat(32),position:1}),
    job:async()=>reply};
  async function boot(sendMessage){
    function element(tagName){
      const parts=new Map(), listeners={};
      const elem={tagName,children:[],classList:{toggle(){},add(){},remove(){}},style:{setProperty(k,v){this[k]=v;}},
        setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];},
        querySelector(q){if(!parts.has(q))parts.set(q,element('span'));return parts.get(q);},
        addEventListener(name,fn){listeners[name]=fn;},append(...nodes){this.children.push(...nodes);},
        replaceChildren(...nodes){this.children=nodes;},scrollIntoView(){},showModal(){this.returnValue='yes';listeners.close();}};
      return elem;
    }
    const ids=Object.fromEntries([...read('sidebar.html').matchAll(/\bid="([^"]+)"/g)].map(([,id])=>[id,element(id)]));
    const document={getElementById:name=>ids[name],createElement:element,createTextNode:text=>({text}),addEventListener(){},querySelectorAll:()=>[]};
    const browser={runtime:{sendMessage},storage:{session:{get:async()=>({}),clear:async()=>{}},onChanged:{addListener(){}}},windows:{getCurrent:async()=>({id:9})}};
    const ctx=vm.createContext({Local,Engine,document,browser,Fit,window:{scrollTo(){}},setInterval(){},setTimeout,clearTimeout});
    await vm.runInContext(read('sidebar.js'),ctx);
    return {ids,run:s=>vm.runInContext(s,ctx)};
  }
  return {boot,tables,Engine,respond:r=>reply=r};
}
test('retains the right portrait through queue, sidebar close, compare, save and reset',async()=>{
  const {boot,tables,respond}=harness();
  const draft={person:'first-photo',garment:'first-product',url:'https://example.org/a',category:'tops'};
  tables.photos.set('current',draft);
  const a=await boot();
  assert.equal(a.ids.generate.disabled,false);
  await a.ids.generate.onclick();
  assert.equal(tables.queue.size,1);
  const b=await boot();
  assert.equal(b.run('jobs[0].progress.step'),3);
  assert.equal(b.ids.cta.textContent,'Add to queue');
  await b.run("receive({image:'second-product',seq:'s2',url:'https://shop.example/2'})");
  respond({status:'completed',ms:88200,result_image:'data:image/jpeg;base64,UkVTVUxU'});
  await b.run('poll()');
  assert.equal(b.run('view'),'studio');
  assert.equal(b.ids.product.src,'second-product');
  await b.ids.jobList.children[0].onclick();
  assert.equal(b.run('view'),'look');
  assert.equal(b.ids.before.src,'first-photo');
  assert.equal(b.ids.reference.src,'first-product');
  b.ids.slider.oninput({target:{value:40}});
  assert.equal(b.ids.compare.style['--split'],'40%');
  await b.ids.save.onclick();
  assert.equal(tables.wardrobe.size,1);
  assert.equal(b.ids.save.textContent,'Unsave');
  await b.ids.clearJobs.onclick();
  assert.equal(tables.queue.size,0);
  assert.equal(tables.wardrobe.size,1);
  const c=await boot();
  assert.equal(c.ids.collection.children.length,1);
  c.ids.collection.children[0].onclick();
  assert.equal(c.ids.after.src,'data:image/jpeg;base64,UkVTVUxU');
  c.ids.options.onclick();
  await c.ids.reset.onclick();
  for (const t of Object.values(tables)) assert.equal(t.size,0);
  assert.equal(c.ids.generate.disabled,true);
  assert.equal(c.ids.portrait.src,undefined);
});
test('a failed pose check is recoverable, and an unavailable Mac does not lose the photo',async()=>{
  const {boot,Engine,tables,respond}=harness();
  tables.photos.set('current',{person:'portrait',garment:'shirt'});
  const ui=await boot();
  await ui.ids.generate.onclick();
  respond({status:'failed',error:{message:'No shoulders visible.'}});
  await ui.run('poll()');
  assert.equal(ui.ids.message.textContent,'No shoulders visible.');
  await ui.ids.jobList.children[0].onclick();
  assert.equal(tables.queue.size,0);
  Engine.health=async()=>{throw Error('offline');};
  await ui.run('poll()');
  assert.equal(ui.ids.generate.disabled,true);
  assert.equal(ui.ids.offline.hidden,false);
  assert.equal(ui.ids.portrait.src,'portrait');
});

// Exercise the toolbar or sidebar all the way through serialized injection on a
// separate page, with a zoom layer in front of an image supplied by a CDN.
function storePage({access=true,blocked=false,css=false,rotate=false}={}){
  const events={}, listeners={}, writes=[], injected=[], requests=[], shots=[];
  let opened=false,overlay,tab={id:71,windowId:9,url:access?'https://shop.example/coat':undefined};
  const sidebar={url:'moz-extension://local/sidebar.html'};
  const event=name=>({addListener:fn=>events[name]=fn});
  const wire=(type,fn,{signal}={})=>{
    listeners[type]=fn;
    signal?.addEventListener('abort',()=>delete listeners[type],{once:true});
  };
  const rect={left:35,top:25,width:340,height:460};
  const productURL='https://cdn.example/coat-large.webp';
  class HTMLImageElement{
    complete=true;naturalWidth=1800;naturalHeight=2400;
    currentSrc=productURL;src='https://cdn.example/thumb.webp';
    getBoundingClientRect(){return rect;}
  }
  const img=new HTMLImageElement();
  const layer={getBoundingClientRect:()=>rect};
  const canvas={
    getContext:()=>({fillRect(){},drawImage(source){assert.equal(source,img);}}),
    toDataURL(){if(blocked)throw Error('Cross-origin pixels');return 'data:image/jpeg;base64,UkVBTA==';}
  };
  const document={
    documentElement:{append:node=>overlay=node},images:css?[]:[img],
    elementsFromPoint:(x,y)=>x<35 || y<25 ? [] : [overlay,layer,...(css?[]:[img])].filter(Boolean),
    addEventListener:wire,
    createElement(tag){
      if(tag==='canvas')return canvas;
      const actions={};
      return {style:{},attachShadow:()=>({append:(box,hint)=>Object.assign(actions,{box,hint})}),
        addEventListener:(name,fn)=>actions[name]=fn,actions,setPointerCapture(){},remove(){overlay=null;}};
    }
  };
  let cancelListener;
  const page=vm.createContext({
    document,HTMLImageElement,innerWidth:1000,innerHeight:740,AbortController,
    getComputedStyle:()=>({backgroundImage:css?'url("'+productURL+'")':'none'}),
    browser:{runtime:{onMessage:{addListener:fn=>cancelListener=fn,removeListener:()=>cancelListener=null}}},
    setTimeout:fn=>fn,clearTimeout(){},requestAnimationFrame:setImmediate,cancelAnimationFrame:clearImmediate,
    addEventListener:wire
  });
  const browser={
    runtime:{getURL:name=>'moz-extension://local/'+name,onInstalled:event('install'),onMessage:event('message')},
    action:{onClicked:event('action')},menus:{onClicked:event('menu')},windows:{onRemoved:event('removed')},
    sidebarAction:{open(){opened=true;return Promise.resolve();}},
    tabs:{onActivated:event('activate'),onRemoved:event('tabRemoved'),query:async q=>q.windowId===9?[tab]:[],
      sendMessage:async(id,msg)=>cancelListener?.(msg),
      captureVisibleTab:async id=>{shots.push(id);return 'data:image/png;base64,c2hvdA==';}},
    scripting:{async executeScript({target,func,args}){
      injected.push({target,args});
      const run=vm.runInContext('('+func.toString()+')',page);
      return [{result:await run(...structuredClone(args))}];
    }},
    storage:{session:{set:async value=>writes.push(value['garment-9'])}}
  };
  const bg=vm.createContext({browser,crypto,AbortSignal,setTimeout:fn=>setImmediate(fn),
    Fit:{...Fit,normalise:async(blob,r)=>'cropped '+[r.x,r.y,r.w,r.h].join(',')},
    fetch:async(url,options)=>{
      if(url.startsWith('data:image/'))return {blob:async()=>({})};
      requests.push({url,options});
      if(rotate)img.currentSrc='https://cdn.example/another-coat.webp';
      throw Error('Denied');
    }});
  vm.runInContext(read('picker.js')+'\n'+read('background.js'),bg);
  return {events,tab,shots,writes,injected,requests,listeners,img,canvas,
    wasOpened:()=>opened,overlay:()=>overlay,
    message:(msg,sender=sidebar)=>events.message(msg,sender),
    async ready(){for(let i=0;i<8 && !overlay;i++)await new Promise(r=>setImmediate(r));assert(overlay);},
    pointer(name,x=100,y=130){overlay.actions['pointer'+name]({isTrusted:true,button:0,pointerId:1,clientX:x,clientY:y,
      preventDefault(){},stopPropagation(){}});},
    switchTab(){tab={id:72,windowId:9};return events.activate({windowId:9,tabId:72});}
  };
}
test('toolbar highlights the actual store photo, then reads it without downloading or capturing the page',async()=>{
  const p=storePage();
  const reply=p.events.action(p.tab);
  assert.equal(p.wasOpened(),true);
  await p.ready();
  assert.equal(p.writes[0].mode,'pick');
  assert.equal(p.injected[0].target.tabId,71);
  assert.deepEqual(Object.keys(p.injected[0].args[0]).sort(),['mode','seq']);
  p.pointer('move');await new Promise(r=>setImmediate(r));
  assert.equal(p.overlay().actions.box.style.width,'340px');
  p.pointer('down');p.pointer('up');
  await reply;
  assert.equal(p.writes.at(-1).image,'data:image/jpeg;base64,UkVBTA==');
  assert.equal(p.writes.at(-1).url,p.tab.url);
  assert.equal(p.canvas.height,1536);
  assert.equal(p.overlay(),null);
  assert.deepEqual(Object.keys(p.listeners),[]);
  assert.equal(p.requests.length+p.shots.length,0);
});
test('sidebar selects the right window and offers a permission-free shortcut on a new tab',async()=>{
  const p=storePage({access:false}), {boot,tables}=harness();
  tables.photos.set('current',{person:'portrait',garment:'previous'});
  const ui=await boot(p.message);
  await ui.ids.pick.onclick();
  assert.match(ui.ids.hint.textContent,/⌥⇧G/);
  assert.equal(p.injected.length,0);
  assert.equal(ui.ids.product.src,'previous');
  p.tab.url='about:preferences';
  await ui.ids.pick.onclick();
  assert.match(ui.ids.hint.textContent,/store page/);
  assert.equal(p.injected.length,0);
  assert.equal(p.message({type:'pick',windowId:9},{url:'https://shop.example/coat'}),undefined);
  p.tab.url='https://shop.example/coat';
  const reply=ui.ids.pick.onclick();
  await p.ready();
  await ui.run('receive('+JSON.stringify(p.writes[0])+')');
  assert.equal(ui.ids.pickLabel.textContent,'Cancel selection');
  assert.equal(ui.ids.generate.disabled,true);
  p.pointer('down');p.pointer('up');
  await reply;
  await ui.run('receive('+JSON.stringify(p.writes.at(-1))+')');
  assert.equal(ui.ids.product.src,'data:image/jpeg;base64,UkVBTA==');
  assert.equal(ui.ids.portrait.src,'portrait');
  assert.equal(ui.ids.generate.disabled,false);
  assert.equal(tables.queue.size,0);
});
test('a blocked responsive image or CSS photo uses its current URL, then only its visible bounds',async()=>{
  for(const css of [false,true]){
    const p=storePage({blocked:true,css});
    const reply=p.events.action(p.tab);
    await p.ready();
    p.pointer('down');p.pointer('up');await reply;
    assert.equal(p.requests[0].url,p.img.currentSrc);
    assert.equal(p.requests[0].options.credentials,'omit');
    assert.equal(p.requests[0].options.referrerPolicy,'no-referrer');
    assert.deepEqual(p.shots,[9]);
    assert.equal(p.writes.at(-1).image,'cropped 35,25,340,460');
  }
});
test('a click on empty space allows another attempt, then a drag crops without any photo request',async()=>{
  const p=storePage();
  const reply=p.events.action(p.tab);
  await p.ready();
  p.pointer('down',8,8);p.pointer('up',8,8);
  assert.match(p.overlay().actions.hint.textContent,/Drag to crop/);
  p.pointer('down',300,420);p.pointer('move',70,50);p.pointer('up',70,50);await reply;
  assert.equal(p.writes.at(-1).image,'cropped 70,50,230,370');
  assert.equal(p.requests.length,0);
});
test('a changing carousel cannot silently replace the chosen image with a different crop',async()=>{
  const p=storePage({blocked:true,rotate:true});
  const reply=p.events.action(p.tab);
  await p.ready();
  p.pointer('down');p.pointer('up');await reply;
  assert.equal(p.shots.length,0);
  assert.match(p.writes.at(-1).error,/dragging a box/);
  assert(!p.writes.some(w=>w.image));
});
test('Escape, sidebar cancellation and switching or closing tabs leave no overlay or new garment',async()=>{
  for(const method of ['escape','sidebar','switch','close']){
    const p=storePage();
    const reply=p.events.action(p.tab);
    await p.ready();
    if(method==='escape')p.listeners.keydown({key:'Escape',preventDefault(){},stopPropagation(){}});
    if(method==='sidebar')await p.message({type:'cancel-picker',windowId:9,seq:p.writes[0].seq});
    if(method==='switch')await p.switchTab();
    if(method==='close')await p.events.tabRemoved(71,{windowId:9});
    await reply;
    assert.equal(p.overlay(),null);
    assert.deepEqual(Object.keys(p.listeners),[]);
    assert.equal(p.writes.at(-1).cancelled,true);
    assert.equal(p.shots.length+p.requests.length,0);
    assert(!p.writes.some(w=>w.image));
  }
});
