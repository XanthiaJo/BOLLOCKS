// --- Chat settings: per-connection token ceilings + per-room chat options ---
const $=id=>document.getElementById(id);
initHead($('pagehead'),{title:'Chat',nav:mpSettingsTabs(),select:{id:'connsel',onchange:'pickConn(Number(this.value))'}});

let conns=[],rooms=[],books=[],bookLink={},memProfs=[],chatProfs=[],curConn=0;
const TRIGGERS=[['manual','Manual only'],['all','Reply to every message'],['named','Only when named'],['roundrobin','Round-robin']];
const opt=(v,l,c)=>`<option value="${v}"${String(v)===String(c)?' selected':''}>${esc(l)}</option>`;

window.pickConn=id=>{curConn=id;renderConns();};

function renderConns(){
  fillSel('connsel',conns.map(p=>({id:p.id,name:p.name+(p.model?` · ${p.model}`:'')})),curConn,'— pick a connection —');
  const p=conns.find(x=>x.id===curConn);
  $('connlist').innerHTML=!conns.length
    ?'<span class="hint">No connections yet — add one on the <a href="/connection.html" class="txm">Connections</a> page.</span>'
    :!p?'<span class="hint">Pick a connection in the bar above.</span>'
    :`<div class="row"><span class="lbl" title="Prompt token cap for this model">Context size (input)</span><span class="hint">Total prompt cap — every call kind clamps to it. 0 = unlimited.</span><input type="number" id="cctx" min="0" step="512" value="${p.context_size||0}"></div>
    <div class="row"><span class="lbl" title="Max tokens the model may write per reply">Max response length (output)</span><span class="hint">Output cap per call — every call kind, not just replies.</span><input type="number" id="cmax" min="128" step="128" value="${p.max_response||2048}"></div>`;
}

function render(){
  renderConns();
  $('roomlist').innerHTML=rooms.length?rooms.map(r=>{
    if(!r.is_owner) return `<div class="panel"><span class="hint"><b>${esc(r.name)}</b> — you don't own this room; its owner holds these settings.</span></div>`;
    return `<div class="panel settings">
      <div class="edhead" data-edlock data-save="roomSave_${r.id}" data-cancel="roomCancel_${r.id}"><h3>${esc(r.name)}</h3></div>
      <div class="row"><span class="lbl" title="When the AI members answer">AI replies</span><span class="hint">Who speaks without being prompted — same control as the room's Options sidebar.</span><select id="rtrig_${r.id}">${TRIGGERS.map(([v,l])=>opt(v,l,r.ai_trigger)).join('')}</select></div>
      <div class="row"><span class="lbl" title="Total prompt cap for this room — history trims to the smaller of this and the replying connection's context size">Max prompt tokens</span><span class="hint">Room-side prompt cap — the smaller of this and the replying connection's context size wins; oldest history drops when exceeded. 0 = unlimited.</span><input type="number" id="rctx_${r.id}" min="0" step="500" value="${r.max_context||0}"></div>
      <div class="row"><span class="lbl" title="Newest N images kept in this chat">Keep chat images</span><span class="hint">Only the newest N images stay — older ones are deleted for good. 0 = keep all.</span><input type="number" id="rimg_${r.id}" min="0" step="5" value="${r.img_keep||0}"></div>
      <div class="row"><span class="lbl" title="Lorebook this room follows">World</span><span class="hint">The lorebook whose entries inject on keyword hits.</span><select id="rworld_${r.id}"><option value="">— no world —</option>${books.map(b=>opt(b.id,b.name,bookLink[r.id])).join('')}</select></div>
      <div class="row"><span class="lbl" title="Memory profile this room follows">Smart memory</span><span class="hint">The extraction/state/sweep preset — its budgets and activity levels live in the preset, shared by every room following it.</span><select id="rmem_${r.id}"><option value="">Disabled</option>${memProfs.map(p=>opt(p.id,p.name,r.mem_profiles_id_fk)).join('')}</select></div>
      <div class="row"><span class="lbl" title="Idle-chat preset this room follows">Idle chat</span><span class="hint">The spontaneous-speech preset — linking one is what makes the room talk when quiet.</span><select id="rchat_${r.id}"><option value="">Disabled</option>${chatProfs.map(p=>opt(p.id,p.name,r.chat_profiles_id_fk)).join('')}</select></div>
    </div>`;
  }).join(''):'<div class="panel"><span class="hint">You are not in any chats.</span></div>';
  for(const r of rooms) if(r.is_owner){
    window['roomSave_'+r.id]=()=>window.saveRoom(r.id);
    window['roomCancel_'+r.id]=()=>render();
  }
  initEdHeads();
}

window.chatSaveConns=async()=>{
  const r=await api('profiles/update',{id:curConn,contextSize:Math.max(0,Number($('cctx').value)||0),maxResponse:Math.max(128,Number($('cmax').value)||0)});
  if(r?.error){alert(r.error);return;}
  mpFlashSaved?.();
  await load();
};
window.chatCancelConns=()=>renderConns();

window.saveRoom=async id=>{
  let r=await api('room/trigger',{room:id,mode:$('rtrig_'+id).value});
  if(!r?.error) r=await api('room/settings',{room:id,maxContext:Math.max(0,Number($('rctx_'+id).value)||0),imgKeep:Math.max(0,Number($('rimg_'+id).value)||0)});
  if(!r?.error) r=await api('world/link',{room:id,book:Number($('rworld_'+id).value)||null});
  if(!r?.error) r=await api('room/memsettings',{room:id,memProfile:Number($('rmem_'+id).value)||0});
  if(!r?.error) r=await api('room/chatsettings',{room:id,chatProfile:Number($('rchat_'+id).value)||0});
  if(r?.error){alert(r.error);return;}
  mpFlashSaved?.();
  await load();
};

async function load(){
  conns=(await get('profiles'))?.profiles||[];
  rooms=(await get('rooms'))?.rooms||[];
  const w=await get('world/books');books=w?.books||[];bookLink=Object.fromEntries((w?.rooms||[]).map(r=>[r.id,r.world_books_id_fk]));
  memProfs=((await get('memprofiles'))?.profiles||[]).map(p=>({id:p.mem_profiles_id_pk,name:p.name}));
  chatProfs=((await get('chatprofiles'))?.profiles||[]).map(p=>({id:p.chat_profiles_id_pk,name:p.name}));
  render();
}
load();
