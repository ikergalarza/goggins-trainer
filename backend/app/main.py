import logging
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from app.api.routes import strava, profile, records, goals, ai, plans, chat, auth, social
from app.db.database import engine, Base
from app.db.migrations import ensure_schema
from app.db.seed import backfill_race_days, backfill_wod_durations, seed_master
import app.models  # noqa

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(name)s] %(levelname)s: %(message)s")


def _run_backfills() -> None:
    """Recálculos de datos ya generados (cada uno captura sus propios errores)."""
    backfill_wod_durations()
    backfill_race_days()


@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(bind=engine)
    ensure_schema(engine)
    seed_master()
    # En segundo plano: no deben retrasar el healthcheck del despliegue.
    threading.Thread(target=_run_backfills, name="backfills", daemon=True).start()
    yield


app = FastAPI(title="Goggins Trainer API", version="0.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(strava.router)
app.include_router(profile.router)
app.include_router(records.router)
app.include_router(goals.router)
app.include_router(ai.router)
app.include_router(plans.router)
app.include_router(chat.router)
app.include_router(social.router)


@app.get("/health")
def health():
    return {"status": "ok"}


# Servir el frontend React — debe ir al final
def mount_frontend(app: FastAPI, static_dir: Path) -> None:
    app.mount("/assets", StaticFiles(directory=static_dir / "assets"), name="assets")

    @app.get("/{full_path:path}")
    def serve_frontend(full_path: str):
        # Sirve archivos reales del build (favicon.svg, etc.) si existen; si no,
        # cae a index.html para que el router del SPA gestione la ruta.
        if full_path and full_path != "index.html":
            candidate = (static_dir / full_path).resolve()
            static_root = static_dir.resolve()
            if candidate.is_file() and static_root in candidate.parents:
                return FileResponse(candidate)
        # Sin Cache-Control el navegador guardaba el index.html durante horas y,
        # ya desplegada una versión nueva, seguía cargando la anterior.
        return FileResponse(static_dir / "index.html", headers={"Cache-Control": "no-cache"})


STATIC_DIR = Path(__file__).parent.parent / "static"
if STATIC_DIR.exists():
    mount_frontend(app, STATIC_DIR)
