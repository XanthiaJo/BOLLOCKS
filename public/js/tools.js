const H=()=>({'Content-Type':'application/json','Authorization':'Bearer '+(localStorage.mp_token||'')});
const get=p=>fetch(`/api/${p}`,{headers:H()}).then(r=>r.status===401?location='/login.html':r.json());
const api=(p,b)=>fetch(`/api/${p}`,{method:'POST',headers:H(),body:JSON.stringify(b||{})}).then(r=>r.status===401?location='/login.html':r.json());
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

let tools=[],customTools=[],backends={},connProfiles=[],selTool=0,imgPrefs={worker:null,capable:[]};

const paramsText=t=>Object.entries(t.parameters?.properties||{})
  .map(([k,v])=>`${k}: ${v.type||'?'}${(t.parameters?.required||[]).includes(k)?' (required)':''}${v.description?' — '+v.description:''}`).join('\n');

// A connection/backend is a black .acc panel — click the name for details.
// `title` is raw HTML (caller escapes); badge is plain text.
function connPanel(title, inner, badge){
  return `<div class="acc"><div class="acc-h"><div class="acc-t">${title}${badge?` <span class="badge">${badge}</span>`:''}</div>`+
    `<span class="arrow">▸</span></div><div class="acc-b">${inner}</div></div>`;
}

// web_search backend chain — each backend is its own expandable panel.
function backendsHtml(){
  const b=backends,panels=[
    ...(b.searchConns||[]).map(c=>connPanel(esc(c.name),
      `<div class="cap">Endpoint</div><div class="m mb6">${esc(c.url)}</div>`+
      `<div class="cap">Key</div><div class="m ${c.spec?'mb6':'mb10'}">${c.has_key?'set':'none'}</div>`+
      (c.spec?`<div class="cap">Spec</div><div class="m mb10"><code>${esc(JSON.stringify(c.spec))}</code></div>`:'')+
      `<button class="del" onclick="delSearchConn(${c.id})">Remove backend</button>`,'search')),
  ];
  return `<div class="cap">Backends — tried in order, first hit wins</div>`+panels.join('')+
    `<div class="hint mt8">Add one — a SearXNG base URL (no key), or any JSON search API with a spec.</div>`+
    `<div class="mt6"><button class="sec" onclick="toggleBackendForm()">+ Add backend</button></div>`+
    `<div id="sb_form" class="fcol mt6" hidden>`+
    `<div class="grow-line"><span class="sp">Provider</span><select id="sb_preset" class="tx" onchange="sbPreset()">`+
    `<option value="">custom — fill the fields yourself</option>`+
    Object.keys(SB_PRESETS).map(k=>`<option value="${k}">${esc(SB_PRESETS[k].name)}</option>`).join('')+`</select></div>`+
    `<div class="grow-line"><span class="sp">Name</span><input id="sb_name" placeholder="optional" class="tx"></div>`+
    `<div class="grow-line"><span class="sp">API URL</span><input id="sb_url" placeholder="may contain {{query}}" class="tx"></div>`+
    `<div class="grow-line"><span class="sp">Key</span><input id="sb_key" placeholder="usually required — blank only for self-hosted" class="tx"></div>`+
    `<div class="grow-line"><span class="sp">Spec</span><input id="sb_spec" placeholder='optional — {"header":"…","results":"a.b"}' class="tx"></div>`+
    `<div class="hint">Spec keys: <code>results</code> (dotted path to the array), <code>title</code>/<code>desc</code>/<code>link</code> field names, <code>header</code>/<code>param</code> where the key goes, <code>method</code> + <code>body</code> for POST APIs. <code>{{query}}</code>/<code>{{count}}</code>/<code>{{key}}</code> fill per call.</div>`+
    `<div class="frow g12"><button onclick="addSearchBackend()">Add</button>`+
    `<button class="sec" onclick="toggleBackendForm()">Cancel</button></div></div>`;
}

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
  if(!confirm('Remove this search backend?'))return;
  await api('tools/backend/delete',{index:i});load();
}
function toggleBackendForm(){
  const f=$('sb_form');if(f)f.hidden=!f.hidden;
}
async function addSearchBackend(){
  const url=$('sb_url').value.trim();if(!url)return alert('API URL required');
  let spec;
  const specText=$('sb_spec').value.trim();
  if(specText){try{spec=JSON.parse(specText)}catch{return alert('Spec must be JSON')}}
  const r=await api('tools/backend',{name:$('sb_name').value.trim(),apiUrl:url,key:$('sb_key').value.trim(),...(spec?{spec}:{})});
  if(r?.error)return alert(r.error);
  $('sb_name').value=$('sb_url').value=$('sb_key').value=$('sb_spec').value='';
  mpFlashSaved();load();
}

function toolConfigHtml(t){
  const c=t.config||{},hdrs=Object.keys(c.headers||{}).length?JSON.stringify(c.headers,null,1):'(none)';
  const procName=c.proc_profile_id?(connProfiles.find(p=>p.id===c.proc_profile_id)?.name||('profile #'+c.proc_profile_id)):null;
  return (c.body?`<div class="cap">Body template</div><pre class="pre mb8">${esc(c.body)}</pre>`:'')+
    `<div class="cap">Headers</div><pre class="pre mb8">${esc(hdrs)}</pre>`+
    (procName?`<div class="cap">Processor</div><div class="m mb8">${esc(procName)} — ${esc(c.proc_prompt||'default instruction')}</div>`:'')+
    `<div class="hint"><code>{{param}}</code> placeholders: URL-encoded in the URL, raw in the body. Response text (≤4k chars) goes back to the model.</div>`+
    `<div class="mt8"><button class="sec" onclick="editTool(${t.id})">Edit</button> <button class="del" onclick="delTool(${t.id})">Delete</button></div>`;
}

const ENABLE_HINT=`<div class="hint">The model calls this as a function; the server runs it and feeds the result back into the reply.</div>`;

function toolHead(t,builtin,first){
  return `<h4 class="${first?'mt0':'mt14'} mb4 fs90"><code>${esc(t.name)}</code> <span class="badge">${builtin?'built-in':'yours'}</span></h4>`+
    `<div class="m mb6">${esc(t.description)}</div>`;
}

// Params render read-only; Edit swaps in rows. Built-ins lock param names
// (run() destructures them) — only type/required/description are editable,
// saved as a per-user override. Custom tools edit the full schema.
let allTools=[],editingParams=null,editingProc=null,editingConns=null;
const paramKey=t=>t.builtin?'b:'+t.name:'c:'+t.id;
const procKey=t=>'b:'+t.name;

function paramsRows(t){
  const props=t.parameters?.properties||{},req=t.parameters?.required||[];
  return Object.entries(props).map(([n,v])=>({name:n,type:v.type,required:req.includes(n),description:v.description||''}));
}
// Label + schema form one block; buttons sit centered on its right edge.
const paramsReadHtml=t=>
  `<div class="trow">`+
  `<div class="tcol">`+
  `<div class="cap mt0">Parameters the model fills in</div>`+
  `<pre class="pre nomargin">${esc(paramsText(t)||'(none)')}</pre></div>`+
  `<span class="shrink0">`+
  `<button class="sec" onclick="editParams('${paramKey(t)}')">Edit</button>`+
  (t.overridden?` <button class="sec" onclick="resetParams('${t.name}')">Reset</button>`:'')+`</span></div>`;
function paramsEditHtml(t){
  const locked=!!t.builtin;
  return `<div class="trow ftop">`+
    `<div class="tcol">`+
    `<div class="cap mt0">Parameters the model fills in</div>`+
    `<div id="pp-${paramKey(t)}">`+
    (paramsRows(t).map(p=>tprowHtml(paramRowHtml(p,'',locked))).join('')||'<div class="hint">None — the model calls this with no arguments.</div>')+`</div></div>`+
    `<span class="ctlbtns">`+
    (locked?'':`<button class="sec" onclick="addEditParam('${paramKey(t)}','${t.name}')">+ parameter</button>`)+
    `<button class="sec" onclick="saveParams('${paramKey(t)}')">Save</button>`+
    `<button class="sec" onclick="cancelParams()">Cancel</button></span></div>`;
}
function editParams(key){editingParams=key;renderList()}
function cancelParams(){editingParams=null;renderList()}
function addEditParam(key,def){
  document.getElementById('pp-'+key)?.insertAdjacentHTML('beforeend',tprowHtml(paramRowHtml({name:def})));
}
async function saveParams(key){
  const t=allTools.find(x=>paramKey(x)===key),box=document.getElementById('pp-'+key);
  if(!t||!box)return;
  const params=collectParams(box);
  const r=t.builtin?await api('tools/params',{tool:t.name,params}):await api('tools/update',{id:t.id,params});
  if(r?.error)return alert(r.error);
  editingParams=null;mpFlashSaved();load();
}
async function resetParams(name){
  const r=await api('tools/params',{tool:name,reset:true});
  if(r?.error)return alert(r.error);
  mpFlashSaved();load();
}

// Result processing — a cheap model distills the raw tool result. Built-ins
// store it in users.settings.tool_cfg via tools/config; custom tools carry
// it in their config via the editor.
const profOpts=(pid,noneLabel='none')=>`<option value="">${noneLabel}</option>`+
  connProfiles.map(p=>`<option value="${p.id}"${p.id===pid?' selected':''}>${esc(p.name)}</option>`).join('');
function procReadHtml(t){
  const p=t.proc;
  return `<div class="trow">`+
    `<div class="tcol"><div class="cap mt0">Result processing</div>`+
    `<div class="m nomargin fs85">${p?`${esc(p.profile_name||'profile #'+p.profile_id)} — ${p.prompt?esc(p.prompt):'<i>default instruction</i>'}`:'Off — the raw response (≤4k chars) goes straight back to the model.'}</div></div>`+
    `<span class="shrink0"><button class="sec" onclick="editProc('${procKey(t)}')">Edit</button>`+
    (p?` <button class="sec" onclick="resetProc('${t.name}')">Reset</button>`:'')+`</span></div>`;
}
function procEditHtml(t){
  const p=t.proc||{};
  return `<div class="cap">Result processing — a cheap model distills the raw response</div>`+
    `<div class="trow ftop">`+
    `<div class="tcol fcol">`+
    `<select id="pc_prof" class="wfull">${profOpts(p.profile_id,'none — raw response goes to the model')}</select>`+
    `<input id="pc_prompt" placeholder="instruction — blank uses the default" value="${esc(p.prompt||'')}" class="wfull"></div>`+
    `<span class="ctlbtns">`+
    `<button class="sec" onclick="saveProc('${procKey(t)}')">Save</button>`+
    `<button class="sec" onclick="cancelProc()">Cancel</button></span></div>`;
}
function editProc(key){editingProc=key;renderList()}
function cancelProc(){editingProc=null;renderList()}

// Invocation gate — which connections may call a tool. Name-keyed for
// built-ins and customs alike; saved via POST /api/tools/conns.
function connsReadHtml(t){
  const bound=(t.conns||[]).map(id=>connProfiles.find(p=>p.id===id)?.name||('profile #'+id));
  return `<div class="frow g12 mb8">`+
    `<div class="grow"><div class="cap mt0">Usable by</div>`+
    `<div class="m fs85">${bound.length?esc(bound.join(', ')):'<i>no connections — nothing can call it</i>'}</div></div>`+
    `<span class="shrink0"><button class="sec" onclick="editConns('${esc(t.name)}')">Edit</button></span></div>`;
}
function connsEditHtml(t){
  return `<div class="frow ftop g12 mb8">`+
    `<div class="grow">`+
    `<div class="cap mt0">Usable by — connections that may call this tool</div>`+
    `<div id="tc_conns" class="fcol mt4 mb6">`+
    (connProfiles.map(p=>`<label class="cb fs90"><input type="checkbox" data-pid="${p.id}"${(t.conns||[]).includes(p.id)?' checked':''}> ${esc(p.name)}</label>`).join('')||'<div class="hint">No connections yet — make one on the Connections tab.</div>')+
    `</div></div>`+
    `<span class="shrink0 fcol">`+
    `<button class="sec" onclick="saveConns('${esc(t.name)}')">Save</button>`+
    `<button class="sec" onclick="cancelConns()">Cancel</button></span></div>`;
}
function editConns(name){editingConns=name;renderList()}
function cancelConns(){editingConns=null;renderList()}
async function saveConns(name){
  const conns=[...document.querySelectorAll('#tc_conns input:checked')].map(i=>Number(i.dataset.pid));
  const r=await api('tools/conns',{name,conns});
  if(r?.error)return alert(r.error);
  editingConns=null;mpFlashSaved();load();
}

// Chat images — the user's caption worker + describe prompt
// (users.settings.img_worker/img_prompt). The caption lands as a sys
// line every model sees.
function renderImg(){
  $('img_worker').innerHTML=profOpts(imgPrefs.worker,'none — uploads arrive as a bare [image] marker');
  $('img_prompt').value=imgPrefs.prompt||'';
}
async function saveImgPrefs(){
  const r=await api('tools/image',{worker:Number($('img_worker').value)||null,prompt:$('img_prompt').value});
  if(r?.error)return alert(r.error);
  mpFlashSaved();load();
}
async function saveProc(key){
  const t=allTools.find(x=>procKey(x)===key);if(!t)return;
  const r=await api('tools/config',{tool:t.name,procProfileId:$('pc_prof').value||null,procPrompt:$('pc_prompt').value});
  if(r?.error)return alert(r.error);
  editingProc=null;mpFlashSaved();load();
}
async function resetProc(name){
  const r=await api('tools/config',{tool:name,procProfileId:null});
  if(r?.error)return alert(r.error);
  mpFlashSaved();load();
}

// Tool name is a heading; each connection/backend underneath is a black
// .acc panel that expands to show its details.
function renderList(){
  const rows=allTools=[
    ...tools.map(t=>({name:t.name,description:t.description,parameters:t.parameters,builtin:true,overridden:t.overridden,proc:t.proc,conns:t.conns})),
    ...customTools.map(t=>({name:t.name,description:t.description,parameters:t.parameters,config:t.config,id:t.id,conns:t.conns})),
  ];
  const rowHtml=(t,first)=>{
    let body=toolHead(t,!!t.builtin,first);
    body+=editingConns===t.name?connsEditHtml(t):connsReadHtml(t);
    body+=editingParams===paramKey(t)?paramsEditHtml(t):paramsReadHtml(t);
    if(t.builtin)body+=editingProc===procKey(t)?procEditHtml(t):procReadHtml(t);
    body+=ENABLE_HINT;
    if(t.builtin){
      if(t.name==='web_search')body+=backendsHtml();
    }else{
      const c=t.config||{},endpoint=`${c.method||'GET'} ${c.url||'(no URL)'}`;
      body+=connPanel(`<span class="toolurl">${esc(endpoint)}</span>`,toolConfigHtml(t),'endpoint');
    }
    return body;
  };
  $('timepanel').innerHTML=rows.filter(t=>t.name==='get_time').map((t,i)=>rowHtml(t,i===0)).join('');
  const rest=rows.filter(t=>t.name!=='get_time');
  $('toollist').innerHTML=rest.map((t,i)=>rowHtml(t,i===0)).join('')||'<small>No tools registered.</small>';
  // wire the connection panels
  document.querySelectorAll('#toollist .acc-h, #timepanel .acc-h').forEach(h=>h.onclick=()=>{
    h.classList.toggle('open');h.nextElementSibling?.classList.toggle('open');
  });
}

// --- custom tool editor ---

const paramRows=()=>[...document.querySelectorAll('#tp_params .tprow')];
// New parameter rows default their name to the tool's name.
const toolName=()=>$('tp_name').value.trim();
function paramRowHtml(p={},defName='',locked=false){
  const nameCell=locked
    ?`<input class="tp-pname" value="${esc(p.name)}" disabled title="built-in parameter names are fixed" class="w130 dimmed">`
    :`<input class="tp-pname" placeholder="param" value="${esc(p.name||defName)}" class="w130">`;
  return nameCell+
    `<select class="tp-ptype w90">${['string','number','integer','boolean'].map(t=>`<option${t===(p.type||'string')?' selected':''}>${t}</option>`).join('')}</select>`+
    `<label class="cb nowrap"><input type="checkbox" class="tp-preq"${p.required?' checked':''}> req</label>`+
    `<input class="tp-pdesc" placeholder="description" value="${esc(p.description||'')}" class="grow">`+
    (locked?'':`<button class="del btn-xs" onclick="this.closest('.tprow').remove()">✕</button>`);
}
const tprowHtml=(inner)=>`<div class="tprow frow mt4 mb4">${inner}</div>`;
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

function editTool(id){
  const t=id>0?customTools.find(x=>x.id===id):null;
  selTool=id;
  $('toolpanel').hidden=false;
  $('tedtitle').textContent=t?`Edit tool: ${t.name}`:'New tool';
  $('tp_name').value=t?.name||'';$('tp_desc').value=t?.description||'';
  $('tp_method').value=(t?.config?.method||'GET').toUpperCase();
  $('tp_url').value=t?.config?.url||'';
  $('tp_headers').value=t?.config?.headers?JSON.stringify(t.config.headers,null,1):'';
  $('tp_body').value=t?.config?.body||'';
  $('tp_procprof').innerHTML=profOpts(t?.config?.proc_profile_id,'none — raw response goes to the model');
  $('tp_procprompt').value=t?.config?.proc_prompt||'';
  $('tp_del').hidden=!t;
  $('tp_params').innerHTML='';
  const props=t?.parameters?.properties||{};
  const req=t?.parameters?.required||[];
  const ps=Object.keys(props).length?Object.entries(props).map(([n,v])=>({name:n,type:v.type,required:req.includes(n),description:v.description||''})):[{}];
  ps.forEach(addParam);
}
function cancelTool(){if(selTool>0){const t=customTools.find(x=>x.id===selTool);if(t)editTool(t.id);return}$('toolpanel').hidden=true;selTool=0}
async function saveTool(){
  let headers={};
  const hs=$('tp_headers').value.trim();
  if(hs){try{headers=JSON.parse(hs)}catch{return alert('Headers must be a JSON object, e.g. {"Authorization":"Bearer …"}')}}
  const body={
    name:$('tp_name').value.trim(),description:$('tp_desc').value.trim(),
    params:collectParams($('tp_params')),method:$('tp_method').value,url:$('tp_url').value.trim(),
    headers,body:$('tp_body').value,
    procProfileId:$('tp_procprof').value||null,procPrompt:$('tp_procprompt').value,
  };
  const r=selTool>0?await api('tools/update',{id:selTool,...body}):await api('tools',body);
  if(r?.error)return alert(r.error);
  $('toolpanel').hidden=true;mpFlashSaved();load();
}
async function delTool(id){
  id=id||selTool;if(!id)return;
  if(!confirm('Delete this tool? Connections offering it will stop getting it on the next reply.'))return;
  await api('tools/delete',{id});
  if(selTool===id){$('toolpanel').hidden=true;selTool=0}
  load();
}

// Typing the tool name fills any still-empty parameter names.
$('tp_name').addEventListener('input',()=>{for(const r of paramRows()){const i=r.querySelector('.tp-pname');if(i&&!i.value)i.value=toolName()}});

async function load(){
  const [r,pr]=await Promise.all([get('tools'),get('profiles')]);
  if(!r)return;
  const {tools:tl=[],customTools:ct=[],backends:b={},img:im={}}=r;
  tools=tl;customTools=ct;backends=b;
  imgPrefs={worker:im.worker||null,capable:Array.isArray(im.capable)?im.capable:[]};
  connProfiles=(pr?.profiles||[]).map(p=>({id:p.id,name:p.name}));
  renderList();renderImg();
}
load();
