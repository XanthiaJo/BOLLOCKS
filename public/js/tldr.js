// --- Catch-up recaps (TLDR) settings: one settings panel per room you sit in ---
const H=()=>({'Content-Type':'application/json','Authorization':'Bearer '+(localStorage.mp_token||'')});
const api=(p,b)=>fetch(`/api/${p}`,{method:'POST',headers:H(),body:JSON.stringify(b||{})}).then(r=>r.status===401?location='/login.html':r.json());
const get=p=>fetch(`/api/${p}`,{headers:H()}).then(r=>r.status===401?location='/login.html':r.json());
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
initHead($('pagehead'),{title:'Catch-up recaps',nav:mpSettingsTabs()});

let rooms=[],subs={},profiles=[];
const LEN_LABEL={brief:'One line',short:'Short',detailed:'Detailed',bullets:'Bullet points'};

function render(){
  $('roomlist').innerHTML=rooms.length?rooms.map(r=>{
    const s=subs[r.id];
    return `<div class="panel settings">
      <div class="edhead" data-edlock data-save="tldrSave_${r.id}" data-cancel="tldrCancel_${r.id}"><h3>${esc(r.name)}</h3>${s?`<span class="edbtns"><button class="del" onclick="delSub(${r.id})">Off</button></span>`:''}</div>
      <div class="row"><span class="lbl" title="The connection the recap runs on — must be one of yours.">Connection</span><span class="hint">Pick the cheap profile this room's recaps run on, or "no recap" to pause them.</span><select id="tp_${r.id}"><option value="">— no recap —</option>${profiles.map(p=>`<option value="${p.id}"${s&&s.profileId===p.id?' selected':''}>${esc(p.name)}</option>`).join('')}</select></div>
      <div class="row"><span class="lbl" title="One line, short, a compact paragraph, or bullet points.">Recap length</span><span class="hint">How much the recap says — the prose shape, not the token cap.</span><select id="tl_${r.id}">${Object.entries(LEN_LABEL).map(([k,v])=>`<option value="${k}"${s&&s.len===k?' selected':''}>${v}</option>`).join('')}</select></div>
      <div class="row"><span class="lbl" title="Max tokens the recap may use.">Max tokens</span><span class="hint">0 = no cap — local models often need the room.</span><input type="number" id="tt_${r.id}" min="0" step="50" value="${s?s.maxTokens||0:0}"></div>
      <div class="row"><span class="lbl" title="Missed lines needed before a recap fires.">Min missed lines</span><span class="hint">Skip the recap when you only missed a few — you can just read those. Default 6.</span><input type="number" id="tm_${r.id}" min="1" step="1" value="${s?(s.minMsgs??6):6}"></div>
    </div>`;
  }).join(''):'<div class="panel"><span class="hint">You are not in any chats.</span></div>';
  for(const r of rooms){window['tldrSave_'+r.id]=()=>window.saveSub(r.id);window['tldrCancel_'+r.id]=()=>render();}
  initEdHeads($('roomlist'));
}

window.saveSub=async id=>{
  const r=await api('tldr',{room:id,profileId:Number($('tp_'+id).value)||null,len:$('tl_'+id).value,maxTokens:Math.max(0,Number($('tt_'+id).value)||0),minMsgs:Math.max(1,Number($('tm_'+id).value)||6)});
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
