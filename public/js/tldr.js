// --- Catch-up recaps (TLDR) settings: pick a room, edit its recap ---
const $=id=>document.getElementById(id);
initHead($('pagehead'),{title:'Catch-up recaps',nav:mpSettingsTabs(),select:{id:'roomsel',onchange:'pickRoom(Number(this.value))'}});

let rooms=[],subs={},profiles=[],curRoom=Number(localStorage.mp_tldrroom)||0;
const LEN_LABEL={brief:'One line',short:'Short',detailed:'Detailed',bullets:'Bullet points'};
const ceilOf=id=>{const p=profiles.find(x=>x.id===id);return p?(p.max_response||'unlimited'):'—';};

window.pickRoom=id=>{curRoom=id;localStorage.mp_tldrroom=id||'';render();};

function render(){
  fillSel('roomsel',rooms.map(r=>({id:r.id,name:r.name})),curRoom,'— pick a room —');
  const r=rooms.find(x=>x.id===curRoom),s=r&&subs[r.id];
  $('roomtitle').textContent=r?r.name:'Room';
  $('offbtns').hidden=!s;
  $('roompanel').innerHTML=!rooms.length
    ?'<span class="hint">You are not in any chats.</span>'
    :!r?'<span class="hint">Pick a room in the bar above.</span>'
    :`
    <div class="pgroup">
      <div class="pgt">Recap</div>
      <div class="row"><span class="lbl" title="The connection the recap runs on — must be one of yours.">Connection</span><span class="hint">Pick the cheap profile this room's recaps run on, or "no recap" to pause them.</span><select id="tp" onchange="$('tc').textContent=' (ceiling: '+ceilOf(Number(this.value))+')'"><option value="">— no recap —</option>${profiles.map(p=>`<option value="${p.id}"${s&&s.profileId===p.id?' selected':''}>${esc(p.name)}</option>`).join('')}</select></div>
      <div class="row"><span class="lbl" title="One line, short, a compact paragraph, or bullet points.">Recap length</span><span class="hint">How much the recap says — the prose shape, not the token cap.</span><select id="tl">${Object.entries(LEN_LABEL).map(([k,v])=>`<option value="${k}"${s&&s.len===k?' selected':''}>${v}</option>`).join('')}</select></div>
      <div class="row"><span class="lbl" title="Max tokens the recap may use.">Max tokens</span><span class="hint">0 = no cap here — the picked connection's Max response length still applies. Local models often need the room.<span class="ceil" id="tc"> (ceiling: ${ceilOf(s?.profileId)})</span></span><input type="number" id="tt" min="0" step="50" value="${s?s.maxTokens||0:0}"></div>
      <div class="row"><span class="lbl" title="Missed lines needed before a recap fires.">Min missed lines</span><span class="hint">Skip the recap when you only missed a few — you can just read those. Default 6.</span><input type="number" id="tm" min="1" step="1" value="${s?(s.minMsgs??6):6}"></div>
    </div>`;
  initEdHeads();
  // Fields are rendered after the edlock wired — re-assert view mode.
  edSetEditing(document.querySelector('.panel.settings'),false);
  // Nothing to edit until a room is picked.
  const editBtn=[...document.querySelectorAll('.edhead .edbtns button')].find(b=>b.textContent==='Edit');
  if(editBtn)editBtn.hidden=!r;
}

window.tldrSave=async()=>{
  if(!rooms.find(x=>x.id===curRoom)){alert('Pick a room first');return;}
  const r=await api('tldr',{room:curRoom,profileId:Number($('tp').value)||null,len:$('tl').value,maxTokens:Math.max(0,Number($('tt').value)||0),minMsgs:Math.max(1,Number($('tm').value)||6)});
  if(r?.error){alert(r.error);return;}
  mpFlashSaved?.();
  await load();
};
window.tldrCancel=()=>render();
window.delSub=async()=>{await api('tldr/delete',{room:curRoom});await load();};

async function load(){
  const d=await get('tldr');rooms=d?.rooms||[];subs=Object.fromEntries((d?.subs||[]).map(s=>[s.room,s]));
  profiles=(await get('profiles'))?.profiles||[];
  render();
}
load();
