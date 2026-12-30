const $=id=>document.getElementById(id);
// Crop-drag wiring
document.addEventListener('DOMContentLoaded',()=>{
  const box=$('cropbox');let drag=null;
  const mv=e=>{
    if(!drag)return;const p=e.touches?e.touches[0]:e;
    cropX=Math.max(0,Math.min($('cropimg').width-cropSize,p.clientX-drag.x));
    cropY=Math.max(0,Math.min($('cropimg').height-cropSize,p.clientY-drag.y));
    box.style.left=cropX+'px';box.style.top=cropY+'px';
  };
  const dn=e=>{const p=e.touches?e.touches[0]:e;const r=box.getBoundingClientRect();drag={x:p.clientX-cropX,y:p.clientY-cropY};e.preventDefault();};
  box.addEventListener('mousedown',dn);box.addEventListener('touchstart',dn);
  document.addEventListener('mousemove',mv);document.addEventListener('touchmove',mv);
  document.addEventListener('mouseup',()=>drag=null);document.addEventListener('touchend',()=>drag=null);
});

initHead($('pagehead'),{
  title:'Characters',
  select:{id:'charsel',onchange:'pickChar(Number(this.value))'},
  actions:[
    {id:'charpersona',label:'★',cls:'sec',hidden:true,onclick:'togglePersona()'},
    {id:'chardel',label:'Delete',cls:'del',hidden:true,onclick:'delChar()'}],
  newBtn:{label:'+ New character',onclick:'openWizard()'},
});
let me='',allCards=[];
async function load(){
  // ?id=<card> deep-link (chat avatar clicks) — consume once so later
  // reloads keep the user's own pick instead of re-jumping to it.
  const qid=new URLSearchParams(location.search).get('id');
  if(qid){localStorage.mp_char=qid;history.replaceState(null,'',location.pathname)}
  const [{cards},who]=await Promise.all([get('cards'),get('me')]);
  me=who.handle;allCards=cards||[];
  // Always re-run edit() for the remembered card — on refresh the browser
  // may restore ed_id/charsel while every other field stays empty, which
  // used to satisfy selCardId() and skip the repopulation entirely.
  {const c=allCards.find(x=>x.id===Number(localStorage.mp_char||selCardId()));if(c)edit(c);else localStorage.mp_char=0}
  fillSel('charsel',allCards.map(c=>({id:c.id,name:c.name+(c.is_persona?' ★':'')})),selCardId(),'— pick a character —');
  syncCharBar(allCards.find(c=>c.id===selCardId()));
}
const selCardId=()=>Number($('ed_id').value)||0;
function syncCharBar(c){
  const mine=c&&c.owner===me;
  $('charpersona').hidden=$('chardel').hidden=!mine;
  if(mine){$('charpersona').className=c.is_persona?'act':'sec';$('charpersona').textContent=c.is_persona?'★ Persona':'★';}
}
function pickChar(id){
  if(!id)return openWizard();
  const i=allCards.findIndex(c=>c.id===id);if(i<0)return;
  editIdx(i);
}
function togglePersona(){const c=allCards.find(x=>x.id===selCardId());if(c)api('persona',{cardId:c.is_persona?'null':c.id}).then(load)}
function delChar(){const id=selCardId();if(id)del(id)}
let profs=[];
const profName=c=>c.api_profiles_id_fk?(' · '+(profs.find(p=>p.id===c.api_profiles_id_fk)?.name||'custom api')):'';
async function loadProfs(){
  const {profiles}=await get('profiles');
  profs=profiles||[];
  $('ed_profile').innerHTML='<option value="">default</option>'+
    profs.filter(p=>p.kind!=='search').map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('');
}

function editIdx(i){edit(allCards[i])}
async function loadRefs(id){
  $('refs').hidden=false;
  $('refs_body').innerHTML='<div class="hint">loading…</div>';
  const r=await get('cards/refs?id='+id);
  if(r.error){$('refs_body').innerHTML=`<div class="hint">${esc(r.error)}</div>`;return}
  const sec=(t,rows,none)=>`<h4 class="mt14 mb4">${t}</h4>`+(rows||`<div class="hint">${none}</div>`);
  $('refs_body').innerHTML=
    sec('In rooms',r.rooms.length?r.rooms.map(x=>`<span class="mtag">${esc(x.name)}</span>`).join(' '):null,'not seated anywhere you can see')+
    sec('Memories',r.memories.length?r.memories.map(m=>`<div class="ref"><div class="comment">${esc(m.content)}</div><div class="keys"><span class="mtag m${esc(m.type||'fact')}">${esc(m.type||'fact')}</span>${m.origin==='smart'?' <span class="mtag">smart</span>':''}${m.scoped?' <span class="mtag" title="Pinned to this character">pinned</span>':''}${!m.triggers&&m.type!=='state'?' <span class="mtag" title="Always injected">canon</span>':''} ${m.triggers?esc(m.triggers):''}</div><div class="meta">#${m.id} · ${esc(m.room)}</div></div>`).join(''):null,'none')+
    sec('Lorebook entries',r.entries.length?r.entries.map(e=>`<div class="ref"><div class="comment">${esc(e.comment||'(untitled)')}</div><div class="keys">${e.constant?'<span class="mtag">constant</span> ':''}${e.keys.map(esc).join(', ')||'<span class="hint">no keys</span>'}</div><div class="meta">${esc(e.book)} · ${esc((e.content||'').slice(0,140))}${e.content&&e.content.length>140?'…':''}</div></div>`).join(''):null,'none')+
    sec('Story threads',r.arcs.length?r.arcs.map(a=>`<div class="ref"><div class="comment">${esc(a.title)}</div><div class="meta">${esc(a.status)} · ${esc(a.room)}</div></div>`).join(''):null,'none');
}
// Guided-mode state for the Personality and Example dialogue sections.
// The raw textareas stay the single source of truth — switching modes
// compiles/parses between the form and the text, and save always reads
// the textareas (after a final compile when a guided view is showing).
let edGP=null,edGM=null,edPMode='guided',edMMode='rows',edRO=false;
// Re-apply read-only to freshly built guided controls — a rebuilt view
// makes new enabled nodes that the one-time disable pass never saw.
const roApply=()=>{if(edRO)document.querySelectorAll('#g_personality input,#g_personality textarea,#g_personality button,#g_mesex input,#g_mesex textarea,#g_mesex button').forEach(el=>el.disabled=true)};
function setPMode(mode,init){
  if(!init&&mode===edPMode)return;
  if(mode==='guided'){
    if(!init)edGP=gpParse($('ed_personality').value);
    buildPersonalityUI($('g_personality'),edGP);
    $('g_personality').hidden=false;$('ed_personality').hidden=true;
  }else{
    if(!init)$('ed_personality').value=gpCompile(edGP);
    $('g_personality').hidden=true;$('ed_personality').hidden=false;
  }
  edPMode=mode;
  $('p_guided').className=mode==='guided'?'on':'';
  $('p_raw').className=mode==='raw'?'on':'';
  roApply();
}
function setMMode(mode,init){
  if(!init&&mode===edMMode)return;
  if(mode==='rows'){
    if(!init)edGM=gmParse($('ed_mesex').value);
    buildRowsUI($('g_mesex'),edGM);
    $('g_mesex').hidden=false;$('ed_mesex').hidden=true;
  }else{
    if(!init)$('ed_mesex').value=gmCompile(edGM);
    $('g_mesex').hidden=true;$('ed_mesex').hidden=false;
  }
  edMMode=mode;
  $('m_rows').className=mode==='rows'?'on':'';
  $('m_raw').className=mode==='raw'?'on':'';
  roApply();
}
// (Re)build both guided views from the textareas — called after any
// code writes field values (edit, clear, advanced-handoff from wizard).
function initGuided(){
  edGP=gpParse($('ed_personality').value);
  edGM=gmParse($('ed_mesex').value);
  setPMode(gpStructured($('ed_personality').value)?'guided':'raw',true);
  setMMode(gmStructured($('ed_mesex').value)?'rows':'raw',true);
}
function edit(c){
  localStorage.mp_char=c.id;
  loadRefs(c.id);
  const mine=c.owner===me;
  edRO=!mine;
  $('wizard').hidden=true;
  $('edtitle').textContent=(mine?'Edit ':'')+c.name+(mine?'':` (${c.owner})`);
  $('ed_av').src=c.avatar?'/api/avatar?id='+c.id+'&t='+Date.now():'';
  $('ed_id').value=c.id;$('ed_name').value=c.name;$('ed_desc').value=c.description;$('ed_personality').value=c.personality||'';$('ed_scenario').value=c.scenario||'';$('ed_first').value=c.first_message||'';$('ed_mesex').value=c.mes_example||'';$('ed_sysp').value=c.system_prompt||'';$('ed_phi').value=c.post_history_instructions||'';$('ed_nicks').value=JSON.parse(c.nicknames||'[]').join(', ');$('ed_acp').value=c.acp_command||'';$('ed_acpcwd').value=c.acp_cwd||'';$('ed_acpperms').value=c.acp_perms||'auto';
  if(mine){$('ed_creator').value=c.creator||'';$('ed_profile').value=c.api_profiles_id_fk||'';}
  initGuided();
  document.querySelectorAll('#editor input:not([type=hidden]),#editor textarea,#editor select,#editor button').forEach(el=>el.disabled=!mine);
  $('charsel').value=c.id;syncCharBar(c);
  mpOpenEditor('inline');
  // edlock view: own cards open locked behind [Edit]; foreign cards are
  // view-only — no Edit affordance, fields never unlock. Mode toggles
  // stay live on view — they switch presentation, they don't edit.
  edSetEditing($('editor'),false);
  const eb=$('editor').querySelector('.edbtns .ededit');if(eb)eb.hidden=!mine;
  ['p_guided','p_raw','m_rows','m_raw'].forEach(i=>{$(i).disabled=false;$(i).removeAttribute('data-edlock')});}
let cropImg=null,cropX=0,cropY=0,cropSize=0,cropScale=1;
function pickAvatar(inp){
  const f=inp.files[0];inp.value='';if(!f)return;
  const img=new Image();
  img.onerror=()=>alert('Could not read that image — HEIC phone photos are not supported, save as JPG or PNG first');
  img.onload=()=>{cropImg=img;openCrop(img);};
  img.src=URL.createObjectURL(f);
}
function openCrop(img){
  const MAXD=400;cropScale=Math.min(1,MAXD/Math.max(img.width,img.height));
  $('cropimg').src=img.src;$('cropimg').width=img.width*cropScale;$('cropimg').height=img.height*cropScale;
  cropSize=Math.min($('cropimg').width,$('cropimg').height)*0.9;cropX=cropY=0;
  const box=$('cropbox');box.style.width=box.style.height=cropSize+'px';box.style.left=box.style.top='0px';
  $('cropmodal').hidden=false;
}
function cropResize(pct){
  const maxS=Math.min($('cropimg').width,$('cropimg').height);
  cropSize=maxS*pct/100;
  cropX=Math.max(0,Math.min($('cropimg').width-cropSize,cropX));
  cropY=Math.max(0,Math.min($('cropimg').height-cropSize,cropY));
  const box=$('cropbox');box.style.width=box.style.height=cropSize+'px';box.style.left=cropX+'px';box.style.top=cropY+'px';
}
let avTarget='ed'; // which picker instance the crop result lands on
function wzPickAv(){avTarget='wz';$('avpick').click()}
function cropConfirm(){
  const sx=cropX/cropScale,sy=cropY/cropScale,ss=cropSize/cropScale;
  const cv=document.createElement('canvas');cv.width=cv.height=512;
  cv.getContext('2d').drawImage(cropImg,sx,sy,ss,ss,0,0,512,512);
  const url=cv.toDataURL('image/png'),b64=url.split(',')[1],id=$('ed_id').value;
  $('cropmodal').hidden=true;
  if(avTarget==='wz'){wz.pendingAv=b64;$('wz_av').src=url;$('wz_av').classList.remove('voff');avTarget='ed';return}
  if(id)api('cards/avatar',{id:Number(id),png_b64:b64}).then(r=>{
    if(r.error)alert(r.error);else $('ed_av').src='/api/avatar?id='+id+'&t='+Date.now();});
  else{$('ed_av').src=url;$('ed_av').dataset.pending=b64;}
}
function clearEd(){$('refs').hidden=true;$('edtitle').textContent='New character';['ed_id','ed_name','ed_desc','ed_personality','ed_scenario','ed_first','ed_mesex','ed_sysp','ed_phi','ed_nicks','ed_creator','ed_acp','ed_acpcwd'].forEach(i=>$(i).value='');$('ed_profile').value='';$('ed_acpperms').value='auto';$('ed_av').src='';$('ed_av').dataset.pending='';$('charsel').value=0;localStorage.mp_char=0;syncCharBar(null);initGuided()}
function cancelEd(){const id=Number($('ed_id').value)||0;const c=id?allCards.find(c=>c.id===id):null;c?edit(c):clearEd()}
function newCard(){edRO=false;clearEd();$('wizard').hidden=true;document.querySelectorAll('#editor input:not([type=hidden]),#editor textarea,#editor select,#editor button').forEach(el=>{el.disabled=false;el.removeAttribute('data-edlock')});mpOpenEditor('inline');edSetEditing($('editor'),true)}

async function saveCard(){
  const id=$('ed_id').value;
  if(edPMode==='guided')$('ed_personality').value=gpCompile(edGP);
  if(edMMode==='rows')$('ed_mesex').value=gmCompile(edGM);
  const b={name:$('ed_name').value.trim(),description:$('ed_desc').value,personality:$('ed_personality').value,scenario:$('ed_scenario').value,first_message:$('ed_first').value,mes_example:$('ed_mesex').value,system_prompt:$('ed_sysp').value,post_history_instructions:$('ed_phi').value,nicknames:$('ed_nicks').value,creator:me,profileId:Number($('ed_profile').value)||null,acp_command:$('ed_acp').value.trim(),acp_cwd:$('ed_acpcwd').value.trim(),acp_perms:$('ed_acpperms').value};
  if(!b.name)return alert('needs a name');
  const r=id?await api('cards/update',{id:Number(id),...b}):await api('cards',b);
  // A cropped-but-never-saved card keeps its avatar as pending b64 —
  // upload it once the create returns an id.
  if(!id&&r.id&&$('ed_av').dataset.pending)await api('cards/avatar',{id:r.id,png_b64:$('ed_av').dataset.pending});
  if(!id)clearEd();
  mpFlashSaved();load();
}
async function del(id){if(confirm('Delete this character?')){await api('cards/delete',{id});load()}}

async function importCard(input){
  const f=input.files[0];input.value='';
  if(!f)return;
  let r;
  if(f.name.endsWith('.json')){
    r=await api('cards/import',{card:await f.text()});
  }else{
    const b64=await new Promise(res=>{const fr=new FileReader();fr.onload=()=>res(fr.result.split(',')[1]);fr.readAsDataURL(f)});
    r=await api('cards/import',{png_b64:b64});
  }
  if(r.error)return alert(r.error);
  alert('imported '+r.name);load();
}
/* Creation wizard — a guided step-through for new cards. "New character"
   opens this; the editor (with its raw/advanced toggle) stays the editing
   path and the escape hatch via wzAdvanced(). */
const WZ_STEPS=['Basics','Character','Personality','Voice','Review'];
let wz=null;
function openWizard(){
  clearEd();
  wz={step:0,name:'',nicks:'',profileId:'',desc:'',scenario:'',first:'',pendingAv:'',gp:gpParse(''),gm:gmParse('')};
  $('editor').hidden=true;$('refs').hidden=true;
  $('wizard').hidden=false;
  wzRender();
}
function wzCancel(){$('wizard').hidden=true;wz=null;avTarget='ed';clearDirty()}
function wzStep(d){
  if(d>0&&wz.step===0&&!wz.name.trim())return alert('needs a name');
  if(d>0&&wz.step===WZ_STEPS.length-1)return wzFinish();
  wz.step+=d;wzRender();
}
function wzRender(){
  $('wzsteps').innerHTML='';
  WZ_STEPS.forEach((t,i)=>{
    const s=document.createElement('span');
    s.className=i===wz.step?'on':i<wz.step?'done':'';
    s.textContent=`${i+1} ${t}`;
    s.onclick=()=>{
      if(i>wz.step&&wz.step===0&&!wz.name.trim())return alert('needs a name');
      wz.step=i;wzRender();
    };
    $('wzsteps').append(s);
  });
  $('wzback').classList.toggle('voff',!wz.step);
  $('wznextbtn').textContent=wz.step===WZ_STEPS.length-1?'Create character':'Next';
  const b=$('wzbody');
  if(wz.step===0){
    b.innerHTML=`
      <div class="frow mb6">
        <img id="wz_av" src="" class="aimg w120 voff">
        <div><div class="cap mt0">Picture <small>— optional</small></div>
        <button onclick="wzPickAv()">Choose image</button></div>
      </div>
      <label class="cap">Name</label><input id="wz_name" value="${esc(wz.name)}">
      <label class="cap">Nicknames <small>— comma separated; other names they answer to — mentioning one can trigger them in 'named' rooms</small></label><input id="wz_nicks" value="${esc(wz.nicks)}">
      <label class="cap">API profile <small>— uses default unless changed</small></label>
      <select id="wz_profile" class="wfull">${$('ed_profile').innerHTML}</select>
      <div class="hint mt10">Have a SillyTavern card already? <button class="sec" onclick="document.getElementById('imp').click()">Import it instead</button></div>`;
    if(wz.pendingAv){$('wz_av').src='data:image/png;base64,'+wz.pendingAv;$('wz_av').classList.remove('voff');}
    $('wz_profile').value=wz.profileId;
    $('wz_name').oninput=e=>wz.name=e.target.value;
    $('wz_nicks').oninput=e=>wz.nicks=e.target.value;
    $('wz_profile').onchange=e=>wz.profileId=e.target.value;
    $('wz_name').focus({preventScroll:true});
  }else if(wz.step===1){
    b.innerHTML=`
      <label class="cap">Description — who they are, how they look, their place in the world</label>
      <textarea id="wz_desc" class="ta-xl">${esc(wz.desc)}</textarea>
      <label class="cap">Scenario <small>— optional; the situation the chat starts in</small></label>
      <textarea id="wz_scen" class="ta-m">${esc(wz.scenario)}</textarea>`;
    $('wz_desc').oninput=e=>wz.desc=e.target.value;
    $('wz_scen').oninput=e=>wz.scenario=e.target.value;
  }else if(wz.step===2){
    b.innerHTML='<div id="wz_gp"></div>';
    buildPersonalityUI($('wz_gp'),wz.gp);
  }else if(wz.step===3){
    b.innerHTML=`
      <label class="cap">First message — what they say when the chat opens</label>
      <textarea id="wz_first" class="ta-xl">${esc(wz.first)}</textarea>
      <label class="cap db mt10">Example dialogue — short exchanges that show their voice</label>
      <div id="wz_gm"></div>
      <div class="hint">Speaker can be {{char}} (this character), {{user}} (the human), or a name.</div>`;
    $('wz_first').oninput=e=>wz.first=e.target.value;
    buildRowsUI($('wz_gm'),wz.gm);
  }else{
    const mode=wz.rev||'review';
    const tog=`<div class="gmode"><button type="button" class="${mode==='review'?'on':''}" onclick="wzRev('review')">Review</button><button type="button" class="${mode==='prompt'?'on':''}" onclick="wzRev('prompt')">Prompt</button></div>`;
    if(mode==='prompt'){
      // Mirrors generate.js block assembly — verbatim text per field,
      // empties skipped, in prompt order. first_message isn't in the
      // system prompt (it posts as the opening line), so it's excluded.
      const blocks=[['Description',wz.desc],['Personality',gpCompile(wz.gp)],['Scenario',wz.scenario],['Example dialogue',gmCompile(wz.gm)]]
        .filter(([,v])=>v.trim()).map(([k,v])=>k+':\n'+v.trim()).join('\n\n');
      b.innerHTML=tog
        +`<pre class="wzprev">${esc(blocks)||'— nothing to send yet —'}</pre>`
        +`<div class="hint">This exact text lands in every reply prompt; {{char}}/{{user}} get substituted at generation. The first message isn't in the prompt — it posts as the opening chat line.</div>`;
    }else{
      const cap=s=>s[0].toUpperCase()+s.slice(1);
      const axes=wz.gp.axes.map(ax=>
        `<div class="wzax frow between txd"><span>${cap(ax.l)} ↔ ${cap(ax.r)}</span><span>${traitDesc(ax,ax.v)||'—'}</span></div>`).join('');
      const list=(cap,items)=>items&&items.length?`<label class="cap">${cap}</label><div class="mb8">${items.map(esc).join(', ')}</div>`:'';
      const dlg=wz.gm.rows.map(r=>r.t==='brk'
        ?`<div class="tac txf fs85 mt6 mb6">· · · new example · · ·</div>`
        :`<div class="wzline"><b>${esc(r.speaker||'{{char}}')}:</b> ${esc(r.text)}</div>`).join('');
      b.innerHTML=tog+`
        <h4 class="mt6">${esc(wz.name.trim()||'(unnamed)')}</h4>
        <div class="hint">${wz.desc.trim()?esc(wz.desc.trim()):'no description'}</div>
        ${wz.scenario.trim()?`<label class="cap">Scenario</label><div class="mb8">${esc(wz.scenario.trim())}</div>`:''}
        <label class="cap">Traits — your slider positions</label>
        <div class="fs85 mb4">${axes}</div>
        ${list('Likes',wz.gp.likes)}${list('Dislikes',wz.gp.dislikes)}${list('Hobbies',wz.gp.hobbies)}${list('Speech quirks',wz.gp.quirks)}
        ${wz.gp.favColour.trim()?`<label class="cap">Favourite colour</label><div class="mb8">${esc(wz.gp.favColour.trim())}</div>`:''}
        ${wz.gp.notes.trim()?`<label class="cap">Extra notes</label><div class="mb8">${esc(wz.gp.notes.trim())}</div>`:''}
        ${wz.first.trim()?`<label class="cap">First message</label><pre class="wzprev">${esc(wz.first.trim())}</pre>`:''}
        ${dlg?`<label class="cap">Example dialogue</label><div class="wzdlg">${dlg}</div>`:''}
        ${wz.gm.tail.trim()?`<label class="cap">Unparsed lines — kept as-is</label><pre class="wzprev">${esc(wz.gm.tail.trim())}</pre>`:''}`;
    }
  }
}
function wzRev(m){wz.rev=m;wzRender()}
// Escape hatch — carry everything entered so far into the raw editor.
function wzAdvanced(){
  const w=wz;wzCancel();
  newCard();
  $('ed_name').value=w.name;$('ed_nicks').value=w.nicks;$('ed_profile').value=w.profileId;
  $('ed_desc').value=w.desc;$('ed_scenario').value=w.scenario;$('ed_first').value=w.first;
  $('ed_personality').value=gpCompile(w.gp);$('ed_mesex').value=gmCompile(w.gm);
  if(w.pendingAv){$('ed_av').src='data:image/png;base64,'+w.pendingAv;$('ed_av').dataset.pending=w.pendingAv;$('ed_av').classList.remove('voff');}
  initGuided();
}
async function wzFinish(){
  const b={name:wz.name.trim(),description:wz.desc,personality:gpCompile(wz.gp),scenario:wz.scenario,first_message:wz.first,mes_example:gmCompile(wz.gm),nicknames:wz.nicks,creator:me,profileId:Number(wz.profileId)||null};
  if(!b.name)return alert('needs a name');
  const r=await api('cards',b);
  if(r.error)return alert(r.error);
  if(wz.pendingAv)await api('cards/avatar',{id:r.id,png_b64:wz.pendingAv});
  $('wizard').hidden=true;wz=null;clearDirty();
  mpFlashSaved('Character created');load();
}
setupAcc(document.getElementById('editor'), 'mp_card_acc', ['Basics', 'Description']);
Promise.all([load(),loadProfs()]).then(()=>{if(!selCardId())openWizard()});

