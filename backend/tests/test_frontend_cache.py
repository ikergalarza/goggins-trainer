"""La página de la app no puede quedarse cacheada tras un despliegue.

Síntoma real: con el despliegue ya hecho, el navegador seguía cargando la versión
de hace días porque `index.html` se servía sin `Cache-Control`.
"""
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.main import mount_frontend


def test_el_index_se_revalida_siempre_y_los_assets_se_sirven(tmp_path):
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<html>nueva</html>")
    (tmp_path / "assets" / "index-abc.js").write_text("1")
    app = FastAPI()
    mount_frontend(app, tmp_path)
    client = TestClient(app)

    for url in ("/", "/plan", "/index.html"):
        r = client.get(url)
        assert r.status_code == 200 and "nueva" in r.text, url
        assert r.headers["cache-control"] == "no-cache", url

    assert client.get("/assets/index-abc.js").text == "1"
