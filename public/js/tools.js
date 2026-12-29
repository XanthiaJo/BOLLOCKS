const $=id=>document.getElementById(id);

let tools=[],customTools=[],backends={},connProfiles=[],imgPrefs={worker:null,capable:[]};
let procDefault='',imgDefault='',toolPromptDefault='',maxHops=5,toolPrompt='',directConns=[];

// A connection/backend is a black .acc panel — click the name for details.
// `title` is raw HTML (caller escapes); badge is plain text.
function connPanel(title, inner, badge){
  return `<div class="acc"><div class="acc-h"><div class="acc-t">${title}${badge?` <span class="badge">${badge}</span>`:''}</div>`+
    `<span class="arrow">▸</span></div><div class="acc-b">${inner}</div></div>`;
}
// Editor sections are .pgroup boxes — the light-blue middle layer in the
// panel → pgroup → dark-row stack shared with the other settings pages.
// The caption text is the header, the fields the always-open body.
const secPanel=(title,inner,hint='')=>
  `<div class="pgroup"><div class="pgt">${title}</div>${hint?`<span class="hint">${hint}</span>`:''}${inner}</div>`;

// web_search backend chain — each backend is its own expandable panel.
function backendsHtml(){
  const b=backends,panels=[
    ...(b.searchConns||[]).map(c=>connPanel(esc(c.name),
      `<div class="cap">Endpoint</div><div class="m mb6">${esc(c.url)}</div>`+
      `<div class="cap">Key</div><div class="m ${c.spec?'mb6':'mb10'}">${c.has_key?'set':'none'}</div>`+
      (c.spec?`<div class="cap">Spec</div><div class="m mb10"><code>${esc(JSON.stringify(c.spec))}</code></div>`:'')+
      `<button class="del" onclick="delSearchConn(${c.id})">Remove backend</button>`,'search')),
  ];
  return secPanel('Backends',panels.join('')+
    `<div class="hint mt8">Add one — a SearXNG base URL (no key), or any JSON search API with a spec.</div>`+
    `<div class="mt6"><button class="sec" onclick="toggleBackendForm()">+ Add backend</button></div>`+
    `<div id="sb_form" class="fcol mt6" hidden>`+
    `<div class="grow-line"><span class="sp">Provider</span><select id="sb_preset" class="tx" onchange="sbPreset()">`+
    `<option value="">custom — fill the fields yourself</option>`+
    Object.keys(SB_PRESETS).map(k=>`<option value="${k}">${esc(SB_PRESETS[k].name)}</option>`).join('')+`</select></div>`+
    `<div class="grow-line"><span class="sp">Name</span><input id="sb_name" placeholder="optional" class="tx"></div>`+
    `<div class="grow-line"><span class="sp">API URL</span><input id="sb_url" placeholder="may contain {{query}}" class="tx"></div>`+
    `<div class="grow-line"><span class="sp">Key</span><input id="sb_key" placeholder="usually required — blank only for self-hosted" class="tx"></div>`+
    `<div class="grow-line"><span class="sp">Spec</span><textarea id="sb_spec" placeholder='optional — {"header":"…","results":"a.b"}' class="tx ta-xs mono"></textarea></div>`+
    `<div class="hint">Spec keys: <code>results</code> (dotted path to the array), <code>title</code>/<code>desc</code>/<code>link</code> field names, <code>header</code>/<code>param</code> where the key goes, <code>method</code> + <code>body</code> for POST APIs. <code>{{query}}</code>/<code>{{count}}</code>/<code>{{key}}</code> fill per call.</div>`+
    `<div class="frow g12"><button onclick="addSearchBackend()">Add</button>`+
    `<button class="sec" onclick="toggleBackendForm()">Cancel</button></div></div>`,'tried in order, first hit wins');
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
  if(r?.error)return alert(r.error);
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
const profOpts=(pid,noneLabel='none')=>`<option value="">${noneLabel}</option>`+
  connProfiles.map(p=>`<option value="${p.id}"${p.id===pid?' selected':''}>${esc(p.name)}</option>`).join('');
function procBlock(t){
  // Built-ins carry proc in t.proc (tool_cfg); custom tools in t.config.
  const p=t.builtin?(t.proc||{})
    :{profile_id:t.config?.proc_profile_id,prompt:t.config?.proc_prompt,append:t.config?.proc_append};
  return secPanel('Result processing',
    `<div class="fcol mt4">`+
    `<select id="pc_prof" class="wfull">${profOpts(p.profile_id,'none — raw response goes to the model')}</select>`+
    `<textarea id="pc_prompt" placeholder="${esc(procDefault||'instruction — blank uses the default')}" title="${esc(procDefault)}" class="ta-s wfull">${esc(p.prompt||'')}</textarea>`+
    `<label class="cb"><input type="checkbox" id="pc_append"${p.append?' checked':''}> Append to the default instruction instead of replacing it</label></div>`,'a cheap model distills the raw response');
}

// --- the editor ---
// One tool at a time: picker in the header, fields here, the shared
// edhead Save fans out to the endpoints that own each part.

let allTools=[],selKey=null;
const paramKey=t=>t.builtin?'b:'+t.name:'c:'+t.id;
const selTool=()=>allTools.find(t=>paramKey(t)===selKey);
const toolName=()=>$('tp_name')?.value.trim();

function pickTool(key){
  selKey=key||null;
  localStorage.mp_toolsel=selKey||'';
  renderEditor();
}
function newTool(){
  selKey='new';
  renderEditor();
}

function renderEditor(){
  clearDirty();
  const t=selTool(),isNew=selKey==='new';
  $('tool_del').hidden=!(t&&!t.builtin);
  if(!t&&!isNew&&selKey!=='img'&&selKey!=='hops'&&selKey!=='prompt'&&selKey!=='style'){$('toolpanel').hidden=true;return}
  $('toolpanel').hidden=false;
  if(selKey==='style'){
    $('tedtitle').textContent='Edit call style';
    $('tedit').innerHTML=
      `<div class="m mb8">How a connection's tools are offered to the model. <b>Catalog</b> sends one <i>use_tool</i> envelope — the model asks for a schema, then calls through it (extra hops, less prompt text). <b>Direct</b> puts the real function defs in the request — the model calls by name in one hop; better for models trained on native tool calls.</div>`+
      secPanel('Call style per connection',
        connProfiles.map(p=>`<div class="row"><span class="lbl w240">${esc(p.name)}</span><select data-pid="${p.id}" class="ts-style"><option value="catalog"${directConns.includes(p.id)?'':' selected'}>Catalog — use_tool envelope</option><option value="direct"${directConns.includes(p.id)?' selected':''}>Direct — real function defs</option></select></div>`).join('')||'<div class="hint">No connections yet — make one on the Connection tab.</div>',
        'per connection — direct suits small models that fumble the envelope');
    edSetEditing($('toolpanel'), false);
    return;
  }
  if(selKey==='prompt'){
    $('tedtitle').textContent='Edit tool system prompt';
    $('tedit').innerHTML=
      `<div class="m mb8">This instruction is injected when the selected connection has tools available. It replaces the built-in tool-use instruction for your account; leave it blank to restore the default.</div>`+
      secPanel('Tool system prompt',`<textarea id="tool_prompt" class="ta-xl wfull mono" maxlength="12000" placeholder="${esc(toolPromptDefault||'tool-use instruction — blank uses the default')}" title="${esc(toolPromptDefault)}">${esc(toolPrompt)}</textarea>`,
        'Up to 12,000 characters. Applies to all your connections and characters.');
    edSetEditing($('toolpanel'), false);
    return;
  }
  if(selKey==='hops'){
    $('tedtitle').textContent='Edit reply loop';
    $('tedit').innerHTML=
      `<div class="m mb8">A reply can chain tool calls — each round feeds the results back and asks again. This budget caps that loop; when it runs out, the model gets one forced no-tools pass to write up what it already found.</div>`+
      secPanel('Tool-call rounds',`<input id="tool_hops" type="number" min="1" max="20" step="1" class="w90" value="${maxHops}">`,
        'user-wide — applies to every connection (default 5)');
    edSetEditing($('toolpanel'), isNew);
    return;
  }
  if(selKey==='img'){
    $('tedtitle').textContent='Edit chat_images';
    $('tedit').innerHTML=
      `<div class="m mb8">Uploaded images get one caption from the worker below — every model sees it as text, posted as a grey line in chat.</div>`+
      `<div class="hint">A vision-capable connection (VL model) — each uploaded image costs it one describe call. The uploader's binding pays; required — users can't upload images until one is picked.</div>`+
      secPanel('Caption worker',`<select id="img_worker" class="w240">${profOpts(imgPrefs.worker,'none — required, uploads are blocked')}</select>`,'the connection that answers describe calls')+
      secPanel('Caption prompt',`<textarea id="img_prompt" class="ta-m" placeholder="${esc(imgDefault||'describe prompt — blank uses the default')}" title="${esc(imgDefault)}">${esc(imgPrefs.prompt||'')}</textarea>`+
        `<label class="cb mt4"><input type="checkbox" id="img_append"${imgPrefs.append?' checked':''}> Append to the default instruction instead of replacing it</label>`,'instruction sent with the describe call — blank uses the default');
    edSetEditing($('toolpanel'), isNew);
    return;
  }
  if(isNew||!t.builtin){
    const c=t?.config||{};
    $('tedtitle').textContent=isNew?'New tool':`Edit ${t.name}`;
    $('tedit').innerHTML=
      `<div class="row"><span class="lbl">Name</span><span class="hint">What the model calls — letters, digits, _ or - (e.g. <code>get_weather</code>). Must not match a built-in.</span><input id="tp_name" class="w220" placeholder="get_weather" value="${esc(t?.name||'')}"></div>`+
      `<div class="row"><span class="lbl">Description</span><span class="hint">What the tool does — the model reads this to decide when to call it.</span><input id="tp_desc" class="wfull" placeholder="Get the current weather for a city" value="${esc(t?.description||'')}"></div>`+
      connsBlock(t||{conns:[]})+
      paramsBlock(t||{parameters:{}})+
      secPanel('Endpoint',
      `<div class="row"><span class="lbl">Method</span><select id="tp_method" class="w110">${['GET','POST','PUT','PATCH','DELETE'].map(m=>`<option${m===(c.method||'GET').toUpperCase()?' selected':''}>${m}</option>`).join('')}</select></div>`+
      `<div class="row"><span class="lbl">URL</span><span class="hint"><code>{{param}}</code> placeholders are URL-encoded.</span><input id="tp_url" class="wfull" placeholder="https://api.example.com/endpoint?x={{param}}" value="${esc(c.url||'')}"></div>`+
      `<div><div class="lbl">Headers <small>(optional, JSON object)</small></div><textarea id="tp_headers" placeholder='{"Authorization":"Bearer …"}' class="ta-xs mono">${esc(c.headers?JSON.stringify(c.headers,null,1):'')}</textarea></div>`+
      `<div><div class="lbl">Body template <small>(optional)</small></div>`+
      `<span class="hint">Raw text sent as the request body — <code>{{param}}</code> placeholders substitute unencoded. Leave blank on POST/PUT/PATCH to send the args as a JSON body automatically.</span>`+
      `<textarea id="tp_body" placeholder='{"city":"{{city}}"}' class="ta-s mono">${esc(c.body||'')}</textarea></div>`)+
      procBlock(t||{});
  } else {
    $('tedtitle').textContent=`Edit ${t.name}`;
    $('tedit').innerHTML=
      `<div class="m mb8">${esc(t.description)}</div>`+
      `<div class="hint">The model calls this as a function; the server runs it and feeds the result back into the reply.</div>`+
      connsBlock(t)+paramsBlock(t)+procBlock(t)+
      (t.name==='web_search'?backendsHtml():'');
  }
  document.querySelectorAll('#tedit .acc-h').forEach(h=>h.onclick=()=>{
    h.classList.toggle('open');h.nextElementSibling?.classList.toggle('open');
  });
  syncAppBoxes();
  edSetEditing($('toolpanel'), isNew);
}
// Append flags are meaningless on a blank box (blank runs the default) —
// the checkbox stays disabled until text lands.
function syncAppBoxes(){
  for(const [ta,cb] of [['pc_prompt','pc_append'],['img_prompt','img_append']]){
    if($(ta)&&$(cb))$(cb).disabled=!$(ta).value.trim();
  }
}
document.addEventListener('input',e=>{if(e.target.id==='pc_prompt'||e.target.id==='img_prompt')syncAppBoxes();});

async function saveToolEd(){
  const t=selTool(),isNew=selKey==='new';
  if(selKey==='style'){
    for(const sel of document.querySelectorAll('.ts-style')){
      const r=await api('tools/style',{conn:Number(sel.dataset.pid),style:sel.value});
      if(r?.error)return alert(r.error);
    }
    mpFlashSaved();load();return;
  }
  if(selKey==='prompt'){
    const r=await api('tools/prompt',{prompt:$('tool_prompt').value});
    if(r?.error)return alert(r.error);
    toolPrompt=$('tool_prompt').value;mpFlashSaved();load();return;
  }
  if(selKey==='hops'){
    const r=await api('tools/hops',{maxHops:Number($('tool_hops').value)});
    if(r?.error)return alert(r.error);
    maxHops=r.maxHops;mpFlashSaved();load();return;
  }
  if(selKey==='img'){
    const r=await api('tools/image',{worker:Number($('img_worker').value)||null,prompt:$('img_prompt').value,append:$('img_append').checked});
    if(r?.error)return alert(r.error);
    mpFlashSaved();load();return;
  }
  if(!t&&!isNew)return;
  const conns=[...document.querySelectorAll('#tc_conns input:checked')].map(i=>Number(i.dataset.pid));
  if(isNew||!t.builtin){
    let headers={};
    const hs=$('tp_headers').value.trim();
    if(hs){try{headers=JSON.parse(hs)}catch{return alert('Headers must be a JSON object, e.g. {"Authorization":"Bearer …"}')}}
    const body={
      name:$('tp_name').value.trim(),description:$('tp_desc').value.trim(),
      params:collectParams($('tp_params')),method:$('tp_method').value,url:$('tp_url').value.trim(),
      headers,body:$('tp_body').value,
      procProfileId:$('pc_prof').value||null,procPrompt:$('pc_prompt').value,procAppend:$('pc_append').checked,
    };
    const r=!isNew?await api('tools/update',{id:t.id,...body}):await api('tools',body);
    if(r?.error)return alert(r.error);
    const name=body.name;
    const rc=await api('tools/conns',{name,conns});
    if(rc?.error)return alert(rc.error);
    selKey='c:'+(r.id??t.id);
  } else {
    if($('tp_params')?.querySelector('.tprow')){
      const r=await api('tools/params',{tool:t.name,params:collectParams($('tp_params'))});
      if(r?.error)return alert(r.error);
    }
    const rp=await api('tools/config',{tool:t.name,procProfileId:$('pc_prof').value||null,procPrompt:$('pc_prompt').value,procAppend:$('pc_append').checked});
    if(rp?.error)return alert(rp.error);
    const rc=await api('tools/conns',{name:t.name,conns});
    if(rc?.error)return alert(rc.error);
  }
  mpFlashSaved();load();
}
function cancelToolEd(){
  if(selKey==='new'){selKey=null;$('toolpanel').hidden=true;return}
  renderEditor();
}
async function delTool(){
  const t=selTool();if(!t||t.builtin)return;
  if(!confirm(`Delete ${t.name}? Connections offering it will stop getting it on the next reply.`))return;
  await api('tools/delete',{id:t.id});
  selKey=null;$('toolpanel').hidden=true;
  load();
}

// Chat images rides the picker as a pseudo-entry ('img') — its editor is
// the caption worker + describe prompt (users.settings.img_worker/
// img_prompt), saved by the same edhead Save via tools/image.
async function load(){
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
  if(selKey&&selKey!=='new'&&selKey!=='img'&&selKey!=='hops'&&selKey!=='prompt'&&selKey!=='style'&&!selTool())selKey=null;
  if(!selKey){
    const saved=localStorage.mp_toolsel;
    selKey=(saved==='img'||saved==='hops'||saved==='prompt'||saved==='style'||allTools.some(t=>paramKey(t)===saved))?saved:paramKey(allTools[0]);
  }
  fillSel('toolsel',allTools.map(t=>({id:paramKey(t),name:t.name+(t.builtin?' (built-in)':'')}))
    .concat([{id:'img',name:'chat_images (built-in)'},{id:'hops',name:'reply loop (settings)'},{id:'prompt',name:'tool system prompt (settings)'},{id:'style',name:'call style (settings)'}]),selKey,'— pick a tool —');
  renderEditor();
}
load();
