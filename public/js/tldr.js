// --- Catch-up recaps (TLDR) settings: one row per room you sit in ---
const H=()=>({'Content-Type':'application/json','Authorization':'Bearer '+(localStorage.mp_token||'')});
const api=(p,b)=>fetch(`/api/${p}`,{method:'POST',headers:H(),body:JSON.stringify(b||{})}).then(r=>r.status===401?location='/login.html':r.json());
const get=p=>fetch(`/api/${p}`,{headers:H()}).then(r=>r.status===401?location='/login.html':r.json());
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
initHead($('pagehead'),{title:'Catch-up recaps',nav:mpSettingsTabs()});

let rooms=[],subs={},profiles=[];
const LEN_LABEL={brief:'One line',short:'Short',detailed:'Detailed'};

function render(){
  $('roomlist').innerHTML=rooms.length?rooms.map(r=>{
    const s=subs[r.id];
    return `<h4>${esc(r.name)}</h4>
      <div class="row"><span class="lbl" title="The connection the recap runs on — must be one of yours.">Connection</span><span class="hint">Pick the cheap profile this room's recaps run on, or "no recap" to pause them.</span><select id="tp_${r.id}"><option value="">— no recap —</option>${profiles.map(p=>`<option value="${p.id}"${s&&s.profileId===p.id?' selected':''}>${esc(p.name)}</option>`).join('')}</select></div>
      <div class="row"><span class="lbl" title="One line, short, or a compact paragraph.">Recap length</span><span class="hint">How much the recap says — the prose shape, not the token cap.</span><select id="tl_${r.id}">${Object.entries(LEN_LABEL).map(([k,v])=>`<option value="${k}"${s&&s.len===k?' selected':''}>${v}</option>`).join('')}</select></div>
      <div class="row"><span class="lbl" title="Max tokens the recap may use.">Max tokens</span><span class="hint">0 = no cap — local models often need the room.</span><input type="number" id="tt_${r.id}" min="0" step="50" value="${s?s.maxTokens||0:0}"></div>
      <div class="row"><span class="lbl">Status</span><span class="hint">${s?'Recap fires when you open this chat.':'No recap configured.'}</span><span style="display:flex;gap:6px"><button onclick="saveSub(${r.id})">Save</button>${s?`<button class="del" onclick="delSub(${r.id})">Off</button>`:''}</span></div>`;
  }).join(''):'<div class="hint">You are not in any chats.</div>';
}

window.saveSub=async id=>{
  const r=await api('tldr',{room:id,profileId:Number($('tp_'+id).value)||null,len:$('tl_'+id).value,maxTokens:Math.max(0,Number($('tt_'+id).value)||0)});
  if(r?.error){alert(r.error);return;}
  mpFlashSaved?.();
  await load();
};
window.delSub=async id=>{await api('tldr/delete',{room:id});await load();};

async function load(){
  const d=await get('tldr');rooms=d?.rooms||[];subs=Object.fromEntries((d?.subs||[]).map(s=>[s.room,s]));
  profiles=(await get('profiles'))?.profiles||[];
  render();
}
load();
