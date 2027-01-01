let me={},users=[],editId=0,newOpen=false;
initHead($('pagehead'),{title:'User management'});
setupAcc($('userpanel'),'mp_admin_acc',['Users'],{ph:false});

function row(u){
    if(editId===u.id) return `<div class="rprof db">
        <div class="edhead" data-save="saveEdit" data-cancel="cancelEdit"><h3>Edit ${esc(u.handle)}</h3></div>
        ${epField({id:'edhandle',type:'text',label:'Handle',val:u.handle})}
        ${epField({id:'edemail',type:'text',input:'email',label:'Email',val:u.email})}
        ${epField({id:'edpass',type:'text',input:'password',label:'New password',note:'(blank = unchanged)',ph:'leave blank to keep'})}
    </div>`;
    const soleAdmin=u.admin&&users.filter(x=>x.admin).length===1;
    return `<div class="rprof"><div class="txt"><div class="n">${esc(u.handle)}${u.admin?' <small class="txa">admin</small>':''}</div>
        <div class="m">${u.email?esc(u.email)+' · ':''}${u.persona_name?'persona '+esc(u.persona_name):'no persona'}</div></div>
        <div class="btns">
            <label class="cb nomargin" title="${soleAdmin?'the last admin cannot be demoted':'site admin'}">
              <input type="checkbox"${u.admin?' checked':''}${soleAdmin?' disabled':''} onchange="setAdmin(${u.id},this.checked)"> admin</label>
            <button class="sec" onclick="editUser(${u.id})">Edit</button>
            ${u.admin?'':`<button class="sec" onclick="delUser(${u.id},'${esc(u.handle)}')">Delete</button>`}
        </div></div>`;
}
async function load(){
    users=(await get('admin/users')).users||[];
    // No picker on this page — the create action trails the list inside
    // the Users accordion (the initSidebar buttons shape); clicked, it
    // swaps for the new-user form row in place (the editUser row shape).
    $('list').innerHTML=(users.map(row).join('')||'<div class="hint">no users</div>')
        +(newOpen
            ?`<div class="rprof db"><div class="edhead" data-save="saveNew" data-cancel="cancelNew"><h3>New user</h3></div>
                ${epField({id:'newhandle',type:'text',label:'Handle',ph:'handle'})}
                ${epField({id:'newemail',type:'text',input:'email',label:'Email',note:'(optional)',ph:'email'})}
                ${epField({id:'newpass',type:'password',label:'Password',ph:'password'})}
                <div class="hint">They can change their handle, email and password under Profile settings.</div></div>`
            :'<button class="act wfull mt6" id="btn_new" onclick="newUser()">+ New user</button>');
    initEdHeads($('list'));
}
function newUser(){newOpen=true;load();$('newhandle').focus({preventScroll:true})}
function cancelNew(){newOpen=false;load()}
async function saveNew(){
    const handle=$('newhandle').value.trim(),password=$('newpass').value,email=$('newemail').value.trim();
    if(!handle||!password)return mpAlert('handle and password required');
    const r=await api('register',{handle,password});
    if(r.error)return mpAlert(r.error);
    if(email)await api('admin/users/update',{id:r.id,email});
    cancelNew();mpFlashSaved();load();
}
function editUser(id){editId=id;load()}
async function setAdmin(id,v){
    const r=await api('admin/users/update',{id,admin:v});
    if(r.error)mpAlert(r.error); // e.g. demoting the only admin — server refuses
    load();
}
function cancelEdit(){editId=0;load()}
async function saveEdit(){
    const u=users.find(x=>x.id===editId);if(!u)return;
    const r=await api('admin/users/update',{id:u.id,handle:$('edhandle').value,email:$('edemail').value});
    if(r.error)return mpAlert(r.error);
    const p=$('edpass').value;
    if(p){const r2=await api('admin/users/password',{id:u.id,password:p});if(r2.error)return mpAlert(r2.error)}
    editId=0;mpFlashSaved();load();
}
async function delUser(id,handle){
    if(!await mpConfirm(`Delete ${handle}? Their cards, rooms, profiles and sessions all go with them.`,{danger:true,ok:'Delete'}))return;
    const r=await api('users/delete',{id});
    if(r.error)return mpAlert(r.error);
    load();
}
(async()=>{
    me=await get('me');
    if(!me?.admin){location='/';return}
    load();
})();
