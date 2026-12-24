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
    return `<div class="rprof" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 0;border-bottom:1px solid var(--edge)">
      <b style="min-width:160px">${esc(r.name)}</b>
      <select id="tp_${r.id}"><option value="">— no recap —</option>${profiles.map(p=>`<option value="${p.id}"${s&&s.profileId===p.id?' selected':''}>${esc(p.name)}</option>`).join('')}</select>
      <select id="tl_${r.id}">${Object.entries(LEN_LABEL).map(([k,v])=>`<option value="${k}"${s&&s.len===k?' selected':''}>${v}</option>`).join('')}</select>
      <span class="hint" style="margin-left:auto" title="Max tokens the recap may use. Local models often need the room — 0 sends no cap at all.">Max tokens (0 = no cap)</span>
      <input type="number" id="tt_${r.id}" min="0" step="50" value="${s?s.maxTokens:0}" style="width:80px;text-align:right" title="Max tokens the recap may use. 0 = no cap.">
      <button onclick="saveSub(${r.id})">Save</button>
      ${s?`<button class="del" onclick="delSub(${r.id})">Off</button>`:''}
    </div>`;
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
