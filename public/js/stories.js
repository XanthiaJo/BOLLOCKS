// --- Stories page: room story threads. Manual = opened by you; Smart = tracked by extraction. ---
let ROOM=Number(localStorage.mp_room||0);
let curTab=new URLSearchParams(location.search).get('tab')||localStorage.mp_storytab||'user';if(!['user','smart'].includes(curTab))curTab='user';
initHead($('pagehead'),{
  title:'Stories',
  tabs:[{id:'storytab_user',label:'Manual',onclick:"tab('user')",on:curTab==='user'},
    {id:'storytab_smart',label:'Smart',onclick:"tab('smart')",on:curTab==='smart'}],
  select:{id:'roomsel',onchange:'pickRoom(this.value)'},
  actions:[{id:'btn_new',label:'+ New thread',cls:'act',onclick:'newArc()'}],
});
setupAcc($('smartbar'),'mp_story_acc_prof',['Memory profile for this chat']);
let allArcs=[],memProfiles=[],editId=0,extId=0,beatId=0,roomName='';
function tab(t){curTab=t;editId=0;localStorage.mp_storytab=t;
  for(const k of['user','smart'])$(`storytab_${k}`).classList.toggle('on',k===t);
  renderList()}
function renderList(){
  $('smartbar').hidden=curTab!=='smart';
  $('btn_new').hidden=curTab!=='user';
  if(curTab!=='user')$('newarcbox').hidden=true;
  const arcs=allArcs.filter(a=>(a.origin||'user')===curTab);
  const draft=editId?draftFields(['ea_title_'+editId,'ea_summary_'+editId]):null;
  const card=a=>{if(editId===a.id)return arcForm(a);
    const beats=(a.beats||'').split('\n').filter(Boolean);
    return `
  <div><div class="card" id="arc-${a.id}">
    <div><div class="comment">${esc(a.title)}</div>${a.summary?`<div class="desc">${esc(a.summary)}</div>`:''}<div class="meta">#${a.id} · ${esc(a.status)} · ${a.updated||a.created||''}</div></div>
    <div class="btns">${beats.length?`<button onclick="beatToggle(${a.id})">${beatId===a.id?'beats ▾':'beats ▸'} (${beats.length})</button>`:''}${a.mems?.length?`<button onclick="arcToggle(${a.id})">${extId===a.id?'extractions ▾':'extractions ▸'} (${a.mems.length})</button>`:''}<button onclick="editArc(${a.id})">Edit</button>${a.status==='open'?`<button onclick="resolveArc(${a.id})">Resolve</button>`:`<button onclick="reopenArc(${a.id})">Reopen</button>`}<button class="del" onclick="delArc(${a.id})">Delete</button></div>
  </div>${beatId===a.id?beats.map(b=>{const i=b.indexOf(': ');return `<div class="card dimmed"><div>${i>0?`<div class="keys"><span class="day">${esc(b.slice(0,i))}</span></div><div class="desc">${esc(b.slice(i+2))}</div>`:`<div class="desc">${esc(b)}</div>`}</div></div>`}).join(''):''}${extId===a.id?(a.mems||[]).map(m=>`<div class="card dimmed"><div><div class="keys"><span class="mtag m${esc(m.type||'fact')}">${esc(m.type||'fact')}</span></div><div class="desc">${esc(m.content)}</div><div class="meta">#${m.id} · ${m.created||''} · folded extraction${m.sup?' · superseded':''}${m.triggers?` · ${esc(trigList(m.triggers))}`:''}</div></div></div>`).join(''):''}</div>`};
  const open=arcs.filter(a=>a.status==='open'),closed=arcs.filter(a=>a.status!=='open');
  $('list').innerHTML=
    `<span class="hint db mb8">${curTab==='smart'
      ?'Threads the memory-writer opened on its own — it keeps them in the prompt and closes them when the storyline resolves.'
      :'Open storylines the AI keeps in the prompt until resolved — open them here, or let extraction track them on the Smart tab.'}</span>`+
    (arcs.length?`<h4>Open</h4><span class="hint">${open.length}</span>`+(open.length?open.map(card).join(''):'<small>None</small>')
      +(closed.length?`<h4>Closed</h4><span class="hint">${closed.length}</span>`+closed.map(card).join(''):'')
      :`<small>No ${curTab==='smart'?'smart':'manual'} threads yet${curTab==='smart'?' — extraction opens them as storylines emerge':' — open one to track an unfolding storyline'}.</small>`);
  setupAcc($('list'),'mp_stories_acc',['Open','Closed'],{ph:false});
  initEdHeads($('list'));if(draft&&editId)fillFields(draft);
}
function arcForm(a){
  return `<div class="card editing settings">
    <div class="edhead" data-save="saveArc" data-cancel="cancelArc"><h3>Edit thread #${a.id}</h3></div>
    <span class="lbl mt0">Title</span>
    <input id="ea_title_${a.id}" value="${esc(a.title)}" placeholder="e.g. The missing map" class="wfull">
    <span class="lbl">Current beat</span>
    <textarea id="ea_summary_${a.id}" placeholder="What is underway" class="ta-m wfull mt4">${esc(a.summary||'')}</textarea>
  </div>`;
}
function arcToggle(id){extId=extId===id?0:id;if(extId)beatId=0;renderList();if(extId)document.getElementById('arc-'+id)?.scrollIntoView({block:'nearest'})}
function beatToggle(id){beatId=beatId===id?0:id;if(beatId)extId=0;renderList();if(beatId)document.getElementById('arc-'+id)?.scrollIntoView({block:'nearest'})}
function editArc(id){editId=editId===id?0:id;renderList()}
function cancelArc(){editId=0;renderList()}
async function saveArc(){const id=editId;if(!allArcs.find(x=>x.id===id))return;
  await api('arcs/update',{id,title:$('ea_title_'+id).value,summary:$('ea_summary_'+id).value});editId=0;mpFlashSaved();load()}
async function resolveArc(id){await api('arcs/resolve',{id});load()}
async function reopenArc(id){await api('arcs/update',{id,status:'open'});load()}
async function delArc(id){if(await mpConfirm('Delete this thread?',{danger:true,ok:'Delete'})){await api('arcs/delete',{id});load()}}
function newArc(){$('newarcbox').hidden=false;$('newarctitle').focus({preventScroll:true})}
function cancelNewArc(){$('newarctitle').value='';$('newarcsummary').value='';$('newarcbox').hidden=true}
async function saveNewArc(){const t=$('newarctitle').value.trim();if(!t)return;
  await api('arcs',{room:ROOM,title:t,summary:$('newarcsummary').value.trim()});cancelNewArc();mpFlashSaved();load()}
async function load(){
  const [{rooms},mps]=await Promise.all([get('rooms'),get('memprofiles')]);
  memProfiles=mps?.profiles||[];
  if (ROOM && !(rooms||[]).some(r=>r.id===ROOM)) { ROOM=0; localStorage.removeItem('mp_room'); }
  const rm=(rooms||[]).find(r=>r.id===ROOM);
  roomName=rm?.name||'Chat';
  // Smart tab: picker showing which profile this chat follows.
  renderMprofPicker(rm,memProfiles);
  fillSel('roomsel',rooms,ROOM,'— pick a room —');
  if(!ROOM){$('list').innerHTML='<small>Pick a room above to see its threads.</small>';return}
  allArcs=(await get(`arcs?room=${ROOM}`)).arcs||[];
  // The room select shows the scope — the h2 stays "Stories".
  renderList();
}
function pickRoom(id){ROOM=Number(id);ROOM?localStorage.mp_room=ROOM:localStorage.removeItem('mp_room');editId=0;load()}
load();
