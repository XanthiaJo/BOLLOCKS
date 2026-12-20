const H=()=>({'Content-Type':'application/json','Authorization':'Bearer '+(localStorage.mp_token||'')});
const get=p=>fetch(`/api/${p}`,{headers:H()}).then(r=>r.status===401?location='/login.html':r.json());
const api=(p,b)=>fetch(`/api/${p}`,{method:'POST',headers:H(),body:JSON.stringify(b||{})}).then(r=>r.status===401?location='/login.html':r.json());
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

let tools=[],customTools=[],openTool=null,selTool=0;
function toggleTool(name){openTool=openTool===name?null:name;renderTools();renderCustom()}

// One expandable row per registered tool — click opens the call schema the
// model sees plus how to switch the tool on for a connection.
function renderTools(){
  $('toollist').innerHTML=tools.map(t=>{
    const open=openTool===t.name;
    const params=Object.entries(t.parameters?.properties||{})
      .map(([k,v])=>`${k}: ${v.type||'?'}${(t.parameters?.required||[]).includes(k)?' (required)':''}${v.description?' — '+v.description:''}`).join('\n');
    return `<div class="rprof" style="cursor:pointer" onclick="toggleTool('${esc(t.name)}')">`+
      `<div class="txt"><div class="n"><code>${esc(t.name)}</code> <span class="badge">built-in</span> <small style="color:var(--faint)">${open?'▾':'▸'}</small></div>`+
      `<div class="m">${esc(t.description)}</div></div></div>`+
      (open?`<div class="panel" style="margin:-6px 0 10px;padding:10px 12px">`+
        `<div class="cap">Parameters the model fills in</div>`+
        `<pre style="margin:0 0 8px;font-size:.82em;color:var(--pre);white-space:pre-wrap">${esc(params||'(none)')}</pre>`+
        `<div class="hint">The model calls this as a function — the server runs it and feeds the result back into the reply. `+
        `Enable it on a connection profile's <b>Tools</b> field (Connections tab) with a tool-capable model.</div></div>`:'');
  }).join('')||'<small>No tools registered.</small>';
}

// --- custom (user-defined HTTP) tools ---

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

function toolDetail(t){
  const c=t.config||{},props=Object.entries(t.parameters?.properties||{});
  const params=props.map(([k,v])=>`${k}: ${v.type||'?'}${(t.parameters?.required||[]).includes(k)?' (required)':''}${v.description?' — '+v.description:''}`).join('\n');
  const hdrs=Object.keys(c.headers||{}).length?JSON.stringify(c.headers,null,1):'(none)';
  return `<div class="panel" style="margin:-6px 0 10px;padding:10px 12px">`+
    `<pre style="margin:0 0 8px;font-size:.82em;color:var(--pre);white-space:pre-wrap">${esc(c.method||'GET')} ${esc(c.url||'')}</pre>`+
    `<div class="cap">Parameters the model fills in</div>`+
    `<pre style="margin:0 0 8px;font-size:.82em;color:var(--pre);white-space:pre-wrap">${esc(params||'(none)')}</pre>`+
    (c.body?`<div class="cap">Body template</div><pre style="margin:0 0 8px;font-size:.82em;color:var(--pre);white-space:pre-wrap">${esc(c.body)}</pre>`:'')+
    `<div class="cap">Headers</div><pre style="margin:0 0 8px;font-size:.82em;color:var(--pre);white-space:pre-wrap">${esc(hdrs)}</pre>`+
    `<div class="hint">Runs as an HTTP request — <code>{{param}}</code> placeholders in the URL are URL-encoded, in the body raw. Response text (up to ~4k chars) goes back to the model. Enable it on a connection profile's <b>Tools</b> field.</div>`+
    `<div style="margin-top:8px"><button class="sec" onclick="editTool(${t.id})">Edit</button> <button class="del" onclick="delTool(${t.id})">Delete</button></div></div>`;
}

function renderCustom(){
  $('customlist').innerHTML=customTools.map(t=>{
    const open=openTool===t.name;
    return `<div class="rprof" style="cursor:pointer" onclick="toggleTool('${esc(t.name)}')">`+
      `<div class="txt"><div class="n"><code>${esc(t.name)}</code> <span class="badge">yours</span> <small style="color:var(--faint)">${open?'▾':'▸'}</small></div>`+
      `<div class="m">${esc(t.description)}</div></div></div>`+(open?toolDetail(t):'');
  }).join('')||'<small>No custom tools yet.</small>';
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

// One .panel like Memories — h4 sections accordionized by setupAcc.
// ph:false: these are read-only lists, not placeholder forms.
setupAcc($('toolslist'), 'mp_tools_acc', ['Tool functions', 'Your tools', 'web_search backends'], { ph: false });

async function load(){
  const r=await get('tools');if(!r)return;
  const {tools:tl=[],customTools:ct=[],backends={}}=r;
  tools=tl;customTools=ct;renderTools();renderCustom();
  const rows=[
    ...(backends.searchConns||[]).map(c=>[esc(c.name)+' <span class="badge">search</span>',`${esc(c.api_url)}${c.has_key?' · key set':' · no key'}`]),
    ['DuckDuckGo lite','zero-config fallback, always on'],
  ];
  if(backends.envTavily)rows.splice(rows.length-1,0,['BOLLOCKS_TAVILY_KEY','env']);
  if(backends.envSearx)rows.splice(rows.length-1,0,['BOLLOCKS_SEARX_URL',esc(backends.envSearx)]);
  $('backends').innerHTML=rows.map(([n,m])=>`<div class="rprof"><div class="txt"><div class="n">${n}</div><div class="m">${m}</div></div></div>`).join('');
}
load();
