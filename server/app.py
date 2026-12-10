import json
import os
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Protocol

from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

MAX_BODY_BYTES = 512 * 1024


class Conflict(Exception):
    pass


@dataclass
class Stored:
    version: str
    doc: dict


class Places(Protocol):
    def all(self) -> list[Stored]: ...

    def put(self, place_id: str, doc: dict, version: str | None, at: datetime | None) -> str: ...


def parse_time(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def event_time(doc: dict) -> datetime | None:
    stamps = [e.get("at") for e in doc.get("evaluations") or [] if isinstance(e, dict)]
    stamps += [v.get("start") for v in doc.get("visits") or [] if isinstance(v, dict)]
    times = [t for t in map(parse_time, stamps) if t is not None and t.tzinfo is not None]
    return max(times, default=None)


def refuse(status: int, reason: str) -> JSONResponse:
    return JSONResponse({"error": reason}, status_code=status)


async def read_put(request: Request, origin: str) -> tuple[dict, str | None] | JSONResponse:
    if request.headers.get("origin") != origin:
        return refuse(403, "foreign origin")
    if request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
        return refuse(415, "send application/json")
    raw = await request.body()
    if len(raw) > MAX_BODY_BYTES:
        return refuse(413, "place too large")
    try:
        body = json.loads(raw)
    except ValueError:
        return refuse(400, "not JSON")
    if not isinstance(body, dict):
        return refuse(400, "body must be an object")
    doc, version = body.get("doc"), body.get("version")
    if not isinstance(doc, dict) or doc.get("id") != request.path_params["place_id"]:
        return refuse(400, "doc.id must match the URL")
    if version is not None and not isinstance(version, str):
        return refuse(400, "version must be a string or null")
    return doc, version


class NoCacheShell:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["path"].startswith("/assets/"):
            await self.app(scope, receive, send)
            return

        async def send_no_cache(message):
            if message["type"] == "http.response.start":
                message["headers"] = [*message.get("headers", []), (b"cache-control", b"no-cache")]
            await send(message)

        await self.app(scope, receive, send_no_cache)


def build_app(places: Places, origin: str, static_dir: str | None) -> Starlette:
    async def list_places(_request: Request) -> JSONResponse:
        stored = places.all()
        return JSONResponse({"places": [{"version": s.version, "doc": s.doc} for s in stored]})

    async def put_place(request: Request) -> Response:
        parsed = await read_put(request, origin)
        if isinstance(parsed, JSONResponse):
            return parsed
        doc, version = parsed
        try:
            new_version = places.put(doc["id"], doc, version, event_time(doc))
        except Conflict:
            return refuse(409, "changed on another device")
        return JSONResponse({"version": new_version})

    async def healthz(_request: Request) -> Response:
        return Response("ok")

    routes = [
        Route("/healthz", healthz),
        Route("/api/places", list_places, methods=["GET"]),
        Route("/api/places/{place_id:path}", put_place, methods=["PUT"]),
    ]
    if static_dir:
        routes.append(Mount("/", app=NoCacheShell(StaticFiles(directory=static_dir, html=True))))
    return Starlette(routes=routes)


class PostgresPlaces:
    def __init__(self, conninfo: str):
        self.conninfo = conninfo

    @staticmethod
    def _statement(template: str):
        from psycopg import sql

        return sql.SQL(template).format(table=sql.Identifier("places", "cafes"))

    def _connect(self):
        import psycopg

        return psycopg.connect(self.conninfo, connect_timeout=5, application_name="kaffeine-sync")

    def all(self) -> list[Stored]:
        with self._connect() as conn:
            rows = conn.execute(self._statement("SELECT updated_at, doc FROM {table} ORDER BY at, id")).fetchall()
        return [Stored(row[0].isoformat(), row[1]) for row in rows]

    def put(self, place_id: str, doc: dict, version: str | None, at: datetime | None) -> str:
        from psycopg.types.json import Jsonb

        with self._connect() as conn, conn.transaction():
            conn.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (f"places.cafes:{place_id}",))
            row = conn.execute(
                self._statement("SELECT id, updated_at FROM {table} WHERE doc @> %s ORDER BY created_at LIMIT 1 FOR UPDATE"),
                (Jsonb({"id": place_id}),),
            ).fetchone()
            current = row[1].isoformat() if row else None
            if current != version:
                raise Conflict(place_id)
            if row:
                updated = conn.execute(
                    self._statement("UPDATE {table} SET doc = %s, at = coalesce(%s, at) WHERE id = %s RETURNING updated_at"),
                    (Jsonb(doc), at, row[0]),
                ).fetchone()
            else:
                updated = conn.execute(
                    self._statement("INSERT INTO {table} (doc, at) VALUES (%s, coalesce(%s, now())) RETURNING updated_at"),
                    (Jsonb(doc), at),
                ).fetchone()
        return updated[0].isoformat()


def conninfo_from_env() -> str:
    password = Path(os.environ["KAFFEINE_DB_PASSWORD_FILE"]).read_text().strip()
    from psycopg.conninfo import make_conninfo

    return make_conninfo(
        host=os.environ.get("KAFFEINE_DB_HOST", "personal-db"),
        dbname=os.environ.get("KAFFEINE_DB_NAME", "personal"),
        user=os.environ.get("KAFFEINE_DB_USER", "store_kaffeine"),
        password=password,
    )


NOBODY = 65534


def drop_privileges() -> None:
    if os.getuid() != 0:
        return
    os.setgroups([])
    os.setgid(NOBODY)
    os.setuid(NOBODY)


def main() -> None:
    import uvicorn

    conninfo = conninfo_from_env()
    drop_privileges()
    app = build_app(
        PostgresPlaces(conninfo),
        origin=os.environ["KAFFEINE_ORIGIN"],
        static_dir=os.environ.get("KAFFEINE_STATIC_DIR", "/app/dist"),
    )
    uvicorn.run(app, host="0.0.0.0", port=8000, log_level="warning", proxy_headers=True)


if __name__ == "__main__":
    main()
