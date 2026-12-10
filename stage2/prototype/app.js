"use strict";

const data = window.TWIN;
const workspace = document.getElementById("workspace");
const titles = { overview: "Обзор", process: "Модель процесса", scenarios: "Сценарии", new: "Новый сценарий", result: "Сценарий" };
const scenarioNames = { BASE: "Базовый", GROW: "Рост без изменений", STAFF: "Дополнительный персонал", DIGI: "Автоматизация" };
const scenarioNotes = {
  BASE: "Текущая схема работы. Её показатели служат точкой отсчёта для сравнения.",
  GROW: "План повышен до 96 вагонов в сутки. Число сотрудников и оборудование прежние.",
  STAFF: "При плане 96 добавили одного лаборанта и одного оператора оформления.",
  DIGI: "При плане 96 анализ ускорен на 35%, оформление документов — на 60%. Учтены расходы на автоматизацию."
};
const stageNames = {
  ARR: "Приём и осмотр", PREP: "Подготовка цистерны", FEED: "Подача на эстакаду", LOAD: "Налив и отбор пробы",
  LAB: "Лабораторный анализ", WEIGH: "Взвешивание", DOC: "Документы", DISP: "Отправка состава"
};
const resourceNames = {
  R_INSP: "Осмотрщики ПТО", R_PREP: "Посты пропарки", R_LOCO: "Маневровый тепловоз",
  R_RISER: "Наливные стояки", R_LAB: "Лаборатория", R_SCALE: "Вагонные весы", R_DOC: "Товарные операторы"
};
const graphics = {
  brand: '<path d="M3 13V9l9-5 9 5v6l-9 5-9-5v-2l9 5 9-5M3 9l9 5 9-5M12 14v6"/>',
  factory: '<path d="M3 20V10l6 4V9l6 4V4h3l2 16H3zM7 17h1m4 0h1m4 0h1"/>',
  overview: '<rect x="3" y="3" width="7" height="7" rx="1.3"/><rect x="14" y="3" width="7" height="7" rx="1.3"/><rect x="3" y="14" width="7" height="7" rx="1.3"/><rect x="14" y="14" width="7" height="7" rx="1.3"/>',
  process: '<rect x="3" y="3" width="7" height="5" rx="1"/><rect x="14" y="16" width="7" height="5" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/><path d="M6.5 8v8m0-4h11v4"/>',
  scenarios: '<path d="M4 19V5m0 14h16M8 15v-3m5 3V8m5 7V5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  play: '<path d="M8 5.5v13l11-6.5z"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  trash: '<path d="M4 7h16m-14 0 1 13h10l1-13M9 7V4h6v3m-5 4v5m4-5v5"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M5 16v4h14v-4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>',
  wagon: '<rect x="3" y="6" width="18" height="10" rx="2"/><path d="M6 19h12M7 16v3m10-3v3M3 12h18"/>',
  ruble: '<path d="M9 20V4h5a4 4 0 0 1 0 8H6m0 4h10"/>',
  activity: '<path d="M3 13h4l3-7 4 12 3-5h4"/>'
};

function icon(name) {
  return '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">' + graphics[name] + '</svg>';
}

const numbers = [0, 1, 2].map(digits => new Intl.NumberFormat("ru-RU", {
  minimumFractionDigits: digits, maximumFractionDigits: digits
}));
const fmt = (value, digits = 0) => numbers[digits].format(value);
const loadClass = ratio => ratio >= .85 ? "bad" : ratio >= .75 ? "warn" : "";
const rank = results => Object.entries(results.util).sort((first, second) => second[1] - first[1]);
const scenarioFor = code => data.scenarios.find(item => item.code === code) ?? savedScenario.scenarioFor(code);
const scenarioLabel = code => scenarioNames[code] ?? savedScenario.escape(scenarioFor(code)?.name ?? "");
const resultFor = code => data.results[code] ?? savedScenario.get(code)?.result;
const compared = new Set(data.scenarios.map(item => item.code));
let scenario = "BASE";
let stage = "LAB";
let releaseChart = () => {};

function route() {
  const [candidate, query] = location.hash.slice(1).split("?");
  const page = Object.hasOwn(titles, candidate) ? candidate : "overview";
  const params = new URLSearchParams(query);
  const requestedScenario = params.get("scenario");
  const requestedStage = params.get("stage");
  if (!resultFor(scenario)) scenario = "BASE";
  if (scenarioFor(requestedScenario) && resultFor(requestedScenario)) scenario = requestedScenario;
  if (Object.hasOwn(stageNames, requestedStage)) stage = requestedStage;
  return page;
}

function heading(title, subtitle, action = "") {
  return `<header class="page-head"><div><h1>${title}</h1><p class="sub">${subtitle}</p></div>${action}</header>`;
}

function scenarioBar(showReport = false) {
  const current = scenarioFor(scenario);
  const note = scenarioNotes[scenario] ?? "Ваш сохранённый вариант с собственными параметрами отгрузки.";
  return `<div class="scenario-bar"><label for="active-scenario">Какой вариант смотрим</label>
    <select id="active-scenario">${[...data.scenarios, ...savedScenario.completed()].map(item =>
      `<option value="${item.code}" ${item.code === scenario ? "selected" : ""}>${scenarioLabel(item.code)}</option>`).join("")}</select>
    <span class="scenario-meta">План ${current.params.wagons_per_day} вагонов в сутки</span>
    ${showReport ? reportLink(scenario) : ""}
    <p class="scenario-note">${note}</p>
  </div>`;
}

function metric(label, symbol, value, digits, unit, note) {
  return `<div class="metric"><div class="metric-title">${icon(symbol)}${label}</div>
    <span class="value">${fmt(value, digits)} <small>${unit}</small></span><span class="metric-note">${note}</span></div>`;
}

function explanation(title, content) {
  return `<details class="explanation"><summary>${icon("info")}${title}</summary><div class="explanation-body">${content}</div></details>`;
}

function reportLink(code) {
  if (location.protocol === "file:") return "";
  return `<a class="action secondary excel-export" href="/api/reports/${encodeURIComponent(code)}.xlsx" download>${icon("download")}Скачать Excel</a>`;
}

function difference(value, base, digits, unit, lowerBetter, baselineNote) {
  if (scenario === "BASE") return baselineNote;
  const diff = value - base;
  if (Math.abs(diff) < .5 * 10 ** -digits) return "На уровне базы";
  const tone = (lowerBetter ? diff < 0 : diff > 0) ? "good" : "bad";
  return `<strong class="${tone}">${diff > 0 ? "+" : "−"}${fmt(Math.abs(diff), digits)} ${unit}</strong> к базе`;
}

function resourceRows(ratios) {
  return Object.entries(ratios).sort((a, b) => b[1] - a[1]).map(([code, ratio]) => {
    const tone = loadClass(ratio);
    return `<div class="resource-row"><span class="resource-name">${resourceNames[code]}</span>
      <b class="${tone}">${fmt(ratio * 100)}%</b>
      <span class="track ${tone}" aria-hidden="true"><span style="--amount:${Math.min(100, ratio * 100)}%"></span></span></div>`;
  }).join("");
}

function overview() {
  const results = resultFor(scenario);
  const base = data.results.BASE;
  const [bottleneck, ratio] = rank(results)[0];
  const primaryStage = data.stages.find(item => item.res === bottleneck);
  const averageQueue = results.avg_queue[bottleneck];
  const limitText = ratio >= .85 ? "Ресурс близок к пределу" : "Самый загруженный ресурс";
  return `<header class="overview-intro">
    <div><h1>Отгрузка газа в цистернах</h1>
      <p>Смоделируйте отгрузку сжиженного газа и узнайте, сколько вагонов участок успеет отправить, где появится очередь и во сколько обойдётся отгрузка.</p>
      <div class="page-actions"><a class="action" href="#new">${icon("plus")}Проверить свой вариант</a>
        <a class="intro-link" href="#scenarios">Сравнить готовые варианты ${icon("arrow")}</a></div></div>
    <figure class="project-visual"><img src="gpz-hero.png" alt="Светящаяся модель газоперерабатывающего завода" width="1536" height="1024"></figure></header>` + scenarioBar(true) +
    `<section class="metrics" aria-label="Ключевые показатели">
      ${metric("Вагонов отправлено", "wagon", results.wagons_per_day, 1, "ваг./сут", difference(results.wagons_per_day, base.wagons_per_day, 1, "ваг./сут", false, "В среднем за сутки"))}
      ${metric("Вагон на заводе", "clock", results.cycle_mean_h, 1, "ч", difference(results.cycle_mean_h, base.cycle_mean_h, 1, "ч", true, "От прибытия до отправки"))}
      ${metric("Стоимость отгрузки", "ruble", results.cost_per_t, 0, "₽/т", difference(results.cost_per_t, base.cost_per_t, 0, "₽/т", true, "В расчёте на тонну груза"))}
      ${metric("Самый занятый ресурс", "activity", ratio * 100, 1, "%", resourceNames[bottleneck])}
    </section>
    <aside class="insight ${ratio >= .85 ? "insight-warn" : ""}"><span class="feature-icon">${icon("activity")}</span>
      <div><h2>${limitText} · ${resourceNames[bottleneck]}</h2>
        <p>Загрузка ${fmt(ratio * 100, 1)}%, в очереди в среднем ${fmt(averageQueue, 1)} ваг. ${ratio >= .85 ? "Посмотрите, сколько времени вагоны ждут на этом этапе." : "Сравните с базовым вариантом, чтобы оценить эффект изменений."}</p></div>
      <a class="link" href="#process?stage=${primaryStage.code}">Посмотреть этап ${icon("arrow")}</a>
    </aside>
    <div class="analysis-grid">
      <section class="panel">
        <div class="section-head"><div><h2>Сколько вагонов отправили</h2><p class="sub">По суткам одного из пяти прогонов. Выберите столбец, чтобы увидеть число за день.</p></div>
          <div class="legend"><span><i class="actual"></i>Отгружено</span><span><i class="plan"></i>План</span></div></div>
        <canvas id="shipping-chart" class="chart" aria-label="График отгрузки, для выбора дня используйте стрелки влево и вправо" tabindex="0"></canvas>
        <p id="chart-caption" class="chart-caption" aria-live="polite"></p>
      </section>
      <section class="panel">
        <div class="section-head"><div><h2>Насколько заняты ресурсы</h2><p class="sub">Доля времени в работе. Красным выделена загрузка от 85%.</p></div></div>
        <div class="resources">${resourceRows(results.util)}</div>
      </section>
    </div>
    <section class="panel process-panel">
      <div class="section-head"><div><h2>Где вагон ждёт</h2><p class="sub">Минуты в очереди перед операцией. Время самой операции указано внутри этапа.</p></div>
        <a class="link" href="#process">Модель процесса ${icon("arrow")}</a></div>
      <ol class="process-preview">${data.stages.map(item =>
        `<li><a href="#process?stage=${item.code}"><strong>${stageNames[item.code]}</strong>
          <small class="${loadClass(results.util[item.res])}">${fmt(results.wait_min[item.code])} мин</small></a></li>`).join("")}</ol>
    </section>` + explanation("Как устроен расчёт", `<p>СУГ — сжиженные углеводородные газы. В модели часть цистерн перед наливом требует подготовки. После налива лаборатория проверяет пробу. Если проба не проходит проверку, вагон возвращается на корректировку налива.</p>
    <p>На каждом этапе вагон ждёт свободного сотрудника или оборудование. Например, три лаборанта могут проверять три пробы одновременно. Если пробы приходят быстрее, чем их успевают обрабатывать, очередь растёт.</p>
    <p>Каждый сценарий рассчитывается 5 раз, по 30 суток. План задаёт средний поток поступающих вагонов, а выпуск показывает, сколько вагонов участок успел отправить. Первые двое суток модель набирает рабочую нагрузку. Они показаны на графике, а среднесуточный выпуск рассчитан по оставшимся дням всех повторов.</p>`);
}

function stageDetail(results) {
  const item = data.stages.find(value => value.code === stage);
  const ratio = results.util[item.res];
  const resource = data.resources.find(value => value.code === item.res);
  const branch = {
    PREP: "На пропарку и дегазацию направляются 15% цистерн.",
    LAB: "При отклонении анализа модель возвращает вагон на корректировку налива. Вероятность — 4%."
  };
  return `<h2>${stageNames[item.code]}</h2><p class="sub">${item.name}</p><dl class="facts">
    <div><dt>Ресурс</dt><dd>${resourceNames[item.res]}</dd></div>
    <div><dt>Единиц ресурса</dt><dd>${scenarioFor(scenario).params.cap?.[item.res] ?? resource.capacity}</dd></div>
    <div><dt>Загрузка</dt><dd class="${loadClass(ratio)}">${fmt(ratio * 100, 1)}%</dd></div>
    <div><dt>Среднее ожидание</dt><dd>${fmt(results.wait_min[item.code], 1)} мин</dd></div>
    <div><dt>Средняя очередь ресурса</dt><dd>${fmt(results.avg_queue[item.res], 1)} ваг.</dd></div>
    <div><dt>Длительность операции<small>Минимум / обычно / максимум</small></dt><dd>${item.t.map(time => fmt(time * (scenarioFor(scenario).params.time_k?.[item.code] ?? 1), 1)).join(" / ")} мин</dd></div>
    <div><dt>Затраты на вагон</dt><dd>${fmt(item.cost)} ₽</dd></div>
  </dl>${branch[stage] ? `<p class="stage-note">${branch[stage]}</p>` : ""}`;
}

function process() {
  const results = resultFor(scenario);
  return heading("Как цистерна проходит завод", "От осмотра на станции до отправки гружёного состава. Здесь можно увидеть, где и почему вагон ждёт.") + scenarioBar() +
    `<div class="process-grid">
      <section class="panel"><h2>Маршрут цистерны</h2><p class="sub">В списке показано среднее ожидание перед каждой операцией. Нажмите на этап, чтобы увидеть длительность операции и загрузку ресурса.</p>
        <ol class="stage-list">${data.stages.map((item, index) =>
          `<li><button class="stage" data-stage="${item.code}" aria-pressed="${stage === item.code}"><span class="stage-index">${index + 1}</span>
          <span>${stageNames[item.code]}</span><b class="${loadClass(results.util[item.res])}">${fmt(results.wait_min[item.code])} мин</b></button></li>`).join("")}</ol>
      </section><section id="stage-detail" class="panel" aria-live="polite">${stageDetail(results)}</section>
    </div>`;
}

function comparison(codes = data.scenarios.filter(item => compared.has(item.code)).map(item => item.code)) {
  if (codes.length < 2) return '<p class="empty">Выберите хотя бы два сценария.</p>';
  const measurements = [
    ["План, ваг./сут", code => scenarioFor(code).params.wagons_per_day, 0],
    ["Отгрузка, ваг./сут", code => resultFor(code).wagons_per_day, 1, Math.max],
    ["Время цикла, ч", code => resultFor(code).cycle_mean_h, 1, Math.min],
    ["Себестоимость, ₽/т", code => resultFor(code).cost_per_t, 0, Math.min],
    ["Дольше 24 ч, %", code => resultFor(code).overnorm_share * 100, 1, Math.min],
    ["Загрузка лаборатории, %", code => resultFor(code).util.R_LAB * 100, 1],
    ["Самый загруженный ресурс", code => resourceNames[rank(resultFor(code))[0][0]]]
  ];
  return `<div class="table-box" tabindex="0" role="region" aria-label="Таблица сравнения">
    <table role="table"><thead role="rowgroup"><tr role="row"><th scope="col">Показатель</th>${codes.map(code => `<th scope="col">${scenarioLabel(code)}</th>`).join("")}</tr></thead>
    <tbody role="rowgroup">${measurements.map(([label, read, digits, selectBest]) => {
      const values = codes.map(code => read(code));
      const rounded = digits === undefined ? values : values.map(value => Number(value.toFixed(digits)));
      const best = selectBest?.(...rounded);
      return `<tr role="row"><th scope="row" role="rowheader">${label}</th>${values.map((value, index) =>
        `<td role="cell" class="${rounded[index] === best ? "best" : ""}"><span class="mobile-cell-label">${scenarioLabel(codes[index])}</span>${digits === undefined ? value : fmt(value, digits)}</td>`).join("")}</tr>`;
    }).join("")}</tbody></table></div>`;
}

function estimatedResources(estimate) {
  const capacity = Object.fromEntries(data.resources.map(item => [item.code, item.capacity]));
  capacity.R_LAB = estimate.lab;
  capacity.R_DOC = estimate.docs;
  const factors = { LAB: estimate.labTime / 100, DOC: estimate.docTime / 100 };
  const ratios = {};
  for (const item of data.stages) {
    const mean = (item.t[0] + item.t[1] + item.t[2]) / 3;
    const rework = ["LOAD", "LAB"].includes(item.code) ? 1 / .96 : 1;
    const demand = estimate.plan / 1440 * mean * item.p * rework * (factors[item.code] ?? 1);
    ratios[item.res] = (ratios[item.res] ?? 0) + demand / capacity[item.res];
  }
  return resourceRows(ratios);
}

function scenarios() {
  return heading("Сценарии отгрузки", "Сценарий — это вариант работы участка. Например, можно поднять план отгрузки и проверить, хватит ли сотрудников.",
    `<a class="action" href="#new">${icon("plus")}Новый сценарий</a>`) +
    savedScenario.list() +
    `<section class="panel reference-panel"><h2>Демонстрационные прогоны</h2>
    <div class="scenario-grid" aria-label="Сценарии для сравнения">${data.scenarios.map(item =>
      `<article class="panel scenario-card">
        <label><input type="checkbox" value="${item.code}" data-compare ${compared.has(item.code) ? "checked" : ""}><span>${scenarioNames[item.code]}</span></label>
        <p class="sub">${scenarioNotes[item.code]}</p>
        <a class="link" href="#overview?scenario=${item.code}">Смотреть прогон ${icon("arrow")}</a></article>`).join("")}</div>
    <div id="comparison" aria-live="polite">${comparison()}</div></section>`;
}

function shippingChart() {
  const canvas = document.getElementById("shipping-chart");
  const caption = document.getElementById("chart-caption");
  const ctx = canvas.getContext("2d");
  const plan = scenarioFor(scenario).params.wagons_per_day;
  const results = resultFor(scenario);
  const days = Object.entries(results.daily);
  const ceiling = Math.ceil(Math.max(plan, ...days.map(([, item]) => item.wagons)) / 20) * 20;
  let active = -1;
  const area = { left: 35, right: 10, bottom: 24, top: 12 };
  let width;
  let stride;

  function draw() {
    const { width: w, height } = canvas.getBoundingClientRect();
    const scale = window.devicePixelRatio || 1;
    width = w;
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const bottom = height - area.bottom;
    const y = value => bottom - (bottom - area.top) * value / ceiling;
    stride = (w - area.left - area.right) / days.length;
    ctx.font = "11px Segoe UI, sans-serif";
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    for (let index = 0; index <= 4; index++) {
      const value = Math.round(ceiling * index / 4);
      const lineY = y(value);
      ctx.strokeStyle = "#e8ebf3";
      ctx.beginPath();
      ctx.moveTo(area.left, lineY);
      ctx.lineTo(w - area.right, lineY);
      ctx.stroke();
      ctx.fillStyle = "#58657b";
      ctx.fillText(value, area.left - 7, lineY);
    }
    days.forEach(([day, item], index) => {
      const x = area.left + stride * (index + .5);
      const barWidth = Math.min(17, stride * .7);
      const top = y(item.wagons);
      ctx.fillStyle = active === index ? "#373ca9" : "#777cdf";
      ctx.beginPath();
      ctx.roundRect(x - barWidth / 2, top, barWidth, bottom - top, [2, 2, 0, 0]);
      ctx.fill();
      const shownDay = Number(day) + 1;
      if ([1, 5, 10, 15, 20, 25, 30].includes(shownDay)) {
        ctx.fillStyle = "#58657b";
        ctx.textAlign = "center";
        ctx.fillText(shownDay, x, height - 9);
      }
    });
    ctx.strokeStyle = "#53617c";
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(area.left, y(plan));
    ctx.lineTo(w - area.right, y(plan));
    ctx.stroke();
    ctx.setLineDash([]);

    const selected = days[active];
    const text = selected
      ? `День ${Number(selected[0]) + 1}: <strong>${selected[1].wagons} ваг.</strong> · план ${plan}`
      : `Среднее по прогонам <strong>${fmt(results.wagons_per_day, 1)} ваг./сут</strong> · план ${plan}`;
    if (caption.innerHTML !== text) caption.innerHTML = text;
  }

  function activate(next) {
    if (next === active) return;
    active = next;
    draw();
  }
  function pick(event) {
    const x = event.clientX - canvas.getBoundingClientRect().left;
    activate(x < area.left || x >= width - area.right ? -1 : Math.floor((x - area.left) / stride));
  }

  const observer = new ResizeObserver(draw);
  observer.observe(canvas);
  canvas.addEventListener("pointermove", pick);
  canvas.addEventListener("click", pick);
  canvas.addEventListener("pointerleave", event => { if (event.pointerType === "mouse") activate(-1); });
  canvas.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "Escape"].includes(event.key)) return;
    event.preventDefault();
    activate(event.key === "Escape" ? -1 : Math.max(0, Math.min(days.length - 1, active + (event.key === "ArrowRight" ? 1 : -1))));
  });
  draw();
  return () => observer.disconnect();
}

const views = { overview, process, scenarios, new: savedScenario.form, result: savedScenario.detail };

function render({ focus = false } = {}) {
  releaseChart();
  releaseChart = () => {};
  const page = route();
  document.getElementById("page-label").textContent = titles[page];
  document.title = titles[page] + " — ГПЗ-Синтез";
  for (const link of document.querySelectorAll("[data-page]")) {
    const section = page === "new" || page === "result" ? "scenarios" : page;
    if (link.dataset.page === section) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  workspace.innerHTML = views[page]();
  if (page === "overview") releaseChart = shippingChart();
  if (focus) {
    workspace.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

for (const mount of document.querySelectorAll("[data-icon]")) mount.innerHTML = icon(mount.dataset.icon);
window.addEventListener("hashchange", () => { if (location.hash !== "#workspace") render({ focus: true }); });

workspace.addEventListener("change", event => {
  const input = event.target;
  if (input.id === "active-scenario") {
    const page = route();
    scenario = input.value;
    const newHash = `#${page}?scenario=${scenario}${page === "process" ? "&stage=" + stage : ""}`;
    history.replaceState(null, "", newHash);
    render();
    document.getElementById("active-scenario").focus({ preventScroll: true });
  } else if (input.hasAttribute("data-compare")) {
    if (input.checked) compared.add(input.value);
    else compared.delete(input.value);
    document.getElementById("comparison").innerHTML = comparison();
  }
});

workspace.addEventListener("click", event => {
  const button = event.target.closest("[data-stage]");
  if (!button) return;
  stage = button.dataset.stage;
  history.replaceState(null, "", `#process?scenario=${scenario}&stage=${stage}`);
  for (const other of workspace.querySelectorAll("[data-stage]")) {
    other.setAttribute("aria-pressed", String(other === button));
  }
  document.getElementById("stage-detail").innerHTML = stageDetail(resultFor(scenario));
  if (window.matchMedia("(max-width: 600px)").matches) {
    document.getElementById("stage-detail").scrollIntoView({ block: "nearest" });
  }
});

render();
savedScenario.connect();
