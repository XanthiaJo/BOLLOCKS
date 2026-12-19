// --- Chat profile editor: shared save/cancel/delete machinery ---
/* global $, api, load, chatProfiles */
let selCProf=Number(localStorage.mp_chatprof||0);
// selCProf===-1 = unsaved "new profile" draft — panel opens blank, Save creates.
const BLANK_CPROF={name:'',chat_after:300,chat_jitter:120,chat_max_chain:3};
function setSelCProf(id){selCProf=id;localStorage.mp_chatprof=id;}
function fillCProf(p){
  $('edtitle').textContent='Edit profile: '+p.name;$('pf_name').value=p.name;
  $('set_after').value=p.chat_after??300;$('set_jitter').value=p.chat_jitter??120;$('set_maxchain').value=p.chat_max_chain??3;
}
function selectCProf(id){setSelCProf(id);load()}
function cancelCProf(){if(selCProf>0){const p=chatProfiles.find(x=>x.chat_profiles_id_pk===selCProf);if(p)fillCProf(p);return}fillCProf(BLANK_CPROF);$('edtitle').textContent='New profile'}
function collectCProf(){return {id:selCProf,name:$('pf_name').value.trim()||'Profile',after:Number($('set_after').value)||300,jitter:Number($('set_jitter').value)||0,maxChain:Number($('set_maxchain').value)||3}}
async function saveCProf(){
  if(selCProf===-1){const {id:_id,...body}=collectCProf();const r=await api('chatprofiles',body);setSelCProf(r?.id||0);mpFlashSaved();load();return;}
  if(!selCProf)return;await api('chatprofiles/update',collectCProf());mpFlashSaved();load()}
function newCP(){setSelCProf(-1);load()}
async function delCP(id){if(id<=0){setSelCProf(0);load();return}if(confirm('Delete this chat profile? Chats following it switch to another profile.')){if(selCProf===id)setSelCProf(0);await api('chatprofiles/delete',{id});load()}}
setupAcc(document.getElementById('pg_spont'),'mp_chat_acc_spont');
setupAcc(document.getElementById('pg_tbi'),'mp_chat_acc_tbi');
load();
