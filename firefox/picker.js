'use strict';

// Firefox serializes this whole function into the tab's isolated world. Only
// selection details travel to the page. No portrait, API key or model request.
function selectGarment({mode,seq,point,srcUrl,targetElementId}) {
  const bounds = node => {
    const {left:x,top:y,width:w,height:h}=node.getBoundingClientRect();
    return {x,y,w,h,vw:innerWidth,vh:innerHeight};
  };
  const source = img => img.currentSrc || img.src;
  const isPhoto = node => node instanceof HTMLImageElement && node.complete && node.naturalWidth;
  function photoAt({x,y}) {
    // Look through our overlay and the transparent zoom layer used by stores.
    let background;
    for(const node of document.elementsFromPoint(x,y)){
      if(node===host || node===document.documentElement || node===document.body)continue;
      const rect=bounds(node);
      if(Math.min(rect.w,rect.h)<48)continue;
      if(isPhoto(node))return {node,rect,srcUrl:source(node)};
      if(!background){
        const css=getComputedStyle(node).backgroundImage;
        const url=css.match(/url\("([^"]+)"\)/)?.[1];
        if(url)background={node,rect,srcUrl:url};
      }
    }
    if(background)return background;
    // Some galleries use pointer-events:none on the image itself.
    for(const img of document.images){
      if(!isPhoto(img))continue;
      const r=bounds(img);
      if(Math.min(r.w,r.h)<48 || x<r.x || x>=r.x+r.w || y<r.y || y>=r.y+r.h)continue;
      const style=getComputedStyle(img);
      if(style.pointerEvents==='none' && style.visibility==='visible' && Number(style.opacity)>0)
        return {node:img,rect:r,srcUrl:source(img)};
    }
  }
  function menuPhoto(){
    let img;
    try{img=browser.menus.getTargetElement(targetElementId);}catch{}
    if(!isPhoto(img) || source(img)!==srcUrl)
      img=[...document.images].find(e=>source(e)===srcUrl && e.getBoundingClientRect().width);
    if(img)return {node:img,rect:bounds(img),srcUrl};
  }
  function read(photo,point){
    const img=photo.node;
    if(isPhoto(img)){
      try {
        const canvas=document.createElement('canvas');
        const scale=Math.min(1,1536/Math.max(img.naturalWidth,img.naturalHeight));
        canvas.width=Math.round(img.naturalWidth*scale);
        canvas.height=Math.round(img.naturalHeight*scale);
        const ctx=canvas.getContext('2d');
        ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.drawImage(img,0,0,canvas.width,canvas.height);
        const data=canvas.toDataURL('image/jpeg',.91);
        if(data.length<1999000 && data.startsWith('data:image/jpeg;'))return {data};
      }catch{ /* Firefox protects pixels in cross-origin images. */ }
    }
    return {srcUrl:photo.srcUrl,point};
  }

  let host;
  if(mode==='menu'){
    const photo=menuPhoto();
    return photo ? read(photo) : {srcUrl};
  }
  if(mode==='locate'){
    const photo=point ? photoAt(point) : menuPhoto();
    return photo && photo.srcUrl===srcUrl ? photo.rect : null;
  }

  return new Promise(resolve=>{
    if(document.hidden)return resolve(null);
    const picking=mode==='pick';
    host=document.createElement('div');
    host.style.cssText='all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;cursor:crosshair!important;display:block!important;pointer-events:auto!important;touch-action:none!important;';
    const root=host.attachShadow({mode:'closed'});
    const hint=document.createElement('div'), box=document.createElement('div');
    const instruction=picking?'Click a photo or drag to crop':'Drag around the garment';
    hint.textContent=instruction+'  ·  Esc to cancel';
    hint.style.cssText='position:fixed;top:15px;left:50%;transform:translateX(-50%);width:max-content;max-width:85vw;text-align:center;background:#163b34;color:white;padding:11px 17px;border-radius:20px;font:14px system-ui;pointer-events:none';
    box.style.cssText='position:fixed;outline:2px solid #fff;box-shadow:0 0 0 4px #205447,0 0 0 9999px #102f2955;pointer-events:none;display:none';
    root.append(box,hint);
    let origin, closed=false, committing=false, hoverFrame, pointer;
    const controller=new AbortController();
    const options={signal:controller.signal,capture:true};
    const cancel=()=>finish(null);
    const cancelMessage=message=>{
      if(message?.type==='cancel-picker' && message.seq===seq)cancel();
    };
    const timer=setTimeout(cancel,30000);
    function finish(result){
      if(closed)return;
      closed=true;
      clearTimeout(timer);
      cancelAnimationFrame(hoverFrame);
      controller.abort();
      browser.runtime.onMessage.removeListener(cancelMessage);
      host.remove();
      resolve(result);
    }
    function draw(r){
      if(!r){box.style.display='none';return;}
      Object.assign(box.style,{display:'block',left:r.x+'px',top:r.y+'px',width:r.w+'px',height:r.h+'px'});
    }
    function drag(p){
      return {x:Math.min(origin.x,p.x),y:Math.min(origin.y,p.y),
        w:Math.abs(p.x-origin.x),h:Math.abs(p.y-origin.y),vw:innerWidth,vh:innerHeight};
    }
    function hover(){
      hoverFrame=undefined;
      if(closed || committing || !pointer || origin || !picking)return;
      draw(photoAt(pointer)?.rect);
      Object.assign(hint.style,pointer.y<75?{top:'auto',bottom:'15px'}:{top:'15px',bottom:'auto'});
    }
    function scheduleHover(){
      if(!hoverFrame && picking)hoverFrame=requestAnimationFrame(hover);
    }
    function retry(text){
      origin=null;
      hint.hidden=false;
      hint.textContent=text+'  ·  Esc to cancel';
      draw(null);
    }
    const coords=e=>({x:e.clientX,y:e.clientY});
    host.addEventListener('pointerdown',e=>{
      if(committing || !e.isTrusted)return;
      e.stopPropagation();
      if(e.button!==0)return cancel();
      e.preventDefault();
      host.setPointerCapture(e.pointerId);
      origin=coords(e);
    });
    host.addEventListener('pointermove',e=>{
      pointer=coords(e);
      if(!origin)return scheduleHover();
      const r=drag(pointer);
      if(!picking || Math.max(r.w,r.h)>6){hint.hidden=true;draw(r);}
    });
    host.addEventListener('pointerup',e=>{
      if(!origin || !e.isTrusted)return;
      e.preventDefault();e.stopPropagation();
      const p=coords(e), r=drag(p);
      let result;
      if(picking && Math.max(r.w,r.h)<=6){
        const photo=photoAt(p);
        if(!photo)return retry('No photo here. Drag to crop the garment');
        result=read(photo,p);
      }else{
        if(Math.min(r.w,r.h)<48)return retry('Drag a larger box');
        result={area:r};
      }
      // Keep the click on our overlay so links and zoom controls never activate.
      // Let the page repaint without the highlight before a possible screenshot.
      committing=true;
      origin=null;
      box.style.display=hint.style.display='none';
      requestAnimationFrame(()=>requestAnimationFrame(()=>finish(result)));
    });
    host.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();});
    host.addEventListener('pointercancel',cancel);
    host.addEventListener('wheel',e=>{if(committing || origin || !picking)e.preventDefault();},{passive:false});
    addEventListener('scroll',scheduleHover,options);
    addEventListener('keydown',e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();cancel();}
    },options);
    addEventListener('resize',cancel,options);
    addEventListener('pagehide',cancel,options);
    document.addEventListener('visibilitychange',()=>{if(document.hidden)cancel();},options);
    browser.runtime.onMessage.addListener(cancelMessage);
    document.documentElement.append(host);
  });
}
