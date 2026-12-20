// --- Chat profiles page: presets a chat's behavior follows ---
/* global selCProf, setSelCProf, fillCProf, BLANK_CPROF, newCP, delCP, selectCProf */
let booted=false;
const H=()=>({'Content-Type':'application/json','Authorization':'Bearer '+(localStorage.mp_token||'')});
const api=(p,b)=>fetch(`/api/${p}`,{method:'POST',headers:H(),body:JSON.stringify(b||{})}).then(r=>r.status===401?location='/login.html':r.json());
const get=p=>fetch(`/api/${p}`,{headers:H()}).then(r=>r.status===401?location='/login.html':r.json());
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
initSidebar({
  tabs:[{label:'Chat profiles',on:true,onclick:'newCP()'}],
  sections:[{title:'Chat profiles',id:'plist'}],
  buttons:[{label:'+ New profile',onclick:'newCP()'}],
  footer:'Profiles preset how a chat behaves — spontaneous speech first; a chat follows one. Create and edit them here.',
});
let chatProfiles=[];
async function load(){
  chatProfiles=(await get('chatprofiles'))?.profiles||[];
  $('plist').innerHTML=chatProfiles.map(p=>
    rprofRow({name:esc(p.name),
      sel:p.chat_profiles_id_pk===selCProf,
      onclick:`selectCProf(${p.chat_profiles_id_pk})`,
      btns:`<button class="del" onclick="delCP(${p.chat_profiles_id_pk})">Delete</button>`})).join('')||'<small>No profiles yet — create one.</small>';
  if(selCProf>0&&!chatProfiles.some(x=>x.chat_profiles_id_pk===selCProf))setSelCProf(0); // stale saved id
  const sp=selCProf>0&&chatProfiles.find(x=>x.chat_profiles_id_pk===selCProf)||null;
  $('profpanel').style.display=(sp||selCProf===-1)?'block':'none';
  if(sp)fillCProf(sp);else if(selCProf===-1){fillCProf(BLANK_CPROF);$('edtitle').textContent='New profile';}
  if(!booted){booted=true;if(!selCProf)newCP();} // landing on the page opens the new form
}
