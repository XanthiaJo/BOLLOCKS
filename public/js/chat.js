// --- Chat settings: per-connection token ceilings + per-room chat options ---
const $=id=>document.getElementById(id);
initHead($('pagehead'),{title:'Chat',nav:mpSettingsTabs(),select:{id:'connsel',onchange:'pickConn(Number(this.value))'}});

let conns=[],curConn=Number(localStorage.mp_chatconn)||0;

window.pickConn=id=>{curConn=id;localStorage.mp_chatconn=id||'';render();};

const SROWS=[['s_temp','Temperature',0,'How random each token pick is. 0 ≈ always the most likely token (flat, repetitive); ~0.8 is a good chat default; >1.5 gets chaotic. Providers clamp ranges differently.','Reply randomness — blank uses the app default of 0.8.','step="0.05"'],
['s_topp','Top P',0,'Nucleus sampling: only the most likely tokens adding up to P probability are considered per step. 0.9 ≈ \'the likely 90%\'. Lower = safer, more predictable wording.','Nucleus sampling cap from 0 to 1 — blank uses the provider default.','min="0" max="1" step="0.01"'],
['s_topk','Top K',0,'Only the K most likely tokens are considered per step — 40 is common; 1 always picks the single most likely token. Many providers ignore this.','Limit replies to the top K tokens — blank uses the provider default.','min="0" step="1"'],
['s_minp','Min P',0,'Drops tokens below this fraction of the TOP token\'s probability — a relative floor that adapts to confidence. Small values (0.02–0.1) trim the weird tail without flattening variety.','Minimum token probability from 0 to 1 — blank uses the provider default.','min="0" max="1" step="0.01"'],
['s_freq','Frequency penalty',0,'Penalizes a token in proportion to how often it already appeared in this reply — fights word-level repetition while letting key terms repeat. Roughly -2..2 on OpenAI; 0.2–0.5 is a gentle nudge.','Penalize tokens by how often they already appeared — blank uses the provider default.','step="0.05"'],
['s_pres','Presence penalty',0,'Penalizes any token that appeared AT ALL (flat, not proportional) — pushes toward new words and topics. Roughly -2..2 on OpenAI; higher values can derail into forced novelty.','Penalize tokens that appeared at all — blank uses the provider default.','step="0.05"'],
['s_rep','Repetition penalty',0,'llama.cpp/kobold-style penalty dividing the score of any already-used token — >1 discourages reuse, 1 = off. Sent as-is; providers that don\'t support it ignore it (OpenAI uses frequency/presence instead).','Provider-specific repeat penalty — blank uses the provider default.','min="0" step="0.05"'],
['s_seed','Seed',0,'Fixed integer → reproducible replies (same prompt ≈ same output, provider permitting). Blank or -1 = random each time.','Integer reply seed — blank or -1 means random/provider default.','min="-1" step="1"']];

function renderConns(){
  fillSel('connsel',conns.map(p=>({id:p.id,name:p.name+(p.model?` · ${p.model}`:'')})),curConn,'— pick a connection —');
  const p=conns.find(x=>x.id===curConn);
  $('conntitle').textContent=p?p.name:'Connection';
  if(!conns.length){$('connlist').innerHTML='<span class="hint">No connections yet — add one on the <a href="/connection.html" class="txm">Connections</a> page.</span>';return;}
  if(!p){$('connlist').innerHTML='<span class="hint">Pick a connection in the bar above.</span>';return;}
  const s=p.sampling||{};
  $('connlist').innerHTML=`
  <div class="pgroup">
    <div class="pgt">Input/output tokens</div>
    <span class="hint">What a chat reply through this connection may ask for — blank fields ride the connection's Token ceilings.</span>
    <div class="row"><span class="lbl" title="Prompt cap for chat replies">Max prompt tokens (input)</span><span class="hint">What a reply may spend on its prompt. (ceiling: ${p.context_size||'unlimited'})</span><input type="number" id="cctx" min="0" step="512" value="${p.chat?.context??''}" placeholder="${p.context_size||'ceiling'}"></div>
    <div class="row"><span class="lbl" title="Max tokens a reply may write">Max response length (output)</span><span class="hint">What a reply may write. (ceiling: ${p.max_response||'unlimited'})</span><input type="number" id="cmax" min="0" step="128" value="${p.chat?.response??''}" placeholder="${p.max_response||'ceiling'}"></div>
  </div>
  <div class="pgroup">
    <div class="pgt">Sampling</div>
    <span class="hint">Reply-generation dials — blank fields use the provider default. Chat replies only; memory, tool and vision calls keep tuned fixed values (their output is parsed). Same fields as the connection editor's Sampling group.</span>
    ${SROWS.map(([id,l,,tip,hint,attrs])=>`<div class="row"><span class="lbl">${l}<span class="q" data-tip="${tip}">?</span></span><span class="hint">${hint}</span><input id="${id}" type="number" ${attrs} value="${{s_temp:s.temperature,s_topp:s.top_p,s_topk:s.top_k,s_minp:s.min_p,s_freq:s.frequency_penalty,s_pres:s.presence_penalty,s_rep:s.repetition_penalty,s_seed:s.seed}[id]??''}"></div>`).join('')}
    <div class="row"><span class="lbl">Logit bias<span class="q" data-tip='JSON map of token id → bias added to its score (-100 ≈ banned, +100 ≈ forced), e.g. {"50256":-100}. Needs the model’s real token ids — a surgical tool, not a vibe dial.'>?</span></span><span class="hint">JSON object mapping token ids to bias — blank sends no bias.</span><input id="s_logit" placeholder='{"50256":-100}' class="w320" value='${s.logit_bias?esc(JSON.stringify(s.logit_bias)):''}'></div>
  </div>`;
}

// Sampling field collection — same shape as the connection editor's
// samplingBody, reading the s_-prefixed ids rendered above.
function samplingBody(){
  const fields=[['s_temp','temperature',0],['s_topp','top_p',0,1],['s_topk','top_k',0,null,true],['s_minp','min_p',0,1],['s_freq','frequency_penalty'],['s_pres','presence_penalty'],['s_rep','repetition_penalty',0],['s_seed','seed',-1,null,true]];
  const out={};
  for(const [id,key,min,max,integer] of fields){
    const raw=$(id).value.trim();if(raw==='')continue;
    const n=Number(raw);
    if(!Number.isFinite(n)||(integer&&!Number.isInteger(n))||(min!=null&&n<min)||(max!=null&&n>max)){alert(`${key} must be ${integer?'an integer':'a number'}${min!=null?` >= ${min}`:''}${max!=null?` and <= ${max}`:''}`);return null}
    out[key]=n;
  }
  if(out.repetition_penalty!==undefined&&out.repetition_penalty<=0){alert('repetition_penalty must be > 0');return null}
  const raw=$('s_logit').value.trim();
  if(raw){
    let bias;
    try{bias=JSON.parse(raw)}catch{alert('Logit bias must be a JSON object');return null}
    if(!bias||typeof bias!=='object'||Array.isArray(bias)){alert('Logit bias must be a JSON object');return null}
    for(const [k,v] of Object.entries(bias))
      if(!/^\d+$/.test(k)||typeof v!=='number'||!Number.isFinite(v)){alert('Logit bias must map token ids to numbers');return null}
    out.logit_bias=bias;
  }
  return out;
}

function render(){
  renderConns();initEdHeads();
  // Fields render after the edlock wired — re-assert view mode.
  edSetEditing(document.querySelector('.panel.settings'),false);
  // Nothing to edit until a connection is picked.
  const editBtn=[...document.querySelectorAll('.edhead .edbtns button')].find(b=>b.textContent==='Edit');
  if(editBtn)editBtn.hidden=!conns.find(x=>x.id===curConn);
}

window.chatSaveConns=async()=>{
  if(!conns.find(x=>x.id===curConn)){alert('Pick a connection first');return;}
  const sampling=samplingBody();if(!sampling)return;
  const r=await api('profiles/update',{id:curConn,chat:{context:$('cctx').value,response:$('cmax').value},sampling});
  if(r?.error){alert(r.error);return;}
  mpFlashSaved?.();
  await load();
};
window.chatCancelConns=()=>render();

async function load(){
  conns=(await get('profiles'))?.profiles||[];
  render();
}
load();
