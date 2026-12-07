"""Generación de planes de entrenamiento usando Claude.

Toma un objetivo activo (carrera o Hyrox) + perfil + estado actual del atleta y
pide a Claude un plan semana a semana, día a día, con tipo de entreno,
distancia, duración, zona cardíaca y descripción.
"""
import json
import logging
import re
from datetime import date, datetime, timedelta, timezone
from typing import Any, Iterator

from sqlalchemy.orm import Session

from app.models.user import User
from app.models.goal import Goal
from app.models.workout import Workout, WorkoutType, WorkoutStatus
from app.models.personal_record import PersonalRecord
from app.models.strava_activity import StravaActivity
from app.services import ai_client, current_plan, fitness_tests, hyrox_knowledge, hyrox_wods, record_labels, wod_duration, wod_structure
from app.services.clock import today_madrid, weekday_es
from app.services.discipline import discipline_for_strava_type
from app.services.triathlon import get_triathlon_distance

logger = logging.getLogger(__name__)


def _is_triathlon(goal: Goal) -> bool:
    """True si el objetivo es un triatlón (sport=triathlon)."""
    sport = goal.sport.value if hasattr(goal.sport, "value") else goal.sport
    return (sport or "").lower() == "triathlon"


SYSTEM_PROMPT = """Eres un entrenador personal experto en running y Hyrox. Tu trabajo es generar planes de entrenamiento periodizados, realistas y específicos para el objetivo del atleta.

Reglas estrictas:
- Responde SIEMPRE en español.
- Devuelve EXCLUSIVAMENTE un JSON válido dentro de un bloque ```json ... ```. Después puedes añadir un párrafo corto de resumen del enfoque.
- Periodiza el plan: base → construcción → específico → tapering antes de la fecha objetivo (si la hay).
- IMPORTANTE: Si hay una fecha de carrera, el plan DEBE generar EXACTAMENTE el número de semanas indicado en `plan_target_weeks` y la última semana DEBE ser la semana de la competición. Incluye el día de la carrera como un workout de type `race` con instrucciones de calentamiento y estrategia (ritmos, nutrición). Tras la carrera NO planifiques nada más en ese bloque.
- Respeta los días/semana que el atleta puede entrenar.
- Combina entrenos suaves (Z2), tempo (Z3), umbral (Z4) y series (Z4-Z5). Para Hyrox, alterna running con estaciones de fuerza/funcional.
- Usa SOLO estos `type` válidos: easy_run, tempo, intervals, long_run, recovery, fartlek, hill_repeats, hyrox_sim, hyrox_stations, strength_upper, strength_lower, strength_full, cross_training, rest, race.
- `day_of_week`: 0=lunes, 1=martes, ..., 6=domingo.
- Cada workout DEBE tener instructions claras: estructura del entreno (calentamiento + bloque principal + vuelta a la calma) en 1-3 frases.
- Usa la información de marcas, ritmos objetivo y volumen actual del atleta para calibrar distancias.
- Si `profile.adaptive_paces` existe, esos son los ritmos REALES del atleta (VDOT calculado de sus marcas y carreras recientes): usa `paces_min_per_km.easy` para rodajes/Z2, `threshold` para tempo/umbral, `interval` para series y `repetition` para repeticiones cortas. Escribe esos ritmos en las instrucciones (p. ej. «6x800 m a 3:55/km»). No inventes otros.

Formato JSON exacto:
{
  "plan_name": "string",
  "weeks": <int>,
  "phases": [{"name": "base|build|peak|taper", "weeks": <int>, "focus": "string"}],
  "weekly_plan": [
    {
      "week": 1,
      "focus": "string",
      "target_km": <float>,
      "workouts": [
        {
          "day_of_week": 0,
          "type": "easy_run",
          "distance_km": 8.0,
          "duration_min": 50,
          "hr_zone": "Z2",
          "instructions": "Trote suave conversacional. Mantén cadencia alta."
        }
      ]
    }
  ]
}
""" + "\n" + fitness_tests.PROMPT_RULE + "\n"


TRIATHLON_SYSTEM_PROMPT = """Eres un entrenador experto en triatlón. Tu trabajo es generar planes MULTIDEPORTE periodizados, realistas y específicos para la distancia y la fecha de carrera del atleta, repartiendo la carga entre natación, ciclismo y carrera, e incluyendo sesiones brick (bici→carrera encadenadas) y práctica de transiciones.

Reglas estrictas:
- Responde SIEMPRE en español.
- Devuelve EXCLUSIVAMENTE un JSON válido dentro de un bloque ```json ... ```. Después puedes añadir un párrafo corto de resumen del enfoque.
- Periodiza de verdad y reparte por disciplina en cada fase:
  - BASE: volumen aeróbico en las tres disciplinas (Z2), mucha técnica de natación (swim_technique/drills) y rodajes suaves; brick corto y ocasional.
  - BUILD (construcción): sube volumen y mete intensidad específica (umbral en bici y carrera, series de natación), bricks más largos, primeras transiciones.
  - PEAK (específico): sesiones a ritmo de carrera, brick clave que simula la distancia objetivo, open_water si la carrera es en aguas abiertas, transiciones afinadas.
  - TAPER: baja volumen ~40-60% manteniendo algo de intensidad corta; descarga antes de la competición.
- ESCALA la carga a la distancia objetivo (sprint < olympic < half < ironman) y a las semanas disponibles (`plan_target_weeks`). A más distancia, sesiones más largas, más bricks y mayor volumen de bici.
- IMPORTANTE: Si hay fecha de carrera, el plan DEBE generar EXACTAMENTE `plan_target_weeks` semanas y la ÚLTIMA semana DEBE ser la semana de la competición. Incluye el día de la carrera como un workout de type `race` con instrucciones de calentamiento, nutrición y estrategia de transiciones.
- Frecuencia por disciplina realista: normalmente natación 2-3x, bici 2-3x, carrera 2-3x por semana, ajustando a los días disponibles del atleta. No superes los días/semana que puede entrenar (puede haber 2 sesiones el mismo día en distancias largas si tiene sentido).
- Calibra cada disciplina con el volumen reciente del atleta por deporte (run/bike/swim). Si faltan datos de natación o bici, asume nivel principiante en esa disciplina y progresa con prudencia.
- Cada sesión debe llevar la disciplina correcta en `discipline` (swim|bike|run|brick|transition) coherente con su `type`.
- Usa SOLO estos `type` válidos: swim, swim_technique, open_water, bike, brick, transition, easy_run, tempo, intervals, long_run, recovery, fartlek, hill_repeats, strength_full, strength_lower, cross_training, rest, race.
  - Natación: swim (series/aeróbico), swim_technique (técnica/drills), open_water (aguas abiertas).
  - Ciclismo: bike. Combinado: brick. Transiciones: transition.
  - Carrera: easy_run, tempo, intervals, long_run, recovery, fartlek, hill_repeats.
- `day_of_week`: 0=lunes, 1=martes, ..., 6=domingo.
- Cada workout DEBE tener instructions claras (calentamiento + bloque principal + vuelta a la calma) en 1-3 frases, con referencias a ritmo/potencia/zona cuando aplique.
- En natación usa `distance_km` en km (p.ej. 1.5 = 1500 m) y duración en minutos.
- Si `profile.adaptive_paces` existe, usa esos ritmos (VDOT real del atleta) para la CARRERA: `easy` rodajes, `threshold` tempo/umbral, `interval` series. Escríbelos en las instrucciones.

Formato JSON exacto:
{
  "plan_name": "string",
  "weeks": <int>,
  "discipline_split": {"swim": "string", "bike": "string", "run": "string"},
  "phases": [{"name": "base|build|peak|taper", "weeks": <int>, "focus": "string"}],
  "weekly_plan": [
    {
      "week": 1,
      "focus": "string",
      "target_km": <float>,
      "workouts": [
        {
          "day_of_week": 0,
          "discipline": "swim",
          "type": "swim_technique",
          "distance_km": 1.5,
          "duration_min": 45,
          "hr_zone": "Z2",
          "instructions": "Calentamiento 300m suave. 8x50m drills de técnica con 20'' descanso. 200m vuelta a la calma."
        }
      ]
    }
  ]
}
""" + "\n" + fitness_tests.PROMPT_RULE + "\n"


def _format_seconds(seconds: int | None) -> str | None:
    if not seconds:
        return None
    h = seconds // 3600
    m = (seconds % 3600) // 60
    s = seconds % 60
    if h > 0:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m}:{s:02d}"


def _discipline_for_strava_type(strava_type: str | None) -> str | None:
    """Mapea el `type` de una actividad de Strava a una disciplina de triatlón.

    Devuelve 'swim' | 'bike' | 'run' | None (None = no relevante para triatlón).
    Delega en el mapeo general de `services.discipline` y descarta fuerza y
    otros deportes, porque `_build_discipline_volume` solo mide el volumen de
    las tres disciplinas del triatlón.
    """
    d = discipline_for_strava_type(strava_type)
    return d if d in ("swim", "bike", "run") else None


# Defaults conservadores (nivel principiante) por disciplina cuando no hay datos
# recientes de Strava de esa disciplina. Sirven para que Claude no sobreestime
# la carga inicial. weekly_km / weekly_min orientativos por semana.
_DISCIPLINE_DEFAULTS: dict[str, dict[str, dict[str, float]]] = {
    "sprint": {
        "swim": {"weekly_km": 1.5, "weekly_min": 45},
        "bike": {"weekly_km": 40.0, "weekly_min": 90},
    },
    "olympic": {
        "swim": {"weekly_km": 2.5, "weekly_min": 70},
        "bike": {"weekly_km": 70.0, "weekly_min": 150},
    },
    "half": {
        "swim": {"weekly_km": 3.5, "weekly_min": 100},
        "bike": {"weekly_km": 120.0, "weekly_min": 270},
    },
    "ironman": {
        "swim": {"weekly_km": 5.0, "weekly_min": 140},
        "bike": {"weekly_km": 200.0, "weekly_min": 420},
    },
}


def _build_discipline_volume(
    activities: list[StravaActivity], since: datetime, weeks_window: int = 8
) -> dict[str, dict[str, Any]]:
    """Agrega volumen/frecuencia reciente por disciplina (run/bike/swim).

    Devuelve, por disciplina, los km y minutos totales y MEDIA semanal, además
    de la frecuencia (sesiones por semana). Sirve para que Claude calibre la
    carga de cada deporte por separado en un plan de triatlón.
    """
    agg: dict[str, dict[str, float]] = {
        "swim": {"km": 0.0, "min": 0.0, "n": 0},
        "bike": {"km": 0.0, "min": 0.0, "n": 0},
        "run": {"km": 0.0, "min": 0.0, "n": 0},
    }
    for a in activities:
        if not a.start_date:
            continue
        try:
            dt = a.start_date if isinstance(a.start_date, datetime) else datetime.fromisoformat(str(a.start_date).replace("Z", "+00:00"))
        except Exception:
            continue
        if dt < since:
            continue
        disc = _discipline_for_strava_type(a.type)
        if disc is None:
            continue
        bucket = agg[disc]
        bucket["km"] += (a.distance_m or 0) / 1000
        bucket["min"] += (a.moving_time_s or 0) / 60
        bucket["n"] += 1

    out: dict[str, dict[str, Any]] = {}
    for disc, b in agg.items():
        out[disc] = {
            "total_km": round(b["km"], 1),
            "total_min": round(b["min"]),
            "sessions": int(b["n"]),
            "avg_km_per_week": round(b["km"] / weeks_window, 1),
            "avg_min_per_week": round(b["min"] / weeks_window),
            "sessions_per_week": round(b["n"] / weeks_window, 1),
            "has_data": b["n"] > 0,
        }
    return out


def _build_context(user: User, goal: Goal, db: Session) -> dict[str, Any]:
    # Volumen reciente — últimas 8 semanas
    since = datetime.now(timezone.utc) - timedelta(weeks=8)
    activities = (
        db.query(StravaActivity)
        .filter(StravaActivity.user_id == user.id)
        .order_by(StravaActivity.start_date.desc())
        .limit(120)
        .all()
    )

    weekly: dict[str, dict[str, float]] = {}
    for a in activities:
        if not a.start_date:
            continue
        try:
            dt = a.start_date if isinstance(a.start_date, datetime) else datetime.fromisoformat(str(a.start_date).replace("Z", "+00:00"))
        except Exception:
            continue
        if dt < since:
            continue
        key = dt.strftime("%Y-W%V")
        w = weekly.setdefault(key, {"km": 0.0, "min": 0.0, "n": 0})
        w["km"] += (a.distance_m or 0) / 1000
        w["min"] += (a.moving_time_s or 0) / 60
        w["n"] += 1

    weekly_list = [
        {"week": k, "km": round(v["km"], 1), "min": round(v["min"]), "activities": int(v["n"])}
        for k, v in sorted(weekly.items(), reverse=True)[:8]
    ]

    avg_km = round(sum(w["km"] for w in weekly_list) / max(len(weekly_list), 1), 1) if weekly_list else 0

    records = db.query(PersonalRecord).filter(PersonalRecord.user_id == user.id).all()
    records_list = []
    for r in records:
        entry = {"category": record_labels.label_for(r.category)}
        if r.value_seconds:
            entry["time"] = _format_seconds(r.value_seconds)
        if r.value_numeric is not None:
            entry["value"] = r.value_numeric
            entry["unit"] = r.unit
        if r.date_achieved:
            entry["date"] = r.date_achieved.isoformat()
        if r.notes:
            entry["notes"] = r.notes
        records_list.append(entry)

    today = today_madrid()
    days_until_goal = None
    if goal.target_race_date:
        days_until_goal = (goal.target_race_date - today).days

    goal_ctx: dict[str, Any] = {
        "type": goal.type.value if hasattr(goal.type, "value") else goal.type,
        "sport": goal.sport.value if hasattr(goal.sport, "value") else goal.sport,
        "description": goal.description,
        "race_distance_km": goal.target_race_distance_km,
        "race_date": goal.target_race_date.isoformat() if goal.target_race_date else None,
        "days_until_race": days_until_goal,
        "target_time": _format_seconds(goal.target_time_seconds),
        "hyrox_division": goal.hyrox_division,
        "weekly_km_target": goal.target_weekly_km,
        "notes": goal.notes,
    }

    current_volume: dict[str, Any] = {
        "avg_km_per_week_last_8w": avg_km,
        "weekly": weekly_list,
    }

    # --- Enriquecimiento específico de triatlón ---
    if _is_triathlon(goal):
        dist_key = (goal.triathlon_distance or "").lower()
        dist_cfg = get_triathlon_distance(dist_key)
        goal_ctx["triathlon_distance"] = dist_key or None
        if dist_cfg:
            goal_ctx["triathlon_segments_km"] = {
                "swim_km": dist_cfg["swim_km"],
                "bike_km": dist_cfg["bike_km"],
                "run_km": dist_cfg["run_km"],
            }
            goal_ctx["triathlon_distance_name"] = dist_cfg["name"]
        # Splits objetivo por disciplina (si los hay)
        goal_ctx["target_swim_time"] = _format_seconds(goal.target_swim_time_seconds)
        goal_ctx["target_bike_time"] = _format_seconds(goal.target_bike_time_seconds)
        goal_ctx["target_run_time"] = _format_seconds(goal.target_run_time_seconds)

        # Volumen reciente por disciplina (run/bike/swim) desde Strava.
        by_discipline = _build_discipline_volume(activities, since, weeks_window=8)

        # Rellena con defaults conservadores por distancia donde falten datos.
        defaults = _DISCIPLINE_DEFAULTS.get(dist_key, _DISCIPLINE_DEFAULTS["olympic"])
        for disc in ("swim", "bike"):
            if not by_discipline[disc]["has_data"] and disc in defaults:
                by_discipline[disc]["assumed_default"] = True
                by_discipline[disc]["assumed_level"] = "principiante"
                by_discipline[disc]["assumed_avg_km_per_week"] = defaults[disc]["weekly_km"]
                by_discipline[disc]["assumed_avg_min_per_week"] = defaults[disc]["weekly_min"]

        current_volume["by_discipline"] = by_discipline
        current_volume["discipline_note"] = (
            "avg_*_per_week refleja el volumen REAL reciente por deporte. "
            "Si has_data=false en natación o bici, usa los valores assumed_* "
            "(nivel principiante) como punto de partida conservador."
        )

    return {
        "today": today.isoformat(),
        "today_weekday": weekday_es(today),
        "profile": {
            "name": user.name,
            "age": user.age,
            "sex": user.sex,
            "weight_kg": user.weight_kg,
            "experience_level": user.experience_level,
            "years_training": user.years_training,
            "training_days_per_week": user.training_days_per_week,
            "max_hr": user.max_heart_rate,
            "resting_hr": user.resting_heart_rate,
            "vam_ms": user.vam_ms,
            # Ritmos adaptativos (VDOT) calculados de marcas/actividades reales.
            # Son la referencia de ritmos MÁS fiable: úsalos antes que la VAM.
            "adaptive_paces": _adaptive_paces_ctx(user),
            # Autoevaluación del atleta por estación/área: sesga el plan hacia
            # sus puntos flojos sin abandonar los fuertes.
            "training_feedback": user.station_feedback or None,
        },
        "goal": goal_ctx,
        "current_volume": current_volume,
        "personal_records": records_list,
    }


_JSON_BLOCK_RE = re.compile(r"```json\s*(\{.*\})\s*```", re.DOTALL)


def _parse_response(text: str) -> tuple[dict | None, str]:
    match = _JSON_BLOCK_RE.search(text)
    if not match:
        return None, text
    try:
        data = json.loads(match.group(1))
    except json.JSONDecodeError as e:
        logger.warning(f"[plan_generator] JSON inválido: {e}")
        return None, text
    summary = text[match.end():].strip()
    return data, summary


def _compute_weeks(goal: Goal) -> int:
    """Cuántas semanas debe durar el plan, INCLUYENDO la semana de la carrera.

    Calculamos la distancia en semanas entre el lunes de esta semana y el
    lunes de la semana de la carrera, y le sumamos 1 para que la última
    semana del plan sea siempre la semana de la competición.
    """
    if not goal.target_race_date:
        return 8
    start = _plan_start(today_madrid(), goal.target_race_date)
    race_monday = goal.target_race_date - timedelta(days=goal.target_race_date.weekday())
    weeks_to_race = ((race_monday - start).days // 7) + 1
    return max(1, min(30, weeks_to_race))


def _plan_start(today: date, race_date: date | None = None) -> date:
    """Lunes en el que arranca la semana 1 del plan.

    Entre semana: el lunes de ESTA semana (lo que ya pasó se descarta al
    guardar). Sábado/domingo: el lunes SIGUIENTE — una semana 1 que ya casi ha
    terminado no sirve de nada —, salvo que la carrera caiga en esta misma semana.
    """
    monday = today - timedelta(days=today.weekday())
    if today.weekday() >= 5:
        nxt = monday + timedelta(days=7)
        if race_date is None or race_date - timedelta(days=race_date.weekday()) >= nxt:
            return nxt
    return monday


def _first_week_note(today: date, start_monday: date) -> str:
    """Recordatorio para la IA sobre desde cuándo se puede planificar."""
    if today > start_monday:
        return (
            f"Hoy es {weekday_es(today)} {today.isoformat()}. La semana 1 empieza el lunes {start_monday.isoformat()}, "
            "pero los días anteriores a hoy YA PASARON: en la semana 1 planifica SOLO desde hoy en adelante."
        )
    return f"La semana 1 empieza el lunes {start_monday.isoformat()}."


def _purge_all_planned(user: User, db: Session) -> int:
    """Empezar DE CERO: borra TODO lo planificado del usuario, sea del objetivo
    que sea (también objetivos viejos/inactivos y huérfanos). Hay UN solo plan en
    vigor —combinado o individual—, así que generar uno sustituye el calendario
    entero; lo completado/saltado es historia y se queda."""
    n = (
        db.query(Workout)
        .filter(
            Workout.user_id == user.id,
            Workout.status == WorkoutStatus.planned,
        )
        .delete(synchronize_session=False)
    )
    db.commit()
    return n


# ── Plan COMBINADO (varios objetivos con fecha, secuenciados) ─────────────

def _races_in_order(goals: list[Goal]) -> list[Goal]:
    """Objetivos con fecha de carrera, ordenados por fecha."""
    dated = [g for g in goals if g.target_race_date]
    return sorted(dated, key=lambda g: g.target_race_date)


def _combined_blocks(goals: list[Goal], today: date) -> list[dict[str, Any]]:
    """Troceo del combinado: UN bloque por carrera futura, en orden.

    Cada bloque empieza el lunes siguiente a la carrera anterior (el primero,
    el lunes de ESTA semana) y acaba en la semana de su carrera. `offset` es
    el desplazamiento global de week_index para que la numeración continúe.
    """
    races = [g for g in _races_in_order(goals) if g.target_race_date >= today]
    blocks: list[dict[str, Any]] = []
    start = _plan_start(today, races[0].target_race_date if races else None)
    offset = 0
    for g in races:
        race_monday = g.target_race_date - timedelta(days=g.target_race_date.weekday())
        weeks = max(1, min(30, ((race_monday - start).days // 7) + 1))
        blocks.append({"goal": g, "start_monday": start, "weeks": weeks, "offset": offset})
        start = race_monday + timedelta(days=7)
        offset += weeks
    return blocks


def _combined_races_ctx(races: list[Goal], today: date) -> list[dict[str, Any]]:
    out = []
    for i, g in enumerate(races, start=1):
        t = g.type.value if hasattr(g.type, "value") else g.type
        out.append({
            "order": i,
            "goal_id": g.id,
            "type": t,
            "sport": g.sport,
            "description": g.description,
            "race_date": g.target_race_date.isoformat(),
            "days_until": (g.target_race_date - today).days,
            "target_time": _format_seconds(g.target_time_seconds),
            "hyrox_division": g.hyrox_division,
            "race_distance_km": g.target_race_distance_km,
        })
    return out


def _prompts_for_goal(goal: Goal, user: User, weeks: int, context: dict[str, Any]) -> tuple[str, str, int]:
    """(system_prompt, user_message, tokens_por_semana) según el tipo de objetivo.

    Es la MISMA elección de pipeline que el plan de un solo objetivo: el plan
    combinado la reutiliza bloque a bloque, así el bloque Hyrox siempre sale
    del pipeline Hyrox (estaciones, pesos de su división, WODs estructurados).
    """
    is_tri = _is_triathlon(goal)
    if is_tri:
        system_prompt = TRIATHLON_SYSTEM_PROMPT
        user_message = (
            f"Genera un plan de triatlón MULTIDEPORTE de {weeks} semanas para este atleta. "
            "Periodízalo (base→build→peak→taper), reparte la carga entre natación, ciclismo "
            "y carrera, incluye sesiones brick y práctica de transiciones, y escala el volumen "
            "a la distancia objetivo. Respeta los días disponibles y calibra cada disciplina con "
            "el volumen reciente por deporte (current_volume.by_discipline). Devuelve el JSON en "
            "el formato especificado.\n\n"
            f"```json\n{json.dumps(context, ensure_ascii=False, indent=2, default=str)}\n```"
        )
        return system_prompt, user_message, 1200
    elif hyrox_knowledge.is_hyrox_goal(goal):
        # Hyrox: el prompt base + el conocimiento específico (formato de carrera,
        # pesos de SU división, metodología) + el formato estructurado de WOD.
        system_prompt = (
            SYSTEM_PROMPT
            + "\n\n" + wod_structure.PROMPT_SPEC
            + "\n\n" + hyrox_knowledge.prompt_block(goal, user)
        )
        user_message = (
            f"Genera un plan HYROX de {weeks} semanas para este atleta. "
            "Periodízalo (base→build→peak→taper), incluye running comprometido cada semana, "
            "trabajo de estaciones con los pesos de su división, y una simulación parcial o "
            "completa cada 1-2 semanas. CADA workout de estaciones/fuerza/simulación lleva su "
            "`structure` completo (objetivo, calentamiento específico, bloques con pesos, "
            "enfriamiento). Si `profile.training_feedback` existe, dedica MÁS volumen a las "
            "áreas 'flojo' (sin abandonar las fuertes) y dilo en el objective del WOD. "
            "PROHIBIDO usar `cross_training` o sesiones genéricas de relleno: cada sesión es "
            "específica (carrera de calidad, hyrox_stations, hyrox_sim, strength_* con "
            "transferencia a las estaciones, o recovery/mobility con contenido concreto).\n\n"
            f"```json\n{json.dumps(context, ensure_ascii=False, indent=2, default=str)}\n```"
        )
    else:
        system_prompt = SYSTEM_PROMPT
        user_message = (
            f"Genera un plan de entrenamiento de {weeks} semanas para este atleta. "
            "Periodízalo correctamente, respeta los días disponibles y calibra la carga "
            "en función del volumen reciente. Devuelve el JSON en el formato especificado.\n\n"
            f"```json\n{json.dumps(context, ensure_ascii=False, indent=2, default=str)}\n```"
        )
    per_week = 1200 if hyrox_knowledge.is_hyrox_goal(goal) else 650
    return system_prompt, user_message, per_week


def _stream_ai(db: Session, system_prompt: str, user_message: str, max_tokens: int, out: dict[str, Any], chars_base: int = 0) -> Iterator[dict[str, Any]]:
    """Llama a Claude en streaming re-emitiendo eventos; deja raw/stop_reason en `out`.

    `chars_base` acumula los caracteres de llamadas anteriores (plan por
    bloques) para que la barra de progreso del frontend no retroceda.
    """
    client = ai_client.get_client()
    raw_parts: list[str] = []
    # La IA puede tardar minutos: no se espera con la transacción abierta (bloqueaba despliegues).
    db.commit()
    with client.messages.stream(
        model=ai_client.DEFAULT_MODEL,
        max_tokens=max_tokens,
        system=system_prompt,
        messages=[{"role": "user", "content": user_message}],
    ) as stream:
        for text_chunk in stream.text_stream:
            if not text_chunk:
                continue
            raw_parts.append(text_chunk)
            yield {
                "phase": "streaming",
                "chunk": text_chunk,
                "chars": chars_base + sum(len(p) for p in raw_parts),
            }
    try:
        out["stop_reason"] = stream.get_final_message().stop_reason
    except Exception:
        out["stop_reason"] = None
    out["raw"] = "".join(raw_parts)


def _race_day_instructions(goal: Goal) -> str:
    """Instrucciones del día de carrera cuando la IA no escribió las suyas."""
    desc = goal.description
    if hyrox_knowledge.is_hyrox_goal(goal):
        return (
            f"DÍA DE CARRERA — {desc}. Calentamiento de 15-20': trote suave, movilidad de cadera y hombro y 2-3 "
            "progresivos. El primer km SIEMPRE sale rápido por adrenalina: corre plano. En las estaciones prioriza un "
            "ritmo sostenible (sled con pasos cortos, wall balls en tandas) y come/bebe según tu plan. "
            "Todo lo que has entrenado es para hoy."
        )
    if _is_triathlon(goal):
        return (
            f"DÍA DE CARRERA — {desc}. Llega con tiempo a boxes, revisa material y haz un calentamiento corto de cada "
            "disciplina. Sal controlado en natación, no revientes la bici (guarda las piernas para correr) y en las "
            "transiciones ve rápido pero sin prisa."
        )
    return (
        f"DÍA DE CARRERA — {desc}. Calentamiento de 10-15' de trote suave y 3-4 progresivos de 20''. Sal con el ritmo "
        "objetivo sin pasarte en el primer km, hidrátate en cada avituallamiento y guarda fuerzas para el último tercio."
    )


def _week_of(week_block: dict[str, Any]) -> int:
    try:
        return int(week_block.get("week", 1))
    except (TypeError, ValueError):
        return 1


def _with_race_day(data: dict[str, Any], goal: Goal, start_monday: date) -> dict[str, Any]:
    """Garantiza el día de la carrera en el plan de este objetivo.

    Devuelve `data` con: (1) una entrada type `race` en la fecha de la carrera
    (si la IA puso algo ese día, esa entrada pasa a ser la carrera y conserva
    sus instrucciones) y (2) nada planificado DESPUÉS de la carrera. Sin fecha
    de carrera, o con una ya pasada, devuelve `data` tal cual.
    """
    race = goal.target_race_date
    if not race or race < start_monday:
        return data
    week_idx = (race - start_monday).days // 7 + 1
    dow = race.weekday()

    race_instructions: str | None = None
    plan: list[dict[str, Any]] = []
    for wb in data.get("weekly_plan") or []:
        wk = _week_of(wb)
        if wk > week_idx:
            continue
        workouts = list(wb.get("workouts") or [])
        if wk == week_idx:
            kept = []
            for w in workouts:
                try:
                    w_dow = int(w.get("day_of_week", 0)) % 7
                except (TypeError, ValueError):
                    w_dow = 0
                if w_dow < dow:
                    kept.append(w)
                elif w_dow == dow and not race_instructions:
                    race_instructions = (w.get("instructions") or "").strip() or None
            workouts = kept
        plan.append({**wb, "workouts": workouts})

    block = next((wb for wb in plan if _week_of(wb) == week_idx), None)
    if block is None:
        block = {"week": week_idx, "focus": "Semana de carrera", "workouts": []}
        plan.append(block)
    block["workouts"].append({
        "day_of_week": dow,
        "type": "race",
        "distance_km": goal.target_race_distance_km,
        "duration_min": round(goal.target_time_seconds / 60) if goal.target_time_seconds else None,
        "hr_zone": None,
        "instructions": race_instructions or _race_day_instructions(goal),
    })
    return {**data, "weekly_plan": plan}


_RACE_TEXT_RE = re.compile(r"carrera|competici|race|prueba|hyrox", re.I)


def backfill_race_days(db: Session) -> int:
    """Planes YA generados: añade el día de carrera que les falta (idempotente).

    Para cada objetivo del plan en vigor con carrera futura y sin entrada `race`
    en su fecha: si la IA dejó algo planificado ese día, pasa a ser la carrera
    (conserva sus instrucciones solo si hablan de la carrera; un rodaje no
    pasa a "estrategia de competición"); si no, se crea. Devuelve cuántas.
    """
    today = today_madrid()
    changed = 0
    user_ids = {r[0] for r in db.query(Workout.user_id).filter(Workout.status == WorkoutStatus.planned).distinct().all()}
    for uid in user_ids:
        for g in current_plan.plan_goals(uid, db, today):
            race = g.target_race_date
            if not race or race < today:
                continue
            same_day = db.query(Workout).filter(Workout.user_id == uid, Workout.goal_id == g.id, Workout.date == race).all()
            if any(w.type == WorkoutType.race for w in same_day):
                continue
            planned = [w for w in same_day if w.status == WorkoutStatus.planned]
            w = planned[0] if planned else Workout(user_id=uid, goal_id=g.id, date=race, status=WorkoutStatus.planned, modified_by="ai")
            keep = bool(w.instructions and _RACE_TEXT_RE.search(w.instructions))
            w.type = WorkoutType.race
            w.day_of_week = race.weekday()
            w.planned_distance_km = g.target_race_distance_km
            w.planned_duration_min = round(g.target_time_seconds / 60) if g.target_time_seconds else None
            w.planned_heart_rate_zone = None
            w.structure = None
            if not keep:
                w.instructions = _race_day_instructions(g)
            db.add(w)
            changed += 1
    if changed:
        db.commit()
    return changed


def _insert_plan_workouts(
    db: Session,
    user: User,
    data: dict[str, Any],
    start_monday: date,
    goal_id: int,
    week_offset: int = 0,
    goal: Goal | None = None,
    not_before: date | None = None,
) -> int:
    """Convierte el weekly_plan del JSON en Workouts (sin commit).

    `goal` (con fecha de carrera) garantiza el día de la carrera en el plan;
    `not_before` descarta lo que cayese en el pasado (hoy ya no se puede entrenar ayer).
    """
    if goal is not None:
        data = _with_race_day(data, goal, start_monday)
    created = 0
    inserted: list[Workout] = []
    valid_types = {t.value for t in WorkoutType}
    for week_block in data.get("weekly_plan", []):
        week_idx = int(week_block.get("week", 1))
        for w in week_block.get("workouts", []):
            type_str = (w.get("type") or "rest").lower()
            if type_str not in valid_types:
                logger.warning(f"[plan_generator] Tipo desconocido: {type_str}, usando easy_run")
                type_str = "easy_run"
            dow = int(w.get("day_of_week", 0)) % 7
            workout_date = start_monday + timedelta(weeks=week_idx - 1, days=dow)
            if not_before is not None and workout_date < not_before:
                continue
            workout = Workout(
                user_id=user.id,
                goal_id=goal_id,
                date=workout_date,
                week_index=week_offset + week_idx,
                day_of_week=dow,
                type=WorkoutType(type_str),
                status=WorkoutStatus.planned,
                planned_distance_km=w.get("distance_km"),
                planned_duration_min=w.get("duration_min"),
                planned_heart_rate_zone=w.get("hr_zone"),
                instructions=w.get("instructions"),
                structure=wod_structure.sanitize(w.get("structure")),
                modified_by="ai",
            )
            # Con WOD estructurado la duración se CALCULA de su contenido (la que
            # escribe la IA a ojo tendía a inflarse); sin WOD se queda la de la IA.
            wod_duration.apply_to_workout(workout)
            db.add(workout)
            inserted.append(workout)
            created += 1
    if goal is not None and hyrox_knowledge.is_hyrox_goal(goal):
        _complete_thin_hyrox(user, goal, inserted)
    return created


def _complete_thin_hyrox(user: User, goal: Goal, workouts: list[Workout]) -> int:
    """Sustituye las sesiones de estaciones flojas (menos de 3 estaciones o de ~50') por una
    sesión completa elegida según las de al lado. No toca simulacros ni la última semana
    antes de la carrera (ahí las sesiones son cortas a propósito)."""
    paces = (user.adaptive_paces or {}).get("paces") if isinstance(user.adaptive_paces, dict) else None
    hyrox = [w for w in workouts if w.type in (WorkoutType.hyrox_stations, WorkoutType.hyrox_sim)]
    replaced = 0
    for w in sorted(hyrox, key=lambda x: x.date):
        race = goal.target_race_date
        if w.type != WorkoutType.hyrox_stations or (race and (race - w.date).days <= 7):
            continue
        if not hyrox_wods.is_thin(w.structure):
            continue
        weeks_to_race = ((race - timedelta(days=race.weekday())) - (w.date - timedelta(days=w.date.weekday()))).days // 7 if race else None
        near = [(o.date, o.type.value, o.structure) for o in hyrox if o is not w]
        session = hyrox_wods.build_session(
            hyrox_knowledge.division_key(goal, user), variant=hyrox_wods.choose_variant(w.date, near, replaced),
            weeks_to_race=weeks_to_race, threshold_pace=(paces or {}).get("threshold"),
            kind=hyrox_wods.choose_kind(w.date, near, weeks_to_race),
        )
        w.structure = wod_structure.sanitize(session["structure"])
        w.instructions = session["instructions"]
        w.planned_distance_km = session["distance_km"]
        wod_duration.apply_to_workout(w)
        replaced += 1
    if replaced:
        logger.info(f"[plan_generator] {replaced} sesiones de estaciones completadas (venían cortas)")
    return replaced


def generate_plan_stream(user: User, goal: Goal, db: Session, extra_goals: list[Goal] | None = None) -> Iterator[dict[str, Any]]:
    """Versión streaming: yields events de progreso (phase, message, chunk, done...).

    Con `extra_goals` (2+ carreras con fecha) delega en el plan COMBINADO:
    una llamada IA por carrera (cada bloque con su pipeline específico) en vez
    de pedir 20+ semanas de golpe, que desbordaba max_tokens y degeneraba en
    un plan genérico de correr.
    """
    combined = _races_in_order([goal] + (extra_goals or []))
    if len(combined) >= 2:
        yield from _generate_combined_stream(user, combined, db)
        return

    today = today_madrid()
    weeks = _compute_weeks(goal)
    start_monday = _plan_start(today, goal.target_race_date)
    is_tri = _is_triathlon(goal)
    logger.info(
        f"[plan_generator] (stream) Generando plan goal={goal.id} weeks={weeks} "
        f"triathlon={is_tri}"
    )

    yield {"phase": "context", "message": f"Analizando tu perfil y volumen reciente ({weeks} semanas)"}
    context = _build_context(user, goal, db)
    context["plan_target_weeks"] = weeks
    context["plan_start_monday"] = start_monday.isoformat()
    context["first_week_note"] = _first_week_note(today, start_monday)
    system_prompt, user_message, per_week = _prompts_for_goal(goal, user, weeks, context)

    yield {"phase": "calling_ai", "message": "Pidiendo plan a Claude (puede tardar 30-60s)"}

    # Escala max_tokens al tamaño del plan: un plan Hyrox/multideporte de N
    # semanas con WODs estructurados es mucho más largo que uno de solo carrera
    # (~1200 tokens/semana medidos); a 6000 fijos el JSON se truncaba.
    max_tokens = min(24000, 6000 + weeks * per_week)

    out: dict[str, Any] = {}
    try:
        yield from _stream_ai(db, system_prompt, user_message, max_tokens, out)
    except Exception as e:
        logger.exception(f"[plan_generator] stream falló: {e}")
        yield {"phase": "error", "detail": f"Error llamando a Claude: {e}"}
        return

    raw = out.get("raw", "")
    yield {"phase": "parsing", "message": "Procesando plan generado"}

    data, summary = _parse_response(raw)
    if not data or "weekly_plan" not in data:
        if out.get("stop_reason") == "max_tokens":
            yield {"phase": "error", "detail": (
                f"El plan se cortó por longitud (max_tokens={max_tokens}, semanas={weeks}). "
                "Vuelve a intentarlo; si persiste, reduce las semanas del objetivo."
            )}
        else:
            yield {"phase": "error", "detail": f"Respuesta sin weekly_plan: {raw[:200]}"}
        return

    yield {"phase": "saving", "message": "Guardando entrenos en la base de datos"}

    try:
        _purge_all_planned(user, db)
    except Exception as e:
        logger.warning(f"[plan_generator] no se pudo borrar workouts previos: {e}")
        db.rollback()

    created = _insert_plan_workouts(db, user, data, start_monday, goal.id, goal=goal, not_before=today)

    try:
        db.commit()
    except Exception as e:
        logger.exception(f"[plan_generator] commit falló: {e}")
        db.rollback()
        yield {"phase": "error", "detail": f"Error guardando workouts: {e}"}
        return

    logger.info(f"[plan_generator] Plan generado: {created} workouts")
    done_event: dict[str, Any] = {
        "phase": "done",
        "plan_name": data.get("plan_name"),
        "weeks": data.get("weeks", weeks),
        "phases": data.get("phases", []),
        "summary": summary,
        "workouts_created": created,
        "model": ai_client.DEFAULT_MODEL,
        "is_triathlon": is_tri,
    }
    if is_tri and data.get("discipline_split"):
        done_event["discipline_split"] = data.get("discipline_split")
    yield done_event


def _generate_combined_stream(user: User, races: list[Goal], db: Session) -> Iterator[dict[str, Any]]:
    """Plan COMBINADO por bloques: una llamada IA por carrera, cosidas.

    Cada bloque usa el pipeline de SU deporte (el Hyrox con estaciones y WODs,
    el de carrera a pie con ritmos VDOT...), cabe de sobra en max_tokens, y
    sus workouts se guardan con el goal_id de su carrera y week_index global
    continuo. Nada se borra hasta que TODOS los bloques han llegado bien:
    si Claude falla a mitad, el plan anterior sigue intacto.
    """
    today = today_madrid()
    blocks = _combined_blocks(races, today)
    if not blocks:
        yield {"phase": "error", "detail": "Ninguna carrera del combinado está en el futuro. Revisa las fechas de tus objetivos."}
        return

    total_weeks = sum(b["weeks"] for b in blocks)
    nombres = " → ".join(b["goal"].description for b in blocks)
    logger.info(f"[plan_generator] (combinado) {len(blocks)} bloques, {total_weeks} semanas: {nombres}")
    yield {"phase": "context", "message": f"Plan combinado: {len(blocks)} carreras, {total_weeks} semanas ({nombres})"}

    races_ctx = _combined_races_ctx([b["goal"] for b in blocks], today)
    parsed: list[tuple[dict[str, Any], dict[str, Any], str]] = []
    chars_base = 0

    for i, b in enumerate(blocks, 1):
        g = b["goal"]
        context = _build_context(user, g, db)
        context["plan_target_weeks"] = b["weeks"]
        context["races_sequence"] = races_ctx
        context["plan_start_monday"] = b["start_monday"].isoformat()
        context["first_week_note"] = _first_week_note(today, b["start_monday"])
        system_prompt, user_message, per_week = _prompts_for_goal(g, user, b["weeks"], context)

        pre = (
            f"BLOQUE {i} de {len(blocks)} de un PLAN COMBINADO de varias carreras encadenadas "
            f"(calendario completo en `races_sequence`). Este bloque cubre {b['weeks']} semanas, del lunes "
            f"{b['start_monday'].isoformat()} a la semana de «{g.description}» ({g.target_race_date.isoformat()}), "
            "que es su ÚLTIMA semana: incluye el taper y el día de la carrera."
        )
        if i >= 2:
            pg = blocks[i - 2]["goal"]
            pre += (
                f" El atleta llega de competir «{pg.description}» el {pg.target_race_date.isoformat()}: "
                "la semana 1 de ESTE bloque es de recuperación/transición (volumen bajo, cero intensidad) "
                "antes de empezar a construir."
            )
        if i < len(blocks):
            ng = blocks[i]["goal"]
            pre += (
                f" Tras esta carrera el atleta encadena hacia «{ng.description}» ({ng.target_race_date.isoformat()}): "
                "mantén TODO el bloque una base mínima de ese siguiente deporte (1-2 sesiones/semana), "
                "sin comprometer el objetivo principal de este bloque."
            )

        yield {"phase": "calling_ai", "message": f"Bloque {i}/{len(blocks)}: plan de «{g.description}» ({b['weeks']} semanas)"}
        max_tokens = min(24000, 6000 + b["weeks"] * per_week)
        out: dict[str, Any] = {}
        try:
            yield from _stream_ai(db, system_prompt, pre + "\n\n" + user_message, max_tokens, out, chars_base)
        except Exception as e:
            logger.exception(f"[plan_generator] stream bloque {i} falló: {e}")
            yield {"phase": "error", "detail": f"Error llamando a Claude (bloque {i}): {e}. Tu plan anterior sigue intacto."}
            return
        chars_base += len(out.get("raw", ""))

        yield {"phase": "parsing", "message": f"Procesando bloque {i}/{len(blocks)}"}
        data, summary = _parse_response(out.get("raw", ""))
        if not data or "weekly_plan" not in data:
            if out.get("stop_reason") == "max_tokens":
                yield {"phase": "error", "detail": f"El bloque {i} se cortó por longitud (max_tokens={max_tokens}). Vuelve a intentarlo."}
            else:
                yield {"phase": "error", "detail": f"Bloque {i} sin weekly_plan: {out.get('raw', '')[:200]}"}
            return
        parsed.append((b, data, summary))

    yield {"phase": "saving", "message": "Guardando el plan combinado (empezando de cero)"}
    try:
        _purge_all_planned(user, db)
    except Exception as e:
        logger.warning(f"[plan_generator] no se pudo purgar lo planificado: {e}")
        db.rollback()

    created = 0
    all_phases: list[dict[str, Any]] = []
    for b, data, _summary in parsed:
        created += _insert_plan_workouts(db, user, data, b["start_monday"], b["goal"].id, week_offset=b["offset"], goal=b["goal"], not_before=today)
        for ph in data.get("phases", []) or []:
            if isinstance(ph, dict):
                all_phases.append({**ph, "race": b["goal"].description})

    try:
        db.commit()
    except Exception as e:
        logger.exception(f"[plan_generator] commit combinado falló: {e}")
        db.rollback()
        yield {"phase": "error", "detail": f"Error guardando workouts: {e}"}
        return

    logger.info(f"[plan_generator] Plan combinado generado: {created} workouts en {len(parsed)} bloques")
    yield {
        "phase": "done",
        "plan_name": f"Plan combinado: {nombres}",
        "weeks": total_weeks,
        "phases": all_phases,
        "summary": parsed[-1][2] if parsed else "",
        "workouts_created": created,
        "model": ai_client.DEFAULT_MODEL,
        "is_triathlon": False,
    }


def generate_plan(user: User, goal: Goal, db: Session) -> dict[str, Any]:
    """Wrapper no-streaming: drena el generador y devuelve el evento `done`."""
    final: dict[str, Any] | None = None
    for event in generate_plan_stream(user, goal, db):
        if event.get("phase") == "done":
            final = event
        elif event.get("phase") == "error":
            raise ValueError(event.get("detail") or "Error generando plan")
    if not final:
        raise ValueError("El generador no produjo evento final")
    return final


def _linked_strava_ids(user: User, db: Session) -> set[str]:
    """strava_ids ya enganchados a algún workout del usuario (no se reutilizan)."""
    rows = (
        db.query(Workout.strava_activity_id)
        .filter(Workout.user_id == user.id, Workout.strava_activity_id.isnot(None))
        .all()
    )
    return {r[0] for r in rows if r[0]}


def _apply_activity_to_workout(w: Workout, activity: StravaActivity) -> None:
    """Copia los datos reales de la actividad al workout y lo marca completado."""
    w.strava_activity_id = str(activity.strava_id)
    w.actual_distance_km = round((activity.distance_m or 0) / 1000, 2) if activity.distance_m else None
    w.actual_duration_min = round((activity.moving_time_s or 0) / 60) if activity.moving_time_s else None
    w.actual_avg_heart_rate = int(activity.average_heartrate) if activity.average_heartrate else None
    w.actual_max_heart_rate = int(activity.max_heartrate) if activity.max_heartrate else None
    w.status = WorkoutStatus.completed


def match_strava_to_workouts(user: User, db: Session) -> int:
    """Empareja actividades de Strava con workouts planificados, por disciplina.

    Reglas:
    - Solo se empareja dentro del mismo día (UTC) y del MISMO deporte: una
      carrera no cierra una sesión de movilidad; un brick acepta bici o carrera.
    - Cada actividad se usa como mucho una vez (ni dos workouts con la misma
      actividad, ni actividades ya vinculadas a mano).
    - Si un día hay varias candidatas del mismo deporte, se asigna la más
      larga al workout con más distancia planificada (y así sucesivamente).
    - Si no hay nada del mismo deporte ese día, el workout se queda planificado:
      mejor vacío que mal.
    """
    from app.services.discipline import activity_matches_workout

    workouts = (
        db.query(Workout)
        .filter(
            Workout.user_id == user.id,
            Workout.strava_activity_id.is_(None),
            Workout.status == WorkoutStatus.planned,
        )
        .all()
    )
    if not workouts:
        return 0

    used = _linked_strava_ids(user, db)

    # Agrupar workouts por día para repartir las actividades de ese día.
    by_day: dict[date, list[Workout]] = {}
    for w in workouts:
        if w.date:
            by_day.setdefault(w.date, []).append(w)

    matched = 0
    newly_completed: list[Workout] = []
    for day, day_workouts in by_day.items():
        start = datetime.combine(day, datetime.min.time(), tzinfo=timezone.utc)
        end = start + timedelta(days=1)
        candidates = (
            db.query(StravaActivity)
            .filter(
                StravaActivity.user_id == user.id,
                StravaActivity.start_date >= start,
                StravaActivity.start_date < end,
            )
            .order_by(StravaActivity.distance_m.desc().nullslast())
            .all()
        )
        candidates = [a for a in candidates if str(a.strava_id) not in used]
        if not candidates:
            continue

        # Workouts con más distancia planificada primero: la tirada larga se
        # lleva la actividad más larga, no la serie corta.
        day_workouts.sort(key=lambda w: (w.planned_distance_km or 0), reverse=True)
        for w in day_workouts:
            pick = None
            for a in candidates:
                if activity_matches_workout(a.type, w.type):
                    pick = a
                    break
            if pick is None:
                continue
            candidates.remove(pick)
            used.add(str(pick.strava_id))
            _apply_activity_to_workout(w, pick)
            newly_completed.append(w)
            matched += 1

    if matched:
        db.commit()
        # Feedback automático de Goggins para los recién completados (import
        # diferido para evitar ciclos de importación).
        try:
            from app.services import workout_feedback
            workout_feedback.generate_for_completed(user, newly_completed, db)
        except Exception as e:
            logger.warning(f"[plan_generator] feedback de completado falló: {e}")
    logger.info(f"[plan_generator] Emparejados {matched} workouts con Strava")
    return matched


def unlinked_activities(user: User, db: Session, since: date | None = None, limit: int = 200) -> list[StravaActivity]:
    """Actividades de Strava que NO están enganchadas a ningún workout.

    Es lo que el usuario ha hecho fuera del plan (o lo que el emparejador no
    ha sabido colocar). Si `since` es None, últimos 60 días.
    """
    if since is None:
        since = today_madrid() - timedelta(days=60)
    start = datetime.combine(since, datetime.min.time(), tzinfo=timezone.utc)
    used = _linked_strava_ids(user, db)
    rows = (
        db.query(StravaActivity)
        .filter(StravaActivity.user_id == user.id, StravaActivity.start_date >= start)
        .order_by(StravaActivity.start_date.desc())
        .limit(limit * 2)
        .all()
    )
    return [a for a in rows if str(a.strava_id) not in used][:limit]

def _adaptive_paces_ctx(user) -> dict | None:
    """Resumen de los ritmos adaptativos para el prompt (o None si no hay)."""
    ap = getattr(user, "adaptive_paces", None)
    if not ap:
        return None
    src = ap.get("source") or {}
    return {
        "vdot": ap.get("vdot"),
        "paces_min_per_km": ap.get("paces"),
        "based_on": {
            "kind": src.get("kind"),
            "detail": src.get("category") or src.get("name") or ("VAM" if src.get("kind") == "vam" else None),
            "date": src.get("date"),
        },
        "computed_at": ap.get("computed_at"),
    }
