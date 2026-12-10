#!/usr/bin/env python3
"""
Цифровой двойник участка отгрузки СУГ (условный ГПЗ ПАО «Газпром»).
Дискретно-событийная имитационная модель + генератор синтетических данных.

ВСЕ ДАННЫЕ СИНТЕТИЧЕСКИЕ (I этап хакатона). Генерация детерминирована (seed).

Запуск:  python3 tools/sim.py
Результат: data/*.csv, data/gpz_twin.sqlite, mockups/data.js
"""
import csv
import heapq
import json
import math
import os
import random
import sqlite3
import statistics
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
MOCK = os.path.join(ROOT, "mockups")
SEED = 20261109

# --------------------------------------------------------------------------
# 1. Справочники (синтетические)
# --------------------------------------------------------------------------
ENTERPRISE = {
    "id": 1,
    "name": "Условный газоперерабатывающий завод «ГПЗ-Синтез» (ПАО «Газпром»)",
    "short_name": "ГПЗ-Синтез",
    "industry": "Переработка природного газа и газового конденсата",
    "note": "Синтетическое предприятие для хакатона; данные не являются данными ПАО «Газпром»",
}

SITES = [
    # id, code, name, type
    (1, "ZU",  "Заводоуправление",                            "admin"),
    (2, "UOG", "Установка очистки газа от H2S/CO2 (аминовая)", "production"),
    (3, "GFU", "Газофракционирующая установка (ГФУ)",          "production"),
    (4, "TP",  "Товарный парк СУГ (шаровые резервуары)",       "storage"),
    (5, "RS",  "Ж/д станция примыкания и ПТО",                 "logistics"),
    (6, "PPC", "Пункт подготовки цистерн",                     "logistics"),
    (7, "EST", "Эстакада налива СУГ (8 стояков)",              "logistics"),
    (8, "LAB", "Центральная заводская лаборатория (ЦЗЛ)",      "quality"),
    (9, "TO",  "Товарно-транспортный отдел (ТТО)",             "sales"),
    (10, "CDP", "Центральный диспетчерский пункт (ЦДП)",       "management"),
]

# Ресурсы: id, code, name, type, capacity, cost_per_hour (₽ за ед. мощности в час, постоянные), site
RESOURCES = [
    (1, "R_INSP", "Осмотрщик вагонов ПТО",              "staff",     3, 1150, 5),
    (2, "R_PREP", "Пост пропарки/дегазации цистерн",     "equipment", 2, 2600, 6),
    (3, "R_LOCO", "Маневровый тепловоз ТЭМ18",           "equipment", 1, 5200, 5),
    (4, "R_RISER","Наливной стояк АСН",                  "equipment", 8,  950, 7),
    (5, "R_LAB",  "Лаборант химического анализа (ЦЗЛ)",  "staff",     3, 1050, 8),
    (6, "R_SCALE","Вагонные весы ВТВ-150",               "equipment", 1,  700, 7),
    (7, "R_DOC",  "Оператор товарный (оформление)",      "staff",     2,  980, 9),
]

# Этапы процесса: id, code, name, resource_code, tri(min, mode, max) мин, var_cost ₽/вагон, probability, bpmn_type
STAGES = [
    (1, "ARR",   "Приём вагонов и технический осмотр",       "R_INSP",  (20, 30, 45),  450, 1.00, "task"),
    (2, "PREP",  "Пропарка/дегазация цистерны",              "R_PREP",  (90, 120, 180), 18500, 0.15, "task"),
    (3, "FEED",  "Подача вагона на эстакаду",                "R_LOCO",  (4, 6, 9),     900, 1.00, "task"),
    (4, "LOAD",  "Налив СУГ и отбор пробы",                  "R_RISER", (65, 85, 115), 1300, 1.00, "task"),
    (5, "LAB",   "Лабораторный анализ пробы (ГОСТ Р 52087)", "R_LAB",   (30, 45, 70),  2100, 1.00, "task"),
    (6, "WEIGH", "Взвешивание и коммерческий учёт",          "R_SCALE", (5, 8, 12),    150, 1.00, "task"),
    (7, "DOC",   "Оформление паспорта качества и накладной", "R_DOC",   (15, 25, 40),  300, 1.00, "task"),
    (8, "DISP",  "Сборка состава и отправка",                "R_LOCO",  (4, 6, 9),     900, 1.00, "task"),
]
# Переналив: доля проб, не прошедших анализ -> повторный налив (корректировка) и анализ
REJECT_P = 0.04
WAGON_TONNES = (27.5, 29.0, 30.5)   # масса СУГ в цистерне, т
WAGON_HOUR_COST = 190               # плата за пользование вагоном, ₽/ваг·ч
OVERTIME_NORM_H = 24                # норматив нахождения вагона на заводе, ч

SCENARIOS = [
    # id, code, name, description, params
    (1, "BASE", "Базовый",
     "Текущая организация: 80 ваг/сут, 3 осмотрщика, 3 лаборанта, 2 оператора, бумажный документооборот",
     {"wagons_per_day": 80}),
    (2, "GROW", "Рост отгрузки +20%",
     "План отгрузки увеличен до 96 ваг/сут без изменения ресурсов",
     {"wagons_per_day": 96}),
    (3, "STAFF", "Рост +20% и доп. персонал",
     "96 ваг/сут, +1 лаборант ЦЗЛ и +1 товарный оператор в смену",
     {"wagons_per_day": 96, "cap": {"R_LAB": 4, "R_DOC": 3}}),
    (4, "DIGI", "Рост +20% и цифровизация",
     "96 ваг/сут без найма: поточный хроматограф (анализ −35%) и ЭДО с перевозчиком (оформление −60%)",
     {"wagons_per_day": 96, "time_k": {"LAB": 0.65, "DOC": 0.40}, "extra_fixed_rub_day": 18000}),
]

SIM_DAYS = 30
WARMUP_DAYS = 2
REPLICATIONS = 5
TRAIN_SIZE = 20   # вагонов в подаче


# --------------------------------------------------------------------------
# 2. Мини-движок дискретно-событийного моделирования
# --------------------------------------------------------------------------
class Resource:
    def __init__(self, env, code, capacity):
        self.env, self.code, self.capacity = env, code, capacity
        self.busy = 0
        self.queue = []
        self.busy_time = 0.0
        self.last_t = 0.0
        self.max_q = 0
        self.q_area = 0.0

    def _acc(self):
        dt = self.env.now - self.last_t
        self.busy_time += self.busy * dt
        self.q_area += len(self.queue) * dt
        self.last_t = self.env.now

    def request(self, proc):
        self._acc()
        if self.busy < self.capacity:
            self.busy += 1
            self.env.schedule(0, proc)
        else:
            self.queue.append(proc)
            self.max_q = max(self.max_q, len(self.queue))

    def release(self):
        self._acc()
        if self.queue:
            nxt = self.queue.pop(0)
            self.env.schedule(0, nxt)
        else:
            self.busy -= 1


class Env:
    def __init__(self):
        self.now = 0.0
        self.heap = []
        self.seq = 0

    def schedule(self, delay, proc, value=None):
        self.seq += 1
        heapq.heappush(self.heap, (self.now + delay, self.seq, proc, value))

    def run(self, until):
        while self.heap and self.heap[0][0] <= until:
            t, _, proc, value = heapq.heappop(self.heap)
            self.now = t
            self.step(proc, value)
        self.now = until

    def step(self, proc, value=None):
        try:
            cmd = proc.send(value)
        except StopIteration:
            return
        kind, arg = cmd
        if kind == "delay":
            self.schedule(arg, proc)
        elif kind == "acquire":
            arg.request(proc)


def tri(rng, a, m, b, k=1.0):
    return rng.triangular(a, b, m) * k


def run_once(scn_params, rng, arr_rng, log=None):
    env = Env()
    caps = {r[1]: r[4] for r in RESOURCES}
    caps.update(scn_params.get("cap", {}))
    time_k = scn_params.get("time_k", {})
    res = {code: Resource(env, code, c) for code, c in caps.items()}
    stage_by_code = {s[1]: s for s in STAGES}
    finished = []
    stage_wait = defaultdict(list)
    var_cost = [0.0]
    horizon = SIM_DAYS * 1440

    def wagon(wid, t_arr):
        rec = {"wagon": wid, "arrive": t_arr, "tonnes": rng.triangular(WAGON_TONNES[0], WAGON_TONNES[2], WAGON_TONNES[1])}
        seq = ["ARR", "PREP", "FEED", "LOAD", "LAB", "WEIGH", "DOC", "DISP"]
        i = 0
        while i < len(seq):
            code = seq[i]
            st = stage_by_code[code]
            if st[6] < 1.0 and rng.random() > st[6]:
                i += 1
                continue
            r = res[st[3]]
            t_req = env.now
            yield ("acquire", r)
            stage_wait[code].append(env.now - t_req)
            t_start = env.now
            yield ("delay", tri(rng, *st[4], time_k.get(code, 1.0)))
            r.release()
            var_cost[0] += st[5]
            if log is not None:
                log.append((wid, code, round(t_req, 2), round(t_start, 2), round(env.now, 2)))
            if code == "LAB" and rng.random() < REJECT_P:
                i = seq.index("LOAD")   # возврат на корректировку налива
                continue
            i += 1
        rec["depart"] = env.now
        finished.append(rec)

    def arrivals():
        wpd = scn_params["wagons_per_day"]
        trains_per_day = wpd / TRAIN_SIZE
        mean_gap = 1440 / trains_per_day
        wid = 0
        while True:
            for _ in range(TRAIN_SIZE):
                wid += 1
                p = wagon(wid, env.now)
                env.step(p)
            yield ("delay", mean_gap * arr_rng.uniform(0.6, 1.4))

    env.step(arrivals())
    env.run(horizon)
    for r in res.values():
        r._acc()

    warm = WARMUP_DAYS * 1440
    eff_days = SIM_DAYS - WARMUP_DAYS
    done = [f for f in finished if f["arrive"] >= warm]
    cyc = [(f["depart"] - f["arrive"]) / 60 for f in done]
    shipped = [f for f in finished if f["depart"] >= warm]
    fixed = sum(caps[r[1]] * r[5] for r in RESOURCES) * 24 * SIM_DAYS
    fixed += scn_params.get("extra_fixed_rub_day", 0) * SIM_DAYS
    wagon_cost = sum((f["depart"] - f["arrive"]) / 60 for f in finished) * WAGON_HOUR_COST
    total_cost = fixed + var_cost[0] + wagon_cost
    all_tonnes = sum(f["tonnes"] for f in finished)
    daily = defaultdict(lambda: {"wagons": 0, "tonnes": 0.0, "cycle": []})
    for f in finished:
        d = int(f["depart"] // 1440)
        daily[d]["wagons"] += 1
        daily[d]["tonnes"] += f["tonnes"]
        daily[d]["cycle"].append((f["depart"] - f["arrive"]) / 60)
    return {
        "cycle_mean_h": statistics.mean(cyc),
        "cycle_p95_h": sorted(cyc)[int(0.95 * len(cyc)) - 1],
        "overnorm_share": sum(1 for c in cyc if c > OVERTIME_NORM_H) / len(cyc),
        "wagons_per_day": len(shipped) / eff_days,
        "tonnes_per_day": sum(f["tonnes"] for f in shipped) / eff_days,
        "util": {c: r.busy_time / (r.capacity * horizon) for c, r in res.items()},
        "avg_queue": {c: r.q_area / horizon for c, r in res.items()},
        "max_queue": {c: r.max_q for c, r in res.items()},
        "wait_min": {c: statistics.mean(v) if v else 0 for c, v in stage_wait.items()},
        "cost_per_t": total_cost / all_tonnes,
        "cost_total_mln": total_cost / 1e6,
        "daily": {d: {"wagons": v["wagons"], "tonnes": round(v["tonnes"], 1),
                      "cycle_h": round(statistics.mean(v["cycle"]), 2)} for d, v in sorted(daily.items())},
    }


def avg_runs(runs):
    out = {}
    for k in ("cycle_mean_h", "cycle_p95_h", "overnorm_share", "wagons_per_day", "tonnes_per_day", "cost_per_t", "cost_total_mln"):
        out[k] = statistics.mean(r[k] for r in runs)
    for k in ("util", "avg_queue", "max_queue", "wait_min"):
        keys = runs[0][k].keys()
        out[k] = {c: statistics.mean(r[k].get(c, 0) for r in runs) for c in keys}
    out["daily"] = runs[0]["daily"]
    return out


ROLES = [
    (1, "admin", "Администратор системы"),
    (2, "analyst", "Аналитик процессов"),
    (3, "manager", "Руководитель (просмотр дашбордов)"),
    (4, "dispatcher", "Диспетчер (просмотр дашборда)"),
]
USERS = [
    # синтетические учётные записи, без реальных ПДн
    (1, "admin01", "Администратор", 1),
    (2, "analyst01", "Аналитик 1", 2),
    (3, "analyst02", "Аналитик 2", 2),
    (4, "head01", "Начальник ТТО", 3),
    (5, "disp01", "Диспетчер ЦДП", 4),
]


def write_csv(name, header, rows):
    with open(os.path.join(DATA, name), "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


def main():
    os.makedirs(DATA, exist_ok=True)
    os.makedirs(MOCK, exist_ok=True)
    results = {}
    event_log = []
    for sid, code, name, desc, params in SCENARIOS:
        runs = []
        for rep in range(REPLICATIONS):
            rng = random.Random(SEED + rep)          # общие случайные числа
            arr_rng = random.Random(SEED * 7 + rep)  # отдельный поток прибытий
            log = event_log if (code == "BASE" and rep == 0) else None
            runs.append(run_once(params, rng, arr_rng, log))
        results[code] = avg_runs(runs)
        r = results[code]
        bott = max(r["util"], key=r["util"].get)
        print(f"{code:6} cycle={r['cycle_mean_h']:.1f}h p95={r['cycle_p95_h']:.1f}h "
              f"out={r['wagons_per_day']:.1f} ваг/сут {r['tonnes_per_day']:.0f} т/сут "
              f"cost={r['cost_per_t']:.0f} ₽/т bottleneck={bott} {r['util'][bott]:.0%} "
              f"overnorm={r['overnorm_share']:.0%}")
        print("        util:", {k: f"{v:.0%}" for k, v in r["util"].items()})
        print("        wait:", {k: f"{v:.0f}" for k, v in r["wait_min"].items()})

    # заполнить кейсы до/после
    # ---- CSV ----
    write_csv("enterprise.csv", list(ENTERPRISE.keys()), [list(ENTERPRISE.values())])
    write_csv("site.csv", ["id", "code", "name", "type"], SITES)
    write_csv("resource.csv", ["id", "code", "name", "type", "capacity", "cost_per_hour_rub", "site_id"], RESOURCES)
    res_id = {r[1]: r[0] for r in RESOURCES}
    write_csv("process.csv", ["id", "enterprise_id", "code", "name", "owner_site_id", "version"],
              [(1, 1, "SHIP_LPG", "Отгрузка СУГ в железнодорожных цистернах", 9, "1.0")])
    write_csv("process_stage.csv",
              ["id", "process_id", "code", "name", "resource_id", "t_min", "t_mode", "t_max", "var_cost_rub", "probability", "seq"],
              [(s[0], 1, s[1], s[2], res_id[s[3]], *s[4], s[5], s[6], s[0]) for s in STAGES])
    edges = [(1, "ARR", "PREP", 0.15, "Требуется дегазация"), (2, "ARR", "FEED", 0.85, "Цистерна исправна"),
             (3, "PREP", "FEED", 1, ""), (4, "FEED", "LOAD", 1, ""), (5, "LOAD", "LAB", 1, ""),
             (6, "LAB", "LOAD", REJECT_P, "Проба не соответствует"), (7, "LAB", "WEIGH", 1 - REJECT_P, "Проба соответствует"),
             (8, "WEIGH", "DOC", 1, ""), (9, "DOC", "DISP", 1, "")]
    st_id = {s[1]: s[0] for s in STAGES}
    write_csv("stage_link.csv", ["id", "from_stage_id", "to_stage_id", "probability", "condition"],
              [(e[0], st_id[e[1]], st_id[e[2]], e[3], e[4]) for e in edges])
    write_csv("scenario.csv", ["id", "process_id", "code", "name", "description", "author_user_id", "created_at"],
              [(s[0], 1, s[1], s[2], s[3], 2, "2026-11-0%dT10:00:00" % (s[0] + 1)) for s in SCENARIOS])
    sp = []
    k = 0
    for s in SCENARIOS:
        p = s[4]
        k += 1; sp.append((k, s[0], "wagons_per_day", None, None, p["wagons_per_day"]))
        for rc, v in p.get("cap", {}).items():
            k += 1; sp.append((k, s[0], "capacity", res_id[rc], None, v))
        for sc, v in p.get("time_k", {}).items():
            k += 1; sp.append((k, s[0], "time_factor", None, st_id[sc], v))
        if "extra_fixed_rub_day" in p:
            k += 1; sp.append((k, s[0], "extra_fixed_rub_day", None, None, p["extra_fixed_rub_day"]))
    write_csv("scenario_param.csv", ["id", "scenario_id", "param", "resource_id", "stage_id", "value"], sp)
    write_csv("simulation_run.csv", ["id", "scenario_id", "started_at", "sim_days", "warmup_days", "replications", "seed", "status"],
              [(s[0], s[0], "2026-11-09T12:0%d:00" % s[0], SIM_DAYS, WARMUP_DAYS, REPLICATIONS, SEED, "done") for s in SCENARIOS])
    mrows, urows = [], []
    mk = uk = 0
    for s in SCENARIOS:
        r = results[s[1]]
        for metric, unit in [("cycle_mean_h", "ч"), ("cycle_p95_h", "ч"), ("wagons_per_day", "ваг/сут"),
                             ("tonnes_per_day", "т/сут"), ("cost_per_t", "₽/т"), ("overnorm_share", "доля")]:
            mk += 1; mrows.append((mk, s[0], metric, round(r[metric], 3), unit))
        for rc in res_id:
            uk += 1
            urows.append((uk, s[0], res_id[rc], round(r["util"][rc], 3), round(r["avg_queue"][rc], 2),
                          round(r["max_queue"][rc], 1)))
    write_csv("run_metric.csv", ["id", "run_id", "metric", "value", "unit"], mrows)
    write_csv("resource_utilization.csv", ["id", "run_id", "resource_id", "utilization", "avg_queue", "max_queue"], urows)
    drows = []
    k = 0
    for s in SCENARIOS:
        for d, v in results[s[1]]["daily"].items():
            if d < SIM_DAYS:
                k += 1; drows.append((k, s[0], d + 1, v["wagons"], v["tonnes"], v["cycle_h"]))
    write_csv("daily_metric.csv", ["id", "run_id", "day", "wagons", "tonnes", "cycle_mean_h"], drows)
    write_csv("event_log_base.csv", ["wagon_id", "stage_code", "t_request_min", "t_start_min", "t_end_min"], event_log)
    write_csv("role.csv", ["id", "code", "name"], ROLES)
    write_csv("app_user.csv", ["id", "login", "display_name", "role_id"], USERS)

    # ---- SQLite ----
    build_sqlite()

    # ---- данные для макетов ----
    mock = {
        "enterprise": ENTERPRISE,
        "sites": [dict(zip(["id", "code", "name", "type"], s)) for s in SITES],
        "resources": [dict(zip(["id", "code", "name", "type", "capacity", "cost"], r[:6])) for r in RESOURCES],
        "stages": [{"code": s[1], "name": s[2], "res": s[3], "t": s[4], "cost": s[5], "p": s[6]} for s in STAGES],
        "scenarios": [{"code": s[1], "name": s[2], "desc": s[3], "params": s[4]} for s in SCENARIOS],
        "results": {k: {kk: vv for kk, vv in v.items()} for k, v in results.items()},
    }
    with open(os.path.join(MOCK, "data.js"), "w", encoding="utf-8") as f:
        f.write("// Синтетические данные, сгенерированы tools/sim.py\nwindow.TWIN = ")
        json.dump(mock, f, ensure_ascii=False)
        f.write(";\n")
    with open(os.path.join(DATA, "results.json"), "w", encoding="utf-8") as f:
        json.dump(results, f, ensure_ascii=False, indent=1, default=str)


def build_sqlite():
    path = os.path.join(DATA, "gpz_twin.sqlite")
    if os.path.exists(path):
        os.remove(path)
    con = sqlite3.connect(path)
    with open(os.path.join(DATA, "schema.sql"), encoding="utf-8") as f:
        con.executescript(f.read())
    order = ["enterprise", "site", "role", "app_user", "resource", "process", "process_stage", "stage_link",
             "scenario", "scenario_param", "simulation_run", "run_metric", "resource_utilization", "daily_metric"]
    for t in order:
        with open(os.path.join(DATA, t + ".csv"), encoding="utf-8") as f:
            rows = list(csv.reader(f))
        hdr, body = rows[0], rows[1:]
        if t == "enterprise":
            hdr = [h for h in hdr if h != "note"]
            body = [r[:len(hdr)] for r in body]
        body = [[None if v == "" else v for v in r] for r in body]
        con.executemany(f"INSERT INTO {t} ({','.join(hdr)}) VALUES ({','.join('?' * len(hdr))})", body)
    con.commit()
    con.close()


if __name__ == "__main__":
    main()
