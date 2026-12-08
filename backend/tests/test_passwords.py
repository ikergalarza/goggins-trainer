"""Restablecer y cambiar contraseñas.

Antes la contraseña solo se fijaba al crear el usuario: quien la olvidaba se
quedaba fuera. Se prueban las rutas reales, con su control de permisos.
"""
import pytest
from fastapi.testclient import TestClient

from app.db.database import get_db
from app.main import app
from app.models.user import User
from app.services import auth


@pytest.fixture()
def client(db):
    app.dependency_overrides[get_db] = lambda: db
    yield TestClient(app)
    app.dependency_overrides.pop(get_db, None)


def _mk(db, email, password, is_master=False):
    u = User(name=email.split("@")[0], email=email, hashed_password=auth.hash_password(password), is_master=is_master)
    db.add(u); db.commit(); db.refresh(u)
    return u


def _as(user):
    return {"Authorization": f"Bearer {auth.create_access_token(user.id)}"}


def _login(client, email, password) -> int:
    return client.post("/api/auth/login", json={"email": email, "password": password}).status_code


def test_el_maestro_restablece_y_el_usuario_entra_con_la_temporal(client, db):
    jefe = _mk(db, "jefe@test.io", "clave-de-jefe", is_master=True)
    ana = _mk(db, "ana@test.io", "la-que-olvido")

    r = client.post(f"/api/auth/users/{ana.id}/reset_password", headers=_as(jefe))

    assert r.status_code == 200
    temporal = r.json()["temporary_password"]
    assert _login(client, "ana@test.io", temporal) == 200
    assert _login(client, "ana@test.io", "la-que-olvido") == 401


def test_la_temporal_es_larga_distinta_cada_vez_y_facil_de_teclear(client, db):
    jefe = _mk(db, "jefe@test.io", "clave-de-jefe", is_master=True)
    ana = _mk(db, "ana@test.io", "la-que-olvido")

    claves = {client.post(f"/api/auth/users/{ana.id}/reset_password", headers=_as(jefe)).json()["temporary_password"]
              for _ in range(3)}

    assert len(claves) == 3
    for c in claves:
        assert len(c.replace("-", "")) == 12
        assert c == c.lower() and not set(c) & set("0o1li")      # sin caracteres que se confunden


def test_solo_el_maestro_puede_restablecer(client, db):
    ana = _mk(db, "ana@test.io", "clave-de-ana")
    bea = _mk(db, "bea@test.io", "clave-de-bea")

    assert client.post(f"/api/auth/users/{bea.id}/reset_password", headers=_as(ana)).status_code == 403
    assert client.post(f"/api/auth/users/{bea.id}/reset_password").status_code == 401
    assert _login(client, "bea@test.io", "clave-de-bea") == 200


def test_el_maestro_no_restablece_la_suya_ni_la_de_quien_no_existe(client, db):
    jefe = _mk(db, "jefe@test.io", "clave-de-jefe", is_master=True)

    assert client.post(f"/api/auth/users/{jefe.id}/reset_password", headers=_as(jefe)).status_code == 400
    assert client.post("/api/auth/users/9999/reset_password", headers=_as(jefe)).status_code == 404
    assert _login(client, "jefe@test.io", "clave-de-jefe") == 200


def test_cada_uno_cambia_la_suya(client, db):
    ana = _mk(db, "ana@test.io", "temporal-123")

    r = client.post("/api/auth/change_password", headers=_as(ana),
                    json={"current_password": "temporal-123", "new_password": "mi-clave-nueva"})

    assert r.status_code == 200
    assert _login(client, "ana@test.io", "mi-clave-nueva") == 200
    assert _login(client, "ana@test.io", "temporal-123") == 401


@pytest.mark.parametrize("actual,nueva", [
    ("no-es-esa", "mi-clave-nueva"),      # la actual no coincide
    ("temporal-123", "corta"),            # menos de 8
    ("temporal-123", "x" * 80),           # bcrypt solo mira 72 bytes
])
def test_no_cambia_si_la_actual_no_es_o_la_nueva_no_vale(client, db, actual, nueva):
    ana = _mk(db, "ana@test.io", "temporal-123")

    r = client.post("/api/auth/change_password", headers=_as(ana),
                    json={"current_password": actual, "new_password": nueva})

    # 400 y no 401: un 401 echaría al usuario de la app.
    assert r.status_code == 400 and r.json()["detail"]
    assert _login(client, "ana@test.io", "temporal-123") == 200
