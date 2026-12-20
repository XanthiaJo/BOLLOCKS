const H=()=>({'Content-Type':'application/json','Authorization':'Bearer '+(localStorage.mp_token||'')});
const get=p=>fetch(`/api/${p}`,{headers:H()}).then(r=>r.status===401?location='/login.html':r.json());
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

async function load(){
  const r=await get('tools');if(!r)return;
  const {tools=[],backends={}}=r;
  $('toollist').innerHTML=tools.map(t=>`<div class="rprof"><div class="txt"><div class="n"><code>${esc(t.name)}</code></div><div class="m">${esc(t.description)}</div></div></div>`).join('')||'<small>No tools registered.</small>';
  const rows=[
    ...(backends.searchConns||[]).map(c=>[esc(c.name)+' <span class="badge">search</span>',`${esc(c.api_url)}${c.has_key?' · key set':' · no key'}`]),
    ['DuckDuckGo lite','zero-config fallback, always on'],
  ];
  if(backends.envTavily)rows.splice(rows.length-1,0,['BOLLOCKS_TAVILY_KEY','env']);
  if(backends.envSearx)rows.splice(rows.length-1,0,['BOLLOCKS_SEARX_URL',esc(backends.envSearx)]);
  $('backends').innerHTML=rows.map(([n,m])=>`<div class="rprof"><div class="txt"><div class="n">${n}</div><div class="m">${m}</div></div></div>`).join('');
}
load();
