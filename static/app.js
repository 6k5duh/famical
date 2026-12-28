import {layoutWeek, lunarLabel, workProgress} from './calendar-layout.mjs';
import {teamCShift, isTeamC, fallbackTeamForDisabled, TEAM_C_CODES, TEAM_C_STORAGE_KEY} from './shift-team-c.mjs';
const $ = id => document.getElementById(id);
let csrf = '', me = null, events = [], lunar = {}, holidays = {}, cursor = new Date(), requestNo = 0, preferenceEpoch = 0, savingPreferences = false, lastRenderSignature = '';
let serverTeamCEnabled = true, teamCEnabled = true;
try { teamCEnabled = localStorage.getItem(TEAM_C_STORAGE_KEY) !== 'false'; } catch {}
const lunarCache = new Map(), holidaysCache = new Map(), eventsMonthCache = new Map();
const key = 'familyCalendar.shift';
let prefs = {on:true, team:'A'};
function teamCActive() { return serverTeamCEnabled && teamCEnabled; }
function syncTeamCControls() {
  const wrap = $('teamCToggleWrap'), toggle = $('teamCEnabled'), select = $('team');
  if (wrap) wrap.hidden = !serverTeamCEnabled;
  if (toggle) toggle.checked = teamCEnabled;
  for (const code of TEAM_C_CODES) {
    const opt = select?.querySelector?.(`option[value="${code}"]`);
    if (opt) { opt.hidden = !teamCActive(); opt.disabled = !teamCActive(); }
  }
}
// The account is authoritative; this mirror is read by the native widgets.
function applyPreferences(u) {
  const allowed = teamCActive() ? ['A','B',...TEAM_C_CODES,'none'] : ['A','B','none'];
  const rawTeam = u.shift_team;
  prefs={on:!!u.shift_on,team:allowed.includes(rawTeam)?rawTeam:(isTeamC(rawTeam)?fallbackTeamForDisabled(rawTeam):'A')};
  $('shiftOn').checked=prefs.on; $('team').value=prefs.team;
  syncTeamCControls();
  try { localStorage.setItem(key,JSON.stringify(prefs)); } catch {}
}
$('shiftOn').checked = prefs.on;
$('team').value = prefs.team;
syncTeamCControls();
const iso = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
async function api(path, method='GET', body) {
  const r = await fetch('/api/'+path, {method, credentials:'same-origin',
    headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},
    ...(body ? {body:JSON.stringify(body)} : {})});
  const d = await r.json();
  if (!r.ok) {
    if (r.status===401 && path!=='login') { me=null; show(); }
    throw Error(d.error || '요청에 실패했습니다.');
  }
  return d;
}
function cachedStaticMonth(cache, endpoint, month) {
  if (!cache.has(month)) {
    const req = api(`${endpoint}?month=${month}`).catch(err => {
      cache.delete(month);
      throw err;
    });
    cache.set(month, req);
  }
  return cache.get(month);
}
async function fetchEventsMonth(month) {
  const cached = eventsMonthCache.get(month);
  const headers = {'Content-Type':'application/json','X-CSRF-Token':csrf};
  if (cached?.etag) headers['If-None-Match'] = cached.etag;
  const r = await fetch('/api/events?month='+month, {method:'GET', credentials:'same-origin', headers});
  if (r.status === 304 && cached) return cached.data;
  const d = await r.json();
  if (!r.ok) {
    if (r.status===401) { me=null; show(); }
    throw Error(d.error || '요청에 실패했습니다.');
  }
  const etag = r.headers?.get?.('etag') || '';
  if (etag) eventsMonthCache.set(month, {etag, data: d});
  return d;
}
function say(s) { $('message').textContent=s; }
function show() {
  $('membersButton').hidden=!me?.admin;
  $('login').hidden=!!me; $('calendar').hidden=!me;
  $('who').textContent=me ? `${me.name} 님` : '';
  if (!me) {
    events=[]; lastRenderSignature=''; eventsMonthCache.clear(); $('grid').replaceChildren();
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  }
}
async function boot() {
  try { const d=await api('me'); csrf=d.csrf; me=d.user; if(typeof d.team_c_enabled==='boolean') serverTeamCEnabled=d.team_c_enabled; syncTeamCControls(); if(me) applyPreferences(me); show(); if(me) await load(); }
  catch(e) { say(e.message); }
}
async function load() {
  if (!me) return;
  const n=++requestNo, epoch=preferenceEpoch;
  const year=cursor.getFullYear(), month=cursor.getMonth();
  const first=new Date(year,month,1), last=new Date(year,month+1,0);
  const gridStart=new Date(year,month,1-first.getDay());
  const gridEnd=new Date(year,month,last.getDate()+6-last.getDay());
  const months=[...new Set([gridStart,first,gridEnd].map(day=>iso(day).slice(0,7)))]
    .filter(value=>/^(19|20)\d{2}-/.test(value));
  try {
    const [pages,account]=await Promise.all([
      Promise.all(months.map(value=>Promise.all([
        fetchEventsMonth(value),
        cachedStaticMonth(lunarCache,'lunar',value),
        cachedStaticMonth(holidaysCache,'holidays',value)
      ]))),
      api('me')
    ]);
    if (n!==requestNo || !me) return;
    if(!account.user){me=null;show();return;}
    if(account.user.id!==me.id){me=null;show();await boot();return;}
    if(typeof account.team_c_enabled==='boolean') serverTeamCEnabled=account.team_c_enabled;
    if(epoch===preferenceEpoch&&!savingPreferences){me=account.user;applyPreferences(me);}
    // A range crossing a month boundary is returned by both monthly requests.
    events=[...new Map(pages.flatMap(page=>page[0]).map(event=>
      [JSON.stringify([event.id,event.day,event.end_day]),event])).values()];
    lunar=Object.assign({},...pages.map(page=>page[1]));
    holidays=Object.assign({},...pages.map(page=>page[2]));
    render();
    $('sync').textContent=''; say('');
  } catch(e) { say(e.message); }
}
function shiftDetail(d) {
  if (!prefs.on || d.getDay()===0) return null;
  if (isTeamC(prefs.team)) {
    if (!teamCActive()) return null;
    return teamCShift(d, prefs.team);
  }
  if (prefs.team==='none') return {code:'day', label:'주간'};
  const weeks=Math.floor((Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())-Date.UTC(2026,10,16))/604800000);
  const aNight=((weeks%2)+2)%2===0;
  const isNight = prefs.team==='A' ? aNight : !aNight;
  return isNight ? {code:'night', label:'야간'} : {code:'day', label:'주간'};
}
function shift(d) {
  return shiftDetail(d)?.code || '';
}
function render() {
  const grid=$('grid');
  const y=cursor.getFullYear(), m=cursor.getMonth(), offset=new Date(y,m,1).getDay(), last=new Date(y,m+1,0).getDate();
  const todayIso=iso(new Date());
  const currentMonthPrefix=`${y}-${String(m+1).padStart(2,'0')}`;
  const eventView=$('eventView').value || 'all';
  const category = $('categoryView').value || 'all';
  const rowHeight = desktopEntry ? Math.floor(grid.clientHeight / Math.ceil((offset + last) / 7)) : 0;
  const finePointer = typeof matchMedia === 'function' ? matchMedia('(pointer: fine)').matches : true;
  const narrowDesktop = desktopEntry && typeof matchMedia === 'function' && matchMedia('(max-width: 760px)').matches;
  const cActive = teamCActive();
  const renderSignature = JSON.stringify([
    y, m, todayIso, eventView, category, prefs.on, prefs.team, cActive, savingPreferences,
    rowHeight, narrowDesktop, me?.id, events, lunar, holidays
  ]);
  if (renderSignature === lastRenderSignature) return;
  lastRenderSignature = renderSignature;

  $('monthTitle').textContent=`${y}년 ${m+1}월`;
  $('legend').hidden=!prefs.on;
  if ($('legendAB')) $('legendAB').hidden = isTeamC(prefs.team) && cActive;
  if ($('legendC')) $('legendC').hidden = !(isTeamC(prefs.team) && cActive);
  $('team').disabled=savingPreferences||!prefs.on;
  if ($('teamCEnabled')) $('teamCEnabled').disabled = savingPreferences;
  const visible = events.filter(event =>
    ((event.category !== 'personal' && eventView !== 'mine') || event.owner === me.id) &&
    (category === 'all' || event.category === category)
  );
  const headerHeight = narrowDesktop ? 54 : 42;
  if (desktopEntry) grid.classList.toggle('compact-weeks', rowHeight < 62);
  const weeks = [];
  for (let base=0; base<offset+last; base+=7) {
    const dates=Array.from({length:7},(_,col)=>iso(new Date(y,m,base+col-offset+1)));
    const segments=layoutWeek(visible,dates);
    const totalLanes=segments.length ? Math.max(...segments.map(s=>s.lane))+1 : 0;
    const maxLanes = Math.max(0, Math.floor((rowHeight - headerHeight) / 24));
    const overflow = desktopEntry && totalLanes > maxLanes;
    const lanes = desktopEntry ? Math.min(totalLanes, Math.max(0, Math.floor((rowHeight - headerHeight - (overflow ? 18 : 0)) / 24))) : totalLanes;
    const week=document.createElement('div'); week.className='calendar-week';
    week.style.gridTemplateRows=`minmax(42px,auto) ${lanes ? `repeat(${lanes}, 30px) ` : ''}minmax(28px, 1fr)`;
    if (desktopEntry) {
      week.style.gridTemplateRows = 'minmax(0,1fr)' + (lanes ? ` repeat(${lanes},24px)` : '') + (overflow ? ' 18px' : '');
    }
    for(let col=0; col<7; col++) {
      const stamp=dates[col], cell=document.createElement('div'); cell.className='cell';
      cell.style.gridColumn=String(col+1); cell.style.gridRow=desktopEntry ? '1 / -1' : `1 / span ${lanes+2}`;
      const d=new Date(y,m,base+col-offset+1), day=d.getDate(), info=shiftDetail(d), s=info?.code||'';
      const outsideMonth=d.getMonth()!==m || d.getFullYear()!==y;
      cell.setAttribute('data-date',stamp);
      if(outsideMonth) cell.classList.add('outside-month');
      if(col===6) cell.classList.add('saturday');
      if(col===0) cell.classList.add('weekend'); if(s) cell.classList.add(s);
      if(stamp===todayIso) cell.classList.add('today');
      const heading=document.createElement('div'); heading.className='date-heading';
      const num=document.createElement('span'); num.className='date'; num.textContent=day; heading.append(num);
      if(info) {
        const tag=document.createElement('span');
        tag.className='shift';
        if(info.aStatus && info.bStatus) {
          tag.classList.add('shift-c');
          const main=document.createElement('span');
          main.className='shift-c-main';
          main.textContent=info.shortLabel;
          const teams=document.createElement('span');
          teams.className='shift-c-teams';
          const lineA=document.createElement('span');
          lineA.textContent=info.aStatus;
          const lineB=document.createElement('span');
          lineB.textContent=info.bStatus;
          teams.append(lineA, lineB);
          tag.append(main, teams);
        } else {
          tag.textContent=info.label;
        }
        heading.append(tag);
      }
      const detail=document.createElement('div');
      detail.className='day-detail';
      detail.append(heading);
      const meta=document.createElement('div'); meta.className='date-meta';
      heading.append(meta);
      const reason=holidays[stamp];
      if(reason) {
        cell.classList.add('holiday');
        const label=document.createElement('small');
        label.className='holiday-reason';
        label.textContent=reason;
        label.title=reason;
        meta.append(label);
      }
      if(lunar[stamp]) {
        const moon=document.createElement('small');
        moon.className='lunar';
        moon.textContent=lunarLabel(lunar[stamp]);
        meta.prepend(moon);
      }
      cell.append(detail);
      cell.tabIndex=0; cell.setAttribute('role','button');
      cell.setAttribute('aria-label',[`${d.getFullYear()}년 ${d.getMonth()+1}월 ${day}일`,reason,info?.label,'일정 추가'].filter(Boolean).join(' '));
      cell.onclick=e=>{if(e.target.closest('.date-heading') || !finePointer) edit({day:stamp});};
      cell.ondblclick=()=>{if(!$('editor').open) edit({day:stamp}, true);};
      cell.onkeydown=e=>{if(e.target===cell&&(e.key==='Enter'||e.key===' ')){e.preventDefault();edit({day:stamp});}};
      week.append(cell);
      if (overflow) {
        const inDay = segments.filter(item => item.startColumn <= col && col <= item.endColumn);
        const hiddenCount = inDay.filter(item => item.lane >= lanes).length;
        if (hiddenCount) {
          const more = document.createElement('button');
          more.className = 'day-overflow' + (outsideMonth ? ' outside-month' : '');
          more.style.gridColumn = String(col + 1);
          more.style.gridRow = '-2 / -1';
          more.textContent = '+' + hiddenCount + '개';
          more.setAttribute('aria-label', stamp + ' 일정 모두 보기');
          more.onclick = () => showAgenda(stamp, inDay.map(item => item.event), reason);
          week.append(more);
        }
      }
    }
    for(const segment of segments) {
      if (segment.lane >= lanes) continue;
      const ev=segment.event, b=document.createElement('button');
      b.className=`event-bar color-${ev.color}${segment.continuesBefore?' continues-before':''}${segment.continuesAfter?' continues-after':''}`;
      b.style.gridColumn=`${segment.startColumn+1} / ${segment.endColumn+2}`;
      b.style.gridRow=String(segment.lane+2);
      const spanDates=dates.slice(segment.startColumn,segment.endColumn+1);
      const currentColumns=spanDates.map(date=>date.slice(0,7)===currentMonthPrefix);
      const firstCurrent=currentColumns.indexOf(true), lastCurrent=currentColumns.lastIndexOf(true);
      if(firstCurrent<0) b.classList.add('outside-month');
      else if(firstCurrent>0 || lastCurrent<spanDates.length-1) {
        const start=100*firstCurrent/spanDates.length, end=100*(lastCurrent+1)/spanDates.length;
        b.style.maskImage=`linear-gradient(to right, #0009 0% ${start}%, #000 ${start}% ${end}%, #0009 ${end}% 100%)`;
      }
      const categoryLabel = categoryLabels[ev.category] || '가족';
      const label = document.createElement('span');
      const prefix = document.createElement('span');
      prefix.className = 'event-prefix';
      prefix.textContent = `${ev.visibility === 'private' ? '🔒 ' : ''}[${categoryLabel}] `;
      label.append(prefix, [ev.clock, ev.title].filter(Boolean).join(' ') + (ev.annual ? ' ↻' : ''));
      b.append(label);
      if (segment.progress) {
        b.classList.add('work-range');
        label.className = 'work-range-title';
        const count = document.createElement('span');
        count.className = 'work-progress';
        count.textContent = segment.progress;
        b.append(count);
      } else {
        if (segment.continuesBefore) b.prepend('‹ ');
        if (segment.continuesAfter) b.append(' ›');
      }
      b.title=`${categoryLabel} · ${ev.title}${segment.progress ? ' ' + segment.progress : ''} · ${ev.occurrence_start || ev.day} ~ ${ev.occurrence_end || ev.end_day} · ${ev.author}${ev.visibility==='private'?' · 나에게만':''}`;
      b.setAttribute('aria-label',b.title); b.onclick=()=>edit(ev); week.append(b);
    }
    weeks.push(week);
  }
  grid.replaceChildren(...weeks);
}
function showAgenda(day, items, reason) {
  const dialog = $('dayAgenda');
  $('agendaDate').textContent = [day, reason].filter(Boolean).join(' · ');
  const list = $('agendaList');
  list.replaceChildren();
  for (const item of items) {
    const row = document.createElement('button');
    row.textContent = [item.clock, item.title, workProgress(item, day)].filter(Boolean).join(' ');
    row.onclick = () => { dialog.close(); edit(item); };
    list.append(row);
  }
  $('agendaAdd').onclick = () => { dialog.close(); edit({day}); };
  dialog.showModal();
}
function dateHelp() {
  const moon=$('calendarType').value==='lunar'; $('leapLabel').hidden=!moon;
  $('dateHelp').textContent=moon
    ? '음력 날짜는 숫자 8자리로 입력할 수 있습니다 (1900~2050년). 윤달 여부는 두 날짜에 함께 적용됩니다. 반복 시 날짜가 없는 해는 건너뜁니다.'
    : '양력 날짜는 숫자 8자리로 입력할 수 있습니다. 종료일까지 포함하며 최대 366일입니다. 매년 반복 시 2월 29일은 윤년에만 표시됩니다.';
}
const categoryLabels = {family: '가족', work: '회사', personal: '개인'};
const desktopEntry = document.documentElement?.classList.contains('desktop') === true;
function edit(ev, quickRequest = false) {
  const quick = (desktopEntry || quickRequest) && !ev.id;
  const f=$('eventForm'); f.reset(); $('editorError').textContent='';
  for(const field of ['id','title','day','clock','note']) f.elements[field].value=ev[field]||'';
  f.elements.day.value=ev.source_day||ev.day||'';
  f.elements.end_day.value=ev.source_end_day||ev.end_day||'';
  f.elements.calendar_type.value=ev.calendar_type||'solar'; f.elements.color.value=ev.color||'sage';
  f.elements.category.value = ev.category || ($('categoryView').value === 'personal' ? 'personal' : quick || $('categoryView').value === 'work' ? 'work' : 'family');
  f.elements.visibility.value=ev.visibility || (quick ? 'private' : 'shared');
  f.elements.annual.checked=!!ev.annual; f.elements.leap.checked=!!ev.leap; dateHelp();
  const allowed=!ev.sync_readonly&&(!ev.id||me.admin||ev.owner===me.id);
  for(const field of ['title','day','end_day','clock','note','calendar_type','category','annual','leap']) f.elements[field].disabled=!allowed;
  for(const radio of f.querySelectorAll('[name=visibility],[name=color]')) radio.disabled=!allowed;
  const personalOption = f.elements.category.querySelector('[value=personal]');
  personalOption.disabled = !!ev.id && ev.owner !== me.id;
  f.elements.category.onchange = () => {
    const personal = f.elements.category.value === 'personal';
    if (personal) f.elements.visibility.value = 'private';
    f.querySelector('[name=visibility][value=shared]').disabled = !allowed || personal;
  };
  f.elements.category.onchange();
  $('save').hidden=!allowed; $('remove').hidden=!ev.id||!allowed;
  $('author').textContent=ev.author?`작성: ${ev.author}${ev.sync_readonly?' · 반복 일정은 원본 휴대전화에서 수정':allowed?'':' · 조회만 가능'}`:'';
  {
    $('quickEntry').hidden = !quick;
    $('quickDetail').hidden = !quick;
    $('quickLines').disabled = !quick;
    $('quickLines').required = quick;
    $('quickLines').setCustomValidity('');
    $('quickSave').hidden = !quick;
    $('eventDetails').hidden = quick;
    $('eventTitleLabel').hidden = quick;
    $('editTitle').hidden = quick;
    if (quick) {
      const [year, month, day] = ev.day.split('-').map(Number);
      $('quickDate').textContent = new Date(year, month - 1, day).toLocaleDateString('ko-KR',
        { year:'numeric', month:'long', day:'numeric', weekday:'short' });
      f.elements.title.disabled = true;
      $('author').textContent = '';
      $('save').hidden = true;
    }
  }
  $('editor').showModal();
  if (quick) $('quickLines').focus();
}
$('loginForm').onsubmit = async event => {
  event.preventDefault();
  const form = event.target;
  try {
    // The browser may have resumed a login page after its previous cookie expired.
    csrf = (await api('me')).csrf;
    await api('login', 'POST', {
      username: form.elements.username.value,
      password: form.elements.password.value,
      remember: form.elements.remember.checked
    });
    form.reset();
    say('');
    await boot();
  } catch (error) {
    say(error.message);
  }
};
$('logout').onclick=async()=>{try{await api('logout','POST');await boot();}catch(e){say(e.message);}};
$('eventForm').oninput = ({target}) => {
  if (target.name !== 'day' && target.name !== 'end_day') return;
  const value = target.value;
  if (!/^\d{4}-?\d{2}-?\d{2}$/.test(value)) return;
  const digits = value.replaceAll('-', '');
  const formatted = digits.slice(0,4) + '-' + digits.slice(4,6) + '-' + digits.slice(6);
  if (value === formatted) return;
  const before = value.slice(0,target.selectionStart).replaceAll('-', '').length;
  target.value = formatted;
  const caret = before + Number(before > 4) + Number(before > 6);
  target.setSelectionRange(caret, caret);
};
if (desktopEntry) {
  const options = $('desktopOptions');
  $('optionFields').append(document.querySelector('#calendar .settings'), document.querySelector('#calendar .footer'));
  $('calendarOptions').onclick = () => options.showModal();
  $('optionsClose').onclick = () => options.close();
  $('agendaClose').onclick = () => $('dayAgenda').close();
  $('logout').addEventListener('click', () => options.close());
  let frame;
  new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => { if (me) render(); });
  }).observe($('grid'));
}
{
  $('eventForm').elements.day.addEventListener('change', event => {
    if (!$('quickEntry').hidden) $('quickDate').textContent = event.target.value;
  });
  $('quickDetail').onclick = () => {
    $('eventDetails').hidden = false;
    $('quickDetail').hidden = true;
    $('quickSave').hidden = true;
    $('save').hidden = false;
    $('eventForm').elements.category.focus();
  };
  $('quickLines').oninput = () => $('quickLines').setCustomValidity('');
}

$('eventForm').onsubmit=async e=>{
  e.preventDefault(); const d=Object.fromEntries(new FormData(e.target));
  d.annual=e.target.elements.annual.checked; d.leap=d.calendar_type==='lunar'&&e.target.elements.leap.checked;
  if ($('save').disabled) return;
  if (!$('quickEntry').hidden && !d.id) {
    const lines = $('quickLines');
    const entries = [];
    for (const raw of lines.value.split('\n').map(value => value.trim()).filter(Boolean)) {
      const line = raw.replace(/^\d+[.)]\s+/, '');
      const time = /^([01]?\d|2[0-3]):([0-5]\d)(?:\s+|$)/.exec(line);
      const title = time ? line.slice(time[0].length).trim() : line;
      if (!title || Array.from(title).length > 100) {
        lines.setCustomValidity('각 줄에 1~100자의 일정 제목을 입력해 주세요.');
        lines.reportValidity();
        return;
      }
      entries.push({title, clock: d.clock || (time ? time[1].padStart(2,'0') + ':' + time[2] : '')});
    }
    if (!entries.length || entries.length > 50) {
      lines.setCustomValidity('한 번에 1~50개의 일정을 입력해 주세요.');
      lines.reportValidity();
      return;
    }
    d.entries = entries;
    $('quickSave').disabled = true;
  }
  $('save').disabled=true;
  try {
    await api('events'+(d.id?'/'+d.id:''),d.id?'PUT':'POST',d);
    $('editor').close();
    await load();
    if (d.entries) {
      const category = categoryLabels[d.category] || '가족';
      const filter = $('categoryView').value;
      const hidden = filter !== 'all' && filter !== d.category;
      say(category + ' 일정 ' + d.entries.length + '개를 저장했습니다.' +
        (hidden ? ' 일정 구분을 ' + category + '로 바꾸면 보입니다.' : ''));
    }
  }
  catch(e){$('editorError').textContent=e.message;} finally{$('save').disabled=false;$('quickSave').disabled=false;}
};
$('remove').onclick=async()=>{if(!confirm('이 일정 전체를 삭제할까요?'))return;try{await api('events/'+$('eventForm').elements.id.value,'DELETE');$('editor').close();await load();}catch(e){$('editorError').textContent=e.message;}};
$('close').onclick=()=>$('editor').close(); $('add').onclick=()=>edit({day:iso(new Date())});
$('calendarType').onchange=dateHelp; $('eventView').onchange=render; $('categoryView').onchange=render;
$('prev').onclick=()=>{if(cursor.getFullYear()===1900&&cursor.getMonth()===0)return;cursor=new Date(cursor.getFullYear(),cursor.getMonth()-1,1);load();};
$('next').onclick=()=>{if(cursor.getFullYear()===2099&&cursor.getMonth()===11)return;cursor=new Date(cursor.getFullYear(),cursor.getMonth()+1,1);load();};
$('today').onclick=()=>{cursor=new Date();load();}; $('refresh').onclick=load;
for(const id of ['shiftOn','team']) $(id).onchange=async()=>{
  const previous={...prefs}, uid=me.id; ++preferenceEpoch;savingPreferences=true; $('shiftOn').disabled=true; $('team').disabled=true;
  try { const d=await api('preferences','PUT',{shift_team:$('team').value,shift_on:$('shiftOn').checked});
    if(me?.id===uid){me=d.user;applyPreferences(me);say('교대 설정을 계정에 저장했습니다.');}
  } catch(e) {if(me?.id===uid){applyPreferences({shift_team:previous.team,shift_on:previous.on});say(e.message);}}
  finally {savingPreferences=false;$('shiftOn').disabled=false;if(me)render();}
};
if ($('teamCEnabled')) $('teamCEnabled').onchange = async () => {
  teamCEnabled = $('teamCEnabled').checked;
  try { localStorage.setItem(TEAM_C_STORAGE_KEY, String(teamCEnabled)); } catch {}
  syncTeamCControls();
  if (!teamCEnabled && isTeamC(prefs.team)) {
    $('team').value = fallbackTeamForDisabled(prefs.team);
    await $('team').onchange();
    return;
  }
  if (me) render();
};
$('passwordButton').onclick=()=>{$('passwordForm').reset();$('passwordError').textContent='';$('passwordDialog').showModal();};
$('passwordClose').onclick=()=>$('passwordDialog').close();
$('passwordForm').onsubmit=async e=>{e.preventDefault();try{await api('password','POST',Object.fromEntries(new FormData(e.target)));$('passwordDialog').close();await boot();say('비밀번호를 변경했습니다. 다시 로그인해 주세요.');}catch(e){$('passwordError').textContent=e.message;}};
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&me)load();});
setInterval(()=>{if(!document.hidden&&me&&!$('editor').open)load();},30000);
if('serviceWorker'in navigator) navigator.serviceWorker.register('/sw.js').catch(()=>{});
boot();

async function loadMembers() {
  const rows=await api('users');
  $('membersList').replaceChildren();
  for(const u of rows) {
    const item=document.createElement('p');
    item.textContent=`${u.name} (${u.username}) · ${u.admin?'관리자':'가족'}`;
    $('membersList').append(item);
  }
}
$('membersButton').onclick=async()=>{
  $('memberForm').reset(); $('memberError').textContent='';
  try{await loadMembers();$('membersDialog').showModal();}catch(e){say(e.message);}
};
$('membersClose').onclick=()=>$('membersDialog').close();
$('memberForm').onsubmit=async e=>{
  e.preventDefault();$('memberSave').disabled=true;
  const d=Object.fromEntries(new FormData(e.target));d.admin=e.target.elements.admin.checked;
  try{await api('users','POST',d);e.target.reset();$('memberError').textContent='계정을 추가했습니다.';await loadMembers();}
  catch(e){$('memberError').textContent=e.message;}finally{$('memberSave').disabled=false;}
};
