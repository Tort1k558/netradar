const $ = selector => document.querySelector(selector);
const order = {bad:0,warn:1,none:2,ok:3};
const states = {
  investigating:'Идёт проверка',identified:'Причина найдена',monitoring:'Наблюдение',
  degraded:'Есть нарушения',active:'Инцидент',in_progress:'В работе'
};
const localDate = seconds => new Date(seconds*1000).toLocaleString('ru-RU',{
  timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'
});
const fresh = ts => ts && Date.now()/1000-ts < 3600;
const el = (tag,text,cls) => {
  const node=document.createElement(tag);
  node.textContent=text;
  if (cls) node.className=cls;
  return node;
};

function official(name,report) {
  const issues=report.issues || [];
  const missing=report.error || !fresh(report.ts);
  const monitoring=issues.every(i=>i.status==='monitoring');
  return {
    name,url:report.url,ts:report.ts,regional:false,
    color:missing?'none':issues.length?'warn':'ok',
    label:missing?'Нет данных':!issues.length?'Без инцидентов':monitoring?'Наблюдение':'Инцидент',
    lines:missing?['Свежая сводка недоступна.']:issues.length?issues.map(i=>{
      const start=Date.parse(i.start);
      return {text:i.title,note:(states[i.status] || 'Инцидент')+
        (Number.isFinite(start)?' · с '+localDate(start/1000)+' МСК':'')};
    }):['Нет открытых инцидентов в официальной сводке.']
  };
}

function regional(name,site,ts,planned,cities) {
  const rows=site.rows.filter(row=>row[3]!=='Unknown');
  const fails=rows.filter(([, , ,code])=>typeof code!=='number' || code>=500);
  const rejected=rows.filter(r=>r[3]>=400 && r[3]<500).length;
  const missing=!fresh(ts) || !rows.length;
  const networks=new Set(fails.map(r=>r[1])).size;
  const color=missing?'none':networks>=2?'bad':fails.length||rejected?'warn':'ok';
  const label=missing?'Нет данных':fails.length?'Ошибки: '+fails.length+'/'+rows.length:
    rejected?'Ответ 4xx':'Есть ответ';
  const lines=missing?['Свежих измерений нет.']:[{
    text:rows.map(([city,,,code])=>(cities[city]||city)+' · '+code).join('   /   '),
    note:'Замеры: '+rows.length+' из '+planned+' · '+site.domain+
      (rejected?' · 4xx может означать фильтрацию запроса':'')
  }];
  const url=site.id?'https://api.globalping.io/v1/measurements/'+encodeURIComponent(site.id):'https://globalping.io/';
  return {name,url,ts,regional:true,color,label,lines};
}

function article(row) {
  const item=document.createElement('article');
  const left=document.createElement('div');
  const link=el('a',row.name+' ↗');
  const url=new URL(row.url);
  if (url.protocol==='https:') link.href=url.href;
  link.target='_blank';
  link.rel='noopener noreferrer';
  left.append(link,el('small',(row.regional?'Globalping':'Официально')+
    (row.ts?' · '+localDate(row.ts).slice(-5):'')));
  const body=document.createElement('div');
  const append=(container,line)=>{
    const text=el('div',line.text || line);
    if (line.note) text.append(el('small',line.note));
    container.append(text);
  };
  append(body,row.lines[0]);
  if (row.lines.length>1) {
    const details=document.createElement('details');
    details.append(el('summary','Ещё '+(row.lines.length-1)));
    row.lines.slice(1).forEach(line=>append(details,line));
    body.append(details);
  }
  item.append(left,body,el('span',row.label,'status '+row.color));
  return item;
}

let rows=[],filter='issues',expanded=false;
function render() {
  const query=$('#find').value.trim().toLowerCase();
  const signals=rows.filter(r=>r.color==='bad'||r.color==='warn' && (!r.regional||r.label!=='Ответ 4xx'));
  const regionalRows=rows.filter(r=>r.regional);
  const options={issues:signals,ru:regionalRows,all:rows};
  const labels={issues:'Сигналы',ru:'Из России',all:'Все'};
  for (const button of $('#tabs').children) {
    const key=button.dataset.filter;
    button.textContent=labels[key]+' '+options[key].length;
    button.setAttribute('aria-pressed',String(filter===key));
  }
  const visible=options[filter].filter(r=>(r.name+' '+r.url+' '+(r.lines[0].note||'')).toLowerCase().includes(query));
  const limit=filter==='issues'?4:8;
  const content=(expanded?visible:visible.slice(0,limit)).map(article);
  const unknown=rows.filter(r=>r.color==='none').length;
  if (!content.length) content.push(el('div',query?'По запросу ничего не найдено.':
    !rows.length || unknown===rows.length?'Нет свежих данных.':'Сигналов в доступных источниках нет.','empty'));
  $('#events').replaceChildren(...content);
  $('#more').hidden=visible.length<=limit;
  $('#more').textContent=expanded?'Свернуть':'Показать ещё '+(visible.length-limit);
  $('#coverage').textContent='Официальные сводки: '+(rows.length-regionalRows.length)+' · проверки из РФ: '+regionalRows.length+
    ' · без данных: '+unknown+'. Время МСК. Ошибки из отдельных сетей не означают глобальный сбой.';
}

export async function loadOutages(latest,cities) {
  try {
    const response=await fetch('outages.json',{cache:'no-store'});
    if (!response.ok) throw Error();
    const data=await response.json();
    rows=Object.entries(data.pages).map(([name,value])=>official(name,value));
    for (const [name,site] of Object.entries(data.regional.sites||{})) {
      rows.push(regional(name,site,data.regional.error?0:data.regional.ts,3,cities));
    }
    const names={'ya.ru':'Яндекс','vk.com':'ВКонтакте','github.com':'GitHub'};
    for (const [domain,site] of Object.entries(latest?.sites||{})) {
      if (domain!=='example.com') rows.push(regional(names[domain]||domain,{...site,domain},latest.ts,latest.total,cities));
    }
    rows.sort((a,b)=>order[a.color]-order[b.color] || Number(b.regional)-Number(a.regional) ||
      a.name.localeCompare(b.name,'ru'));
    $('#stamp').textContent=(fresh(data.ts)?'Сводка · ':'Устарела · ')+localDate(data.ts)+' МСК';
    render();
  } catch {
    rows=[];
    $('#stamp').textContent='Ошибка обновления';
    render();
  }
}
$('#tabs').onclick=e=>{
  if (!e.target.dataset.filter) return;
  filter=e.target.dataset.filter;
  expanded=false;
  render();
};
$('#find').oninput=()=>{
  if ($('#find').value.trim()) filter='all';
  expanded=false;
  render();
};
$('#more').onclick=()=>{expanded=!expanded;render();};
