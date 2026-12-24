const H=()=>({'Content-Type':'application/json','Authorization':'Bearer '+(localStorage.mp_token||'')});
const api=(p,b)=>fetch(`/api/${p}`,{method:'POST',headers:H(),body:JSON.stringify(b||{})}).then(r=>r.status===401?location='/login.html':r.json());
const get=p=>fetch(`/api/${p}`,{headers:H()}).then(r=>r.status===401?location='/login.html':r.json());
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

// Two profile kinds share this page: 'api' = connection profiles (endpoint,
// model, key), 'inj' = injection profiles (prompt assembly). The tab swaps
// which list the sidebar shows and which editor opens.
initHead($('pagehead'),{
  title:'Connection',
  nav:mpSettingsTabs(),
  tabs:[{id:'t_api',label:'Connection',on:true,onclick:"connTab('api')"},{id:'t_inj',label:'Injection',onclick:"connTab('inj')"}],
  select:{id:'profsel',onchange:'pickProf(Number(this.value))'},
  actions:[
    {id:'btnact',label:'Make active',cls:'act',hidden:true,onclick:'activate(curId())'},
    {id:'btndup',label:'Duplicate',cls:'sec',hidden:true,onclick:'dup(curId())'},
    {id:'btndel',label:'Delete',cls:'del',hidden:true,onclick:'del(curId())'}],
  newBtn:{label:'+ New profile',onclick:'newProf()'},
  barHtml:'<button id="btn_groups" onclick="manageGroups()">Groups</button>',
});
let curTab=localStorage.mp_conntab||'api';
let allProfs=[],connGroups=[],injProfs=[],promptBlocks=[],orderKeys=[],toolDefs=[],toolSel=[];
// Tools checklist — registry + the user's custom tools, checked per the
// profile's saved list. Saved names with no matching tool still render
// (tagged stale) so a deleted custom tool isn't silently dropped.
get('tools').then(r=>{toolDefs=[...(r?.tools||[]),...(r?.customTools||[])];renderToolChecks()}).catch(()=>{});
function renderToolChecks(){const el=$('ed_tools');if(!el)return;
  const known=new Set(toolDefs.map(t=>t.name));
  const stale=toolSel.filter(n=>!known.has(n));
  el.innerHTML=toolDefs.map(t=>`<label class="cb" style="font-size:.9em" title="${esc(t.description||'')}"><input type="checkbox" data-tool="${esc(t.name)}"${toolSel.includes(t.name)?' checked':''}> ${esc(t.name)}</label>`).join('')
    +stale.map(n=>`<label class="cb" style="font-size:.9em;color:var(--faint)" title="Saved but no such tool exists"><input type="checkbox" data-tool="${esc(n)}" checked> ${esc(n)}</label>`).join('')
    ||'<small style="color:var(--faint)">no tools — create some on the Tools tab</small>';}
function setTools(arr){toolSel=arr;renderToolChecks()}
function connTab(t){curTab=t;localStorage.mp_conntab=t;load();newProf(false)}

async function load(){
  $('t_api').classList.toggle('on',curTab==='api');
  $('t_inj').classList.toggle('on',curTab==='inj');
  $('btn_groups').style.display=curTab==='api'?'':'none'; // groups are api-profile only
  if(curTab==='inj'){
    const r=await get('promptprofiles');injProfs=r?.profiles||[];promptBlocks=r?.promptBlocks||[];
    fillSel('profsel',injProfs.map(p=>({id:p.prompt_profiles_id_pk,name:p.name+(p.active?' ★':'')})),curId(),'— pick a profile —');
    syncBar(injProfs.find(p=>p.prompt_profiles_id_pk===curId()));
  } else {
    const r=await get('profiles');allProfs=r?.profiles||[];connGroups=r?.groups||[];
    // Grouped picker: ungrouped profiles first, then one <optgroup> per
    // stored group name (plus stray labels) in the user's group order.
    const members={};
    for(const p of allProfs)if(p.grp)(members[p.grp]??=[]).push(p);
    for(const p of allProfs)if(p.grp&&!connGroups.includes(p.grp))connGroups.push(p.grp);
    const item=p=>({id:p.id,name:p.name+(p.active?' ★':''),grp:p.grp||null});
    const items=allProfs.filter(p=>!p.grp).map(item);
    for(const g of connGroups)for(const p of members[g]||[])items.push(item(p));
    fillSel('profsel',items,curId(),'— pick a profile —');
    syncBar(allProfs.find(p=>p.id===curId()));
    $('grp_dl').innerHTML=connGroups.map(g=>`<option value="${esc(g)}">`).join('');
  }
}
const curId=()=>Number($(curTab==='inj'?'inj_id':'ed_id').value)||0;
function syncBar(p){const on=!!p;
  $('btnact').style.display=on&&!p.active?'':'none';
  $('btndup').style.display=on&&curTab==='api'?'':'none';
  $('btndel').style.display=on?'':'none';
}
function pickProf(id){
  if(!id)return newProf();
  curTab==='inj'?editInj(id):edit(id);
}
// Group management — prompt-driven since the picker is a <select> now
// (optgroups can't host buttons). The server keeps the name list; rename
// moves member profiles, delete ungroups them (profiles are never deleted).
async function manageGroups(){
  const names=connGroups.join(', ')||'(none)';
  const op=prompt(`Groups: ${names}\n\nadd / rename / delete`, 'add')?.trim().toLowerCase();
  if(op==='add'){const g=prompt('Group name:');if(g?.trim())await api('profiles/groups',{op:'add',name:g.trim()})}
  else if(op==='rename'||op==='delete'){
    const g=prompt(`Group (${connGroups.join(', ')}):`);if(!g)return;
    if(op==='rename'){const to=prompt(`Rename "${g}" to:`);if(to?.trim()&&to.trim()!==g)await api('profiles/groups',{op:'rename',name:g,to:to.trim()})}
    else if(confirm(`Delete group "${g}"? Its members become ungrouped — no profiles are deleted.`))await api('profiles/groups',{op:'delete',name:g});
  }
  load();
}

function showEd(id,scroll=true){$('editor').style.display=id==='editor'?'block':'none';$('injeditor').style.display=id==='injeditor'?'block':'none';if(scroll)mpScrollTo($(id))}

function edit(id,scroll=true){const p=allProfs.find(x=>x.id===id);if(!p)return;
  localStorage.mp_prof_api=id;$('profsel').value=id;syncBar(p);
  modelList=[];modelsTried=false;$('modelmenu').hidden=true;
  $('edtitle').textContent='Edit '+p.name;$('ed_id').value=p.id;$('ed_name').value=p.name;$('ed_url').value=p.api_url;$('ed_model').value=p.model;$('ed_key').value='';$('ed_headers').value=p.headers&&p.headers!=='{}'?p.headers:'';$('ed_xbody').value=p.extra_body||'';$('ed_noreason').checked=reasonRead();$('ed_ctx').value=p.context_size||0;$('ed_maxr').value=p.max_response||2048;$('ed_vision').checked=!!p.is_vision;
  {let t=[];try{t=JSON.parse(p.tools||'[]')}catch{}setTools(Array.isArray(t)?t:[])}$('ed_grp').value=p.grp||'';
  showEd('editor',scroll)}
function editInj(id,scroll=true){const p=injProfs.find(x=>x.prompt_profiles_id_pk===id);if(!p)return;
  localStorage.mp_prof_inj=id;$('profsel').value=id;syncBar(p);
  $('injtitle').textContent='Edit '+p.name;$('inj_id').value=id;$('inj_name').value=p.name;$('inj_time').checked=!!p.include_time;
  orderKeys=orderFrom(p.prompt_order);renderOrder();
  showEd('injeditor',scroll)}

// Prompt-order list: stored order wins; unknown keys dropped, missing keys
// appended so new blocks can't silently vanish from the prompt.
function orderFrom(raw){const keys=promptBlocks.map(b=>b.key);let a=null;try{a=JSON.parse(raw)}catch{}
  if(!Array.isArray(a))return keys;
  a=a.filter(k=>keys.includes(k));
  return [...a,...keys.filter(k=>!a.includes(k))];}
const openBlocks=new Set();
function toggleBlock(k){openBlocks.has(k)?openBlocks.delete(k):openBlocks.add(k);renderOrder()}
function renderOrder(){const el=$('order_list');if(!el)return;
  el.innerHTML=orderKeys.map((k,i)=>{const b=promptBlocks.find(x=>x.key===k);const open=openBlocks.has(k);
    return `<li style="padding:2px 4px 2px 8px;background:var(--input);border-radius:4px;margin-bottom:3px"><div style="display:flex;align-items:center;gap:6px">`+
      `<span style="flex:1;font-size:.9em;cursor:pointer" onclick="toggleBlock('${k}')">${open?'▾':'▸'} ${b?b.label:k}</span>`+
      `<button onclick="moveOrder(${i},-1)"${i?'':' disabled'}>&uarr;</button>`+
      `<button onclick="moveOrder(${i},1)"${i<orderKeys.length-1?'':' disabled'}>&darr;</button></div>`+
      (open?`<pre style="margin:4px 0 2px;padding-left:6px;border-left:2px solid var(--line2);font-size:.78em;color:var(--dim);white-space:pre-wrap">${esc(b?.example||'(no example)')}</pre>`:'')+
      `</li>`}).join('')}
function moveOrder(i,d){const j=i+d;if(j<0||j>=orderKeys.length)return;
  [orderKeys[i],orderKeys[j]]=[orderKeys[j],orderKeys[i]];renderOrder()}

// Model picker: the suggestion dropdown opens on focus — no Models click
// needed. If the list isn't loaded yet and there's enough to ask the
// endpoint (existing profile id, or a typed URL), focus auto-fetches once
// per endpoint change — quietly (errors land in the menu, not an alert).
// The Models ▾ button remains for manual refresh and does alert on error.
let modelList=[], modelsTried=false;
function renderModelMenu(filter){
  const q=filter?$('ed_model').value.trim().toLowerCase():'';
  const hits=modelList.filter(m=>m.toLowerCase().includes(q));
  $('modelmenu').innerHTML=(hits.length?hits:modelList).slice(0,200)
    .map(m=>`<div class="opt" data-m="${esc(m)}" onmousedown="pickModel(this.dataset.m);event.preventDefault()" title="${esc(m)}">${esc(m)}</div>`).join('')
    ||'<div class="opt note">no matches</div>';
  $('modelmenu').hidden=false;
}
function pickModel(m){$('ed_model').value=m;$('modelmenu').hidden=true;$('ed_model').focus()}

// Enable reasoning checkbox — edits the Extra body JSON in place rather
// than existing beside it: unchecked merges {"reasoning":{"enabled":false}}
// in, checked strips only the enabled:false it added (other reasoning keys
// and all other extra_body fields survive). The box reads checked whenever
// reasoning ISN'T disabled — an absent flag or enabled:true both show on;
// only enabled:false shows off.
function reasonRead(){try{return JSON.parse($('ed_xbody').value||'{}').reasoning?.enabled!==false}catch{return true}}
function reasonApply(on){
  let x={};
  try{x=JSON.parse($('ed_xbody').value||'{}')}catch{
    if(on)return true; // unparsable + checked — nothing to strip
    alert('Extra body must be JSON — fix it before toggling reasoning');
    return false;
  }
  if(on){
    if(x.reasoning?.enabled===false){
      delete x.reasoning.enabled;
      if(!Object.keys(x.reasoning).length)delete x.reasoning;
    }
  }else{
    const r=x.reasoning&&typeof x.reasoning==='object'&&!Array.isArray(x.reasoning)?x.reasoning:{};
    x.reasoning={...r,enabled:false};
  }
  const s=JSON.stringify(x);$('ed_xbody').value=s==='{}'?'':s;
  return true;
}
$('ed_noreason').addEventListener('change',e=>{if(!reasonApply(e.target.checked))e.target.checked=reasonRead()});
$('ed_xbody').addEventListener('input',()=>{$('ed_noreason').checked=reasonRead()});
async function fetchModels(quiet){
  $('modelmenu').innerHTML='<div class="opt note">loading…</div>';$('modelmenu').hidden=false;
  let r;
  try{
    r=await api('models',{profileId:$('ed_id').value?Number($('ed_id').value):null,
      apiUrl:$('ed_url').value.trim(),key:$('ed_key').value.trim(),headers:$('ed_headers').value.trim()||'{}'});
  }catch(e){
    if(quiet){$('modelmenu').innerHTML='<div class="opt note">model list failed — ' + esc(String(e?.message||e)) + '</div>';return}
    $('modelmenu').hidden=true;return alert('Model list failed: '+(e?.message||e));
  }
  if(r?.error){
    if(quiet){$('modelmenu').innerHTML='<div class="opt note">'+esc(r.error)+'</div>';return}
    $('modelmenu').hidden=true;return alert(r.error);
  }
  modelList=r?.models||[];
  if(!modelList.length){$('modelmenu').innerHTML='<div class="opt note">endpoint returned no models</div>';return}
  if(document.activeElement!==$('ed_model'))$('ed_model').focus();
  renderModelMenu(false);
}
// Focus opens the suggestion: cached list re-renders filtered; otherwise
// auto-fetch once per endpoint change (existing profiles can use the
// stored key, so profileId alone is enough to ask).
$('ed_model').addEventListener('focus',()=>{
  if(modelList.length)return renderModelMenu(true);
  if(modelsTried)return;
  if(!$('ed_id').value&&!$('ed_url').value.trim())return;
  modelsTried=true;fetchModels(true);
});
// A new endpoint/headers/key means a different model list — drop the cache.
for(const id of ['ed_url','ed_key','ed_headers'])$(id).addEventListener('input',()=>{modelList=[];modelsTried=false});
$('ed_model').addEventListener('input',()=>{if(modelList.length)renderModelMenu(true)});
$('ed_model').addEventListener('keydown',e=>{
  if($('modelmenu').hidden)return;
  if(e.key==='Escape'){e.preventDefault();$('modelmenu').hidden=true}
  if(e.key==='Enter'){const q=$('ed_model').value.trim().toLowerCase(),m=modelList.find(x=>x.toLowerCase()===q)||modelList.find(x=>x.toLowerCase().includes(q));if(m){e.preventDefault();pickModel(m)}}
});
$('ed_model').addEventListener('blur',()=>{$('modelmenu').hidden=true});
function clearEd(){
  localStorage[curTab==='inj'?'mp_prof_inj':'mp_prof_api']=0;$('profsel').value=0;syncBar(null);
  $('edtitle').textContent='New profile';$('ed_id').value='';$('ed_name').value='';$('ed_url').value='';$('ed_model').value='';$('ed_key').value='';$('ed_headers').value='';$('ed_xbody').value='';$('ed_noreason').checked=false;reasonApply(false);$('ed_ctx').value='';$('ed_maxr').value='';setTools([]);$('ed_grp').value='';modelList=[];modelsTried=false;$('modelmenu').hidden=true;
  $('injtitle').textContent='New injection profile';$('inj_id').value='';$('inj_name').value='';$('inj_time').checked=false;orderKeys=orderFrom(null);renderOrder();
}
function newProf(scroll=true){clearEd();showEd(curTab==='inj'?'injeditor':'editor',scroll);$(curTab==='inj'?'inj_name':'ed_name').focus({preventScroll:!scroll})}
function cancelEd(){const inj=curTab==='inj';const id=Number($(inj?'inj_id':'ed_id').value)||0;if(!id)return clearEd();inj?editInj(id):edit(id)}

async function saveProf(){
  if(curTab==='inj'){
    const id=Number($('inj_id').value)||0;
    const b={name:$('inj_name').value.trim(),order:orderKeys,includeTime:$('inj_time').checked?1:0};
    if(!b.name)return alert('needs a name');
    if(id)await api('promptprofiles/update',{id,...b});
    else await api('promptprofiles',b);
    if(!id)clearEd();
    mpFlashSaved();load();return;
  }
  const id=$('ed_id').value;
  const b={name:$('ed_name').value.trim(),apiUrl:$('ed_url').value.trim(),model:$('ed_model').value.trim(),key:$('ed_key').value.trim(),headers:$('ed_headers').value.trim()||'{}',extraBody:$('ed_xbody').value.trim(),contextSize:Number($('ed_ctx').value)||0,maxResponse:Number($('ed_maxr').value)||2048,
    tools:[...$('ed_tools').querySelectorAll('input[data-tool]:checked')].map(c=>c.dataset.tool),grp:$('ed_grp').value.trim(),isVision:$('ed_vision').checked};
  if(b.extraBody){try{JSON.parse(b.extraBody)}catch{return alert('Extra body must be JSON')}}
  if(b.headers!=='{}'){
    try{JSON.parse(b.headers)}
    catch{
      // Accept "name: value" lines and convert to JSON
      const h={};
      for(const line of b.headers.split(/[\n,]+/)){const i=line.indexOf(':');if(i<1)return alert('Headers must be JSON or "name: value" lines');h[line.slice(0,i).trim()]=line.slice(i+1).trim();}
      b.headers=JSON.stringify(h);
    }
  }
  if(!b.name)return alert('needs a name');
  if(id)await api('profiles/update',{id:Number(id),...b});
  else await api('profiles',b);
  if(!id)clearEd();
  mpFlashSaved();load();
}
async function activate(id){await api(curTab==='inj'?'promptprofiles/activate':'profiles/activate',{id});load()}
async function del(id){if(confirm('Delete this profile?')){await api(curTab==='inj'?'promptprofiles/delete':'profiles/delete',{id});load()}}
async function dup(id){await api('profiles/duplicate',{id});load()}
load().then(()=>{const id=Number(localStorage[curTab==='inj'?'mp_prof_inj':'mp_prof_api'])||0;if(id)curTab==='inj'?editInj(id,false):edit(id,false);if(!curId())newProf(false)});
