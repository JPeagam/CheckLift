/* Offline shim: provides claude.use('db'|'downloads') backed by IndexedDB on this device. */
(function(){
  const DBN='lift-test-notes',ST='docs',FS='files';
  const idb=new Promise((ok,no)=>{const r=indexedDB.open(DBN,1);r.onupgradeneeded=()=>{r.result.createObjectStore(ST);r.result.createObjectStore(FS)};r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
  const tx=(store,mode,fn)=>idb.then(db=>new Promise((ok,no)=>{const t=db.transaction(store,mode);const o=t.objectStore(store);const res=fn(o);t.oncomplete=()=>ok(res&&res.result);t.onerror=()=>no(t.error)}));
  const cache=new Map();let ready=null;const subs=[];
  const load=()=>ready||(ready=idb.then(db=>new Promise((ok,no)=>{const t=db.transaction(ST,'readonly');const c=t.objectStore(ST).openCursor();c.onsuccess=()=>{const cur=c.result;if(cur){cache.set(cur.key,cur.value);cur.continue()}else ok()};c.onerror=()=>no(c.error)})));
  const clone=o=>o==null?o:JSON.parse(JSON.stringify(o));
  const snapCol=p=>({docs:[...cache.keys()].filter(k=>k.startsWith(p+'/')&&k.split('/').length===p.split('/').length+1).sort().map(k=>({id:k.split('/').pop(),data:()=>clone(cache.get(k))})),size:0});
  const snapDoc=p=>({exists:cache.has(p),id:p.split('/').pop(),data:()=>clone(cache.get(p))});
  const fire=path=>{for(const s of subs.slice()){if(s.doc?s.p===path:path.startsWith(s.p+'/')&&path.split('/').length===s.p.split('/').length+1)setTimeout(()=>s.cb(s.doc?snapDoc(s.p):snapCol(s.p)),0)}};
  const sub=(p,doc,cb)=>{const s={p,doc,cb};subs.push(s);load().then(()=>cb(doc?snapDoc(p):snapCol(p)));return()=>{const i=subs.indexOf(s);if(i>=0)subs.splice(i,1)}};
  const hooks=[];
  const db={
    collection:p=>({onSnapshot:(cb,err)=>sub(p,false,cb)}),
    doc:p=>({onSnapshot:(cb,err)=>sub(p,true,cb),
      set:async o=>{await load();const v=clone(o);cache.set(p,v);await tx(ST,'readwrite',s=>s.put(v,p));fire(p);for(const h of hooks)h(p,false)},
      delete:async()=>{await load();cache.delete(p);await tx(ST,'readwrite',s=>s.delete(p));fire(p);for(const h of hooks)h(p,true)}})
  };
  const downloads={save:async({filename,data})=>{
    const blob=data instanceof Blob?data:new Blob([data]);
    const file=new File([blob],filename,{type:blob.type||'application/octet-stream'});
    if(navigator.canShare&&navigator.canShare({files:[file]})){try{await navigator.share({files:[file],title:filename});return}catch(e){if(e&&e.name==='AbortError'){const x=new Error('declined');x.code='declined';throw x}}}
    const u=URL.createObjectURL(blob);const a=document.createElement('a');a.href=u;a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),60000)}};
  window.claude={use:n=>Promise.resolve(n==='db'?db:n==='downloads'?downloads:null)};
  /* local files (test sheet PDFs) */
  window.__offline={_db:{cache,tx,fire,load,ST,clone,hooks},putFile:(path,file)=>file.arrayBuffer().then(b=>tx(FS,'readwrite',s=>s.put(b,path)))};
  const of=window.fetch.bind(window);
  window.fetch=async(u,o)=>{const s=String(u);if(/^sheets\//.test(s)){const b=await tx(FS,'readonly',st=>st.get(s));if(b)return new Response(b,{headers:{'Content-Type':'application/pdf'}});return new Response('',{status:404})}return of(u,o)};
  if('serviceWorker' in navigator)window.addEventListener('load',()=>navigator.serviceWorker.register('sw.js').catch(()=>{}));
  if(navigator.storage&&navigator.storage.persist)navigator.storage.persist().catch(()=>{});
})();
