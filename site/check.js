const API = 'https://api.globalping.io/v1/measurements';

const resolvers = {
  Google:'https://dns.google/resolve',
  Cloudflare:'https://cloudflare-dns.com/dns-query',
  AliDNS:'https://dns.alidns.com/resolve'
};

export async function compareDns(domain) {
  return Promise.all(Object.entries(resolvers).map(async ([name,url])=>{
    try {
      const response=await fetch(url+'?name='+encodeURIComponent(domain)+'&type=A',{
        headers:{Accept:'application/dns-json'},credentials:'omit',
        referrerPolicy:'no-referrer',signal:AbortSignal.timeout(6000)
      });
      if (response.status===429) return [name,'Лимит'];
      if (!response.ok) throw Error();
      const result=await response.json();
      const answers=Array.isArray(result.Answer)?result.Answer:[];
      const count=answers.filter(r=>r.type===1).length;
      const status={0:count?'A × '+count:'Нет A',2:'SERVFAIL',3:'NXDOMAIN',5:'REFUSED'};
      return [name,status[result.Status] || 'Нет данных'];
    } catch { return [name,'Нет данных']; }
  }));
}

class CheckError extends Error {
  name = 'CheckError';
}

export function publicDomain(value) {
  const raw = value.trim();
  if (!raw || /[\s\\]/.test(raw) || raw.startsWith('/')) return null;
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw);
  } catch { return null; }
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.replace(/\.$/, '');
  const labels = host.split('.');
  if (host.length > 253 || labels.length < 2 ||
      labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      !/^(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(labels.at(-1)) ||
      /(?:^|\.)(?:localhost|local|internal|test|invalid|example|home|lan|arpa|onion)$/.test(host)) return null;
  return host;
}

function status(result) {
  if (result.tls?.authorized === false) return 'TLS';
  if (Number.isInteger(result.statusCode) && result.statusCode > 0) return result.statusCode;
  const message = result.rawOutput ?? '';
  if (/enotfound|eai_again|getaddrinfo|could not resolve/i.test(message)) return 'DNS';
  if (/certificate|ssl|tls/i.test(message)) return 'TLS';
  if (/timeout|timed out/i.test(message)) return 'Timeout';
  if (/econnrefused|econnreset/i.test(message)) return 'TCP';
  return 'Unknown';
}

export class QuotaWait extends Error {
  constructor(seconds) {
    super('Лимит Globalping');
    this.until = Date.now()+1000*Math.max(1,Math.ceil(seconds));
  }
}

async function request(url, signal, body) {
  const response = await fetch(url, {
    signal, credentials:'omit', referrerPolicy:'no-referrer', cache:'no-store',
    ...(body && {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)})
  });
  if (response.status === 429) {
    const retry = response.headers.get('Retry-After');
    const reset = Number(response.headers.get('X-RateLimit-Reset'));
    const seconds = retry && /^\d+$/.test(retry) ? Number(retry) :
      (Date.parse(retry)-Date.now())/1000 || (reset>1e9 ? reset-Date.now()/1000 : reset) || 60;
    throw new QuotaWait(seconds);
  }
  if (response.status === 400 || response.status === 422)
    throw new CheckError('Globalping отклонил запрос. Проверьте домен.');
  if (!response.ok) throw new CheckError('Сервис проверки временно недоступен.');
  return response.json();
}

export async function checkSite(job,save,saveQuota) {
  const signal = AbortSignal.timeout(45000);
  if (!job.measurement) {
    const limits = (await request('https://api.globalping.io/v1/limits',signal)).rateLimit.measurements.create;
    await saveQuota(limits);
    if (limits.remaining < job.size) throw new QuotaWait(limits.reset || 60);
    const points = job.size===10 ? await request('./points.json',signal)
      : (await request('./sources.json',signal)).catalog.data.points.slice(0,job.size);
    if (points.length !== job.size) throw new CheckError('Недостаточно точек для выбранного режима.');
    const {id} = await request(API, signal, {
      type:'http', target:job.domain,
      locations:points.map(([city,asn]) => ({country:'RU',city,asn,limit:1})),
      measurementOptions:{protocol:'HTTPS',request:{method:'HEAD'}}
    });
    if (!id) throw new CheckError('Не удалось запустить проверку.');
    job.measurement = id;
    await save(job);
  }
  for (const delay of [2000,3000,4000,5000,6000,8000,9000]) {
    await new Promise(resolve => setTimeout(resolve,delay));
    const data = await request(API+'/'+encodeURIComponent(job.measurement),signal);
    if (data.status !== 'finished') continue;
    const rows = data.results.filter(item => item.probe.country === 'RU').map(({probe,result}) =>
      [probe.city,probe.asn,probe.network,status(result),result.timings?.total]);
    if (!rows.length) throw new CheckError('Нет результатов из российских сетей.');
    return rows;
  }
  throw new CheckError('Globalping не успел завершить проверку. Повторите позже.');
}
