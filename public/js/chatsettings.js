// --- Idle chat page: presets a room follows for spontaneous speech ---
/* global selCProf, setSelCProf, fillCProf, BLANK_CPROF, newCP, delCP, selectCProf */
let booted=false;
const $=id=>document.getElementById(id);
initHead($('pagehead'),{
  title:'Idle chat',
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
  $('cpdel').hidden=!sp;
  $('profpanel').hidden=!(sp||selCProf===-1);
  if(sp)fillCProf(sp);else if(selCProf===-1){fillCProf(BLANK_CPROF);$('edtitle').textContent='New profile';}
  if(!booted){booted=true;if(!selCProf)newCP();} // landing on the page opens the new form
}
