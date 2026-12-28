const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const source=fs.readFileSync(__dirname+'/static/app.js','utf8')
  .replace(/^(?:import[^\n]+\n)+/, 'const layoutWeek=()=>[],lunarLabel=()=>"",workProgress=()=>"";\n')
  .replace(/\nboot\(\);\n/, '\nawait boot();\n');

async function setup(){
  const {teamCShift, isTeamC, fallbackTeamForDisabled, TEAM_C_CODES, TEAM_C_STORAGE_KEY} = await import('./static/shift-team-c.mjs');
  const elements=new Map(),storage=new Map();let pending=null,fail=false;
  let account={id:1,name:'테스트',admin:0,shift_team:'B',shift_on:1};
  class Element {
    constructor(){this.value='';this.checked=false;this.style={};this.classList={add(){},toggle(){}};this.children=[];}
    append(...items){this.children.push(...items);}prepend(...items){this.children.unshift(...items);}replaceChildren(){this.children=[];}
    addEventListener(){}setAttribute(){}querySelector(){return null;}querySelectorAll(){return [];}showModal(){}close(){}
  }
  const document={getElementById(id){if(!elements.has(id))elements.set(id,new Element());return elements.get(id);},createElement(){return new Element();},addEventListener(){}};
  document.getElementById('eventForm').elements={day:new Element()};
  const fetch=async(path,opts)=>{
    let body,status=200;
    if(path==='/api/me'){
      body={user:{...account},csrf:'test',team_c_enabled:true};
      if(pending){const gate=pending;pending=null;await gate;}
    }else if(path==='/api/preferences'){
      assert.equal(opts.method,'PUT');assert.equal(opts.headers['X-CSRF-Token'],'test');
      if(fail){status=500;body={error:'저장 실패'};}
      else {account={...account,...JSON.parse(opts.body)};body={user:{...account}};}
    }else if(path.startsWith('/api/events'))body=[];
    else if(path.startsWith('/api/lunar')||path.startsWith('/api/holidays'))body={};else throw Error(path);
    return {ok:status===200,status,json:async()=>body};
  };
  const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
  const f=await new AsyncFunction('document','fetch','localStorage','navigator','setInterval','teamCShift','isTeamC','fallbackTeamForDisabled','TEAM_C_CODES','TEAM_C_STORAGE_KEY',source+'\nreturn {load,boot,shift,shiftDetail};')(
    document,fetch,{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},{},()=>{},teamCShift,isTeamC,fallbackTeamForDisabled,TEAM_C_CODES,TEAM_C_STORAGE_KEY);
  return {f,e:id=>elements.get(id),storage,delayNextAccount(){let release;pending=new Promise(r=>release=r);return release;},failSave(){fail=true;}};
}
test('saved account setting overrides stale device preference and no-shift is always weekday day',async()=>{
  const {f,e,storage}=await setup();assert.equal(e('team').value,'B');
  e('team').value='none';await e('team').onchange();assert.equal(f.shift(new Date(2026,10,17)),'day');assert.equal(f.shift(new Date(2026,10,23)),'day');assert.equal(f.shift(new Date(2026,10,21)),'day');
  await f.boot();assert.equal(e('team').value,'none');assert.equal(JSON.parse(storage.get('familyCalendar.shift')).team,'none');
  e('shiftOn').checked=false;await e('shiftOn').onchange();await f.boot();assert.equal(f.shift(new Date(2026,10,17)),'');
});
test('refresh started before preference save cannot reset it to an old value',async()=>{
  const {f,e,delayNextAccount}=await setup();const release=delayNextAccount();
  const refresh=f.load();e('team').value='none';await e('team').onchange();
  release();await refresh;assert.equal(e('team').value,'none');assert.equal(f.shift(new Date(2026,10,17)),'day');
});
test('failed account save restores prior selection and reports the failure',async()=>{
  const {e,failSave}=await setup();failSave();e('team').value='none';await e('team').onchange();assert.equal(e('team').value,'B');assert.equal(e('message').textContent,'저장 실패');assert.equal(e('shiftOn').disabled,false);
});
test('temporary 2027 3-shift teams (C1=1직, C2=2직, C=3직) rotate with companion A/B status and can be disabled',async()=>{
  const {f,e}=await setup();
  // C (3직 start): 3직 -> 2직 -> 1직 -> 3직
  e('team').value='C';await e('team').onchange();
  assert.deepEqual(f.shiftDetail(new Date(2027,0,4)),{code:'c3',shortLabel:'3직',aStatus:'A조 주간',bStatus:'B조 야간',label:'3직 A조 주간 / B조 야간'});
  assert.deepEqual(f.shiftDetail(new Date(2027,0,9)),{code:'c3',shortLabel:'3직',aStatus:'A조 주간',bStatus:'B조 야간',label:'3직 A조 주간 / B조 야간'});
  assert.equal(f.shiftDetail(new Date(2027,0,10)),null); // Sunday
  assert.deepEqual(f.shiftDetail(new Date(2027,0,11)),{code:'c2',shortLabel:'2직',aStatus:'A조 야간',bStatus:'B조 주간',label:'2직 A조 야간 / B조 주간'});
  assert.deepEqual(f.shiftDetail(new Date(2027,0,16)),{code:'c2',shortLabel:'2직',aStatus:'A조 야간',bStatus:'B조 주간',label:'2직 A조 야간 / B조 주간'});
  assert.deepEqual(f.shiftDetail(new Date(2027,0,18)),{code:'c1',shortLabel:'1직',aStatus:'A조 주간',bStatus:'B조 야간',label:'1직 A조 주간 / B조 야간'});
  assert.deepEqual(f.shiftDetail(new Date(2027,0,25)),{code:'c3',shortLabel:'3직',aStatus:'A조 야간',bStatus:'B조 주간',label:'3직 A조 야간 / B조 주간'});
  // C2 (2직 start): 2직 -> 1직 -> 3직 -> 2직
  e('team').value='C2';await e('team').onchange();
  assert.deepEqual(f.shiftDetail(new Date(2027,0,4)),{code:'c2',shortLabel:'2직',aStatus:'A조 주간',bStatus:'B조 야간',label:'2직 A조 주간 / B조 야간'});
  assert.deepEqual(f.shiftDetail(new Date(2027,0,11)),{code:'c1',shortLabel:'1직',aStatus:'A조 야간',bStatus:'B조 주간',label:'1직 A조 야간 / B조 주간'});
  assert.deepEqual(f.shiftDetail(new Date(2027,0,18)),{code:'c3',shortLabel:'3직',aStatus:'A조 주간',bStatus:'B조 야간',label:'3직 A조 주간 / B조 야간'});
  assert.deepEqual(f.shiftDetail(new Date(2027,0,25)),{code:'c2',shortLabel:'2직',aStatus:'A조 야간',bStatus:'B조 주간',label:'2직 A조 야간 / B조 주간'});
  // C1 (1직 start): 1직 -> 3직 -> 2직 -> 1직
  e('team').value='C1';await e('team').onchange();
  assert.deepEqual(f.shiftDetail(new Date(2027,0,4)),{code:'c1',shortLabel:'1직',aStatus:'A조 주간',bStatus:'B조 야간',label:'1직 A조 주간 / B조 야간'});
  assert.deepEqual(f.shiftDetail(new Date(2027,0,11)),{code:'c3',shortLabel:'3직',aStatus:'A조 야간',bStatus:'B조 주간',label:'3직 A조 야간 / B조 주간'});
  assert.deepEqual(f.shiftDetail(new Date(2027,0,18)),{code:'c2',shortLabel:'2직',aStatus:'A조 주간',bStatus:'B조 야간',label:'2직 A조 주간 / B조 야간'});
  assert.deepEqual(f.shiftDetail(new Date(2027,0,25)),{code:'c1',shortLabel:'1직',aStatus:'A조 야간',bStatus:'B조 주간',label:'1직 A조 야간 / B조 주간'});
  assert.equal(f.shiftDetail(new Date(2026,11,31)),null);
  assert.equal(f.shiftDetail(new Date(2027,0,1)),null);
  assert.equal(f.shiftDetail(new Date(2028,0,3)),null);
  // Disabling 3-shift toggle switches C1 back to A
  e('teamCEnabled').checked=false;await e('teamCEnabled').onchange();
  assert.equal(e('team').value,'A');
  assert.equal(f.shift(new Date(2027,0,4)),'day');
});
