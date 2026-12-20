const H=()=>({'Content-Type':'application/json','Authorization':'Bearer '+(localStorage.mp_token||'')});
const get=p=>fetch(`/api/${p}`,{headers:H()}).then(r=>r.status===401?location='/login.html':r.json());
const api=(p,b)=>fetch(`/api/${p}`,{method:'POST',headers:H(),body:JSON.stringify(b||{})}).then(r=>r.status===401?location='/login.html':r.json());
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

let tools=[],customTools=[],backends={},openTool=null,selTool=0;
function toggleTool(key){openTool=openTool===key?null:key;renderList()}

const paramsText=t=>Object.entries(t.parameters?.properties||{})
  .map(([k,v])=>`${k}: ${v.type||'?'}${(t.parameters?.required||[]).includes(k)?' (required)':''}${v.description?' — '+v.description:''}`).join('\n');

// web_search backend chain status — nested inside its expanded detail.
function backendsHtml(){
  const b=backends,rows=[
    ...(b.searchConns||[]).map(c=>`<div class="rprof"><div class="txt"><div class="n">${esc(c.name)} <span class="badge">search</span></div><div class="m">${esc(c.api_url)}${c.has_key?' · key set':' · no key'}</div></div></div>`),
    ...(b.envTavily?[`<div class="rprof"><div class="txt"><div class="n">BOLLOCKS_TAVILY_KEY</div><div class="m">env</div></div></div>`]:[]),
    ...(b.envSearx?[`<div class="rprof"><div class="txt"><div class="n">BOLLOCKS_SEARX_URL</div><div class="m">${esc(b.envSearx)}</div></div></div>`]:[]),
    `<div class="rprof"><div class="txt"><div class="n">DuckDuckGo lite</div><div class="m">zero-config fallback, always on</div></div></div>`,
  ];
  return `<div class="cap" style="margin-top:10px">Backends — tried in order, first hit wins</div>`+rows.join('')+
    `<div class="hint" style="margin-top:6px">Add a backend: Connections → New profile → <b>Kind: search</b> → API URL <code>https://api.tavily.com</code> + your key (or a SearXNG base URL, no key).</div>`;
}

function detailHtml(t){
  if(openTool!==t.key)return'';
  const head=`<div class="cap">Parameters the model fills in</div>`+
    `<pre style="margin:0 0 8px;font-size:.82em;color:var(--pre);white-space:pre-wrap">${esc(paramsText(t)||'(none)')}</pre>`;
  const body=t.custom?head+toolConfigHtml(t):head+
    `<div class="hint">The model calls this as a function — the server runs it and feeds the result back into the reply. `+
    `Enable it on a connection profile's <b>Tools</b> field (Connections tab) with a tool-capable model.</div>`+
    (t.name==='web_search'?backendsHtml():'');
  return `<div class="panel" style="margin:-6px 0 10px;padding:10px 12px">${body}</div>`;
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

// One list: built-ins first, then the user's custom tools.
function renderList(){
  const rows=[
    ...tools.map(t=>({key:'b:'+t.name,name:t.name,description:t.description,parameters:t.parameters,custom:false})),
    ...customTools.map(t=>({key:'c:'+t.id,id:t.id,name:t.name,description:t.description,parameters:t.parameters,config:t.config,custom:true})),
  ];
  $('toollist').innerHTML=rows.map(t=>{
    const open=openTool===t.key;
    return `<div class="rprof" style="cursor:pointer" onclick="toggleTool('${esc(t.key)}')">`+
      `<div class="txt"><div class="n"><code>${esc(t.name)}</code> ${t.custom?'<span class="badge">yours</span>':'<span class="badge">built-in</span>'} <small style="color:var(--faint)">${open?'▾':'▸'}</small></div>`+
      `<div class="m">${esc(t.description)}</div></div></div>`+
      detailHtml(t);
  }).join('')||'<small>No tools registered.</small>';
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

// One .panel like Memories — a single h4 section; ph:false because the
// list is read-only (no form controls → would dim as a placeholder).
setupAcc($('toolslist'), 'mp_tools_acc', ['Tools'], { ph: false });

async function load(){
  const r=await get('tools');if(!r)return;
  const {tools:tl=[],customTools:ct=[],backends:b={}}=r;
  tools=tl;customTools=ct;backends=b;renderList();
}
load();
