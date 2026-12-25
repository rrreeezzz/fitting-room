'use strict';
const Local = (() => {
  const opening = new Promise((resolve,reject)=>{
    const request=indexedDB.open('fitting-room',1);
    request.onupgradeneeded=()=>{
      for (const table of ['photos','queue','wardrobe']) request.result.createObjectStore(table);
    };
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
  async function transaction(table,method,...args) {
    const db=await opening;
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(table,method.startsWith('get')?'readonly':'readwrite');
      const request=tx.objectStore(table)[method](...args);
      tx.oncomplete=()=>resolve(request.result);
      tx.onabort=()=>reject(tx.error || Error('Could not update local data.'));
    });
  }
  return {
    get:(t,k)=>transaction(t,'get',k), list:t=>transaction(t,'getAll'),
    put:(t,k,v)=>transaction(t,'put',v,k), drop:(t,k)=>transaction(t,'delete',k),
    clear:t=>transaction(t,'clear')
  };
})();
const Engine = (() => {
  const endpoint='http://127.0.0.1:7861';
  let token;
  async function call(path, body) {
    if (!token) {
      try {
        const response=await fetch(browser.runtime.getURL('connection.json'),{cache:'no-store'});
        const data=await response.json();
        if (!/^[a-f0-9]{64}$/.test(data.token)) throw Error('Invalid key');
        token=data.token;
      } catch {
        throw Error('Run start.command and reload the add-on in about:debugging.');
      }
    }
    const headers={Authorization:'Bearer '+token};
    if(body)headers['Content-Type']='application/json';
    let res;
    try {
      res=await fetch(endpoint+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined,
        credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(8500)});
    } catch {
      throw Error('Open start.command in the try-on folder. Keep Terminal open while shopping.');
    }
    if(res.status===401){token=null;throw Error('Connection key changed. Reload this add-on in about:debugging.');}
    const data=await res.json();
    if(!res.ok){
      const error=Error(res.status===404?'Preview expired or the model restarted. Select this item to try again.':
        res.status===429?'The queue is full. Wait for a preview to finish.':data.error?.message || 'The Mac rejected this request.');
      error.code=res.status;throw error;
    }
    return data;
  }
  return {
    health:()=>call('/health'),
    async submit(person,garment,category){
      const reply=await call('/v1/tryon',{person_image:person,garment_image:garment,category,garment_photo_type:'auto',num_timesteps:10,seed:42});
      if(!/^[a-f0-9]{32}$/.test(reply.id))throw Error('Invalid response from the model.');
      return reply;
    },
    job:id=>call('/v1/tryon/'+encodeURIComponent(id))
  };
})();
