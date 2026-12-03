'use strict';
const $ = id => document.getElementById(id);
let state, catalog, draft = [], dirty = false, revision = 0, editing = -1, renderedRevision = -1;
const time = value => new Date(value).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit', second:'2-digit' });
async function api(route, method='GET', body) {
  const response = await fetch('api/' + route, { method, cache:'no-store', headers:{'Content-Type':'application/json'}, body:body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Request failed'); return result;
}
function message(text) { $('message').textContent = text; $('message').hidden = !text; }
function node(tag, text, cls) { const el = document.createElement(tag); el.textContent = text; if (cls) el.className = cls; return el; }
const machineName = id => catalog?.machines.find(m => m._id === id)?.name || 'Machine ' + id.slice(-4);
function renderRules() {
  $('ruleCount').textContent = draft.length; $('rulesList').replaceChildren();
  if (!draft.length) $('rulesList').append(node('p','No rules yet. Add a barcode and choose what it should do.','empty-state'));
  draft.forEach((rule, index) => {
    const card = node('article','','card rule-card'); card.append(node('span',rule.action === 'start' ? '▶' : '■','action-icon ' + rule.action));
    const detail = node('div','','rule-detail'); detail.append(node('h3',rule.barcode));
    detail.append(node('p',(rule.action === 'start' ? 'Start' : 'Stop') + ' · ' + rule.machineIds.map(machineName).join(', ')));
    if (rule.action === 'start') detail.append(node('p','Product ' + (catalog?.products.find(p => p._id === rule.productId)?.code || rule.productId) + ' · Worker ' + rule.workerCode));
    const buttons = node('div','','rule-buttons'); const edit = node('button','Edit'); edit.onclick = () => openEditor(index); const remove = node('button','Remove'); remove.onclick = () => { draft.splice(index,1); dirty=true; renderRules(); };
    edit.disabled=remove.disabled=!state?.canConfigure; buttons.append(edit,remove); card.append(detail,buttons); $('rulesList').append(card);
  });
}
async function loadCatalog() { catalog = await api('production/catalog'); return catalog; }
async function openEditor(index=-1) {
  try { await loadCatalog(); } catch(error) { message('Could not load MES choices: ' + error.message); return; }
  editing=index; const rule=draft[index]; $('editorTitle').textContent=rule?'Edit production rule':'New production rule'; $('ruleBarcode').value=rule?.barcode||''; $('action').value=rule?.action||'start'; $('editorError').textContent='';
  $('machineChoices').replaceChildren(...catalog.machines.map(m=>{const label=node('label','','check');const input=document.createElement('input');input.type='checkbox';input.value=m._id;input.checked=rule?.machineIds.includes(m._id)||false;input.onchange=syncAll;label.append(input,document.createTextNode(m.code+' · '+m.name));return label;}));
  $('product').replaceChildren(new Option('Choose a product',''),...catalog.products.map(p=>new Option(p.code+' · '+p.name,p._id)));
  $('worker').replaceChildren(new Option('Choose a worker',''),...catalog.workers.map(w=>new Option(w.code+' · '+w.name,w.code)));
  $('product').value=rule?.productId||'';$('worker').value=rule?.workerCode||''; syncAll(); toggleStart();$('editor').showModal();
}
function syncAll(){const inputs=[...$('machineChoices').querySelectorAll('input')];$('allMachines').checked=inputs.length>0&&inputs.every(i=>i.checked);$('allMachines').indeterminate=inputs.some(i=>i.checked)&&!$('allMachines').checked;}
function toggleStart(){$('startFields').hidden=$('action').value==='stop';$('product').required=$('worker').required=$('action').value==='start';}
document.querySelectorAll('.tab').forEach(button=>button.onclick=()=>{document.querySelectorAll('.tab').forEach(b=>b.classList.toggle('active',b===button));$('live').hidden=button.dataset.tab!=='live';$('rules').hidden=button.dataset.tab!=='rules';if(button.dataset.tab==='rules')loadCatalog().then(renderRules).catch(error=>message(error.message));});
$('addRule').onclick=()=>openEditor();$('closeEditor').onclick=$('cancelEditor').onclick=()=>$('editor').close();$('action').onchange=toggleStart;
$('allMachines').onchange=()=>{$('machineChoices').querySelectorAll('input').forEach(i=>i.checked=$('allMachines').checked);};
$('ruleForm').onsubmit=event=>{event.preventDefault();const barcode=$('ruleBarcode').value.trim(),machineIds=[...$('machineChoices').querySelectorAll('input:checked')].map(i=>i.value);if(!machineIds.length){$('editorError').textContent='Choose at least one machine.';return;}if(draft.some((r,i)=>i!==editing&&r.barcode===barcode)){$('editorError').textContent='This barcode already has a rule.';return;}const rule={id:draft[editing]?.id,barcode,action:$('action').value,machineIds,productId:$('product').value,workerCode:$('worker').value};if(editing<0)draft.push(rule);else draft[editing]=rule;dirty=true;renderRules();$('editor').close();};
$('enabled').onchange=()=>dirty=true;
$('save').onclick=async()=>{$('save').disabled=true;try{const config=await api('production','PUT',{revision,rules:draft,enabled:$('enabled').checked});dirty=false;revision=config.revision;draft=config.rules;message('Rules saved. '+(config.enabled?'Production control is enabled.':'Production control is off.'));render({...state,production:config});}catch(error){message(error.message);}finally{$('save').disabled=false;}};
$('scanForm').onsubmit=async event=>{event.preventDefault();$('runScan').disabled=true;try{await api('scan','POST',{barcode:$('barcode').value});$('barcode').value='';$('barcode').focus();message('');}catch(error){message(error.message);}finally{$('runScan').disabled=false;}};
$('device').onchange=async()=>{try{await api('device','POST',{id:$('device').value});}catch(error){message(error.message);}};
$('clear').onclick=async()=>{try{await api('clear','POST',{});}catch(error){message(error.message);}};
function render(next){state=next;const p=state.production;$('connection').textContent='Connected to Orenda Box';$('mode').textContent=p.enabled?'Production control on':'Production control off';$('mode').className='badge'+(p.enabled?' on':'');if(!dirty){draft=p.rules;revision=p.revision;$('enabled').checked=p.enabled;if(renderedRevision!==revision){renderRules();renderedRevision=revision;}}for(const id of ['addRule','save','enabled'])$(id).disabled=!state.canConfigure||p.busy;$('runScan').disabled=!state.canOperate||p.busy;
  const options=state.devices.map(d=>d.id).join();if($('device').dataset.options!==options){$('device').replaceChildren(...(state.devices.length?state.devices.map(d=>new Option(d.name,d.id)):[new Option('No approved reader found','')]));$('device').dataset.options=options;}$('device').value=state.selectedId;$('device').disabled=!state.canConfigure||state.devices.length<2;$('readerHelp').textContent=state.error||'Use a USB reader approved in the app’s Box settings.';$('readerStatus').textContent=state.status==='listening'?'Listening for scans':state.status==='idle'?'Reader paused':'Waiting for a reader';
  const scan=state.scans[0];$('latest').textContent=scan?.value||'Ready when you are';$('scanTime').textContent=scan?time(scan.scannedAt):'';$('outcome').textContent=scan?.outcome||p.error||'Scan with your approved reader, or enter a barcode below.';$('results').replaceChildren(...(scan?.results||[]).map(r=>node('li',machineName(r.machineId)+' · '+r.message,['error','conflict'].includes(r.status)?'error':'')));
  $('history').replaceChildren(...(state.scans.length?state.scans.map(s=>{const row=node('div','','activity-row');row.append(node('code',s.value),node('span',s.outcome||'Read'),node('time',time(s.scannedAt)));return row;}):[node('p','Your next scan will appear here.','muted')]));
}
async function poll(){try{render(await api('state'));}catch(error){$('connection').textContent='Connection unavailable';message(error.message);}finally{setTimeout(poll,document.hidden?3000:1000);}}poll();
loadCatalog().then(renderRules).catch(()=>{});
