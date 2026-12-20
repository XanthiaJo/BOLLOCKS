const H=()=>({'Content-Type':'application/json','Authorization':'Bearer '+(localStorage.mp_token||'')});
const get=p=>fetch(`/api/${p}`,{headers:H()}).then(r=>r.status===401?location='/login.html':r.json());
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

let tools=[],openTool=null;
function toggleTool(name){openTool=openTool===name?null:name;renderTools()}

// One expandable row per registered tool — click opens the call schema the
// model sees plus how to switch the tool on for a connection.
function renderTools(){
  $('toollist').innerHTML=tools.map(t=>{
    const open=openTool===t.name;
    const params=Object.entries(t.parameters?.properties||{})
      .map(([k,v])=>`${k}: ${v.type||'?'}${(t.parameters?.required||[]).includes(k)?' (required)':''}${v.description?' — '+v.description:''}`).join('\n');
    return `<div class="rprof" style="cursor:pointer" onclick="toggleTool('${esc(t.name)}')">`+
      `<div class="txt"><div class="n"><code>${esc(t.name)}</code> <small style="color:var(--faint)">${open?'▾':'▸'}</small></div>`+
      `<div class="m">${esc(t.description)}</div></div></div>`+
      (open?`<div class="panel" style="margin:-6px 0 10px;padding:10px 12px">`+
        `<div class="cap">Parameters the model fills in</div>`+
        `<pre style="margin:0 0 8px;font-size:.82em;color:var(--pre);white-space:pre-wrap">${esc(params||'(none)')}</pre>`+
        `<div class="hint">The model calls this as a function — the server runs it and feeds the result back into the reply. `+
        `Enable it on a connection profile's <b>Tools</b> field (Connections tab) with a tool-capable model.</div></div>`:'');
  }).join('')||'<small>No tools registered.</small>';
}

async function load(){
  const r=await get('tools');if(!r)return;
  const {tools:tl=[],backends={}}=r;
  tools=tl;renderTools();
  const rows=[
    ...(backends.searchConns||[]).map(c=>[esc(c.name)+' <span class="badge">search</span>',`${esc(c.api_url)}${c.has_key?' · key set':' · no key'}`]),
    ['DuckDuckGo lite','zero-config fallback, always on'],
  ];
  if(backends.envTavily)rows.splice(rows.length-1,0,['BOLLOCKS_TAVILY_KEY','env']);
  if(backends.envSearx)rows.splice(rows.length-1,0,['BOLLOCKS_SEARX_URL',esc(backends.envSearx)]);
  $('backends').innerHTML=rows.map(([n,m])=>`<div class="rprof"><div class="txt"><div class="n">${n}</div><div class="m">${m}</div></div></div>`).join('');
}
load();
