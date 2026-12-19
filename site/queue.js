import {checkSite, compareDns, publicDomain, QuotaWait} from './check.js';
import {externalChecks} from './external.js';

const KEY = 'netradar:v1';
const read = () => JSON.parse(localStorage.getItem(KEY) || '{"jobs":[],"done":[],"until":0}');
const $ = selector => document.querySelector(selector);
const write = change => navigator.locks.request(KEY, () => {
  const state = read();
  change(state);
  localStorage.setItem(KEY, JSON.stringify(state));
  paint();
});

let busy = false, onResult, lastResult, layout;
const pendingTime = (seconds) => {
  const n = Math.max(1,Math.ceil(seconds));
  return n < 60 ? n+' с' : Math.floor(n/60)+' мин '+n%60+' с';
};

function paint() {
  const {jobs,done,until,quota} = read();
  const wait = Math.max(0,(until-Date.now())/1000);
  const title = $('#queueTitle');
  title.textContent = jobs.length ? 'Очередь в этом браузере · '+jobs.length : '';
  const shape = JSON.stringify([jobs.map(j=>[j.id,j.active]),done.map(j=>j.id)]);
  if (shape !== layout) {
    layout = shape;
    $('#jobs').replaceChildren(...jobs.map(job=>{
      const row = document.createElement('div');
      row.className = 'flex';
      const label = document.createElement('span');
      row.append(label);
      if (!job.active) {
        const cancel = document.createElement('button');
        cancel.textContent = 'Отменить';
        cancel.onclick = () => write(s=>{s.jobs=s.jobs.filter(j=>j.id!==job.id || j.active);});
        row.append(cancel);
      }
      return row;
    }));
    $('#completed').replaceChildren(...done.map(job=>{
      const button = document.createElement('button');
      button.textContent = job.domain+' · '+job.size+(job.error?' · ошибка':'');
      button.onclick = () => show(job);
      return button;
    }));
    if (done.length) {
      const clear = document.createElement('button');
      clear.textContent = 'Очистить';
      clear.onclick = () => write(s=>{
        s.done=[];
        $('#result').hidden=true;
        $('#progress').textContent='';
      });
      $('#completed').append(clear);
    }
    if (done.length && done[0].id !== lastResult) show(done[0]);
  }
  const budget=quota?.limit || 250;
  let reset=quota ? (quota.resetAt-Date.now())/1000 : 0;
  let balance=reset>wait ? quota.remaining : budget;
  let eta=wait;
  jobs.forEach((job,i)=>{
    if (reset>0 && eta>=reset) {balance=budget;reset=0;}
    if (job.size>balance) {
      eta=reset>eta ? reset : eta+3600;
      balance=budget;
      reset=0;
    }
    balance-=job.size;
    eta+=12;
    const label = job.active ? 'Проверяем…' :
      (wait ? 'Лимит Globalping · ' : '')+'результат ≈ через '+pendingTime(eta);
    $('#jobs').children[i].firstChild.textContent = (i+1)+'. '+job.domain+' · '+job.size+' точек · '+label;
  });
  $('#keep').hidden = !jobs.length;
}

function show(job) {
  lastResult = job.id;
  $('#progress').textContent = job.error || '';
  $('#result').hidden = true;
  if (!job.error) onResult(job);
}

async function processNext() {
  const state = read();
  if (!state.jobs.length || state.until>Date.now()) return;
  let job;
  await write(s=>{
    job=s.jobs[0];
    if (job) job.active=true;
  });
  if (!job) return;
  try {
    if (publicDomain(job.domain)!==job.domain || ![10,30,50].includes(job.size))
      throw new Error('Invalid job');
    job.rows = await checkSite(job, item=>write(s=>{
      s.jobs[0].measurement=item.measurement;
    }), limits=>write(s=>{
      s.quota={limit:limits.limit,remaining:limits.remaining,resetAt:Date.now()+limits.reset*1000};
    }));
    [job.answers,job.externalResults]=await Promise.all([
      job.dns ? compareDns(job.domain) : null,
      job.external ? externalChecks(job.domain) : null
    ]);
  } catch (error) {
    if (error instanceof QuotaWait) {
      await write(s=>{s.until=error.until;s.jobs[0].active=false;});
      return;
    }
    job.error = error.name==='CheckError' ? error.message :
      error.name==='TimeoutError' ? 'Проверка не завершилась за 45 секунд.' :
      'Ошибка связи. Проверьте подключение и повторите запрос.';
  }
  await write(s=>{
    s.jobs.shift();
    s.done=[{...job,ts:Math.floor(Date.now()/1000)},...s.done].slice(0,5);
  });
}

function tick() {
  paint();
  if (busy || !read().jobs.length) return;
  busy=true;
  navigator.locks.request(KEY+':runner',{ifAvailable:true},lock=>lock && processNext())
    .catch(()=>{$('#progress').textContent='Ошибка очереди. Проверьте доступ к хранилищу браузера.';})
    .finally(()=>{busy=false;});
}

export function startQueue(render) {
  onResult=render;
  const form=$('#check form');
  form.onsubmit = event=>{
    event.preventDefault();
    const input=$('#domain');
    const domain=publicDomain(input.value);
    const size=Number($('#mode').value);
    const dns=$('#dnsOpt').checked;
    const external=$('#externalOpt').checked;
    const message=$('#progress');
    if (!domain) {
      message.textContent='Введите публичный домен без логина, пароля и порта.';
      input.focus();
      return;
    }
    write(s=>{
      if (s.jobs.some(j=>j.domain===domain && j.size===size && Boolean(j.dns)===dns && Boolean(j.external)===external)) {
        message.textContent='Такая проверка уже в очереди.';
      } else if (s.jobs.length>=10) {
        message.textContent='Очередь заполнена. Дождитесь одной из 10 проверок.';
      } else {
        message.textContent='';
        input.value='';
        $('#result').hidden=true;
        s.jobs.push({domain,size,dns,external,id:crypto.randomUUID(),active:false});
      }
    }).then(tick).catch(()=>{message.textContent='Не удалось сохранить запрос в браузере.';});
  };
  try {
    if (!navigator.locks) throw new Error();
    tick();
    setInterval(tick,1000);
    addEventListener('storage',e=>{if(e.key===KEY) paint();});
  } catch {
    form.querySelector('button').disabled=true;
    $('#progress').textContent='Для очереди нужен современный браузер с доступом к локальному хранилищу.';
  }
}
