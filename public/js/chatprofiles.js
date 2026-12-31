// --- Chat profile editor: shared save/cancel/delete machinery ---
/* global load, chatProfiles */
let selCProf=Number(localStorage.mp_chatprof||0);
// selCProf===-1 = unsaved "new profile" draft — panel opens blank, Save creates.
const BLANK_CPROF={name:'',chat_after:300,chat_jitter:120,chat_max_chain:3};
function setSelCProf(id){selCProf=id;localStorage.mp_chatprof=id;}
// Split a stored seconds count into value+unit (biggest clean unit wins,
// else raw seconds) — and read it back.
function setDur(id,secs){secs=Number(secs)||0;for(const u of[3600,60])if(secs%u===0){$(id+'_n').value=secs/u;$(id+'_u').value=u;return}$(id+'_n').value=secs;$(id+'_u').value=1}
const dur=id=>Math.max(0,Math.round((Number($(id+'_n').value)||0)*(Number($(id+'_u').value)||1)));
function fillCProf(p){
  $('edtitle').textContent='Edit profile: '+p.name;$('pf_name').value=p.name;
  setDur('set_after',p.chat_after??300);setDur('set_jitter',p.chat_jitter??120);$('set_maxchain').value=p.chat_max_chain??3;
  edSetEditing($('profpanel'), selCProf <= 0);
}
function collectCProf(){return {id:selCProf,name:$('pf_name').value.trim()||'Profile',after:$('set_after_n').value===''?300:Math.max(1,dur('set_after')),jitter:dur('set_jitter'),maxChain:numIn('set_maxchain',3,1)}}
const ed = profileEditor({ sel: () => selCProf, setSel: setSelCProf, apiBase: 'chatprofiles',
  pk: 'chat_profiles_id_pk', list: () => chatProfiles, blank: BLANK_CPROF,
  fill: fillCProf, collect: collectCProf,
  delConfirm: 'Delete this chat profile? Chats following it switch to another profile.' });
// Named globals — onclick strings and the edhead's data-save/data-cancel
// (window[name] resolution) both dispatch by name.
function selectCProf(id){ed.select(id)}
function cancelCProf(){ed.cancel()}
async function saveCProf(){await ed.save()}
function newCP(){ed.new()}
async function delCP(id){await ed.del(id)}
setupAcc(document.getElementById('pg_spont'),'mp_chat_acc_spont');
setupAcc(document.getElementById('pg_tbi'),'mp_chat_acc_tbi');
load();
