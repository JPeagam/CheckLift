/* LiftCheck cloud sync: keeps this device's IndexedDB in step with Joe's own Supabase project.
   Local data stays the source of truth and the app works fully offline; changes queue and send when there is signal.
   Never synced: the EN 81-20 standard (std/*, config/std, licence), daily backups (snap/*) and loaded PDFs. */
(function(){
  const O=window.__offline&&window.__offline._db;if(!O)return;
  const SYNC=p=>/^(sites|jobs|refs|past)\/[^/]+$/.test(p)||p==='config/template';
  const LS={get:(k,d)=>{try{const v=localStorage.getItem(k);return v==null?d:JSON.parse(v)}catch(e){return d}},set:(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}}};
  const cfg=()=>{const c=LS.get('lc-sync-cfg',null)||window.LC_SYNC||{};return c.url&&c.key?c:null};
  let sb=null,user=null,ch=null,busy=false,timer=null,last=LS.get('lc-sync-last',0),err='',state='off';
  const subs=[];const emit=()=>subs.forEach(f=>{try{f()}catch(e){}});
  const ts=LS.get('lc-sync-ts',{}),out=LS.get('lc-sync-out',{});
  const saveMeta=()=>{LS.set('lc-sync-ts',ts);LS.set('lc-sync-out',out)};
  O.hooks.push((p,del)=>{if(!SYNC(p)||applying.has(p))return;ts[p]=Date.now();out[p]=del?2:1;saveMeta();state=user?'pending':state;emit();soon()});
  const applying=new Set();
  const soon=(ms=1500)=>{clearTimeout(timer);if(user&&navigator.onLine!==false)timer=setTimeout(run,ms)};
  const loadLib=()=>window.supabase?Promise.resolve():new Promise((ok,no)=>{const s=document.createElement('script');s.src='lib/supabase.js';s.onload=ok;s.onerror=()=>no(new Error('Could not load the sync library'));document.head.appendChild(s)});
  async function apply(r){
    const p=r.path,t=Date.parse(r.updated_at)||0;
    if(!SYNC(p))return;
    if(out[p]&&(ts[p]||0)>=t)return; // ours is newer and waiting to send
    if((ts[p]||0)>t&&!out[p])return;
    await O.load();applying.add(p);
    try{
      if(r.deleted){O.cache.delete(p);await O.tx(O.ST,'readwrite',s=>s.delete(p))}
      else{const v=O.clone(r.data);O.cache.set(p,v);await O.tx(O.ST,'readwrite',s=>s.put(v,p))}
      ts[p]=t;delete out[p];O.fire(p);
    }finally{applying.delete(p)}
  }
  async function pull(){
    let from=new Date(Math.max(0,last-5000)).toISOString(),max=last;
    for(let page=0;page<50;page++){
      const {data,error}=await sb.from('docs').select('path,data,deleted,updated_at,synced_at').gt('synced_at',from).order('synced_at',{ascending:true}).limit(500);
      if(error)throw error;
      for(const r of data){await apply(r);max=Math.max(max,Date.parse(r.synced_at)||0)}
      if(data.length<500)break;from=data[data.length-1].synced_at;
    }
    last=max;LS.set('lc-sync-last',last);
  }
  async function push(){
    const paths=Object.keys(out);if(!paths.length)return;
    await O.load();
    for(let i=0;i<paths.length;i+=100){
      const rows=paths.slice(i,i+100).map(p=>({user_id:user.id,path:p,data:out[p]===2?null:(O.cache.get(p)??null),deleted:out[p]===2||!O.cache.has(p),updated_at:new Date(ts[p]||Date.now()).toISOString()}));
      const sent=rows.map(r=>[r.path,out[r.path]]);
      const {error}=await sb.from('docs').upsert(rows,{onConflict:'user_id,path'});
      if(error)throw error;
      for(const [p,v] of sent)if(out[p]===v)delete out[p];
      saveMeta();
    }
  }
  async function firstRun(){
    // A device that signs in for the first time: take what the cloud has, then send what only this device has.
    const k='lc-sync-init-'+user.id;if(LS.get(k,false))return;
    last=0;await pull();
    const have=new Set();let from=0;
    for(;;){const {data,error}=await sb.from('docs').select('path').range(from,from+999);if(error)throw error;data.forEach(r=>have.add(r.path));if(data.length<1000)break;from+=1000}
    await O.load();
    for(const p of O.cache.keys())if(SYNC(p)&&!have.has(p)){ts[p]=ts[p]||Date.now();out[p]=1}
    saveMeta();await push();LS.set(k,true);
  }
  async function run(){
    if(!user||busy)return;if(navigator.onLine===false){state='offline';emit();return}
    busy=true;state='syncing';emit();
    try{await firstRun();await push();await pull();await push();err='';state=Object.keys(out).length?'pending':'ok';LS.set('lc-sync-at',Date.now())}
    catch(e){err=(e&&e.message)||String(e);state='error'}
    finally{busy=false;emit()}
  }
  function live(){
    if(ch)sb.removeChannel(ch);
    ch=sb.channel('docs-'+user.id).on('postgres_changes',{event:'*',schema:'public',table:'docs',filter:'user_id=eq.'+user.id},pl=>{const r=pl.new;if(r&&r.path)apply(r).then(()=>{last=Math.max(last,Date.parse(r.synced_at)||0);LS.set('lc-sync-last',last)})}).subscribe();
  }
  async function start(){
    const c=cfg();if(!c){state='off';emit();return}
    try{await loadLib()}catch(e){state='offline';err='';emit();return}
    if(!sb)sb=window.supabase.createClient(c.url,c.key,{auth:{persistSession:true,autoRefreshToken:true,storageKey:'lc-sync-auth'}});
    const {data}=await sb.auth.getSession();user=data.session?.user||null;
    sb.auth.onAuthStateChange((_e,s)=>{const u=s?.user||null;if((u&&u.id)!==(user&&user.id)){user=u;if(user){live();run()}else{if(ch)sb.removeChannel(ch);ch=null;state='signedout';emit()}}});
    if(user){live();run()}else{state='signedout';emit()}
  }
  window.addEventListener('online',()=>soon(300));
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')soon(300)});
  setInterval(()=>{if(document.visibilityState==='visible')soon(0)},60000);
  window.__sync={
    configured:()=>!!cfg(),
    setConfig:(url,key)=>{LS.set('lc-sync-cfg',{url:url.trim().replace(/\/+$/,''),key:key.trim()});sb=null;start()},
    info:()=>({state,err,email:user?.email||'',pending:Object.keys(out).length,at:LS.get('lc-sync-at',0)}),
    signIn:async(email,password)=>{if(!sb)await start();if(!sb)throw new Error('Sync is not set up on this device');const {error}=await sb.auth.signInWithPassword({email,password});if(error)throw error},
    signOut:async()=>{if(sb)await sb.auth.signOut();user=null;state='signedout';emit()},
    now:()=>run(),
    on:f=>{subs.push(f);return()=>{const i=subs.indexOf(f);if(i>=0)subs.splice(i,1)}}
  };
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();
