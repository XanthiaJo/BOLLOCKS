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
  ];
  if(backends.envTavily)rows.push(['BOLLOCKS_TAVILY_KEY','env']);
  if(backends.envSearx)rows.push(['BOLLOCKS_SEARX_URL',esc(backends.envSearx)]);
  if(!rows.length)rows.push(['No search backend','add a search-kind connection or set BOLLOCKS_TAVILY_KEY/BOLLOCKS_SEARX_URL']);
  $('backends').innerHTML=rows.map(([n,m])=>`<div class="rprof"><div class="txt"><div class="n">${n}</div><div class="m">${m}</div></div></div>`).join('');
}
load();
