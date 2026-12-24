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
      `<div class="cap">Endpoint</div><div class="m" style="margin-bottom:6px">${esc(c.url)}</div>`+
      `<div class="cap">Key</div><div class="m" style="margin-bottom:10px">${c.has_key?'set':'none'}</div>`+
      `<button class="del" onclick="delSearchConn(${c.id})">Remove backend</button>`,'search')),
    ...(b.envTavily?[connPanel('BOLLOCKS_TAVILY_KEY',
      `<div class="m">Tavily API key from the server environment — tried after saved backends.</div>`,'env')]:[]),
    ...(b.envSearx?[connPanel('BOLLOCKS_SEARX_URL',
      `<div class="m">SearXNG base URL from the server environment: <code>${esc(b.envSearx)}</code> — tried after saved backends.</div>`,'env')]:[]),
  ];
  return `<div class="cap" style="margin-top:10px">Backends — tried in order, first hit wins</div>`+panels.join('')+
    `<div class="hint" style="margin-top:8px">Add one — <code>https://api.tavily.com</code> + key for Tavily, or a SearXNG base URL (no key). Saved backends run before the env fallbacks.</div>`+
    `<div style="margin-top:6px"><button class="sec" onclick="toggleBackendForm()">+ Add backend</button></div>`+
    `<div id="sb_form" style="display:none;gap:6px;margin-top:6px;flex-wrap:wrap">`+
    `<input id="sb_name" placeholder="name (optional)" style="width:130px">`+
    `<input id="sb_url" placeholder="API URL" style="flex:1;min-width:180px">`+
    `<input id="sb_key" placeholder="key (optional)" style="width:140px">`+
    `<button onclick="addSearchBackend()">Add</button>`+
    `<button class="sec" onclick="toggleBackendForm()">Cancel</button></div>`;
}

async function delSearchConn(i){
  if(!confirm('Remove this search backend?'))return;
  await api('tools/backend/delete',{index:i});load();
}
function toggleBackendForm(){
  const f=$('sb_form');if(f)f.style.display=f.style.display==='none'?'flex':'none';
}
async function addSearchBackend(){
  const url=$('sb_url').value.trim();if(!url)return alert('API URL required');
  const r=await api('tools/backend',{name:$('sb_name').value.trim(),apiUrl:url,key:$('sb_key').value.trim()});
  if(r?.error)return alert(r.error);
  $('sb_name').value=$('sb_url').value=$('sb_key').value='';
  mpFlashSaved();load();
}

function toolConfigHtml(t){
  const c=t.config||{},hdrs=Object.keys(c.headers||{}).length?JSON.stringify(c.headers,null,1):'(none)';
  const procName=c.proc_profile_id?(connProfiles.find(p=>p.id===c.proc_profile_id)?.name||('profile #'+c.proc_profile_id)):null;
  return (c.body?`<div class="cap">Body template</div><pre style="margin:0 0 8px;font-size:.82em;color:var(--pre);white-space:pre-wrap">${esc(c.body)}</pre>`:'')+
    `<div class="cap">Headers</div><pre style="margin:0 0 8px;font-size:.82em;color:var(--pre);white-space:pre-wrap">${esc(hdrs)}</pre>`+
    (procName?`<div class="cap">Processor</div><div class="m" style="margin-bottom:8px">${esc(procName)} — ${esc(c.proc_prompt||'default instruction')}</div>`:'')+
    `<div class="hint"><code>{{param}}</code> placeholders: URL-encoded in the URL, raw in the body. Response text (≤4k chars) goes back to the model.</div>`+
    `<div style="margin-top:8px"><button class="sec" onclick="editTool(${t.id})">Edit</button> <button class="del" onclick="delTool(${t.id})">Delete</button></div>`;
}

const ENABLE_HINT=`<div class="hint">The model calls this as a function; the server runs it and feeds the result back into the reply.</div>`;

function toolHead(t,builtin){
  return `<h4 class="toolh"><code>${esc(t.name)}</code> <span class="badge">${builtin?'built-in':'yours'}</span></h4>`+
    `<div class="m" style="margin-bottom:6px">${esc(t.description)}</div>`;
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
  `<div style="display:flex;gap:10px;align-items:center;margin-bottom:8px">`+
  `<div style="flex:1;min-width:0">`+
  `<div class="cap" style="margin:0 0 2px">Parameters the model fills in</div>`+
  `<pre style="margin:0;font-size:.82em;color:var(--pre);white-space:pre-wrap">${esc(paramsText(t)||'(none)')}</pre></div>`+
  `<span style="flex-shrink:0">`+
  `<button class="sec" onclick="editParams('${paramKey(t)}')">Edit</button>`+
  (t.overridden?` <button class="sec" onclick="resetParams('${t.name}')">Reset</button>`:'')+`</span></div>`;
function paramsEditHtml(t){
  const locked=!!t.builtin;
  return `<div style="display:flex;gap:10px;align-items:flex-start;margin-bottom:8px">`+
    `<div style="flex:1;min-width:0">`+
    `<div class="cap" style="margin:0 0 2px">Parameters the model fills in</div>`+
    `<div id="pp-${paramKey(t)}">`+
    (paramsRows(t).map(p=>tprowHtml(paramRowHtml(p,'',locked))).join('')||'<div class="hint" style="margin:2px 0 6px">None — the model calls this with no arguments.</div>')+`</div></div>`+
    `<span style="flex-shrink:0;display:flex;flex-direction:column;gap:4px;padding-top:2px">`+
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
  return `<div style="display:flex;gap:10px;align-items:center;margin-bottom:8px">`+
    `<div style="flex:1;min-width:0"><div class="cap" style="margin:0 0 2px">Result processing</div>`+
    `<div class="m" style="margin:0;font-size:.85em">${p?`${esc(p.profile_name||'profile #'+p.profile_id)} — ${p.prompt?esc(p.prompt):'<i>default instruction</i>'}`:'Off — the raw response (≤4k chars) goes straight back to the model.'}</div></div>`+
    `<span style="flex-shrink:0"><button class="sec" onclick="editProc('${procKey(t)}')">Edit</button>`+
    (p?` <button class="sec" onclick="resetProc('${t.name}')">Reset</button>`:'')+`</span></div>`;
}
function procEditHtml(t){
  const p=t.proc||{};
  return `<div class="cap">Result processing — a cheap model distills the raw response</div>`+
    `<div style="display:flex;gap:10px;align-items:flex-start;margin-bottom:8px">`+
    `<div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:6px">`+
    `<select id="pc_prof" style="width:100%">${profOpts(p.profile_id,'none — raw response goes to the model')}</select>`+
    `<input id="pc_prompt" placeholder="instruction — blank uses the default" value="${esc(p.prompt||'')}" style="width:100%"></div>`+
    `<span style="flex-shrink:0;display:flex;flex-direction:column;gap:4px;padding-top:2px">`+
    `<button class="sec" onclick="saveProc('${procKey(t)}')">Save</button>`+
    `<button class="sec" onclick="cancelProc()">Cancel</button></span></div>`;
}
function editProc(key){editingProc=key;renderList()}
function cancelProc(){editingProc=null;renderList()}

// Invocation gate — which connections may call a tool. Name-keyed for
// built-ins and customs alike; saved via POST /api/tools/conns.
function connsReadHtml(t){
  const bound=(t.conns||[]).map(id=>connProfiles.find(p=>p.id===id)?.name||('profile #'+id));
  return `<div style="display:flex;gap:10px;align-items:center;margin-bottom:8px">`+
    `<div style="flex:1;min-width:0"><div class="cap" style="margin:0 0 2px">Usable by</div>`+
    `<div class="m" style="margin:0;font-size:.85em">${bound.length?esc(bound.join(', ')):'<i>no connections — nothing can call it</i>'}</div></div>`+
    `<span style="flex-shrink:0"><button class="sec" onclick="editConns('${esc(t.name)}')">Edit</button></span></div>`;
}
function connsEditHtml(t){
  return `<div style="display:flex;gap:10px;align-items:flex-start;margin-bottom:8px">`+
    `<div style="flex:1;min-width:0">`+
    `<div class="cap" style="margin:0 0 2px">Usable by — connections that may call this tool</div>`+
    `<div id="tc_conns" style="display:flex;flex-direction:column;gap:2px;margin:2px 0 6px">`+
    (connProfiles.map(p=>`<label class="cb" style="font-size:.9em"><input type="checkbox" data-pid="${p.id}"${(t.conns||[]).includes(p.id)?' checked':''}> ${esc(p.name)}</label>`).join('')||'<div class="hint">No connections yet — make one on the Connections tab.</div>')+
    `</div></div>`+
    `<span style="flex-shrink:0;display:flex;flex-direction:column;gap:4px;padding-top:2px">`+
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

// Chat images — the user's vision bindings (users.settings.img_worker /
// img_capable). The caption worker pays for describes; capable
// connections see uploaded images as real picture parts.
function renderImg(){
  $('img_worker').innerHTML=profOpts(imgPrefs.worker,'none — uploads arrive as a bare [image] marker');
  $('img_capable').innerHTML=connProfiles.map(p=>
    `<label class="cb" style="font-size:.9em"><input type="checkbox" data-pid="${p.id}"${imgPrefs.capable.includes(p.id)?' checked':''}> ${esc(p.name)}</label>`).join('')
    ||'<small style="color:var(--faint)">No connections yet — make one on the Connections tab.</small>';
}
async function saveImgPrefs(){
  const r=await api('tools/image',{worker:Number($('img_worker').value)||null,
    capable:[...$('img_capable').querySelectorAll('input:checked')].map(i=>Number(i.dataset.pid))});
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
  $('toollist').innerHTML=rows.map(t=>{
    let body=toolHead(t,!!t.builtin);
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
  }).join('')||'<small>No tools registered.</small>';
  // wire the connection panels
  $('toollist').querySelectorAll('.acc-h').forEach(h=>h.onclick=()=>{
    h.classList.toggle('open');h.nextElementSibling?.classList.toggle('open');
  });
}

// --- custom tool editor ---

const paramRows=()=>[...document.querySelectorAll('#tp_params .tprow')];
// New parameter rows default their name to the tool's name.
const toolName=()=>$('tp_name').value.trim();
function paramRowHtml(p={},defName='',locked=false){
  const nameCell=locked
    ?`<input class="tp-pname" value="${esc(p.name)}" disabled title="built-in parameter names are fixed" style="width:130px;opacity:.55">`
    :`<input class="tp-pname" placeholder="param" value="${esc(p.name||defName)}" style="width:130px">`;
  return nameCell+
    `<select class="tp-ptype" style="width:90px">${['string','number','integer','boolean'].map(t=>`<option${t===(p.type||'string')?' selected':''}>${t}</option>`).join('')}</select>`+
    `<label class="cb" style="white-space:nowrap"><input type="checkbox" class="tp-preq"${p.required?' checked':''}> req</label>`+
    `<input class="tp-pdesc" placeholder="description" value="${esc(p.description||'')}" style="flex:1">`+
    (locked?'':`<button class="del" onclick="this.closest('.tprow').remove()" style="padding:2px 8px">✕</button>`);
}
const tprowHtml=(inner)=>`<div class="tprow" style="display:flex;gap:6px;align-items:center;margin:4px 0">${inner}</div>`;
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
  $('toolpanel').style.display='block';
  $('tedtitle').textContent=t?`Edit tool: ${t.name}`:'New tool';
  $('tp_name').value=t?.name||'';$('tp_desc').value=t?.description||'';
  $('tp_method').value=(t?.config?.method||'GET').toUpperCase();
  $('tp_url').value=t?.config?.url||'';
  $('tp_headers').value=t?.config?.headers?JSON.stringify(t.config.headers,null,1):'';
  $('tp_body').value=t?.config?.body||'';
  $('tp_procprof').innerHTML=profOpts(t?.config?.proc_profile_id,'none — raw response goes to the model');
  $('tp_procprompt').value=t?.config?.proc_prompt||'';
  $('tp_del').style.display=t?'':'none';
  $('tp_params').innerHTML='';
  const props=t?.parameters?.properties||{};
  const req=t?.parameters?.required||[];
  const ps=Object.keys(props).length?Object.entries(props).map(([n,v])=>({name:n,type:v.type,required:req.includes(n),description:v.description||''})):[{}];
  ps.forEach(addParam);
  $('toolpanel').scrollIntoView({behavior:'smooth',block:'nearest'});
}
function cancelTool(){if(selTool>0){const t=customTools.find(x=>x.id===selTool);if(t)editTool(t.id);return}$('toolpanel').style.display='none';selTool=0}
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
  $('toolpanel').style.display='none';mpFlashSaved();load();
}
async function delTool(id){
  id=id||selTool;if(!id)return;
  if(!confirm('Delete this tool? Connections offering it will stop getting it on the next reply.'))return;
  await api('tools/delete',{id});
  if(selTool===id){$('toolpanel').style.display='none';selTool=0}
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
