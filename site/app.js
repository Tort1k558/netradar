const $ = selector => document.querySelector(selector);
const cities = {Moscow:'Москва','Saint Petersburg':'Санкт-Петербург',Kostroma:'Кострома',
  Penza:'Пенза','Rostov-on-Don':'Ростов-на-Дону',Sterlitamak:'Стерлитамак',
  Tyumen:'Тюмень',Novosibirsk:'Новосибирск','Yoshkar-Ola':'Йошкар-Ола'};
const networks = {25513:'МГТС',41733:'ЭР-Телеком',41754:'ЭР-Телеком',12389:'Ростелеком',
  8359:'МТС',24955:'Уфанет',3216:'Вымпелком'};
const escapeHtml = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const date = ts => new Date(ts*1000).toLocaleString('ru-RU',{
  timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
const ms = n => Number.isFinite(n) ? Math.round(n)+' мс' : '—';
const state = code => code === 'Unknown' ? 'none' : code >= 200 && code < 400 ? 'ok'
  : code >= 400 && code < 500 ? 'warn' : 'bad';
const badge = (color,label) => `<span class="status ${color}">${escapeHtml(label)}</span>`;
let snapshots = [], selected;

function stats(snapshot, name) {
  const rows = snapshot.sites[name]?.rows ?? [];
  const known = rows.filter(r => state(r[3]) !== 'none');
  const good = known.filter(r => state(r[3]) === 'ok');
  const failed = known.filter(r => state(r[3]) === 'bad');
  const times = good.map(r => r[4]).filter(Number.isFinite);
  const rate = known.length ? (100*good.length/known.length).toLocaleString('ru-RU',{maximumFractionDigits:1})+'%' : '—';
  const color = !known.length ? 'none' : failed.length ? 'bad' : good.length < known.length ? 'warn' : 'ok';
  return {rows,known,failed,rate,color,avg:ms(times.reduce((a,b)=>a+b,0)/times.length)};
}

function diagnosis({known,failed,color}) {
  if (!known.length) return 'Нет данных для оценки.';
  if (!failed.length) return color === 'warn' ? 'Сервер отклонил часть запросов или все запросы (4xx). Это не доказывает сетевой сбой.'
    : 'Все точки с результатом получили успешный ответ.';
  const distinct = (rows,i) => new Set(rows.map(r=>r[i])).size;
  const cause = ['DNS','TLS'].find(c => failed.every(r=>r[3]===c));
  const prefix = cause ? 'Ошибка '+cause+'. ' : '';
  if (failed.length >= 3 && failed.length/known.length >= .8 && distinct(failed,1)>=3 && distinct(failed,0)>=3)
    return prefix+'Возможен массовый сбой. Уверенность средняя: затронуты разные города и сети.';
  if (known.some(r=>state(r[3])==='ok')) {
    if (distinct(failed,1)===1 && distinct(failed,0)>1)
      return prefix+'Проблема наблюдается в одной сети в нескольких городах. Уверенность средняя.';
    if (distinct(failed,0)===1 && distinct(failed,1)>1)
      return prefix+'Возможен локальный сбой в городе. Затронуты разные сети. Уверенность средняя.';
  }
  return prefix+'Ошибок: '+failed.length+'. Данных для локализации мало. Уверенность низкая.';
}

function render() {
  const latest = snapshots.at(-1);
  const labels = {ok:'Доступен',warn:'Ответ 4xx',bad:'Есть ошибки',none:'Нет данных'};
  $('nav').innerHTML = Object.keys(latest.sites).map(name=>{
    const {color} = stats(latest,name);
    return `<button aria-pressed="${name===selected}">${escapeHtml(name)}${badge(color,labels[color])}</button>`;
  }).join('');
  const s = stats(latest,selected);
  const series = snapshots.filter(h=>h.sites[selected]).map(h=>({...stats(h,selected),ts:h.ts,total:h.total}));
  const bars = series.slice(-32).map(h=>`<i class="${h.color}" title="${date(h.ts)} МСК · ${h.rate}"></i>`).join('');
  $('#summary').hidden = $('#details').hidden = false;
  $('#summary').innerHTML = `<div class="metrics">
    <div><small>Успешные ответы</small><b>${s.rate}</b></div>
    <div><small>Среднее время</small><b>${s.avg}</b></div>
    <div><small>Точек с данными</small><b>${s.known.length} / ${latest.total}</b></div>
    <div><small>Последние проверки</small><div class="bars">${'<i></i>'.repeat(Math.max(0,32-series.length))}${bars}</div></div>
    </div><p>${diagnosis(s)}</p>`;
  const history = $('select').selectedIndex === 1;
  $('#heading').textContent = history ? 'История · МСК' : 'Точки измерений';
  renderTable($('#details table'),s,history ? series : null);
}

function renderTable(table,s,series=null) {
  const history = Boolean(series);
  const headers = history ? ['Дата','Успех','Точки','Время ответа'] : ['Провайдер','Город','HTTPS','Время'];
  const rows = history ? series.reverse().map(h=>[date(h.ts),badge(h.color,h.rate),h.known.length+'/'+h.total,h.avg])
    : s.rows.map(([city,asn,network,code,time])=>[escapeHtml(networks[asn]??network),escapeHtml(cities[city]??city),
      badge(state(code),code==='Unknown'?'Нет данных':code),ms(time)]);
  table.innerHTML = '<thead><tr>'+headers.map(t=>'<th>'+t+'</th>').join('')+'</tr></thead><tbody>'+
    rows.map(row=>'<tr>'+row.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')+'</tbody>';
}

async function update() {
  $('#refresh').disabled = true;
  try {
    const response = await fetch('history.json',{cache:'no-store'});
    if (!response.ok) throw Error(response.status);
    snapshots = await response.json();
    const latest = snapshots.at(-1);
    if (!latest.sites[selected]) selected = Object.keys(latest.sites)[0];
    const stale = Date.now()/1000-latest.ts > 3600;
    $('#fresh').textContent = (stale?'Данные устарели · ':'Проверка · ')+date(latest.ts)+' МСК';
    $('#error').textContent = '';
    render();
  } catch {
    $('#error').textContent = 'Не удалось обновить данные. Повторите позже.';
    if (!snapshots.length) $('#fresh').textContent = 'Нет связи';
  } finally { $('#refresh').disabled = false; }
}
$('nav').onclick = e => {
  const button = e.target.closest('button');
  if (button) { selected = button.firstChild.textContent; render(); }
};
$('select').onchange = render;
$('#refresh').onclick = update;
update();
setInterval(update, 300000);

import { checkSite, publicDomain } from './check.js';

$('#result button').onclick = () => { $('#result').hidden = true; };
$('form').onsubmit = async event => {
  event.preventDefault();
  const button = $('form button');
  if (button.disabled) return;
  const input = $('#domain');
  const progress = $('#progress');
  $('#result').hidden = true;
  progress.className = '';
  const domain = publicDomain(input.value);
  if (!domain) {
    progress.className = 'bad';
    progress.textContent = 'Введите публичный домен без логина, пароля и порта.';
    input.focus();
    return;
  }
  input.value = domain;
  input.disabled = button.disabled = true;
  progress.textContent = 'Проверяем ' + domain + ' из российских сетей…';
  try {
    const {rows,total} = await checkSite(domain);
    const s = stats({sites:{[domain]:{rows}}},domain);
    $('#result h2').textContent = domain+' · '+date(Date.now()/1000)+' МСК';
    $('#report').textContent = 'Успех: '+s.rate+' · Среднее время: '+s.avg+' · Точек с данными: '+s.known.length+'/'+total+'. '+diagnosis(s);
    renderTable($('#result table'),s);
    $('#result').hidden = false;
    progress.textContent = '';
  } catch (error) {
    progress.className = 'bad';
    progress.textContent = error.name === 'TimeoutError' ? 'Проверка не завершилась за 45 секунд.'
      : error.name === 'CheckError' ? error.message : 'Нет связи с сервисом проверки. Попробуйте позже.';
  } finally {
    button.disabled = input.disabled = false;
  }
};
