"use strict";

const savedScenario = (() => {
  const items = new Map();
  const fields = [
    { key: "plan", label: "План отгрузки", hint: "Сколько цистерн в среднем поступает на участок за сутки.", min: 60, max: 130, unit: " ваг./сут", initial: 80 },
    { key: "lab", label: "Лаборанты", hint: "Сколько проб можно анализировать одновременно.", min: 1, max: 7, unit: "", initial: 3 },
    { key: "docs", label: "Сотрудники по документам", hint: "Сколько вагонов можно оформлять одновременно.", min: 1, max: 6, unit: "", initial: 2 },
    { key: "labTime", label: "Время анализа пробы", hint: "100% — обычные 45 мин. Меньше — анализ быстрее.", minutes: 45, min: 40, max: 100, unit: "%", initial: 100 },
    { key: "docTime", label: "Время оформления вагона", hint: "100% — обычные 25 мин. Меньше — документы готовы раньше.", minutes: 25, min: 30, max: 100, unit: "%", initial: 100 },
    { key: "extraCost", label: "Дополнительные расходы", hint: "Например, ежедневная стоимость нового оборудования. Без доплаты оставьте 0.", min: 0, max: 1000000, unit: " ₽/сут", initial: 0 }
  ];
  const initial = Object.fromEntries(fields.map(field => [field.key, field.initial]));
  const example = { ...initial, plan: 96, lab: 4, docs: 3 };
  const indicators = [
    { key: "wagons_per_day", label: "Отгрузка", symbol: "wagon", digits: 1, unit: "ваг./сут", note: "Сколько цистерн в среднем отправляется за сутки.", lowerBetter: false },
    { key: "cycle_mean_h", label: "Время на заводе", symbol: "clock", digits: 1, unit: "ч", note: "Среднее время от прибытия до отправки, включая все очереди.", lowerBetter: true },
    { key: "cost_per_t", label: "Стоимость отгрузки", symbol: "ruble", digits: 0, unit: "₽/т", note: "Затраты на людей, оборудование и обработку в расчёте на тонну груза.", lowerBetter: true }
  ];
  const statuses = {
    draft: "Черновик", queued: "В очереди", running: "Идёт расчёт",
    completed: "Рассчитан", failed: "Нужен повтор"
  };
  const symbols = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const escape = value => String(value).replace(/[&<>"']/g, char => symbols[char]);
  const get = code => items.get(code);
  const busy = item => item.status === "queued" || item.status === "running";
  const routeId = () => new URLSearchParams(location.hash.split("?")[1]).get("id");
  const urlFor = id => "#result?id=" + id;
  let availability = "loading";
  let polling = false;
  let revision = 0;
  let syncing;
  let removeNotice = "";

  function remember(item) {
    revision++;
    items.set(item.id, item);
  }

  function scenarioFor(code) {
    const item = get(code);
    if (!item) return undefined;
    return {
      code, name: item.name,
      params: {
        wagons_per_day: item.params.plan,
        cap: { R_LAB: item.params.lab, R_DOC: item.params.docs },
        time_k: { LAB: item.params.labTime / 100, DOC: item.params.docTime / 100 }
      }
    };
  }

  function completed() {
    return [...items.values()].filter(item => item.status === "completed").map(item => scenarioFor(item.id));
  }

  async function request(path, body, method = body === undefined ? "GET" : "POST") {
    const options = body === undefined ? { method } : {
      method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
    };
    let response;
    try {
      response = await fetch("/api/scenarios" + path, options);
      if (!response.headers.get("Content-Type")?.includes("application/json")) throw Error();
    } catch {
      throw Error("Нет связи с сервером кабинета. Проверьте, запущен ли сервер, и повторите.");
    }
    const payload = await response.json();
    if (!response.ok) throw Error(payload.error ?? "Запрос не выполнен. Повторите попытку.");
    return payload;
  }

  function serverMessage() {
    return availability === "loading" ? "Загружаем сохранённые сценарии…" :
      "Нет связи с сервером. Для сохранения и расчёта откройте кабинет через сервер.";
  }

  function badge(item) {
    return `<span class="run-badge ${item.status}"><i></i>${statuses[item.status]}</span>`;
  }

  function listBody() {
    if (availability !== "ready") return `<p class="sub">${serverMessage()}</p>`;
    if (!items.size) return `<div class="empty-state"><span class="feature-icon">${icon("scenarios")}</span>
      <div><h3>У вас пока нет сценариев</h3><p class="sub">Измените параметры базовой модели, чтобы проверить свою гипотезу.</p></div>
      <a class="link" href="#new">Создать сценарий ${icon("arrow")}</a></div>`;
    return `<ul class="saved-list">${[...items.values()].map(item =>
      `<li class="saved-entry"><a class="saved-row" href="${urlFor(item.id)}"><span class="feature-icon">${icon("scenarios")}</span>
        <span class="saved-name"><strong>${escape(item.name)}</strong><small>План ${fmt(item.params.plan)} ваг./сутки</small></span>
        ${badge(item)}<span class="saved-arrow">${icon("arrow")}</span></a>
        <button class="delete-icon" type="button" data-delete-scenario="${item.id}" aria-label="Удалить сценарий «${escape(item.name)}»" title="Удалить сценарий">${icon("trash")}</button></li>`).join("")}</ul>`;
  }

  function list() {
    return `<section class="panel saved-panel"><h2 id="saved-list-title" tabindex="-1">Мои сценарии</h2>
      <p id="scenario-action-status" class="form-message" role="status">${escape(removeNotice)}</p><div id="saved-list-body">${listBody()}</div></section>`;
  }

  function backLink() {
    return '<a href="#scenarios" class="back-link">← К сценариям</a>';
  }

  function steps(current) {
    const labels = ["Параметры", "Расчёт", "Сравнение"];
    return `<ol class="workflow" aria-label="Шаги сценария">${labels.map((label, index) => {
      const status = index < current ? " done" : index === current ? " current" : "";
      return `<li class="workflow-step${status}" ${index === current ? 'aria-current="step"' : ""}>
        <span class="step-mark" aria-hidden="true">${index < current ? icon("check") : index + 1}</span><span>${label}</span></li>`;
    }).join("")}</ol>`;
  }

  function formatParam(field, value) {
    if (field.minutes) return fmt(field.minutes * value / 100, 1).replace(/,0$/, "") + " мин (" + value + "%)";
    return fmt(value) + field.unit;
  }

  function form() {
    const template = new URLSearchParams(location.hash.split("?")[1]).get("from");
    if (template && availability === "loading") return backLink() + heading("Новый сценарий", serverMessage());
    const defaults = get(template)?.params ?? initial;
    const fieldMarkup = fields.slice(0, -1).map(field =>
      `<label class="range parameter-field" for="param-${field.key}">
        <span>${field.label}</span><output aria-hidden="true" id="value-${field.key}" for="param-${field.key}">${formatParam(field, defaults[field.key])}</output>
        <input required name="${field.key}" id="param-${field.key}" data-parameter type="range" min="${field.min}" max="${field.max}"
          aria-describedby="hint-${field.key}" aria-valuetext="${formatParam(field, defaults[field.key])}" value="${defaults[field.key]}">
        <small class="field-hint" id="hint-${field.key}">${field.hint}</small></label>`).join("");
    return backLink() + heading("Новый сценарий", "Задайте условия работы участка. После сохранения вы сможете запустить имитацию и увидеть, что изменилось относительно базы.") + steps(0) +
      `<div class="builder-grid">
        <form class="panel editor-panel" id="scenario-form">
          <div class="section-head"><div><h2>Параметры сценария</h2><p class="sub">${template && get(template) ? "Исходный сценарий: " + escape(get(template).name) : "Исходные параметры взяты из базового сценария."}</p></div></div>
          <div class="form-example"><span><strong>С чего начать?</strong> Проверьте план 96 вагонов с дополнительным лаборантом и сотрудником по документам.</span>
            <button type="button" class="action secondary" id="use-example">Подставить пример</button></div>
          <label class="text-field" for="scenario-name">Название
            <input required id="scenario-name" name="name" type="text" maxlength="80" placeholder="Например, «Усиление лаборатории»" autocomplete="off"></label>
          <div class="parameter-grid">${fieldMarkup}
            <label class="text-field param-cost" for="param-extraCost">Дополнительные расходы, ₽/сут
              <input required id="param-extraCost" name="extraCost" type="number" min="0" max="1000000" step="1" aria-describedby="hint-extraCost" value="${defaults.extraCost}">
              <small class="field-hint" id="hint-extraCost">${fields.at(-1).hint}</small></label>
          </div>
          <div class="editor-actions"><button type="submit" class="action">${icon("check")}Сохранить сценарий</button>
            <p class="form-message" id="save-message" role="status"></p></div>
        </form>
        <aside class="panel estimate-panel"><span class="feature-icon">${icon("activity")}</span><h2>Хватит ли ресурсов</h2>
          <p class="sub">Предварительная оценка по введённым параметрам. При 100% и выше ресурс не успевает обслуживать поток, и очередь может расти. Время ожидания и выпуск появятся после расчёта.</p>
          <div id="estimate-results" class="resources">${estimatedResources(defaults)}</div>
        </aside>
      </div>`;
  }

  function detailParams(item) {
    return `<dl class="facts">${fields.map(field =>
      `<div><dt>${field.label}</dt><dd>${formatParam(field, item.params[field.key])}</dd></div>`).join("")}</dl>`;
  }

  function runContent(item) {
    if (item.status === "completed") {
      return `<div class="run-mark complete">${icon("check")}</div><h2>Расчёт завершён</h2>
        <p class="sub">Показатели усреднены по пяти прогонам. На дашборде можно посмотреть отдельные дни отгрузки и очереди по этапам.</p>
        <a href="#overview?scenario=${item.id}" class="action secondary">Открыть дашборд ${icon("arrow")}</a>`;
    }
    if (busy(item)) {
      const stageText = item.status === "queued" ? "Ожидает запуска" : "Просчитано повторов: " + item.progress + " из 5";
      return `<div class="run-mark in-progress">${icon("activity")}</div><h2>${statuses[item.status]}</h2>
        <p class="sub">${stageText}</p><progress class="run-progress" value="${item.progress}" max="5" aria-label="Завершённые повторы"></progress>
        <p class="sub">Можно перейти в другой раздел. Результат появится в сценарии.</p>`;
    }
    const failed = item.status === "failed";
    return `<div class="run-mark">${icon("play")}</div><h2>${failed ? "Повторить расчёт" : "Готов к расчёту"}</h2>
      <p class="sub">${failed ? escape(item.error) : "Сценарий сохранён. Симулятор пять раз смоделирует 30 суток работы и покажет, как изменятся выпуск, задержки и затраты."}</p>
      <button class="action" type="button" data-run="${item.id}">${icon("play")}${failed ? "Запустить снова" : "Запустить расчёт"}</button>`;
  }

  function metricBars(item, key) {
    const indicator = indicators.find(entry => entry.key === key);
    const base = data.results.BASE[key];
    const value = item.result[key];
    const max = Math.max(base, value, 1);
    const row = (label, amount, kind) => `<div class="compare-bar-row ${kind}"><div><span>${label}</span><strong>${fmt(amount, indicator.digits)} ${indicator.unit}</strong></div>
      <span class="compare-track" aria-hidden="true"><span style="--fill:${100 * amount / max}%"></span></span></div>`;
    return `<p class="sub">${indicator.note}</p>${row("Базовый сценарий", base, "reference")}${row("Ваш сценарий", value, "candidate")}`;
  }

  function score(item) {
    const result = item.result;
    const base = data.results.BASE;
    const [resource, utilization] = rank(result)[0];
    const cards = indicators.map(({ label, symbol, key, digits, unit, lowerBetter }) => {
      const gap = result[key] - base[key];
      const tone = (lowerBetter ? gap < 0 : gap > 0) ? "good" : "bad";
      const delta = Math.abs(gap) < 0.5 * 10 ** -digits ? "На уровне базы" :
        `<strong class="${tone}">${gap > 0 ? "+" : "−"}${fmt(Math.abs(gap), digits)} ${unit}</strong> к базе`;
      return metric(label, symbol, result[key], digits, unit, delta);
    }).join("");
    const plan = item.params.plan;
    const gap = plan - result.wagons_per_day;
    const planStatus = gap <= 0 ? "По модели участок справляется с планом." :
      "До заданного плана не хватает " + (gap < .05 ? "менее 0,1" : fmt(gap, 1)) + " ваг./сут.";
    return `<section class="result-section" aria-label="Результаты расчёта">
      <div class="insight ${gap > .05 ? "insight-warn" : ""}"><span class="feature-icon">${icon("activity")}</span>
        <div><h2>Выпуск ${fmt(result.wagons_per_day, 1)} при плане ${fmt(plan)} ваг./сут</h2>
        <p>${planStatus} Сильнее всего загружен ресурс «${resourceNames[resource]}» (${fmt(utilization * 100, 1)}%).</p></div></div>
      <div class="metrics">${cards}${metric("Самый занятый ресурс", "activity", utilization * 100, 1, "%", resourceNames[resource])}</div>
      <div class="panel result-compare"><div class="section-head report-heading"><div><h2>Что изменилось относительно базы</h2>
        <p class="sub">База показывает прежнюю схему отгрузки с планом 80 вагонов в сутки. Выберите показатель для сравнения.</p></div>${reportLink(item.id)}</div>
        <div class="metric-switch" role="group" aria-label="Показатель для сравнения">${indicators.map((indicator, index) =>
          `<button type="button" data-result-metric="${indicator.key}" aria-pressed="${index === 0}">${indicator.label}</button>`).join("")}</div>
        <div id="result-bars" aria-live="polite">${metricBars(item, indicators[0].key)}</div>
        ${explanation("Все показатели в таблице", comparison(["BASE", item.id]))}
      </div></section>`;
  }

  function detail() {
    const item = get(routeId());
    if (!item) return backLink() + heading("Сценарий", availability === "ready" ? "Сценарий не найден." : serverMessage());
    const current = item.status === "completed" ? 2 : 1;
    const results = `<div id="scenario-score">${item.result ? score(item) : ""}</div>`;
    return backLink() + heading(escape(item.name), "План " + fmt(item.params.plan) + " ваг./сутки",
      `<div class="page-actions"><a class="action secondary" href="#new?from=${item.id}">${icon("plus")}Создать на основе</a>
        <button class="action danger-outline" type="button" data-delete-scenario="${item.id}">${icon("trash")}Удалить сценарий</button></div>`) +
      `<div id="detail-steps">${steps(current)}</div>${item.result ? results : ""}<div class="builder-grid detail-grid">
        <section class="panel"><div class="section-head"><h2>Параметры</h2></div>${detailParams(item)}</section>
        <section class="panel run-panel"><div id="run-state" aria-live="polite">${runContent(item)}</div>
          <p id="run-message" class="form-message" role="status"></p></section>
      </div>${item.result ? "" : results}`;
  }

  function applyUpdates() {
    const listElement = document.getElementById("saved-list-body");
    if (listElement) {
      const link = listElement.contains(document.activeElement) ? document.activeElement.getAttribute("href") : null;
      listElement.innerHTML = listBody();
      if (link) [...listElement.querySelectorAll("a")].find(item => item.getAttribute("href") === link)?.focus();
      document.getElementById("scenario-action-status").textContent = removeNotice;
    }
    const item = get(routeId());
    const state = document.getElementById("run-state");
    if (state && !item) {
      render();
    } else if (state && item) {
      state.innerHTML = runContent(item);
      document.getElementById("run-message").textContent = "";
      if (item.result && !document.getElementById("scenario-score").hasChildNodes()) {
        document.getElementById("detail-steps").innerHTML = steps(2);
        const results = document.getElementById("scenario-score");
        results.innerHTML = score(item);
        document.querySelector(".detail-grid").before(results);
      }
    }
  }

  async function refresh() {
    const requestedRevision = revision;
    try {
      const list = await request("");
      if (requestedRevision !== revision) return true;
      const previous = JSON.stringify([...items.values()]);
      const wasReady = availability === "ready";
      items.clear();
      for (const item of list) items.set(item.id, item);
      availability = "ready";
      if (!wasReady || previous !== JSON.stringify(list)) {
        if (!wasReady && (route() !== "new" || !document.getElementById("scenario-form"))) render();
        else applyUpdates();
      }
      return true;
    } catch {
      if (availability === "loading") {
        availability = "unavailable";
        if (route() === "result" || (route() === "new" && !document.getElementById("scenario-form"))) render();
        else applyUpdates();
      }
      return false;
    }
  }

  function sync() {
    syncing ??= refresh().finally(() => { syncing = undefined; });
    return syncing;
  }

  async function watch() {
    if (polling) return;
    polling = true;
    try {
      while ([...items.values()].some(busy)) {
        await new Promise(resolve => setTimeout(resolve, 650));
        const connected = await sync();
        if (!connected) {
          const message = document.getElementById("run-message");
          if (message) message.textContent = "Связь прервалась. Проверяем подключение…";
          await new Promise(resolve => setTimeout(resolve, 1750));
        }
      }
    } finally {
      polling = false;
    }
  }

  function values(formElement) {
    const formData = new FormData(formElement);
    return Object.fromEntries(fields.map(field => [field.key, Number(formData.get(field.key))]));
  }

  function updateFormEstimate(formElement) {
    const settings = values(formElement);
    for (const field of fields.slice(0, -1)) {
      const input = formElement.elements[field.key];
      const display = formatParam(field, settings[field.key]);
      document.getElementById("value-" + field.key).textContent = display;
      input.setAttribute("aria-valuetext", display);
    }
    document.getElementById("estimate-results").innerHTML = estimatedResources(settings);
  }

  function connectDeletion() {
    const dialog = document.getElementById("delete-scenario-dialog");
    const form = document.getElementById("delete-scenario-form");
    const cancel = document.getElementById("cancel-delete-scenario");
    const confirm = form.querySelector('[type="submit"]');
    const description = document.getElementById("delete-scenario-description");
    const message = document.getElementById("delete-scenario-message");
    let target;

    workspace.addEventListener("click", event => {
      const button = event.target.closest("[data-delete-scenario]");
      if (!button) return;
      target = get(button.dataset.deleteScenario);
      if (!target) return;
      description.textContent = "«" + target.name + "» и его результаты будут удалены. Восстановить их через кабинет нельзя.";
      message.textContent = "";
      dialog.showModal();
    });
    cancel.addEventListener("click", () => dialog.close());
    dialog.addEventListener("cancel", event => {
      if (confirm.disabled) event.preventDefault();
    });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const item = target;
      if (!item || confirm.disabled) return;
      confirm.disabled = true;
      cancel.disabled = true;
      message.textContent = "Удаляем сценарий…";
      try {
        await request("/" + item.id, undefined, "DELETE");
        revision++;
        items.delete(item.id);
        removeNotice = "Сценарий «" + item.name + "» удалён.";
        dialog.close();
        if (route() === "result" && routeId() === item.id) {
          location.hash = "#scenarios";
        } else {
          applyUpdates();
          document.getElementById("saved-list-title")?.focus();
        }
      } catch (error) {
        message.textContent = error.message;
      } finally {
        confirm.disabled = false;
        cancel.disabled = false;
      }
    });
  }

  function connect() {
    connectDeletion();
    sync().then(watch);
    window.addEventListener("hashchange", () => {
      if ((route() === "scenarios" || route() === "result") && !polling) sync().then(watch);
    });
    workspace.addEventListener("input", event => {
      if (!event.target.hasAttribute("data-parameter")) return;
      updateFormEstimate(event.target.form);
    });
    workspace.addEventListener("submit", async event => {
      if (event.target.id !== "scenario-form") return;
      event.preventDefault();
      const formElement = event.target;
      const button = formElement.querySelector('button[type="submit"]');
      const message = document.getElementById("save-message");
      const name = formElement.elements.name.value.trim();
      if (!name) {
        message.textContent = "Введите название сценария.";
        formElement.elements.name.focus();
        return;
      }
      button.disabled = true;
      message.textContent = "Сохраняем сценарий…";
      try {
        const item = await request("", { name, params: values(formElement) });
        remember(item);
        availability = "ready";
        if (formElement.isConnected) location.hash = urlFor(item.id);
      } catch (error) {
        message.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    });
    workspace.addEventListener("click", async event => {
      if (event.target.closest("#use-example")) {
        const formElement = document.getElementById("scenario-form");
        for (const field of fields) formElement.elements[field.key].value = example[field.key];
        if (!formElement.elements.name.value.trim()) formElement.elements.name.value = "Рост отгрузки с усилением команды";
        updateFormEstimate(formElement);
        document.getElementById("save-message").textContent = "Пример подставлен. Его можно изменить перед сохранением.";
        return;
      }
      const metricButton = event.target.closest("[data-result-metric]");
      if (metricButton) {
        for (const option of workspace.querySelectorAll("[data-result-metric]")) {
          option.setAttribute("aria-pressed", String(option === metricButton));
        }
        document.getElementById("result-bars").innerHTML = metricBars(get(routeId()), metricButton.dataset.resultMetric);
        return;
      }
      const button = event.target.closest("[data-run]");
      if (!button) return;
      const identifier = button.dataset.run;
      const message = document.getElementById("run-message");
      button.disabled = true;
      message.textContent = "Запускаем расчёт…";
      try {
        const item = await request("/" + identifier + "/run", {});
        if (!items.has(item.id)) return;
        remember(item);
        if (route() === "result" && routeId() === identifier) applyUpdates();
        watch();
      } catch (error) {
        message.textContent = error.message;
        button.disabled = false;
      }
    });
  }

  return { escape, get, scenarioFor, completed, list, form, detail, connect };
})();
