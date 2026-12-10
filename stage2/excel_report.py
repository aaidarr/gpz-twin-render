"""Generate a styled Excel report from one completed simulation."""
from io import BytesIO

import xlsxwriter


INDIGO = "#464BC2"
NAVY = "#19233B"
MUTED = "#58657B"
MIME_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def build_report(name, scenario, result, reference, base_params, resources, stages, days, repeats):
    output = BytesIO()
    with xlsxwriter.Workbook(output, {"in_memory": True, "strings_to_formulas": False, "strings_to_urls": False}) as book:
        book.set_properties({"title": "ГПЗ-Синтез — отчёт по сценарию", "author": "BashCode"})
        title = book.add_format({"font_size": 21, "bold": True, "font_color": "white", "bg_color": NAVY, "valign": "vcenter"})
        subtitle = book.add_format({"font_color": MUTED, "text_wrap": True, "valign": "vcenter"})
        heading = book.add_format({"bold": True, "font_color": "white", "bg_color": INDIGO, "text_wrap": True, "valign": "vcenter"})
        labels = book.add_format({"bold": True, "font_color": NAVY, "bg_color": "#F0F2FC", "valign": "vcenter"})
        numeric = {pattern: book.add_format({"num_format": pattern, "font_color": NAVY, "valign": "vcenter"})
                   for pattern in ("0", "0.0", "#,##0", "0.0%", "+0.0;-0.0;0.0", "+0.0%;-0.0%;0.0%")}
        good = book.add_format({"font_color": "#087351", "bg_color": "#ECF8F1"})
        bad = book.add_format({"font_color": "#A33125", "bg_color": "#FDEDE8"})

        def sheet(name, caption, note, widths):
            tab = book.add_worksheet(name)
            tab.hide_gridlines(2)
            tab.set_tab_color(INDIGO)
            tab.set_landscape()
            tab.fit_to_pages(1, 0)
            tab.set_default_row(20)
            for index, width in enumerate(widths):
                tab.set_column(index, index, width)
            tab.merge_range(0, 0, 0, len(widths) - 1, caption, title)
            tab.set_row(0, 36)
            tab.merge_range(1, 0, 1, len(widths) - 1, note, subtitle)
            tab.set_row(1, 32)
            tab.freeze_panes(4, 1)
            return tab

        def table_header(tab, row, headers):
            tab.write_row(row, 0, headers, heading)
            tab.set_row(row, 28)

        summary = sheet("Сводка", "ГПЗ-Синтез  /  Отчёт по сценарию",
                        f"{name}  •  Синтетические данные  •  {repeats} прогонов по {days} суток",
                        (37, 16, 18, 18, 20))
        table_header(summary, 3, ("Показатель", "Единица", "Базовый сценарий", "Выбранный сценарий", "Изменение"))
        plan = scenario["wagons_per_day"]
        rows = (
            ("План поступления вагонов", "ваг./сут", base_params["wagons_per_day"], plan, "0", None),
            ("Фактическая отгрузка", "ваг./сут", reference["wagons_per_day"], result["wagons_per_day"], "0.0", True),
            ("Масса отгруженного груза", "т/сут", reference["tonnes_per_day"], result["tonnes_per_day"], "0.0", True),
            ("Среднее время на заводе", "ч", reference["cycle_mean_h"], result["cycle_mean_h"], "0.0", False),
            ("Себестоимость отгрузки", "₽/т", reference["cost_per_t"], result["cost_per_t"], "#,##0", False),
            ("Доля вагонов дольше суток", "%", reference["overnorm_share"], result["overnorm_share"], "0.0%", False),
        )
        for index, (label, unit, base, selected, pattern, higher) in enumerate(rows, 4):
            summary.write(index, 0, label, labels)
            summary.write(index, 1, unit)
            summary.write_number(index, 2, base, numeric[pattern])
            summary.write_number(index, 3, selected, numeric[pattern])
            cell = index + 1
            delta_pattern = "+0.0%;-0.0%;0.0%" if pattern == "0.0%" else "+0.0;-0.0;0.0"
            summary.write_formula(index, 4, f"=D{cell}-C{cell}", numeric[delta_pattern], selected - base)
            if higher is not None:
                for criterion, style in ((">" if higher else "<", good), ("<" if higher else ">", bad)):
                    summary.conditional_format(index, 4, index, 4, {"type": "cell", "criteria": criterion, "value": 0, "format": style})
        summary.merge_range("A12:E12", "Параметры выбранного сценария", heading)
        capacities = {resource["code"]: resource["capacity"] for resource in resources}
        params = (
            ("Лаборанты", scenario.get("cap", {}).get("R_LAB", capacities["R_LAB"]), "0"),
            ("Операторы оформления", scenario.get("cap", {}).get("R_DOC", capacities["R_DOC"]), "0"),
            ("Длительность анализа от базовой", scenario.get("time_k", {}).get("LAB", 1), "0.0%"),
            ("Длительность оформления от базовой", scenario.get("time_k", {}).get("DOC", 1), "0.0%"),
            ("Доп. расходы, ₽/сут", scenario.get("extra_fixed_rub_day", 0), "#,##0"),
        )
        for row, (label, value, pattern) in enumerate(params, 12):
            summary.write(row, 0, label, labels)
            summary.write_number(row, 3, value, numeric[pattern])
        summary.merge_range("A19:E19", "Изменение доли показано в процентных пунктах. Вкладки справа содержат загрузку, ожидание и выпуск по дням.", subtitle)
        summary.set_row(18, 30)

        loads = sheet("Ресурсы", "Загрузка и очереди",
                      "Загрузка показывает долю занятого времени. Очередь отражает среднее число ожидающих вагонов.",
                      (56, 18, 18, 22, 22))
        table_header(loads, 3, ("Ресурс", "База, загрузка", "Сценарий, загрузка", "База, очередь", "Сценарий, очередь"))
        ranking = sorted(resources, key=lambda resource: result["util"][resource["code"]], reverse=True)
        for row, resource in enumerate(ranking, 4):
            code = resource["code"]
            loads.write(row, 0, resource["name"], labels)
            for column, value in enumerate((reference["util"][code], result["util"][code], reference["avg_queue"][code], result["avg_queue"][code]), 1):
                loads.write_number(row, column, value, numeric["0.0%" if column <= 2 else "0.0"])
        loads.conditional_format(4, 1, 3 + len(ranking), 2, {"type": "cell", "criteria": ">=", "value": .85, "format": bad})
        stage_header = len(ranking) + 5
        table_header(loads, stage_header, ("Этап процесса", "База, мин", "Сценарий, мин"))
        for row, stage in enumerate(stages, stage_header + 1):
            loads.write(row, 0, stage["name"], labels)
            for column, entry in enumerate((reference, result), 1):
                loads.write_number(row, column, entry["wait_min"].get(stage["code"], 0), numeric["0.0"])

        daily = sheet("По дням", "Отгрузка по дням",
                      "Данные первого прогона. Включены первые два дня разгона модели.",
                      (11, 18, 18, 18))
        table_header(daily, 3, ("День", "База, ваг.", "Сценарий, ваг.", "План, ваг."))
        model_days = sorted({int(day) for entry in (reference, result) for day in entry["daily"]})
        for row, day in enumerate(model_days, 4):
            values = [day + 1, reference["daily"].get(str(day), {}).get("wagons", 0),
                      result["daily"].get(str(day), {}).get("wagons", 0), plan]
            daily.write_row(row, 0, values, numeric["0"])
        chart = book.add_chart({"type": "line"})
        for column, color in ((1, "#919ABC"), (2, INDIGO), (3, "#B77622")):
            line = {"color": color, "width": 2}
            if column == 3:
                line["dash_type"] = "dash"
            chart.add_series({"name": [daily.name, 3, column], "categories": [daily.name, 4, 0, 3 + len(model_days), 0],
                              "values": [daily.name, 4, column, 3 + len(model_days), column], "line": line})
        chart.set_title({"name": "Отгрузка и план по дням"})
        chart.set_y_axis({"name": "Вагонов", "min": 0})
        chart.set_x_axis({"name": "День"})
        chart.set_legend({"position": "bottom"})
        chart.set_size({"width": 660, "height": 330})
        daily.insert_chart("F4", chart)
    return output.getvalue()
