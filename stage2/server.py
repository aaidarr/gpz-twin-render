"""Serve the stage II cabinet and run simulations against saved scenarios."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import importlib.util
import json
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import random
import re
import sqlite3
import sys
from threading import Event, Thread
from urllib.parse import urlsplit
from uuid import uuid4

from excel_report import MIME_TYPE, build_report


ROOT = Path(__file__).resolve().parent
PROTOTYPE = ROOT / "prototype"
MODEL_PATH = ROOT.parent / "stage1" / "tools" / "sim.py"
SCENARIO_PATH = re.compile(r"/api/scenarios/(S[0-9a-f]{32})(/run)?")
REPORT_PATH = re.compile(r"/api/reports/(BASE|GROW|STAFF|DIGI|S[0-9a-f]{32})\.xlsx")
FIELDS = {
    "plan": (60, 130),
    "lab": (1, 7),
    "docs": (1, 6),
    "labTime": (40, 100),
    "docTime": (30, 100),
    "extraCost": (0, 1000000),
}
ASSETS = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/data.js": ("data.js", "text/javascript; charset=utf-8"),
    "/gpz-hero.png": ("gpz-hero.png", "image/png"),
    "/saved-scenarios.js": ("saved-scenarios.js", "text/javascript; charset=utf-8"),
}


def load_model():
    specification = importlib.util.spec_from_file_location("gpz_model", MODEL_PATH)
    model = importlib.util.module_from_spec(specification)
    specification.loader.exec_module(model)
    return model


def validate_scenario(body):
    if not isinstance(body, dict):
        raise ValueError("Передайте название и параметры сценария.")
    name = body.get("name")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80 or not name.isprintable():
        raise ValueError("Введите название сценария длиной от 1 до 80 символов.")
    settings = body.get("params")
    if not isinstance(settings, dict):
        raise ValueError("Укажите параметры сценария.")
    for key, (minimum, maximum) in FIELDS.items():
        value = settings.get(key)
        if type(value) is not int or not minimum <= value <= maximum:
            raise ValueError("Проверьте значения параметров сценария.")
    return name.strip(), {key: settings[key] for key in FIELDS}


def simulation_parameters(settings):
    return {
        "wagons_per_day": settings["plan"],
        "cap": {"R_LAB": settings["lab"], "R_DOC": settings["docs"]},
        "time_k": {"LAB": settings["labTime"] / 100, "DOC": settings["docTime"] / 100},
        "extra_fixed_rub_day": settings["extraCost"],
    }


class Cabinet:
    def __init__(self, database):
        self.database = database
        self.database.parent.mkdir(parents=True, exist_ok=True)
        self.model = load_model()
        # Load the same published demonstration dataset the dashboard uses.
        source = (PROTOTYPE / "data.js").read_text(encoding="utf-8")
        self.demonstration = json.loads(source.split("window.TWIN = ", 1)[1].strip().removesuffix(";"))
        self.examples = {item["code"]: item for item in self.demonstration["scenarios"]}
        self.worker = ThreadPoolExecutor(max_workers=1)
        with self.connect() as db, db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS scenario (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    params TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'draft',
                    progress INTEGER NOT NULL DEFAULT 0,
                    result TEXT,
                    error TEXT,
                    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                )
            """)
            db.execute("""
                UPDATE scenario SET status='failed', error='Сервер перезапустился. Запустите расчёт снова.'
                WHERE status IN ('queued', 'running')
            """)

    def connect(self):
        db = sqlite3.connect(self.database)
        db.row_factory = sqlite3.Row
        return closing(db)

    @staticmethod
    def record(row):
        if row is None:
            return None
        item = dict(row)
        item["params"] = json.loads(item["params"])
        if item["result"] is not None:
            item["result"] = json.loads(item["result"])
        return item

    def list_scenarios(self):
        with self.connect() as db:
            return [self.record(row) for row in db.execute(
                "SELECT * FROM scenario ORDER BY created_at DESC, id DESC"
            )]

    def get(self, identifier):
        with self.connect() as db:
            return self.record(db.execute("SELECT * FROM scenario WHERE id=?", (identifier,)).fetchone())

    def create(self, body):
        name, settings = validate_scenario(body)
        identifier = "S" + uuid4().hex
        with self.connect() as db, db:
            db.execute(
                "INSERT INTO scenario(id, name, params) VALUES (?, ?, ?)",
                (identifier, name, json.dumps(settings)),
            )
        return self.get(identifier)

    def start(self, identifier):
        with self.connect() as db, db:
            changed = db.execute("""
                UPDATE scenario SET status='queued', progress=0, error=NULL
                WHERE id=? AND status IN ('draft', 'failed')
            """, (identifier,)).rowcount
            item = self.record(db.execute("SELECT * FROM scenario WHERE id=?", (identifier,)).fetchone())
        if changed:
            self.worker.submit(self.calculate, item)
        return item

    def delete(self, identifier):
        with self.connect() as db, db:
            db.execute("DELETE FROM scenario WHERE id=?", (identifier,))

    def make_report(self, identifier):
        example = self.examples.get(identifier)
        if example:
            return self.report(example["name"], example["params"], self.demonstration["results"][identifier])
        item = self.get(identifier)
        if not item or item["status"] != "completed":
            return None
        return self.report(item["name"], simulation_parameters(item["params"]), item["result"])

    def report(self, name, parameters, result):
        data = self.demonstration
        return build_report(name, parameters, result, data["results"]["BASE"], self.examples["BASE"]["params"],
                            data["resources"], data["stages"], self.model.SIM_DAYS, self.model.REPLICATIONS)

    def calculate(self, item):
        identifier = item["id"]
        parameters = simulation_parameters(item["params"])
        sim = self.model
        try:
            with self.connect() as db, db:
                if not db.execute("UPDATE scenario SET status='running' WHERE id=?", (identifier,)).rowcount:
                    return
            runs = []
            for index in range(sim.REPLICATIONS):
                runs.append(sim.run_once(
                    parameters, random.Random(sim.SEED + index), random.Random(sim.SEED * 7 + index)
                ))
                with self.connect() as db, db:
                    if not db.execute("UPDATE scenario SET progress=? WHERE id=?", (index + 1, identifier)).rowcount:
                        return
            result = json.dumps(sim.avg_runs(runs), allow_nan=False)
            with self.connect() as db, db:
                db.execute("UPDATE scenario SET status='completed', result=? WHERE id=?", (result, identifier))
        except Exception as error:
            print(f"Simulation {identifier}: {error!r}", file=sys.stderr)
            with self.connect() as db, db:
                db.execute("""
                    UPDATE scenario SET status='failed', error='Расчёт прервался. Запустите его снова.'
                    WHERE id=?
                """, (identifier,))


class Handler(BaseHTTPRequestHandler):
    server_version = "GPZ"

    def parse_request(self):
        if not super().parse_request():
            return False
        if self.command in {"GET", "HEAD"} and self.path == "/healthz":
            self.respond(HTTPStatus.OK, b"ok", "text/plain")
            return False
        return True

    def respond(self, status, payload, content_type, filename=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(payload)

    def json_response(self, status, value):
        payload = json.dumps(value, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.respond(status, payload, "application/json; charset=utf-8")

    def missing(self):
        self.json_response(HTTPStatus.NOT_FOUND, {"error": "Страница или сценарий не найдены."})

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = urlsplit(self.path).path
        asset = ASSETS.get(path)
        if asset:
            filename, content_type = asset
            self.respond(HTTPStatus.OK, (PROTOTYPE / filename).read_bytes(), content_type)
        elif path == "/api/scenarios":
            self.json_response(HTTPStatus.OK, self.server.cabinet.list_scenarios())
        elif report := REPORT_PATH.fullmatch(path):
            workbook = self.server.cabinet.make_report(report[1])
            if workbook:
                self.respond(HTTPStatus.OK, workbook, MIME_TYPE, f"GPZ-Synthesis-{report[1]}.xlsx")
            else:
                self.missing()
        elif (match := SCENARIO_PATH.fullmatch(path)) and not match[2]:
            item = self.server.cabinet.get(match[1])
            if item:
                self.json_response(HTTPStatus.OK, item)
            else:
                self.missing()
        else:
            self.missing()

    def allow_mutation(self):
        expected_origin = self.server.public_origin or "http://" + self.headers.get("Host", "")
        if self.headers.get("Origin") in (None, expected_origin):
            return True
        self.json_response(HTTPStatus.FORBIDDEN, {"error": "Выполните действие в кабинете."})
        return False

    def do_DELETE(self):
        if not self.allow_mutation():
            return
        match = SCENARIO_PATH.fullmatch(urlsplit(self.path).path)
        if not match or match[2]:
            self.missing()
            return
        self.server.cabinet.delete(match[1])
        self.json_response(HTTPStatus.OK, {"id": match[1]})

    def do_POST(self):
        if not self.allow_mutation():
            return
        path = urlsplit(self.path).path
        if self.headers.get_content_type() != "application/json":
            self.json_response(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, {"error": "Ожидаются данные JSON."})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 4096:
                raise ValueError("Проверьте размер данных.")
            body = json.loads(self.rfile.read(length))
            if path == "/api/scenarios":
                item = self.server.cabinet.create(body)
                self.json_response(HTTPStatus.CREATED, item)
            elif (match := SCENARIO_PATH.fullmatch(path)) and match[2]:
                item = self.server.cabinet.start(match[1])
                if item:
                    status = HTTPStatus.ACCEPTED if item["status"] in ("queued", "running") else HTTPStatus.OK
                    self.json_response(status, item)
                else:
                    self.missing()
            else:
                self.missing()
        except (UnicodeError, json.JSONDecodeError):
            self.json_response(HTTPStatus.BAD_REQUEST, {"error": "Проверьте данные формы."})
        except ValueError as error:
            self.json_response(HTTPStatus.BAD_REQUEST, {"error": str(error)})

    def log_message(self, format_string, *args):
        if getattr(self, "path", "").startswith("/api/") and self.command in {"GET", "HEAD"}:
            return
        super().log_message(format_string, *args)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", action="append", help="Адрес интерфейса. Можно указать несколько раз.")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--db", type=Path, default=ROOT / ".local" / "cabinet.sqlite")
    args = parser.parse_args()
    public_origin = os.environ.get("RENDER_EXTERNAL_URL", "").rstrip("/")
    hosts = list(dict.fromkeys(args.host or ["127.0.0.1"]))
    servers = []
    try:
        for host in hosts:
            servers.append(ThreadingHTTPServer((host, args.port), Handler))
        cabinet = Cabinet(args.db)
        for host, server in zip(hosts, servers):
            server.cabinet = cabinet
            server.public_origin = public_origin
            Thread(target=server.serve_forever, daemon=True).start()
            print(f"http://{host}:{server.server_port}/", flush=True)
        Event().wait()
    except KeyboardInterrupt:
        pass
    finally:
        for server in servers:
            if hasattr(server, "cabinet"):
                server.shutdown()
            server.server_close()
        if "cabinet" in locals():
            cabinet.worker.shutdown()


if __name__ == "__main__":
    main()
