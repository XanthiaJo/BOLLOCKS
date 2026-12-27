const $=id=>document.getElementById(id);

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
let allProfs=[],connGroups=[],injProfs=[],promptBlocks=[],orderKeys=[],toolCatalog=[];
function connTab(t){curTab=t;localStorage.mp_conntab=t;load();newProf()}

async function load(){
  $('t_api').classList.toggle('on',curTab==='api');
  $('t_inj').classList.toggle('on',curTab==='inj');
  $('btn_groups').hidden=curTab!=='api'; // groups are api-profile only
  if(curTab==='inj'){
    const r=await get('promptprofiles');injProfs=r?.profiles||[];promptBlocks=r?.promptBlocks||[];
    fillSel('profsel',injProfs.map(p=>({id:p.prompt_profiles_id_pk,name:p.name+(p.active?' ★':'')})),curId(),'— pick a profile —');
    syncBar(injProfs.find(p=>p.prompt_profiles_id_pk===curId()));
  } else {
    const r=await get('profiles');allProfs=r?.profiles||[];connGroups=r?.groups||[];
    const tr=await get('tools');toolCatalog=[...(tr?.tools||[]),...(tr?.customTools||[])];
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
  $('btnact').hidden=!(on&&!p.active);
  $('btndup').hidden=!(on&&curTab==='api');
  $('btndel').hidden=!on;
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

function showEd(id){$('editor').hidden=id!=='editor';$('injeditor').hidden=id!=='injeditor'}

// The Functions checklist — the same tool_conns gate as the Tools page's
// "Usable by", transposed: one box per tool, checked when it lists this
// connection.
function renderTools(){
  const pid=Number($('ed_id').value)||0;
  $('ed_tools').innerHTML=toolCatalog.map(t=>`<label class="cb"><input type="checkbox" data-tn="${esc(t.name)}"${(t.conns||[]).includes(pid)?' checked':''}><span>${esc(t.name)}${t.description?`<span class="hint">${esc(t.description)}</span>`:''}</span></label>`).join('')
    ||'<div class="hint">No tools yet — define them on the Tools tab.</div>';
}
function edit(id){const p=allProfs.find(x=>x.id===id);if(!p)return;
  localStorage.mp_prof_api=id;$('profsel').value=id;syncBar(p);
  modelList=[];modelsTried=false;$('modelmenu').hidden=true;
  $('edtitle').textContent='Edit '+p.name;$('ed_id').value=p.id;$('ed_name').value=p.name;$('ed_url').value=p.api_url;$('ed_model').value=p.model;$('ed_key').value='';$('ed_headers').value=p.headers&&p.headers!=='{}'?p.headers:'';$('ed_xbody').value=p.extra_body||'';$('ed_noreason').checked=reasonRead();$('ed_ctx').value=p.context_size||0;$('ed_maxr').value=p.max_response||2048;
  const s=p.sampling||{};$('ed_temp').value=s.temperature??'';$('ed_topp').value=s.top_p??'';$('ed_topk').value=s.top_k??'';$('ed_minp').value=s.min_p??'';$('ed_freq').value=s.frequency_penalty??'';$('ed_pres').value=s.presence_penalty??'';$('ed_rep').value=s.repetition_penalty??'';$('ed_seed').value=s.seed??'';$('ed_logit').value=s.logit_bias?JSON.stringify(s.logit_bias):'';
  $('ed_grp').value=p.grp||'';
  renderTools();
  showEd('editor');edSetEditing($('editor'),false)}
function editInj(id){const p=injProfs.find(x=>x.prompt_profiles_id_pk===id);if(!p)return;
  localStorage.mp_prof_inj=id;$('profsel').value=id;syncBar(p);
  $('injtitle').textContent='Edit '+p.name;$('inj_id').value=id;$('inj_name').value=p.name;$('inj_time').checked=!!p.include_time;
  orderKeys=orderFrom(p.prompt_order);renderOrder();
  showEd('injeditor');edSetEditing($('injeditor'),false)}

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
    return `<li class="gchip fcol wfull mb3"><div class="frow wfull">`+
      `<span class="grow fs90 ptr" onclick="toggleBlock('${k}')">${open?'▾':'▸'} ${b?b.label:k}</span>`+
      `<button onclick="moveOrder(${i},-1)"${i?'':' disabled'}>&uarr;</button>`+
      `<button onclick="moveOrder(${i},1)"${i<orderKeys.length-1?'':' disabled'}>&darr;</button></div>`+
      (open?`<pre class="defpre">${esc(b?.example||'(no example)')}</pre>`:'')+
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
  const cur=$('ed_model').value.trim().toLowerCase();
  const hits=modelList.filter(m=>!filter||m.toLowerCase().includes(cur));
  $('modelmenu').innerHTML=hits.slice(0,200)
    .map(m=>`<div class="opt ellip fs85${cur&&m.toLowerCase()===cur?' sel':''}" data-m="${esc(m)}" onmousedown="pickModel(this.dataset.m);event.preventDefault()" title="${esc(m)}">${esc(m)}</div>`).join('')
    ||'<div class="opt note">no matches</div>';
  $('modelmenu').hidden=false;
  $('modelmenu').querySelector('.opt.sel')?.scrollIntoView({block:'nearest'});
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
// ? chips — click opens the explanation under that field's own hint row
// (hover tooltips don't exist on touch). One open at a time per panel;
// clicking the lit chip closes it.
document.addEventListener('click',e=>{
  const q=e.target.closest('.q[data-tip]');if(!q)return;
  const group=q.closest('.pgroup'),row=q.closest('.row');if(!group||!row)return;
  const box=group._qbox||(group._qbox=Object.assign(document.createElement('div'),{className:'qtips',hidden:true}));
  const was=q.classList.contains('on');
  group.querySelectorAll('.q.on').forEach(x=>x.classList.remove('on'));
  if(was){box.hidden=true;return}
  q.classList.add('on');
  box.innerHTML=`<b>${esc(q.parentElement.firstChild.textContent.trim())}</b> — ${esc(q.dataset.tip)}`;
  // Insert before the control — the control must stay :last-child or it
  // loses its grid slot (.row>:last-child → col 2, rows 1/3).
  row.insertBefore(box,row.lastElementChild);box.hidden=false;
});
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
  // Quiet fetch (auto-opened by focusing the box) filters to the current
  // value; the Models ▾ button asked for the list explicitly → show all.
  renderModelMenu(!!quiet);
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
$('ed_model').addEventListener('click',()=>{if(modelList.length&&$('modelmenu').hidden)renderModelMenu(true)});
$('ed_model').addEventListener('keydown',e=>{
  if($('modelmenu').hidden)return;
  if(e.key==='Escape'){e.preventDefault();$('modelmenu').hidden=true}
  if(e.key==='Enter'){const q=$('ed_model').value.trim().toLowerCase(),m=modelList.find(x=>x.toLowerCase()===q)||modelList.find(x=>x.toLowerCase().includes(q));if(m){e.preventDefault();pickModel(m)}}
});
$('ed_model').addEventListener('blur',()=>{$('modelmenu').hidden=true});
function clearEd(){
  localStorage[curTab==='inj'?'mp_prof_inj':'mp_prof_api']=0;$('profsel').value=0;syncBar(null);
  $('edtitle').textContent='New profile';$('ed_id').value='';$('ed_name').value='';$('ed_url').value='';$('ed_model').value='';$('ed_key').value='';$('ed_headers').value='';$('ed_xbody').value='';$('ed_noreason').checked=false;reasonApply(false);$('ed_ctx').value='';$('ed_maxr').value='';$('ed_temp').value='';$('ed_topp').value='';$('ed_topk').value='';$('ed_minp').value='';$('ed_freq').value='';$('ed_pres').value='';$('ed_rep').value='';$('ed_seed').value='';$('ed_logit').value='';$('ed_grp').value='';renderTools();modelList=[];modelsTried=false;$('modelmenu').hidden=true;
  $('injtitle').textContent='New injection profile';$('inj_id').value='';$('inj_name').value='';$('inj_time').checked=false;orderKeys=orderFrom(null);renderOrder();
}
function newProf(){clearEd();const ed=curTab==='inj'?'injeditor':'editor';showEd(ed);edSetEditing($(ed),true);$(curTab==='inj'?'inj_name':'ed_name').focus({preventScroll:true})}
function cancelEd(){const inj=curTab==='inj';const id=Number($(inj?'inj_id':'ed_id').value)||0;if(!id)return clearEd();inj?editInj(id):edit(id)}

// Headers field accepts JSON or "name: value" lines — normalize to a
// JSON string for both save and test (null = malformed, caller alerts).
function headersJson(raw){
  const v=(raw||'').trim()||'{}';
  try{JSON.parse(v);return v}catch{
    const h={};
    for(const line of v.split(/[\n,]+/)){const i=line.indexOf(':');if(i<1)return null;h[line.slice(0,i).trim()]=line.slice(i+1).trim()}
    return JSON.stringify(h);
  }
}
// Blank controls are absent from the request — providers keep their own
// defaults. Seed -1 is kept as the ST "random" marker but generate.js omits it.
function samplingBody(){
  const fields=[['ed_temp','temperature',0],['ed_topp','top_p',0,1],['ed_topk','top_k',0,null,true],['ed_minp','min_p',0,1],['ed_freq','frequency_penalty'],['ed_pres','presence_penalty'],['ed_rep','repetition_penalty',0],['ed_seed','seed',-1,null,true]];
  const out={};
  for(const [id,key,min,max,integer] of fields){
    const raw=$(id).value.trim();if(raw==='')continue;
    const n=Number(raw);
    if(!Number.isFinite(n)||(integer&&!Number.isInteger(n))||(min!=null&&n<min)||(max!=null&&n>max)){alert(`${key} must be ${integer?'an integer':'a number'}${min!=null?` >= ${min}`:''}${max!=null?` and <= ${max}`:''}`);return null}
    out[key]=n;
  }
  if(out.repetition_penalty!==undefined&&out.repetition_penalty<=0){alert('repetition_penalty must be > 0');return null}
  const raw=$('ed_logit').value.trim();
  if(raw){
    let bias;
    try{bias=JSON.parse(raw)}catch{alert('Logit bias must be a JSON object');return null}
    if(!bias||typeof bias!=='object'||Array.isArray(bias)){alert('Logit bias must be a JSON object');return null}
    for(const [k,v] of Object.entries(bias))
      if(!/^\d+$/.test(k)||typeof v!=='number'||!Number.isFinite(v)){alert('Logit bias must map token ids to numbers');return null}
    out.logit_bias=bias;
  }
  return out;
}
async function testConn(){
  const el=$('ed_testres');
  const headers=headersJson($('ed_headers').value);
  if(headers===null)return alert('Headers must be JSON or "name: value" lines');
  if($('ed_xbody').value.trim()){try{JSON.parse($('ed_xbody').value)}catch{return alert('Extra body must be JSON')}}
  const sampling=samplingBody();if(!sampling)return;
  el.className='tres';el.textContent='testing…';
  const r=await api('profiles/test',{profileId:$('ed_id').value?Number($('ed_id').value):null,
    apiUrl:$('ed_url').value.trim(),model:$('ed_model').value.trim(),key:$('ed_key').value.trim(),
    headers,extraBody:$('ed_xbody').value.trim(),sampling}).catch(e=>({error:String(e?.message||e)}));
  if(r?.ok)el.className='tres tok',
    el.textContent=`ok · ${(r.latency/1000).toFixed(1)}s${r.reply?` — “${r.reply.slice(0,60)}”`:''}${r.finish==='length'?' (truncated)':''}${r.usage?` · ${r.usage.total_tokens??(r.usage.prompt_tokens??0)+(r.usage.completion_tokens??0)}t`:''}`;
  else{el.className='tres terr';el.textContent='✗ '+(r?.error||'test failed')+(r?.status?` (http ${r.status})`:'')}
}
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
  const sampling=samplingBody();if(!sampling)return;
  const b={name:$('ed_name').value.trim(),apiUrl:$('ed_url').value.trim(),model:$('ed_model').value.trim(),key:$('ed_key').value.trim(),headers:headersJson($('ed_headers').value),extraBody:$('ed_xbody').value.trim(),contextSize:Number($('ed_ctx').value)||0,maxResponse:Number($('ed_maxr').value)||2048,sampling,
    grp:$('ed_grp').value.trim()};
  if(b.extraBody){try{JSON.parse(b.extraBody)}catch{return alert('Extra body must be JSON')}}
  if(b.headers===null)return alert('Headers must be JSON or "name: value" lines');
  if(!b.name)return alert('needs a name');
  const r=id?await api('profiles/update',{id:Number(id),...b}):await api('profiles',b);
  const pid=Number(id)||r?.id;
  if(pid){
    const tools=[...$('ed_tools').querySelectorAll('input:checked')].map(cb=>cb.dataset.tn);
    const rc=await api('tools/connTools',{conn:pid,tools});
    if(rc?.error)return alert(rc.error);
  }
  if(!id)clearEd();
  mpFlashSaved();load();
}
async function activate(id){await api(curTab==='inj'?'promptprofiles/activate':'profiles/activate',{id});load()}
async function del(id){if(confirm('Delete this profile?')){await api(curTab==='inj'?'promptprofiles/delete':'profiles/delete',{id});load()}}
async function dup(id){await api('profiles/duplicate',{id});load()}
load().then(()=>{const id=Number(localStorage[curTab==='inj'?'mp_prof_inj':'mp_prof_api'])||0;if(id)curTab==='inj'?editInj(id):edit(id);if(!curId())newProf()});
