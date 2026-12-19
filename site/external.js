const providers = [
  {
    name:'IsDownAPI', home:'https://isdownapi.com/',
    path:'api/check?domain=',
    read:d=>[d.success ? d.status : null,d.http_code,Date.parse(d.checked_at)]
  },
  {
    name:'IsThePageDown', home:'https://isthepagedown.com/',
    path:'check?url=',
    read:d=>[typeof d.up==='boolean' ? (d.up?'up':'down') : null,d.status,Date.parse(d.timestamp)]
  },
  {
    name:'WebsiteDownOrNot', home:'https://websitedownornot.com/',
    path:'check.php?host=',
    read:d=>[d.verdict,null,d.ts]
  },
  {
    name:'I Think It’s Down', home:'https://ithinkitsdown.com/',
    path:'api/v1/status/', saved:true,
    read:d=>[d.status,d.httpStatus,d.checkedAt]
  }
];

async function request(provider,domain) {
  const {name,home,path,read,saved}=provider;
  const key='netradar:cooldown:'+name;
  try {
    const until=Number(localStorage.getItem(key));
    if (until>Date.now()) return 'Лимит · ещё '+Math.ceil((until-Date.now())/60000)+' мин';
    const response=await fetch(home+path+encodeURIComponent(domain),{
      headers:{Accept:'application/json'},credentials:'omit',
      referrerPolicy:'no-referrer',signal:AbortSignal.timeout(12000)
    });
    if (response.status===429) {
      const retry=response.headers.get('Retry-After');
      const wait=Number(retry)*1000 || Date.parse(retry)-Date.now() || 3600000;
      localStorage.setItem(key,String(Date.now()+Math.max(60000,wait)));
      return 'Лимит запросов';
    }
    if (!response.ok) return 'Нет данных';
    const data=await response.json();
    const [status,code,time]=read(data);
    if (!Number.isFinite(time)) return 'Нет данных';
    if (data.stale || Math.abs(Date.now()-time)>900000) return 'Устаревший ответ';
    const label={up:'Доступен',down:'Недоступен',blocked:'Запрос отклонён'}[status];
    if (!label) return 'Нет данных';
    return label+(Number.isInteger(code)?' · '+code:'')+(saved?' · из архива':'');
  } catch { return 'Нет данных'; }
}

export function externalChecks(domain) {
  return Promise.all(providers.map(p=>request(p,domain)));
}

export function renderExternal(container,answers) {
  container.replaceChildren();
  if (!answers) return;
  for (const [index,p] of providers.entries()) {
    const item=document.createElement('div');
    const link=document.createElement('a');
    link.href=p.home;
    link.textContent=p.name+' ↗';
    link.target='_blank';
    link.rel='noopener noreferrer';
    const status=document.createElement('div');
    status.textContent=answers[index] || 'Нет данных';
    item.append(link,status);
    container.append(item);
  }
}
