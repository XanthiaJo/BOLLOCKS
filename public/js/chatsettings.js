// --- Chat profiles page: presets a chat's behavior follows ---
/* global selCProf, setSelCProf, fillCProf, BLANK_CPROF, newCP, delCP, selectCProf */
let booted=false;
const H=()=>({'Content-Type':'application/json','Authorization':'Bearer '+(localStorage.mp_token||'')});
const api=(p,b)=>fetch(`/api/${p}`,{method:'POST',headers:H(),body:JSON.stringify(b||{})}).then(r=>r.status===401?location='/login.html':r.json());
const get=p=>fetch(`/api/${p}`,{headers:H()}).then(r=>r.status===401?location='/login.html':r.json());
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
initHead($('pagehead'),{
  title:'Chat profiles',
  nav:mpSettingsTabs(),
  select:{id:'profsel',onchange:'selectCProf(Number(this.value))'},
  actions:[{id:'cpdel',label:'Delete',cls:'del',hidden:true,onclick:'delCP(selCProf)'}],
  newBtn:{label:'+ New profile',onclick:'newCP()'},
});
let chatProfiles=[];
async function load(){
  chatProfiles=(await get('chatprofiles'))?.profiles||[];
  fillSel('profsel',chatProfiles.map(p=>({id:p.chat_profiles_id_pk,name:p.name})),selCProf>0?selCProf:0,'— pick a profile —');
  if(selCProf>0&&!chatProfiles.some(x=>x.chat_profiles_id_pk===selCProf))setSelCProf(0); // stale saved id
  const sp=selCProf>0&&chatProfiles.find(x=>x.chat_profiles_id_pk===selCProf)||null;
  $('cpdel').style.display=sp?'':'none';
  $('profpanel').style.display=(sp||selCProf===-1)?'block':'none';
  if(sp)fillCProf(sp);else if(selCProf===-1){fillCProf(BLANK_CPROF);$('edtitle').textContent='New profile';}
  if(!booted){booted=true;if(!selCProf)newCP();} // landing on the page opens the new form
}
