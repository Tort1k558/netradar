const API = 'https://api.globalping.io/v1/measurements';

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

async function request(url, signal, body) {
  const response = await fetch(url, {
    signal, credentials:'omit', referrerPolicy:'no-referrer',
    ...(body && {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)})
  });
  if (response.status === 429) throw new CheckError('Лимит Globalping исчерпан. Попробуйте позже.');
  if (response.status === 400 || response.status === 422)
    throw new CheckError('Globalping отклонил запрос. Проверьте домен.');
  if (!response.ok) throw new CheckError('Сервис проверки временно недоступен.');
  return response.json();
}

export async function checkSite(domain) {
  const signal = AbortSignal.timeout(45000);
  const points = await request('./points.json', signal);
  const job = await request(API, signal, {
    type:'http', target:domain,
    locations:points.map(([city,asn]) => ({country:'RU',city,asn,limit:1})),
    measurementOptions:{protocol:'HTTPS',request:{method:'HEAD'}}
  });
  if (!job.id) throw new CheckError('Не удалось запустить проверку.');
  for (const delay of [2000,3000,4000,5000,6000,8000,9000]) {
    await new Promise(resolve => setTimeout(resolve,delay));
    const data = await request(API+'/'+encodeURIComponent(job.id),signal);
    if (data.status !== 'finished') continue;
    const rows = data.results.filter(item => item.probe.country === 'RU').map(({probe,result}) =>
      [probe.city,probe.asn,probe.network,status(result),result.timings?.total]);
    if (!rows.length) throw new CheckError('Нет результатов из российских сетей.');
    return {rows,total:points.length};
  }
  throw new CheckError('Globalping не успел завершить проверку. Повторите позже.');
}
