const picker = document.getElementById('rangePicker');
const form = document.getElementById('eventForm');
const start = form.elements.day, end = form.elements.end_day;
const grid = document.getElementById('rangeGrid');
const message = document.getElementById('rangeMessage');
const accept = document.getElementById('rangeAccept');
const labels = ['년', '월', '일'];
const values = [0, 1, 1], outputs = [], lunarMonths = new Map();
const DAY = 86400000;
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const pad = n => String(n).padStart(2, '0');
const stamp = n => values[0] + '-' + pad(values[1]) + '-' + pad(n);
let ending, lunar, leap, minimum, pendingStart, first, days, loading = false, generation = 0;

async function monthData(y, m) {
  if (!lunar) return {first: Date.UTC(y, m-1, 1), days: new Date(Date.UTC(y, m, 0)).getUTCDate()};
  const key = y + '-' + pad(m) + '&leap=' + Number(leap);
  if (!lunarMonths.has(key)) {
    lunarMonths.set(key, fetch('/api/lunar-picker-month?month=' + key).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      return {first: data.first ? Date.parse(data.first + 'T00:00:00Z') : NaN, days: data.days};
    }).catch(error => { lunarMonths.delete(key); throw error; }));
  }
  return lunarMonths.get(key);
}

function parts(value) {
  return /^\d{4}-?\d{2}-?\d{2}$/.test(value)
    ? [Number(value.slice(0,4)), Number(value.replaceAll('-','').slice(4,6)), Number(value.slice(-2))]
    : null;
}
async function actual(value) {
  const p = parts(value);
  if (!p || p[0]<1900 || p[0]>(lunar?2050:2099) || p[1]<1 || p[1]>12) return NaN;
  const data = await monthData(p[0],p[1]);
  return p[2]>=1 && p[2]<=data.days ? data.first + (p[2]-1)*DAY : NaN;
}
function allowed(time) {
  return Number.isFinite(time) && (!Number.isFinite(minimum) || (time >= minimum && time <= minimum+365*DAY));
}
function status(text) { message.textContent = text; message.hidden = !text; }
function resetGrid() { days=0; first=NaN; grid.replaceChildren(); accept.disabled=true; }
function load(value) {
  const now = new Date();
  const p = parts(value) || [now.getFullYear(), now.getMonth()+1, now.getDate()];
  values[0]=clamp(p[0],1900,lunar?2050:2099); values[1]=clamp(p[1],1,12); values[2]=clamp(p[2],1,31);
  render();
}
async function render() {
  const token = ++generation;
  resetGrid(); status('');
  document.getElementById('rangeTitle').textContent = (ending?'종료일':'시작일') + ' 선택 · ' + (lunar?(leap?'음력 윤달':'음력'):'양력');
  accept.textContent = ending?'완료':'다음';
  values.forEach((v,i)=>outputs[i].textContent=v+labels[i]);
  try {
    const data=await monthData(values[0],values[1]);
    if (token!==generation || !picker.open) return;
    first=data.first; days=data.days;
    if (!days) { status('이 해와 달에는 선택할 날짜가 없습니다.'); return; }
    values[2]=clamp(values[2],1,days);
    outputs[2].textContent=values[2]+labels[2];
    accept.disabled=!allowed(first+(values[2]-1)*DAY);
    const offset=new Date(first).getUTCDay();
    for (let i=0;i<offset;i++) grid.append(document.createElement('span'));
    for (let n=1;n<=days;n++) {
      const b=document.createElement('button');
      b.type='button'; b.textContent=n; b.setAttribute('aria-label',stamp(n));
      b.setAttribute('aria-pressed',String(n===values[2]));
      b.disabled=!allowed(first+(n-1)*DAY);
      b.onclick=()=>choose(n); grid.append(b);
    }
  } catch { if (token===generation) status('달력을 불러오지 못했습니다. 다시 선택하거나 숫자로 입력하세요.'); }
}

async function choose(n) {
  const time=first+(n-1)*DAY;
  if (!days || !allowed(time)) return;
  const value=stamp(n);
  if (ending) {
    if (pendingStart) { start.value=pendingStart; start.dispatchEvent(new Event('change',{bubbles:true})); }
    end.value=value; end.dispatchEvent(new Event('change',{bubbles:true}));
    picker.close();
  } else {
    pendingStart=value; minimum=time; ending=true;
    // Start the end picker on the chosen day unless the existing end is still in range.
    const old=end.value;
    const token=++generation;
    resetGrid(); loading=true;
    try {
      const date=await actual(old);
      if (token===generation && picker.open) {loading=false; load(allowed(date)?old:value); }
    } catch { if (token===generation && picker.open) {loading=false; load(value);} }
  }
}

function step(axis,delta) {
  if (loading || (axis === 2 && !days)) return;
  const max=[lunar?2050:2099,12,days || 1][axis];
  values[axis]=clamp(values[axis]+delta, axis===0?1900:1,max);
  render();
}
labels.forEach((unit,i)=>{
  const wheel=document.createElement('div'); wheel.className='range-wheel';
  const output=document.createElement('output'); outputs.push(output);
  output.tabIndex=0; output.setAttribute('aria-label',unit+' 조절');
  for (const delta of [1,-1]) {
    const b=document.createElement('button'); b.type='button'; b.textContent=delta>0?'▴':'▾';
    b.setAttribute('aria-label',unit+(delta>0?' 증가':' 감소'));
    b.onclick=()=>step(i,delta);
    if (delta<0) wheel.append(output);
    wheel.append(b);
  }
  wheel.addEventListener('wheel',e=>{
    if (!e.deltaY || e.ctrlKey) return;
    e.preventDefault(); step(i,e.deltaY<0?1:-1);
  },{passive:false});
  output.onkeydown=e=>{
    if (!['ArrowUp','ArrowDown'].includes(e.key)) return;
    e.preventDefault(); step(i,e.key==='ArrowUp'?1:-1);
  };
  let lastY=null;
  output.onpointerdown=e=>{lastY=e.clientY; output.setPointerCapture(e.pointerId);};
  output.onpointermove=e=>{
    if (lastY===null) return;
    const delta=Math.trunc((lastY-e.clientY)/16);
    if (delta) {lastY-=delta*16; step(i,delta);}
  };
  output.onlostpointercapture=()=>{lastY=null;};
  document.getElementById('rangeWheels').append(wheel);
});

async function open(input) {
  if (input.disabled || picker.open) return;
  ending=input===end; lunar=form.elements.calendar_type.value==='lunar'; leap=form.elements.leap.checked;
  pendingStart=null; minimum=NaN;
  resetGrid(); status('');
  loading=true;
  document.getElementById('rangeTitle').textContent = (ending?'종료일':'시작일') + ' 선택';
  picker.showModal();
  const token=++generation;
  try {
    const lower=ending?await actual(start.value):NaN;
    if (token!==generation || !picker.open) return;
    minimum=lower;
    const value=input.value;
    const date=await actual(value);
    if (token===generation && picker.open) {loading=false; load(ending && !allowed(date)?start.value:value);}
  } catch { if (token===generation) {loading=false; status('달력을 불러오지 못했습니다. 숫자 입력을 사용할 수 있습니다.');} }
}
for (const input of [start,end]) {
  input.setAttribute('aria-haspopup','dialog');
  input.addEventListener('click',()=>open(input));
  input.addEventListener('keydown',e=>{
    if (e.key==='Enter' || e.key==='F4') {e.preventDefault(); open(input);}
  });
}
accept.onclick=()=>choose(values[2]);
document.getElementById('rangeCancel').onclick=()=>picker.close();
document.getElementById('rangeManual').onclick=()=>{
  if (pendingStart) {
    start.value=pendingStart;
    start.dispatchEvent(new Event('change',{bubbles:true}));
    if (!end.value || end.value < pendingStart) end.value=pendingStart;
  }
  const input=ending?end:start;
  picker.close(); input.focus(); input.select();
};
