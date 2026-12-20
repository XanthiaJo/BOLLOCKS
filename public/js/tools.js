const H=()=>({'Content-Type':'application/json','Authorization':'Bearer '+(localStorage.mp_token||'')});
const get=p=>fetch(`/api/${p}`,{headers:H()}).then(r=>r.status===401?location='/login.html':r.json());
const api=(p,b)=>fetch(`/api/${p}`,{method:'POST',headers:H(),body:JSON.stringify(b||{})}).then(r=>r.status===401?location='/login.html':r.json());
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

let tools=[],customTools=[],backends={},selTool=0;

const paramsText=t=>Object.entries(t.parameters?.properties||{})
  .map(([k,v])=>`${k}: ${v.type||'?'}${(t.parameters?.required||[]).includes(k)?' (required)':''}${v.description?' — '+v.description:''}`).join('\n');

// web_search backend chain status + management — nested in its container.
function backendsHtml(){
  const b=backends,rows=[
    ...(b.searchConns||[]).map(c=>`<div class="rprof"><div class="txt"><div class="n">${esc(c.name)} <span class="badge">search</span></div><div class="m">${esc(c.api_url)}${c.has_key?' · key set':' · no key'}</div></div>`+
      `<button class="del" title="Remove this search backend" onclick="delSearchConn(${c.id})" style="margin-left:auto;align-self:center">✕</button></div>`),
    ...(b.envTavily?[`<div class="rprof"><div class="txt"><div class="n">BOLLOCKS_TAVILY_KEY</div><div class="m">env</div></div></div>`]:[]),
    ...(b.envSearx?[`<div class="rprof"><div class="txt"><div class="n">BOLLOCKS_SEARX_URL</div><div class="m">${esc(b.envSearx)}</div></div></div>`]:[]),
    `<div class="rprof"><div class="txt"><div class="n">DuckDuckGo lite</div><div class="m">zero-config fallback, always on</div></div></div>`,
  ];
  return `<div class="cap" style="margin-top:10px">Backends — tried in order, first hit wins</div>`+rows.join('')+
    `<div class="hint" style="margin-top:8px">Add a backend — <code>https://api.tavily.com</code> + key for Tavily, or a SearXNG base URL (no key). Stored as a search-kind connection; also editable under Connections.</div>`+
    `<div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap">`+
    `<input id="sb_name" placeholder="name (optional)" style="width:130px">`+
    `<input id="sb_url" placeholder="API URL" style="flex:1;min-width:180px">`+
    `<input id="sb_key" placeholder="key (optional)" style="width:140px">`+
    `<button onclick="addSearchBackend()">Add</button></div>`;
}

async function delSearchConn(id){
  if(!confirm('Remove this search backend?'))return;
  await api('profiles/delete',{id});load();
}
async function addSearchBackend(){
  const url=$('sb_url').value.trim();if(!url)return alert('API URL required');
  let host=url;try{host=new URL(url).hostname}catch{}
  const r=await api('profiles',{name:$('sb_name').value.trim()||host,apiUrl:url,key:$('sb_key').value.trim(),kind:'search'});
  if(r?.error)return alert(r.error);
  $('sb_name').value=$('sb_url').value=$('sb_key').value='';
  mpFlashSaved();load();
}

function builtInBody(t){
  return `<div class="m" style="margin-bottom:6px">${esc(t.description)}</div>`+
    `<div class="cap">Parameters the model fills in</div>`+
    `<pre style="margin:0 0 8px;font-size:.82em;color:var(--pre);white-space:pre-wrap">${esc(paramsText(t)||'(none)')}</pre>`+
    `<div class="hint">The model calls this as a function — the server runs it and feeds the result back into the reply. `+
    `Enable it on a connection profile's <b>Tools</b> field (Connections tab) with a tool-capable model.</div>`+
    (t.name==='web_search'?backendsHtml():'');
}

function toolConfigHtml(t){
  const c=t.config||{},hdrs=Object.keys(c.headers||{}).length?JSON.stringify(c.headers,null,1):'(none)';
  return `<div class="cap" style="margin-top:10px">Request</div>`+
    `<pre style="margin:0 0 8px;font-size:.82em;color:var(--pre);white-space:pre-wrap">${esc((c.method||'GET')+' '+(c.url||''))}</pre>`+
    (c.body?`<div class="cap">Body template</div><pre style="margin:0 0 8px;font-size:.82em;color:var(--pre);white-space:pre-wrap">${esc(c.body)}</pre>`:'')+
    `<div class="cap">Headers</div><pre style="margin:0 0 8px;font-size:.82em;color:var(--pre);white-space:pre-wrap">${esc(hdrs)}</pre>`+
    `<div class="hint">Runs as an HTTP request — <code>{{param}}</code> placeholders in the URL are URL-encoded, in the body raw. Response text (up to ~4k chars) goes back to the model.</div>`+
    `<div style="margin-top:8px"><button class="sec" onclick="editTool(${t.id})">Edit</button> <button class="del" onclick="delTool(${t.id})">Delete</button></div>`;
}

function customBody(t){
  return `<div class="m" style="margin-bottom:6px">${esc(t.description)}</div>`+
    `<div class="cap">Parameters the model fills in</div>`+
    `<pre style="margin:0 0 8px;font-size:.82em;color:var(--pre);white-space:pre-wrap">${esc(paramsText(t)||'(none)')}</pre>`+
    toolConfigHtml(t);
}

// Each tool is its own always-open .acc container — no click-to-expand.
function renderList(){
  const rows=[
    ...tools.map(t=>({name:t.name,description:t.description,parameters:t.parameters,builtin:true})),
    ...customTools.map(t=>({name:t.name,description:t.description,parameters:t.parameters,config:t.config,id:t.id})),
  ];
  $('toollist').innerHTML=rows.map(t=>
    `<div class="acc"><div class="acc-h acc-static"><div class="acc-t"><code>${esc(t.name)}</code> `+
    `${t.builtin?'<span class="badge">built-in</span>':'<span class="badge">yours</span>'}</div></div>`+
    `<div class="acc-b open">${t.builtin?builtInBody(t):customBody(t)}</div></div>`
  ).join('')||'<small>No tools registered.</small>';
}

// --- custom tool editor ---

const paramRows=()=>[...document.querySelectorAll('#tp_params .tprow')];
function addParam(p={}){
  const row=document.createElement('div');row.className='tprow';
  row.style.cssText='display:flex;gap:6px;align-items:center;margin:4px 0';
  row.innerHTML=
    `<input class="tp-pname" placeholder="param" value="${esc(p.name||'')}" style="width:130px">`+
    `<select class="tp-ptype" style="width:90px">${['string','number','integer','boolean'].map(t=>`<option${t===(p.type||'string')?' selected':''}>${t}</option>`).join('')}</select>`+
    `<label class="cb" style="white-space:nowrap"><input type="checkbox" class="tp-preq"${p.required?' checked':''}> req</label>`+
    `<input class="tp-pdesc" placeholder="description" value="${esc(p.description||'')}" style="flex:1">`+
    `<button class="del" onclick="this.parentElement.remove()" style="padding:2px 8px">✕</button>`;
  $('tp_params').appendChild(row);
}
function collectParams(){
  return paramRows().map(r=>({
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
    params:collectParams(),method:$('tp_method').value,url:$('tp_url').value.trim(),
    headers,body:$('tp_body').value,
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

async function load(){
  const r=await get('tools');if(!r)return;
  const {tools:tl=[],customTools:ct=[],backends:b={}}=r;
  tools=tl;customTools=ct;backends=b;renderList();
}
load();
