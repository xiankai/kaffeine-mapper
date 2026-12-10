import json
import os
from datetime import datetime, timezone

import pytest
from starlette.testclient import TestClient

from app import Conflict, PostgresPlaces, Stored, build_app, event_time

ORIGIN = "https://kaffeine.example"


class MemoryPlaces:
    def __init__(self):
        self.rows: dict[str, Stored] = {}
        self.ats: dict[str, datetime | None] = {}
        self.counter = 0

    def all(self):
        return list(self.rows.values())

    def put(self, place_id, doc, version, at):
        current = self.rows.get(place_id)
        if (current.version if current else None) != version:
            raise Conflict(place_id)
        self.counter += 1
        self.rows[place_id] = Stored(f"v{self.counter}", doc)
        self.ats[place_id] = at
        return f"v{self.counter}"


@pytest.fixture
def places():
    return MemoryPlaces()


@pytest.fixture
def client(places, tmp_path):
    (tmp_path / "index.html").write_text("<!doctype html><title>app</title>")
    (tmp_path / "assets").mkdir()
    (tmp_path / "assets" / "app.js").write_text("console.log(1)")
    return TestClient(build_app(places, ORIGIN, str(tmp_path)))


def put(client, place_id, body, origin=ORIGIN, content_type="application/json"):
    headers = {"content-type": content_type}
    if origin:
        headers["origin"] = origin
    return client.put(f"/api/places/{place_id}", content=body if isinstance(body, bytes) else json.dumps(body), headers=headers)


def test_create_then_update_with_the_returned_version(client, places):
    doc = {"id": "o:node/1", "visits": [{"start": "2026-02-01T09:00:00Z"}]}
    created = put(client, "o:node/1", {"doc": doc, "version": None})
    assert created.status_code == 200
    version = created.json()["version"]
    assert places.ats["o:node/1"] == datetime(2026, 2, 1, 9, tzinfo=timezone.utc)

    listed = client.get("/api/places").json()
    assert listed == {"places": [{"version": version, "doc": doc}]}

    updated = put(client, "o:node/1", {"doc": {**doc, "review": "cafe"}, "version": version})
    assert updated.status_code == 200
    assert put(client, "o:node/1", {"doc": doc, "version": version}).status_code == 409


def test_ids_with_slashes_and_colons_round_trip(client, places):
    assert put(client, "g%3Aa%2Fb", {"doc": {"id": "g:a/b"}, "version": None}).status_code == 200
    assert "g:a/b" in places.rows


@pytest.mark.parametrize(
    ("kwargs", "status"),
    [
        ({"origin": None}, 403),
        ({"origin": "https://elsewhere.example"}, 403),
        ({"content_type": "text/plain"}, 415),
    ],
)
def test_refuses_cross_site_and_simple_requests(client, places, kwargs, status):
    response = put(client, "x", {"doc": {"id": "x"}, "version": None}, **kwargs)
    assert response.status_code == status
    assert places.rows == {}


@pytest.mark.parametrize(
    ("body", "status"),
    [
        (b"not json", 400),
        ([], 400),
        ({"doc": {"id": "other"}, "version": None}, 400),
        ({"doc": "x", "version": None}, 400),
        ({"doc": {"id": "x"}, "version": 3}, 400),
        (b"{" + b" " * (600 * 1024) + b"}", 413),
    ],
)
def test_refuses_malformed_bodies(client, body, status):
    assert put(client, "x", body).status_code == status


def test_serves_the_app_with_no_cache_on_the_shell_only(client):
    shell = client.get("/")
    assert shell.status_code == 200
    assert shell.headers["cache-control"] == "no-cache"
    asset = client.get("/assets/app.js")
    assert asset.status_code == 200
    assert "cache-control" not in asset.headers
    assert client.get("/healthz").text == "ok"


def test_event_time_is_the_latest_check_in_or_evaluation():
    assert event_time({}) is None
    doc = {
        "evaluations": [{"at": "2026-03-01T10:00:00.000Z"}, "junk", {"at": None}],
        "visits": [{"start": "2026-02-01T09:00:00Z"}, {"start": "not a date"}, {"start": "2026-04-01"}],
    }
    assert event_time(doc) == datetime(2026, 3, 1, 10, tzinfo=timezone.utc)


DSN = os.environ.get("KAFFEINE_TEST_DSN")


@pytest.mark.skipif(not DSN, reason="set KAFFEINE_TEST_DSN to a scratch Postgres")
def test_postgres_places_versions_and_conflicts():
    import psycopg

    with psycopg.connect(DSN, autocommit=True) as conn:
        conn.execute("DROP SCHEMA IF EXISTS places CASCADE")
        conn.execute("CREATE SCHEMA places")
        conn.execute(
            "CREATE TABLE places.cafes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"
            " at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),"
            " updated_at timestamptz NOT NULL DEFAULT now(), doc jsonb NOT NULL)"
        )
        conn.execute(
            "CREATE FUNCTION places.touch() RETURNS trigger LANGUAGE plpgsql AS $$"
            " BEGIN NEW.updated_at := clock_timestamp(); RETURN NEW; END $$"
        )
        conn.execute("CREATE TRIGGER touch BEFORE UPDATE ON places.cafes FOR EACH ROW EXECUTE FUNCTION places.touch()")

    assert DSN
    store = PostgresPlaces(DSN)
    first = store.put("o:node/1", {"id": "o:node/1"}, None, None)
    assert [s.doc for s in store.all()] == [{"id": "o:node/1"}]
    with pytest.raises(Conflict):
        store.put("o:node/1", {"id": "o:node/1"}, None, None)
    at = datetime(2026, 2, 1, 9, tzinfo=timezone.utc)
    second = store.put("o:node/1", {"id": "o:node/1", "review": "cafe"}, first, at)
    assert second != first
    with pytest.raises(Conflict):
        store.put("o:node/1", {"id": "o:node/1"}, first, None)
    stored = store.all()
    assert [(s.version, s.doc) for s in stored] == [(second, {"id": "o:node/1", "review": "cafe"})]
