
let tools=[],customTools=[],backends={},connProfiles=[],imgPrefs={worker:null,capable:[]};
let procDefault='',imgDefault='',toolPromptDefault='',maxHops=5,toolPrompt='',directConns=[];

// A connection/backend is a black .acc panel — click the name for details.
// `title` is raw HTML (caller escapes); badge is plain text.
function connPanel(title, inner, badge){
  return `<div class="acc"><div class="acc-h"><div class="acc-t">${title}${badge?` <span class="badge">${badge}</span>`:''}</div>`+
    `<span class="arrow">▸</span></div><div class="acc-b">${inner}</div></div>`;
}
// Editor sections go through pgroupHtml — the shared .pgroup builder in
// layout.js (the light-blue middle layer in the panel→pgroup→row stack).
const secPanel=(title,inner,hint)=>pgroupHtml({title,inner,hint});
// Each top-level group panel is itself a light-blue banner accordion —
// same convention initEditorPage applies via collapsePanel.
const collapseToolPanels=()=>collapseGroups($('tedit'),'mp_tool_acc_');

// web_search backend chain — each backend is its own expandable panel.
let sbIdx=null; // null = adding a backend; number = editing backends.searchConns[i]
function backendsHtml(){
  const b=backends,panels=[
    ...(b.searchConns||[]).map(c=>connPanel(esc(c.name),
      `<div class="cap">Endpoint</div><div class="m mb6">${esc(c.url)}</div>`+
      `<div class="cap">Key</div><div class="m ${c.spec?'mb6':'mb10'}">${c.has_key?'set':'none'}</div>`+
      (c.spec?`<div class="cap">Spec</div><div class="m mb10"><code>${esc(JSON.stringify(c.spec))}</code></div>`:'')+
      `<div class="frow g8"><button class="sec" onclick="sbEdit(${c.id})">Edit</button>`+
      `<button class="del" onclick="delSearchConn(${c.id})">Remove backend</button></div>`,'search')),
  ];
  return secPanel('Backends',panels.join('')+
    `<div class="hint mt8">Add one — a SearXNG base URL (no key), or any JSON search API with a spec.</div>`+
    `<div class="mt6"><button class="sec" id="sb_addbtn" onclick="sbAdd()">+ Add backend</button></div>`+
    `<div id="sb_form" class="fcol mt6" hidden>`+
    `<div class="grow-line"><span class="sp">Provider</span><select id="sb_preset" class="tx" onchange="sbPreset()">`+
    `<option value="">custom — fill the fields yourself</option>`+
    Object.keys(SB_PRESETS).map(k=>`<option value="${k}">${esc(SB_PRESETS[k].name)}</option>`).join('')+`</select></div>`+
    `<div class="grow-line"><span class="sp">Name</span><input id="sb_name" placeholder="optional" class="tx"></div>`+
    `<div class="grow-line"><span class="sp">API URL</span><input id="sb_url" placeholder="may contain {{query}}" class="tx"></div>`+
    `<div class="grow-line"><span class="sp">Key</span><input id="sb_key" placeholder="usually required — blank only for self-hosted" class="tx"></div>`+
    `<label class="row cb" id="sb_keyclear_row" hidden><input type="checkbox" id="sb_keyclear"> Remove stored key</label>`+
    `<div class="grow-line"><span class="sp">Spec</span><textarea id="sb_spec" placeholder='optional — {"header":"…","results":"a.b"}' class="tx ta-xs mono"></textarea></div>`+
    `<div class="hint">Spec keys: <code>results</code> (dotted path to the array), <code>title</code>/<code>desc</code>/<code>link</code> field names, <code>header</code>/<code>param</code> where the key goes, <code>method</code> + <code>body</code> for POST APIs. <code>{{query}}</code>/<code>{{count}}</code>/<code>{{key}}</code> fill per call. Blank = plain SearXNG/GET.</div>`+
    `<div class="frow g12"><button id="sb_save" onclick="saveSearchBackend()">Add</button>`+
    `<button class="sec" onclick="sbCancel()">Cancel</button></div></div>`,'tried in order, first hit wins');
}
function sbAdd(){
  sbIdx=null;
  $('sb_name').value=$('sb_url').value=$('sb_key').value=$('sb_spec').value='';
  $('sb_preset').value='';$('sb_keyclear_row').hidden=true;$('sb_keyclear').checked=false;
  $('sb_key').placeholder='usually required — blank only for self-hosted';
  $('sb_save').textContent='Add';
  $('sb_form').hidden=false;
}
function sbEdit(i){
  const c=backends.searchConns[i];if(!c)return;
  sbIdx=i;
  $('sb_preset').value='';
  $('sb_name').value=c.name;$('sb_url').value=c.url;
  $('sb_key').value='';$('sb_key').placeholder=c.has_key?'saved — leave blank to keep':'usually required — blank only for self-hosted';
  $('sb_keyclear_row').hidden=!c.has_key;$('sb_keyclear').checked=false;
  $('sb_spec').value=c.spec?JSON.stringify(c.spec):'';
  $('sb_save').textContent='Save changes';
  $('sb_form').hidden=false;
  $('sb_form').scrollIntoView({block:'nearest'});
}
function sbCancel(){$('sb_form').hidden=true;sbIdx=null;}

// Provider presets — picking one autofills the URL + spec fields (still
// editable after). Spec values match what tools/backend validates.
const SB_PRESETS={
  searxng:{name:'SearXNG (self-hosted)',url:'',spec:''},
  brave:{name:'Brave Search',url:'https://api.search.brave.com/res/v1/web/search?q={{query}}&count={{count}}',
    spec:{header:'x-subscription-token',results:'web.results'}},
  tavily:{name:'Tavily',url:'https://api.tavily.com/search',
    spec:{method:'POST',body:'{"api_key":"{{key}}","query":"{{query}}","max_results":{{count}}}',results:'results',desc:'content'}},
  serper:{name:'Serper (google.serper.dev)',url:'https://google.serper.dev/search',
    spec:{method:'POST',header:'X-API-KEY',body:'{"q":"{{query}}","num":{{count}}}',results:'organic',desc:'snippet'}},
  'google-cse':{name:'Google Custom Search',url:'https://www.googleapis.com/customsearch/v1?cx=YOUR_CX&q={{query}}&num={{count}}&key={{key}}',
    spec:{results:'items',desc:'snippet'}},
};
function sbPreset(){
  const p=SB_PRESETS[$('sb_preset').value];
  $('sb_url').value=p?p.url:'';
  $('sb_spec').value=p?(p.spec?JSON.stringify(p.spec):''):'';
  if(p&&p.url&&!$('sb_name').value)$('sb_name').value=p.name.replace(/ \(.*\)/,'');
}

async function delSearchConn(i){
  if(!await mpConfirm('Remove this search backend?',{danger:true,ok:'Remove'}))return;
  await api('tools/backend/delete',{index:i});load();
}
async function saveSearchBackend(){
  const url=$('sb_url').value.trim();if(!url)return mpAlert('API URL required');
  const specText=$('sb_spec').value.trim();
  let spec=null;
  if(specText){try{spec=JSON.parse(specText)}catch{return mpAlert('Spec must be JSON')}}
  const body={name:$('sb_name').value.trim(),apiUrl:url};
  if(sbIdx===null){
    body.key=$('sb_key').value.trim();
    if(spec)body.spec=spec;
    const r=await api('tools/backend',body);
    if(r?.error)return mpAlert(r.error);
  }else{
    body.index=sbIdx;
    const had=backends.searchConns[sbIdx];
    if($('sb_keyclear').checked)body.key='';
    else if($('sb_key').value.trim())body.key=$('sb_key').value.trim();
    if(spec)body.spec=spec;
    else if(had?.spec)body.spec=null; // spec blanked on purpose = back to host-sniffing
    const r=await api('tools/backend/update',body);
    if(r?.error)return mpAlert(r.error);
  }
  sbIdx=null;$('sb_form').hidden=true;
  mpFlashSaved();load();
}

// --- parameter rows ---
// Built-ins lock param names (run() destructures them) — type/required/
// description save as a per-user override; custom tools edit the schema.

function paramRowHtml(p={},defName='',locked=false){
  const nameCell=locked
    ?`<input class="tp-pname w90 dimmed" value="${esc(p.name)}" disabled title="built-in parameter names are fixed">`
    :`<input class="tp-pname w90" placeholder="param" value="${esc(p.name||defName)}">`;
  return `<div class="frow">`+nameCell+
    `<select class="tp-ptype w90">${['string','number','integer','boolean'].map(t=>`<option${t===(p.type||'string')?' selected':''}>${t}</option>`).join('')}</select>`+
    `<label class="cb nowrap"><input type="checkbox" class="tp-preq"${p.required?' checked':''}> req</label>`+
    `<input class="tp-pdesc grow" placeholder="description" value="${esc(p.description||'')}">`+
    (locked?'':`<button class="del btn-xs" onclick="this.closest('.tprow').remove()">✕</button>`)+`</div>`+
    `<div class="tp-pprev pre mt4">${esc(previewLine(p))}</div>`;
}
const previewLine=p=>p.name?`${p.name}: ${p.type||'string'}${p.required?' (required)':''}${p.description?' — '+p.description:''}`:'';
const tprowHtml=(inner)=>`<div class="tprow mt4 mb4">${inner}</div>`;
// Live preview — the blue line under each row shows what the model sees.
const refreshPreview=e=>{
  const row=e.target.closest?.('.tprow');if(!row)return;
  const pv=row.querySelector('.tp-pprev');if(!pv)return;
  pv.textContent=previewLine({
    name:row.querySelector('.tp-pname').value.trim(),
    type:row.querySelector('.tp-ptype').value,
    required:row.querySelector('.tp-preq').checked,
    description:row.querySelector('.tp-pdesc').value.trim(),
  });
};
document.addEventListener('input',refreshPreview);
document.addEventListener('change',refreshPreview);
function paramsRows(t){
  const props=t.parameters?.properties||{},req=t.parameters?.required||[];
  return Object.entries(props).map(([n,v])=>({name:n,type:v.type,required:req.includes(n),description:v.description||''}));
}
function paramsBlock(t){
  const locked=!!t.builtin;
  return secPanel('Parameters the model fills in',
    `<div id="tp_params">${paramsRows(t).map(p=>tprowHtml(paramRowHtml(p,'',locked))).join('')||'<div class="hint">None — the model calls this with no arguments.</div>'}</div>`+
    (locked
      ?(t.overridden?`<button class="sec mt4" onclick="resetParams('${t.name}')">Reset to defaults</button>`:'')
      :`<button class="sec mt4" onclick="addParam()">+ parameter</button>`));
}
function addParam(p={}){
  $('tp_params').insertAdjacentHTML('beforeend',tprowHtml(paramRowHtml(p,toolName())));
}
function collectParams(root){
  return [...root.querySelectorAll('.tprow')].map(r=>({
    name:r.querySelector('.tp-pname').value.trim(),
    type:r.querySelector('.tp-ptype').value,
    required:r.querySelector('.tp-preq').checked,
    description:r.querySelector('.tp-pdesc').value.trim(),
  })).filter(p=>p.name);
}
async function resetParams(name){
  const r=await api('tools/params',{tool:name,reset:true});
  if(r?.error)return mpAlert(r.error);
  mpFlashSaved();load();
}

// Invocation gate — which connections may call a tool; saved via
// POST /api/tools/conns.
function connsBlock(t){
  return secPanel('Usable by',
    `<div id="tc_conns" class="fcol mt4">`+
    (connProfiles.map(p=>`<label class="cb fs90"><input type="checkbox" data-pid="${p.id}"${(t.conns||[]).includes(p.id)?' checked':''}> ${esc(p.name)}</label>`).join('')||'<div class="hint">No connections yet — make one on the Connection tab.</div>')+
    `</div>`,'connections that may call this tool');
}

// Result processing — a cheap model distills the raw tool result before
// the calling AI sees it. Built-ins: users.settings.tool_cfg; custom
// tools carry it in their config.
const profOpts=(pid,noneLabel='none')=>connOpts(connProfiles,{sel:pid,none:noneLabel});
function procBlock(t){
  // Built-ins carry proc in t.proc (tool_cfg); custom tools in t.config.
  const p=t.builtin?(t.proc||{})
    :{profile_id:t.config?.proc_profile_id,prompt:t.config?.proc_prompt,append:t.config?.proc_append};
  return secPanel('Result processing',
    epField({id:'pc_prof',type:'select',label:'Distill connection',
      options:profOpts(p.profile_id,'none — raw response goes to the model')})+
    epField({id:'pc_prompt',type:'textarea',label:'Distill instruction',cls:'ta-s wfull',
      attrs:`title="${esc(procDefault)}"`,ph:procDefault||'instruction — blank uses the default',val:p.prompt||''})+
    `<label class="cb mt4"><input type="checkbox" id="pc_append"${p.append?' checked':''}> Append to the default instruction instead of replacing it</label>`,'a cheap model distills the raw response');
}

// --- the editor ---
// One tool at a time: picker in the header, fields here, the shared
// edhead Save fans out to the endpoints that own each part.

// Two tabs share this page: 'tools' = the tool list (built-ins + custom),
// 'settings' = the global knobs (call style, system prompt, reply loop,
// chat_images). The tab swaps the picker for one stacked settings form.
let curTab=localStorage.mp_tooltab||'tools';
let allTools=[],selKey=null;
const paramKey=t=>t.builtin?'b:'+t.name:'c:'+t.id;
const selTool=()=>allTools.find(t=>paramKey(t)===selKey);
const toolName=()=>$('tp_name')?.value.trim();
function toolsTab(t){curTab=t;localStorage.mp_tooltab=t;load()}

function pickTool(key){
  if(key==='__new')return newTool();
  selKey=key||null;
  localStorage.mp_toolsel=selKey||'';
  renderEditor();
}
function newTool(){
  selKey='new';
  $('toolsel').value='__new';
  renderEditor();
}

function renderEditor(){
  clearDirty();
  if(curTab==='settings'){renderSettingsEd();return}
  const t=selTool(),isNew=selKey==='new';
  $('toolpanel').dataset.draft=isNew?'1':'0';
  $('tool_del').hidden=!(t&&!t.builtin);
  if(!t&&!isNew){$('toolpanel').hidden=true;return}
  $('toolpanel').hidden=false;
  if(isNew||!t.builtin){
    const c=t?.config||{};
    $('tedtitle').textContent=isNew?'New tool':`Edit ${t.name}`;
    $('tp_name').value=t?.name||'';
    $('tp_name').placeholder='get_weather';
    $('tp_name').title='What the model calls — letters, digits, _ or - (e.g. get_weather). Must not match a built-in.';
    $('tedit').innerHTML=
      epField({id:'desc',type:'text',label:'Description',hintHtml:'<span class="hint">What the tool does — the model reads this to decide when to call it.</span>',ph:'Get the current weather for a city',val:t?.description||''},'tp_')+
      connsBlock(t||{conns:[]})+
      paramsBlock(t||{parameters:{}})+
      pgroupHtml({title:'Endpoint', pfx:'tp_', fields:[
        {id:'method',type:'select',label:'Method',options:['GET','POST','PUT','PATCH','DELETE'].map(m=>({v:m,label:m})),val:(c.method||'GET').toUpperCase()},
        {id:'url',type:'text',label:'URL',hintHtml:'<span class="hint"><code>{{param}}</code> placeholders are URL-encoded.</span>',ph:'https://api.example.com/endpoint?x={{param}}',val:c.url||''},
        {id:'headers',type:'textarea',label:'Headers',note:'(optional, JSON object)',cls:'ta-xs mono',ph:'{"Authorization":"Bearer …"}',val:c.headers?JSON.stringify(c.headers,null,1):''},
        {id:'body',type:'textarea',label:'Body template',note:'(optional)',cls:'ta-s mono',ph:'{"city":"{{city}}"}',hintHtml:'<span class="hint">Raw text sent as the request body — <code>{{param}}</code> placeholders substitute unencoded. Leave blank on POST/PUT/PATCH to send the args as a JSON body automatically.</span>',val:c.body||''}]})+
      procBlock(t||{});
  } else {
    $('tedtitle').textContent=`Edit ${t.name}`;
    $('tedit').innerHTML=
      `<div class="hint mb8">${esc(t.description)}</div>`+
      `<div class="hint">The model calls this as a function; the server runs it and feeds the result back into the reply.</div>`+
      connsBlock(t)+paramsBlock(t)+procBlock(t)+
      (t.name==='web_search'?backendsHtml():'');
  }
  document.querySelectorAll('#tedit .acc-h').forEach(h=>h.onclick=()=>{
    h.classList.toggle('open');h.nextElementSibling?.classList.toggle('open');
  });
  collapseToolPanels();
  syncAppBoxes();
  edSetEditing($('toolpanel'), isNew);
}
// The Settings tab — the global tool knobs stacked in one editor with a
// single Save. (Each was formerly a pseudo-entry in the tool picker.)
function renderSettingsEd(){
  $('tool_del').hidden=true;
  $('toolpanel').dataset.draft='0';
  $('toolpanel').hidden=false;
  $('tedtitle').textContent='Tool settings';
  $('tedit').innerHTML=
    `<div class="hint mb8">How a connection's tools are offered to the model. <b>Catalog</b> sends one <i>use_tool</i> envelope — the model asks for a schema, then calls through it (extra hops, less prompt text). <b>Direct</b> puts the real function defs in the request — the model calls by name in one hop; better for models trained on native tool calls.</div>`+
    secPanel('Call style per connection',
      connProfiles.map(p=>`<div class="row"><span class="lbl w240">${esc(p.name)}</span><select data-pid="${p.id}" class="ts-style"><option value="catalog"${directConns.includes(p.id)?'':' selected'}>Catalog — use_tool envelope</option><option value="direct"${directConns.includes(p.id)?' selected':''}>Direct — real function defs</option></select></div>`).join('')||'<div class="hint">No connections yet — make one on the Connection tab.</div>',
      'per connection — direct suits small models that fumble the envelope')+
    `<div class="hint mb8 mt12">A reply can chain tool calls — each round feeds the results back and asks again. This budget caps that loop; when it runs out, the model gets one forced no-tools pass to write up what it already found.</div>`+
    secPanel('Tool-call rounds',epField({id:'tool_hops',type:'number',label:'Max chained calls',attrs:'min="1" max="20" step="1"',cls:'w90',val:maxHops}),
      'user-wide — applies to every connection (default 5)')+
    `<div class="hint mb8 mt12">This instruction is injected when the selected connection has tools available. It replaces the built-in tool-use instruction for your account; leave it blank to restore the default.</div>`+
    secPanel('Tool system prompt',epField({id:'tool_prompt',type:'textarea',label:'Override instruction',cls:'ta-xl wfull mono',
      attrs:`maxlength="12000" title="${esc(toolPromptDefault)}"`,ph:toolPromptDefault||'tool-use instruction — blank uses the default',val:toolPrompt}),
      'Up to 12,000 characters. Applies to all your connections and characters.')+
    `<div class="hint mb8 mt12">Uploaded images get one caption from the worker below — every model sees it as text, posted as a grey line in chat.</div>`+
    `<div class="hint">A vision-capable connection (VL model) — each uploaded image costs it one describe call. The uploader's binding pays; required — users can't upload images until one is picked.</div>`+
    secPanel('Caption worker',epField({id:'img_worker',type:'select',label:'Worker connection',
      options:profOpts(imgPrefs.worker,'none — required, uploads are blocked')}),'the connection that answers describe calls')+
    secPanel('Caption prompt',epField({id:'img_prompt',type:'textarea',label:'Caption instruction',cls:'ta-m',
      attrs:`title="${esc(imgDefault)}"`,ph:imgDefault||'describe prompt — blank uses the default',val:imgPrefs.prompt||''})+
      `<label class="cb mt4"><input type="checkbox" id="img_append"${imgPrefs.append?' checked':''}> Append to the default instruction instead of replacing it</label>`,'instruction sent with the describe call — blank uses the default');
  collapseToolPanels();
  syncAppBoxes();
  edSetEditing($('toolpanel'), false);
}
const syncAppBoxes=()=>syncAppendBoxes([['pc_prompt','pc_append'],['img_prompt','img_append']]);
document.addEventListener('input',e=>{if(e.target.id==='pc_prompt'||e.target.id==='img_prompt')syncAppBoxes();});

// The name input lives in the edhead — view shows the h3, edit swaps it.
$('toolpanel').querySelector('.edhead').addEventListener('editing',e=>{
  const t=selTool(),custom=selKey==='new'||(t&&!t.builtin);
  $('tp_name').hidden=!(e.detail.on&&custom);
  $('tedtitle').hidden=!!(e.detail.on&&custom);
});

async function saveToolEd(){
  const t=selTool(),isNew=selKey==='new';
  if(curTab==='settings'){
    for(const sel of document.querySelectorAll('.ts-style')){
      const r=await api('tools/style',{conn:Number(sel.dataset.pid),style:sel.value});
      if(r?.error)return mpAlert(r.error);
    }
    const rp=await api('tools/prompt',{prompt:$('tool_prompt').value});
    if(rp?.error)return mpAlert(rp.error);
    const rh=await api('tools/hops',{maxHops:Number($('tool_hops').value)});
    if(rh?.error)return mpAlert(rh.error);
    maxHops=rh.maxHops;
    toolPrompt=$('tool_prompt').value;
    const ri=await api('tools/image',{worker:Number($('img_worker').value)||null,prompt:$('img_prompt').value,append:$('img_append').checked});
    if(ri?.error)return mpAlert(ri.error);
    mpFlashSaved();load();return;
  }
  if(!t&&!isNew)return;
  const conns=[...document.querySelectorAll('#tc_conns input:checked')].map(i=>Number(i.dataset.pid));
  if(isNew||!t.builtin){
    let headers={};
    const hs=$('tp_headers').value.trim();
    if(hs){try{headers=JSON.parse(hs)}catch{return mpAlert('Headers must be a JSON object, e.g. {"Authorization":"Bearer …"}')}}
    const body={
      name:$('tp_name').value.trim(),description:$('tp_desc').value.trim(),
      params:collectParams($('tp_params')),method:$('tp_method').value,url:$('tp_url').value.trim(),
      headers,body:$('tp_body').value,
      procProfileId:$('pc_prof').value||null,procPrompt:$('pc_prompt').value,procAppend:$('pc_append').checked,
    };
    const r=!isNew?await api('tools/update',{id:t.id,...body}):await api('tools',body);
    if(r?.error)return mpAlert(r.error);
    const name=body.name;
    const rc=await api('tools/conns',{name,conns});
    if(rc?.error)return mpAlert(rc.error);
    selKey='c:'+(r.id??t.id);
  } else {
    if($('tp_params')?.querySelector('.tprow')){
      const r=await api('tools/params',{tool:t.name,params:collectParams($('tp_params'))});
      if(r?.error)return mpAlert(r.error);
    }
    const rp=await api('tools/config',{tool:t.name,procProfileId:$('pc_prof').value||null,procPrompt:$('pc_prompt').value,procAppend:$('pc_append').checked});
    if(rp?.error)return mpAlert(rp.error);
    const rc=await api('tools/conns',{name:t.name,conns});
    if(rc?.error)return mpAlert(rc.error);
  }
  mpFlashSaved();load();
}
function cancelToolEd(){
  if(selKey==='new'){selKey=null;$('toolsel').value='0';$('toolpanel').hidden=true;return}
  renderEditor();
}
async function delTool(){
  const t=selTool();if(!t||t.builtin)return;
  if(!await mpConfirm(`Delete ${t.name}? Connections offering it will stop getting it on the next reply.`,{danger:true,ok:'Delete'}))return;
  await api('tools/delete',{id:t.id});
  selKey=null;$('toolpanel').hidden=true;
  load();
}

async function load(){
  $('t_tools').classList.toggle('on',curTab==='tools');
  $('t_set').classList.toggle('on',curTab==='settings');
  // The picker belongs to the Tools tab — the Settings tab is one
  // stacked form with nothing to pick.
  $('toolsel').hidden=curTab!=='tools';
  const [r,pr]=await Promise.all([get('tools'),get('profiles')]);
  if(!r)return;
  const {tools:tl=[],customTools:ct=[],backends:b={},img:im={}}=r;
  tools=tl;customTools=ct;backends=b;
  imgPrefs={worker:im.worker||null,prompt:im.prompt||'',append:!!im.append,capable:Array.isArray(im.capable)?im.capable:[]};
  procDefault=r.procDefault||'';imgDefault=r.imgDefault||'';toolPromptDefault=r.toolPromptDefault||'';maxHops=Number(r.maxHops)||5;toolPrompt=r.toolSystemPrompt||'';directConns=Array.isArray(r.direct)?r.direct:[];
  connProfiles=(pr?.profiles||[]).map(p=>({id:p.id,name:p.name}));
  allTools=[
    ...tools.map(t=>({...t,builtin:true})),
    ...customTools.map(t=>({...t,builtin:false})),
  ];
  if(selKey&&selKey!=='new'&&!selTool())selKey=null;
  if(!selKey){
    const saved=localStorage.mp_toolsel;
    selKey=allTools.some(t=>paramKey(t)===saved)?saved:'new';
  }
  fillSel('toolsel',allTools.map(t=>({id:paramKey(t),name:t.name+(t.builtin?' (built-in)':'')})),selKey);
  $('toolsel').insertAdjacentHTML('afterbegin','<option value="__new">+ New tool</option>');
  if(selKey==='new')$('toolsel').value='__new';
  renderEditor();
}
load();
