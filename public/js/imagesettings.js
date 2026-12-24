// Image-upload policy page — server-wide, admin-only (routes 403 too).
const H=()=>({'Content-Type':'application/json','Authorization':'Bearer '+(localStorage.mp_token||'')});
const api=(p,b)=>fetch(`/api/${p}`,{method:'POST',headers:H(),body:JSON.stringify(b||{})}).then(r=>r.status===401?location='/login.html':r.json());
const get=p=>fetch(`/api/${p}`,{headers:H()}).then(r=>r.status===401?location='/login.html':r.json());
const $=id=>document.getElementById(id);

initHead($('pagehead'),{title:'Image uploads',nav:mpSettingsTabs()});

async function load(){
  const me=await get('me');
  if(!me?.admin){$('deny').style.display='block';return}
  $('box').style.display='block';
  const c=await get('imgsettings');
  $('is_on').checked=!!c.on;
  $('is_max').value=c.maxMB;
  $('is_t_png').checked=c.types.includes('.png');
  $('is_t_jpg').checked=c.types.includes('.jpg');
  $('is_t_webp').checked=c.types.includes('.webp');
  $('is_desc').checked=!!c.autoDescribe;
  $('is_prompt').value=c.descPrompt||'';
  $('is_direct').value=c.directAttachN;
}
async function save(){
  const r=await api('imgsettings',{
    on:$('is_on').checked,
    maxMB:Number($('is_max').value)||4,
    types:[$('is_t_png').checked?'.png':null,$('is_t_jpg').checked?'.jpg':null,$('is_t_webp').checked?'.webp':null].filter(Boolean),
    autoDescribe:$('is_desc').checked,
    descPrompt:$('is_prompt').value.trim(),
    directAttachN:Number($('is_direct').value)||0,
  });
  if(r.error)return alert(r.error);
  mpFlashSaved();
}
load();
