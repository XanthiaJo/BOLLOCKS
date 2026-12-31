// --- Idle chat page: presets a room follows for spontaneous speech ---
/* global selCProf, setSelCProf, fillCProf, BLANK_CPROF, newCP */
let booted=false;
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
  syncProfileSel({rows:chatProfiles,pk:'chat_profiles_id_pk',sel:selCProf,setSel:setSelCProf,delBtn:'cpdel',blank:BLANK_CPROF,fill:fillCProf});
  if(!booted){booted=true;if(!selCProf)newCP();} // landing on the page opens the new form
}
