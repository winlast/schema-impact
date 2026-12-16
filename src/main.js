import { scenarios } from './scenarios.js';
import { actions, plan } from './assistant.js';

const app = document.querySelector('#app');
const labels = {
  regression: ['Регрессия', 'bad'], error: ['Ошибка SQL', 'bad'],
  stable: ['Результат сохранён', 'good'], decision: ['Нужно решение', 'warn'],
  unverified: ['Недостаточно данных', 'warn']
};
const number = new Intl.NumberFormat('ru-RU');
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const money = (value, unit) => value == null ? '—' : `${number.format(value)} ${unit}`;
const initialScenario = new URLSearchParams(location.search).get('scenario');
let current = structuredClone(scenarios.find(s => s.id === initialScenario) ?? scenarios[0]);
let result = null;
let worker = null;
let timeout = null;
let selected = 0;
let tab = 'summary';
let tableMode = 'source';
let state = 'idle';
let failure = '';
let answer = null;
let modelName = null;
let askId = 0;

const tabs = [
  ['summary', 'Сравнение'], ['evidence', 'Доказательства'], ['repair', 'Исправления'],
  ['lineage', 'Зависимости'], ['journal', 'Журнал']
];
const people = ['Станислав Синявский', 'Станислава Галюк', 'Кирилл Теплицкий',
  'Анастасия Санина', 'Артемий Летуновский', 'Александр Бабичев'];

function render() {
  app.innerHTML = `
    <header class="topbar"><div class="top-inner">
      <a class="brand" href="/" aria-label="Schema Impact, начало"><span class="mark" aria-hidden="true"><i></i><i></i><i></i></span><strong>Schema Impact</strong></a>
      <nav class="top-meta" aria-label="Навигация"><a href="#review">Проверка</a><a href="#team">Команда</a><a class="repo-link" href="https://github.com/winlast/schema-impact" target="_blank" rel="noopener">GitHub ↗</a></nav>
    </div></header>
    <main>
      <section class="intro">
        <div class="intro-copy">
        <h1>Проверка отчётов<br>после миграции</h1>
        <p>Один запрос, две версии базы. PostgreSQL покажет, где изменилась сумма или состав строк.</p>
        <ol class="flow" aria-label="Этапы проверки"><li>Исходный SQL</li><li>Миграция</li><li>Сравнение</li></ol></div>
        <div class="runbox">
          <label for="scenario">Сценарий</label>
          <select id="scenario" ${state === 'running' ? 'disabled' : ''}>
            ${scenarios.map(s => `<option value="${s.id}" ${current.id === s.id ? 'selected' : ''}>${s.name}</option>`).join('')}
            ${current.id === 'custom' ? '<option value="custom" selected>Свой сценарий</option>' : ''}
          </select>
          <p>${esc(current.description)}</p>
          <button type="button" class="primary" data-action="run" ${state === 'running' ? 'disabled' : ''}>${state === 'running' ? 'Выполняем запросы…' : 'Проверить миграцию <span aria-hidden="true">→</span>'}</button>
        </div>
      </section>
      <div class="review-grid" id="review">
      <section class="workspace" aria-busy="${state === 'running'}">
        <div class="section-top"><div><h2>Проверка отчётности</h2><p>${esc(current.contract)}</p></div>
          <div class="tools"><button class="secondary" data-action="edit" ${state === 'running' ? 'disabled' : ''}>Входные данные</button>
          ${result ? '<button class="secondary" data-action="export">Скачать JSON</button>' : ''}</div>
        </div>
        ${workspace()}
      </section>
      ${assistantPanel()}
      </div>
      <footer id="team">
        <div><h2>SuperPuper</h2><p>МГТУ им. Н. Э. Баумана · ИУ5-31Б · Трек C</p>
        <ul class="team-list">${people.map((name, i) => `<li>${name}${i === 0 ? ' <small>капитан</small>' : ''}</li>`).join('')}</ul></div>
        <div class="contact"><h3>Контакты капитана</h3><a href="mailto:ssd-tula@mail.ru">ssd-tula@mail.ru</a>
        <a href="https://t.me/winlast" target="_blank" rel="noopener">Telegram @winlast ↗</a>
        <a href="https://github.com/winlast/schema-impact" target="_blank" rel="noopener">winlast/schema-impact ↗</a></div>
      </footer>
    </main>
    <dialog id="inputs"><form id="edit-form">
      <div class="section-top"><h2>Входные данные</h2><button class="secondary" type="button" data-action="close">Закрыть</button></div>
      <p>Отчёт возвращает одну целочисленную колонку <code>value</code>. Запрос к строкам может дополнить его колонками <code>id</code>, <code>amount</code>, <code>status</code>.</p>
      <label for="contract">Бизнес-правило</label><input id="contract" value="${esc(current.contract)}" required maxlength="500">
      <label for="migration">Миграция SQL</label><textarea id="migration" rows="6" required maxlength="24000" spellcheck="false">${esc(current.migration)}</textarea>
      <label for="seed">Исходная схема и данные</label><textarea id="seed" rows="5" required maxlength="32000" spellcheck="false">${esc(current.seed)}</textarea>
      <label for="statusEvidence">Запрос строк исходной таблицы (необязательно)</label><textarea id="statusEvidence" rows="2" maxlength="4000" spellcheck="false">${esc(current.statusEvidence)}</textarea>
      <label for="reports">Отчёты и варианты исправлений (JSON)</label><textarea id="reports" rows="6" required maxlength="32000" spellcheck="false">${esc(JSON.stringify(current.reports, null, 2))}</textarea>
      <div class="tools"><button class="primary" type="submit">Проверить свой сценарий</button><button class="secondary" type="button" data-action="download-input">Скачать входные данные</button></div>
      <label class="file-label">Загрузить сохранённый сценарий <input id="import-input" type="file" accept=".json,application/json"></label>
      <p class="error-text" id="input-error" role="alert"></p>
    </form></dialog>`;
}

function workspace() {
  if (state === 'running') return '<div class="empty" role="status">PostgreSQL выполняет запросы до и после миграции.</div>';
  if (failure) return `<div class="empty error-text" role="alert">${esc(failure)}</div>`;
  if (!result) return '<div class="empty">Запустите проверку, чтобы увидеть сравнение отчётов.</div>';
  if (result.migrationError) return `<div class="empty error-text">Миграция завершилась ошибкой <code>${esc(result.migrationError.code)}</code><pre>${esc(result.migrationError.message)}</pre></div>`;
  const counts = Object.groupBy(result.reports, report => report.outcome);
  const problems = (counts.error?.length ?? 0) + (counts.regression?.length ?? 0);
  const pending = (counts.decision?.length ?? 0) + (counts.unverified?.length ?? 0);
  const verdict = problems ? 'Найдены регрессии' : pending ? 'Нужно уточнить правило или данные' : 'Проверяемые результаты сохранены';
  return `<div class="verdict ${problems ? 'bad' : pending ? 'warn' : 'good'}"><strong>${verdict}</strong>
      <span>Отчётов: ${result.reports.length} · регрессий: ${problems} · требуют уточнения: ${pending}</span></div>
    <nav class="tabs" aria-label="Раздел проверки">${tabs.map(([id, name]) =>
    `<button data-tab="${id}" aria-pressed="${tab === id}">${name}</button>`).join('')}</nav>
    <div class="panel">${tabContent()}</div>`;
}

function valueCell(snapshot, unit) {
  return snapshot?.error ? `<code>${esc(snapshot.error.code || 'Ошибка')}</code>` : esc(money(snapshot?.value, unit));
}

function tabContent() {
  const report = result.reports[selected];
  if (tab === 'journal') return `<h3>Журнал прогона</h3><ol class="timeline">${result.trace.map(line => `<li>${esc(line)}</li>`).join('')}</ol>
    <p class="muted">${esc(result.version.split(' on ')[0])} · ${number.format(result.elapsedMs)} мс, включая инициализацию PostgreSQL</p>`;
  if (tab === 'lineage') {
    const grouped = Map.groupBy(result.edges, edge => `${edge.relation} → ${result.reportViews[edge.dependent] ?? edge.dependent}`);
    return `<h3>Зависимости до миграции</h3><p class="muted">Связи получены из системного каталога pg_depend.</p>
      <div class="dependencies">${[...grouped].map(([key, edges]) => {
        const [from, to] = key.split(' → ');
        return `<div><code>${esc(from)}</code><span>→</span><strong>${esc(to)}</strong><small>${esc([...new Set(edges.map(edge => edge.column).filter(Boolean))].join(', ') || 'зависимость от объекта')}</small></div>`;
      }).join('') || '<p>Зависимости не обнаружены в переданной схеме.</p>'}</div>`;
  }
  if (tab === 'summary') return `
    <div class="reports">${result.reports.map((r, i) => {
      const [text, tone] = labels[r.outcome];
      const delta = Number.isSafeInteger(r.before.value) && Number.isSafeInteger(r.after.value)
        ? r.after.value - r.before.value : null;
      return `<article class="report">
        <div class="report-title"><h3>${esc(r.title)}</h3><span class="pill ${tone}">${text}</span></div>
        <dl class="metrics"><div><dt>До</dt><dd>${valueCell(r.before, r.unit)}</dd></div>
        <div><dt>После</dt><dd class="${tone}">${valueCell(r.after, r.unit)}</dd></div>
        <div><dt>Разница</dt><dd>${delta > 0 ? '+' : ''}${esc(money(delta, r.unit))}</dd></div></dl>
        ${r.difference && delta === 0 && r.outcome === 'regression' ? '<p class="error-text">Сумма совпала, но состав заказов изменился.</p>' : ''}
        <button class="text-btn" data-report="${i}">Посмотреть доказательства →</button></article>`;
    }).join('')}</div>`;
  const picker = `<label class="picker">Отчёт <select id="report-select">${result.reports.map((r, i) => `<option value="${i}" ${i === selected ? 'selected' : ''}>${esc(r.title)}</option>`).join('')}</select></label>`;
  if (tab === 'repair') return `${picker}<h3>Проверка вариантов на той же базе</h3>
    ${report.candidates.map(item => `<article class="candidate">
      <div class="report-title"><strong>${esc(item.title)}</strong><span class="pill ${item.accepted ? 'good' : 'bad'}">${item.accepted ? 'Совпало с проверяемым правилом' : 'Не прошло проверку'}</span></div>
      <p>Результат <b>${valueCell(item.result, report.unit)}</b></p>
      ${item.result.rows ? `<p>Заказы: ${item.result.rows.map(row => '#' + row.id).join(', ') || 'нет'}</p>` : ''}
      ${item.result.error ? `<p class="error-text">${esc(item.result.error.message)}</p>` : ''}
      <details><summary>Посмотреть SQL</summary><pre>${esc(item.sql)}</pre></details>
    </article>`).join('') || `<p>${report.outcome === 'decision' ? 'Уточните у владельца отчёта, как учитывать частичные поставки. Исправление отложено до согласования правила.' : 'Для выбранного отчёта нет выполненных проверок исправлений.'}</p>`}`;
  return `${picker}<h3>Доказательства по отчёту</h3>
    ${[report.before, report.after].filter(s => s.error || s.witnessError)
      .map(s => `<p class="error-text"><code>${esc(s.error?.code)}</code> ${esc((s.error ?? s.witnessError).message)}</p>`).join('')}
    ${comparisonTables(report)}
    ${rowEvidence(report)}
    ${result.statuses && current.statusEvidence ? `<details><summary>SQL чтения исходной таблицы</summary><pre>${esc(current.statusEvidence)}</pre></details>` : ''}
    <details open><summary>SQL отчёта</summary><pre>${esc(report.sql)}</pre></details>
    <details><summary>SQL миграции</summary><pre>${esc(current.migration)}</pre></details>`;
}

function comparisonTables(report) {
  const views = [
    { id: 'source', label: 'Исходная таблица', rows: result.statuses },
    { id: 'report', label: 'Строки отчёта', rows: { before: report.before.rows, after: report.after.rows } }
  ].filter(view => view.rows && (view.rows.before || view.rows.after));
  const view = views.find(view => view.id === tableMode) ?? views[0];
  if (!view) return '';

  const hasAmount = [...(view.rows.before ?? []), ...(view.rows.after ?? [])].some(row => row.amount != null);
  const hasDate = [...(view.rows.before ?? []), ...(view.rows.after ?? [])].some(row => row.shipped_on);
  return `<section class="table-comparison" aria-label="Таблицы до и после">
    ${views.length > 1 ? `<div class="table-switch" aria-label="Источник строк">${views.map(option =>
      `<button class="secondary" data-table="${option.id}" aria-pressed="${view.id === option.id}">${option.label}</button>`).join('')}</div>` : ''}
    <div class="snapshot-grid">${snapshotTable(view, 'before', 'До миграции', report, hasAmount, hasDate)}
    ${snapshotTable(view, 'after', 'После миграции', report, hasAmount, hasDate)}</div>
  </section>`;
}

function snapshotTable(view, phase, heading, report, hasAmount, hasDate) {
  const rows = view.rows[phase];
  const opposite = new Map((view.rows[phase === 'before' ? 'after' : 'before'] ?? []).map(row => [row.id, row]));
  const membership = report[phase].rows && new Set(report[phase].rows.map(row => row.id));
  return `<section class="snapshot" aria-label="${view.label}: ${heading.toLowerCase()}">
    <h4>${heading}${rows ? ` <span>Строк: ${rows.length}</span>` : ''}</h4>
    ${rows === null ? '<p class="muted">Строки отчёта недоступны.</p>' : rows.length === 0 ? '<p class="empty-snapshot">В отчёт не вошёл ни один заказ.</p>' :
      `<div class="table-wrap"><table aria-label="${view.label}: ${heading.toLowerCase()}">
        <thead><tr><th>Заказ</th>${hasAmount ? '<th>Сумма</th>' : ''}<th>Статус</th>${hasDate ? '<th>Дата</th>' : ''}
          ${view.id === 'source' && membership ? '<th>В отчёте</th>' : ''}</tr></thead>
        <tbody>${rows.map(row => {
          const other = opposite.get(row.id);
          const changed = !other || row.status !== other.status || row.amount !== other.amount || row.shipped_on !== other.shipped_on;
          return `<tr${changed ? ' class="snapshot-change"' : ''}><td>#${row.id}</td>
          ${hasAmount ? `<td class="snapshot-money">${esc(money(row.amount, report.unit === 'зап.' ? '₽' : report.unit))}</td>` : ''}
          <td><code>${esc(row.status)}</code></td>${hasDate ? `<td><time datetime="${esc(row.shipped_on)}">${esc(row.shipped_on)}</time></td>` : ''}
          ${view.id === 'source' && membership ? `<td>${membership.has(row.id) ? '<strong>Да</strong>' : 'Нет'}</td>` : ''}</tr>`;
        }).join('')}</tbody></table></div>`}
    </section>`;
}

function rowEvidence(report) {
  if (!report.difference) return '<p class="muted">Построчное сравнение недоступно для этого отчёта.</p>';
  const { removed, added, changed } = report.difference;
  const lines = [
    ...removed.map(row => [row, 'Выпал из отчёта']),
    ...added.map(row => [row, 'Добавился в отчёт']),
    ...changed.map(({ before, after }) => [after, `Было: ${money(before.amount, report.unit)}, ${before.status}`])
  ];
  if (!lines.length) return '<p>Состав строк совпадает.</p>';
  const left = new Map(result.statuses?.before.map(row => [row.id, row.status]));
  const right = new Map(result.statuses?.after.map(row => [row.id, row.status]));
  return `<div class="table-wrap"><table aria-label="Изменившиеся строки отчёта"><thead><tr><th>Заказ</th><th>Сумма</th><th>${result.statuses ? 'Статус в исходной таблице' : 'Статус в отчёте'}</th><th>Изменение</th></tr></thead>
    <tbody>${lines.map(([r, why]) => {
      const status = result.statuses ? `${left.get(r.id) ?? '∅'} → ${right.get(r.id) ?? '∅'}` : r.status;
      return `<tr><td>#${r.id}</td><td>${esc(money(r.amount, report.unit))}</td><td><code>${esc(status)}</code></td><td>${esc(why)}</td></tr>`;
    }).join('')}</tbody></table></div>`;
}

function assistantPanel() {
  return `<section class="workspace assist"><div class="section-top"><div><h2>Разбор с агентом</h2>
    <p>${modelName ? `Маршрутизация вопросов · ${esc(modelName)}` : 'Локальный классификатор вопросов'}</p></div></div>
      <form id="ask-form"><label for="question">Вопрос по выбранному сценарию</label><div class="prompt">
    <input id="question" maxlength="500" required placeholder="Какой заказ выпал из отчёта?"><button class="secondary" type="submit" ${state === 'running' ? 'disabled' : ''}>Спросить</button></div></form>
    <div class="suggestions">
      <button class="secondary" data-prompt="Какие записи пропали из выборки?">Какие строки выпали?</button>
      <button class="secondary" data-prompt="Какие показатели поменялись после миграции?">Что изменилось?</button>
      <button class="secondary" data-prompt="Какой из вариантов исправления принят?">Какой вариант прошёл?</button>
    </div>
    <div aria-live="polite">${answer ? `<p class="answer">${esc(answer)}</p>` : ''}</div></section>`;
}

function run(then) {
  if (worker) return;
  result = null;
  failure = '';
  answer = null;
  askId++;
  selected = 0;
  tab = 'summary';
  tableMode = 'source';
  state = 'running';
  render();
  worker = new Worker(new URL('./audit.worker.js', import.meta.url), { type: 'module' });
  const complete = ({ result: data, error }) => {
    clearTimeout(timeout);
    worker.terminate();
    worker = null;
    state = 'idle';
    result = data ?? null;
    failure = error ?? '';
    if (then && result?.reports.length) then();
    else {
      if (then) answer = 'Для ответа сначала нужен успешный прогон PostgreSQL.';
      render();
    }
  };
  worker.onmessage = ({ data }) => complete(data);
  worker.onerror = event => complete({ error: event.message || 'Не удалось запустить PostgreSQL.' });
  timeout = setTimeout(() => complete({ error: 'Прогон остановлен по тайм-ауту 30 секунд.' }), 30000);
  worker.postMessage(current);
}

function download(value, name) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function validateInput(input) {
  const text = value => typeof value === 'string' && value.trim().length > 0;
  const optionalText = value => value == null || text(value);
  if (!input || ![input.contract, input.seed, input.migration].every(text)
      || !optionalText(input.statusEvidence)
      || !Array.isArray(input.reports) || input.reports.length < 1 || input.reports.length > 12) return false;
  const ids = new Set(input.reports.map(r => r?.id));
  return ids.size === input.reports.length && input.reports.every(r =>
    r && [r.id, r.title, r.sql].every(text) && typeof r.unit === 'string' && optionalText(r.witness)
    && ['same', 'unknown'].includes(r.contract)
    && (r.candidates == null || Array.isArray(r.candidates) && r.candidates.length <= 8
      && r.candidates.every(c => c && [c.title, c.sql].every(text) && optionalText(c.witness) && Boolean(c.witness) === Boolean(r.witness))));
}

app.addEventListener('change', async ({ target }) => {
  if (target.id === 'import-input' && target.files.length) {
    const errorLabel = document.querySelector('#input-error');
    try {
      if (target.files[0].size > 160000) throw new Error('Файл превышает лимит 160 КБ.');
      const data = JSON.parse(await target.files[0].text());
      const input = data.input ?? data;
      if (!validateInput(input)) throw new Error('Файл не соответствует формату учебного сценария.');
      for (const id of ['contract', 'migration', 'seed']) document.querySelector('#' + id).value = input[id];
      document.querySelector('#statusEvidence').value = input.statusEvidence ?? '';
      document.querySelector('#reports').value = JSON.stringify(input.reports, null, 2);
      errorLabel.textContent = '';
    } catch (error) {
      errorLabel.textContent = error.message;
    }
  }
  if (target.id === 'scenario') {
    current = structuredClone(scenarios.find(s => s.id === target.value));
    result = null;
    failure = '';
    answer = null;
    askId++;
    render();
    document.querySelector('#scenario').focus();
  }
  if (target.id === 'report-select') {
    selected = Number(target.value);
    render();
    document.querySelector('#report-select').focus();
  }
});

function openTab(next) {
  tab = next;
  render();
  document.querySelector(`[data-tab="${tab}"]`)?.focus();
}

function explain(action) {
  const report = result.reports[selected];
  if (action === 'impact') {
    const changed = result.reports.filter(item => ['regression', 'error'].includes(item.outcome)).map(item => item.title);
    return changed.length ? `Расхождения: ${changed.join(', ')}.` : 'В этом прогоне подтверждённых регрессий нет. Проверьте отчёты, требующие уточнения.';
  }
  if (action === 'evidence') {
    const removed = report.difference?.removed.map(row => '#' + row.id);
    const added = report.difference?.added.map(row => '#' + row.id);
    const details = [removed?.length && `Выпали: ${removed.join(', ')}.`, added?.length && `Добавились: ${added.join(', ')}.`].filter(Boolean);
    return details.join(' ') || 'Запрос и результат проверки открыты в разделе доказательств.';
  }
  const accepted = report.candidates.find(item => item.accepted);
  if (accepted) return `Проверку прошёл вариант «${accepted.title}». Итог: ${money(accepted.result.value, report.unit)}.`;
  return report.outcome === 'decision' ? 'Нужно уточнить бизнес-правило у владельца отчёта.' : 'Среди проверенных вариантов подтверждённого исправления нет.';
}

app.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  const { action, report, tab: next, prompt, table } = button.dataset;
  if (action === 'run') run();
  if (action === 'edit') document.querySelector('#inputs').showModal();
  if (action === 'close') document.querySelector('#inputs').close();
  if (action === 'export') download({ input: current, result }, `schema-impact-${current.id}.json`);
  if (action === 'download-input') download(current, 'schema-impact-input.json');
  if (report != null) {
    selected = Number(report);
    openTab('evidence');
  }
  if (next) openTab(next);
  if (table) {
    tableMode = table;
    render();
    document.querySelector(`[data-table="${table}"]`)?.focus();
  }
  if (prompt && state !== 'running') {
    document.querySelector('#question').value = prompt;
    document.querySelector('#ask-form').requestSubmit();
  }
});

app.addEventListener('submit', async event => {
  event.preventDefault();
  if (event.target.id === 'edit-form') {
    try {
      const input = Object.fromEntries(['contract', 'seed', 'migration'].map(id => [id, document.querySelector('#' + id).value]));
      input.statusEvidence = document.querySelector('#statusEvidence').value.trim() || undefined;
      input.reports = JSON.parse(document.querySelector('#reports').value);
      if (!validateInput(input)) throw new Error('Проверьте структуру JSON. Нужны учебная схема, миграция, правило и от 1 до 12 отчётов.');
      current = { ...input, id: 'custom', name: 'Свой сценарий', description: 'Пользовательская учебная схема и SQL.' };
      run();
    } catch (error) {
      document.querySelector('#input-error').textContent = error.message;
    }
  }
  if (event.target.id === 'ask-form') {
    const id = ++askId;
    const question = document.querySelector('#question').value.trim();
    if (!question) return;
    answer = 'Выбираю проверку по результатам прогона…';
    render();
    const { action, model } = await plan(question, Boolean(modelName));
    if (id !== askId) return;
    if (!action) {
      answer = 'Уточните, что разобрать: влияние на отчёты, строки или варианты исправления.';
      render();
    } else if (result?.reports.length) {
      answer = `${explain(action)} Маршрут (${model}): ${actions[action].toLowerCase()}.`;
      openTab(action === 'impact' ? 'summary' : action);
    } else {
      run(() => {
        answer = `${explain(action)} Маршрут (${model}): ${actions[action].toLowerCase()}. Агент запустил проверку PostgreSQL для ответа.`;
        openTab(action === 'impact' ? 'summary' : action);
      });
    }
  }
});

render();
fetch('/api/config').then(r => r.json()).then(data => {
  modelName = data.model;
}).catch(() => {});
if (new URLSearchParams(location.search).has('run')) run();
