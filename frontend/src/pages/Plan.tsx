import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import api, { API_BASE, authHeaders } from '../api'
import { useAuth } from '../auth/AuthContext'
import WorkoutCard from '../components/WorkoutCard'
import WodView, { type WodStructure } from '../components/WodView'
import {
  TYPE_LABELS,
  testName,
  STATUS_LABELS,
  disciplineOf,
  themeOf,
  parseIntervals,
  paceOrSpeed,
  DISCIPLINE_ICONS,
  DISCIPLINE_LABELS,
  DISCIPLINE_THEME,
  type Discipline,
} from '../components/workoutMeta'
import { parseLocalDate, formatDayKey, startOfWeek } from '../lib/date'
import { COMBINED, generateLabel, modeFor, planOptions, type PlanInfo } from '../lib/planMode'

// Disciplinas mostradas en la leyenda (orden lógico de un triatlón + fuerza/descanso).
const LEGEND_DISCIPLINES: Discipline[] = ['swim', 'bike', 'run', 'brick', 'hyrox', 'strength', 'mobility', 'rest', 'race']

interface Goal {
  id: number
  description: string
  type: string
  sport?: string
  target_race_date?: string | null
  is_active: boolean
}

interface Workout {
  id: number
  goal_id: number | null
  date: string
  week_index: number | null
  day_of_week: number | null
  type: string
  status: string
  planned_distance_km: number | null
  planned_duration_min: number | null
  planned_heart_rate_zone: string | null
  instructions: string | null
  actual_distance_km: number | null
  actual_duration_min: number | null
  actual_avg_heart_rate: number | null
  perceived_effort: number | null
  notes: string | null
  strava_activity_id: string | null
  structure: WodStructure | null
}

// Actividad de Strava sin workout (lo hecho fuera del plan) — /api/plans/unlinked
interface UnlinkedActivity {
  strava_id: number
  name: string | null
  type: string | null
  distance_km: number | null
  moving_time_min: number | null
  average_heartrate: number | null
  start_date: string | null
}

const DAY_NAMES = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom']

// Los helpers de fecha (parseLocalDate / formatDayKey / startOfWeek) viven en
// ../lib/date para poder testearlos de forma aislada. Ver la nota sobre el bug
// de zona horaria allí.

export default function Plan() {
  const { effectiveUserId } = useAuth()
  // Objetivos activos del atleta: alimentan las opciones al elegir qué plan generar.
  const [goals, setGoals] = useState<Goal[]>([])
  // Qué plan se va a (re)generar: COMBINED (-1) o el id de un objetivo. El plan que
  // está EN VIGOR lo dice el backend (`plan`); esto es solo la elección del atleta.
  const [mode, setMode] = useState<number | null>(null)
  const [plan, setPlan] = useState<PlanInfo | null>(null)
  const [planLoaded, setPlanLoaded] = useState(false)
  // La elección inicial se hace una sola vez: recargar el plan no debe pisar lo que eligió.
  const modeChosen = useRef(false)
  const [workouts, setWorkouts] = useState<Workout[]>([])
  const [loading, setLoading] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [progress, setProgress] = useState(0)
  const [progressMsg, setProgressMsg] = useState('')
  const [streamChars, setStreamChars] = useState(0)
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null)
  const [selectedWorkout, setSelectedWorkout] = useState<Workout | null>(null)
  // Actividades de Strava sin emparejar (para "Fuera del plan" y para vincular a mano).
  const [unlinked, setUnlinked] = useState<UnlinkedActivity[]>([])
  const [linking, setLinking] = useState(false)
  const [linkPickerOpen, setLinkPickerOpen] = useState(false)
  // El selector de vincular se cierra al cambiar de entreno en el modal.
  useEffect(() => { setLinkPickerOpen(false) }, [selectedWorkout?.id])
  const [draggingId, setDraggingId] = useState<number | null>(null)
  const [dragOverKey, setDragOverKey] = useState<string | null>(null)
  // Semanas PASADAS expandidas manualmente por el usuario (clave = lunes 'YYYY-MM-DD').
  // La semana actual y las futuras van siempre expandidas y no pasan por aquí.
  const [expandedPastWeeks, setExpandedPastWeeks] = useState<Set<string>>(new Set())

  // Carga inicial (y al cambiar de usuario "ver como")
  useEffect(() => {
    if (effectiveUserId == null) return
    modeChosen.current = false
    setPlanLoaded(false)
    api.get(`/api/goals/${effectiveUserId}?active_only=true`)
      .then(r => setGoals(r.data))
      .catch(() => {})
  }, [effectiveUserId])

  // Lo hecho fuera del plan: actividades de Strava sin workout (últimos 60 días).
  const fetchUnlinked = () => {
    if (effectiveUserId == null) return
    api.get(`/api/plans/unlinked/${effectiveUserId}?days=60`)
      .then(r => setUnlinked(r.data))
      .catch(() => setUnlinked([]))
  }

  // UN solo plan en vigor (combinado o individual): el backend dice cuál es y
  // devuelve sus entrenos. Sin pestañas por objetivo que lo partan en trozos,
  // ni el histórico de planes viejos colándose como "semanas previas".
  const fetchPlan = () => {
    if (effectiveUserId == null) return
    setLoading(true)
    api.get(`/api/plans/${effectiveUserId}/current`)
      .then(r => {
        setWorkouts(r.data.workouts)
        setPlan({ kind: r.data.kind, goals: r.data.goals })
      })
      .catch(() => {
        setWorkouts([])
        setPlan({ kind: 'none', goals: [] })
      })
      .finally(() => {
        setLoading(false)
        setPlanLoaded(true)
      })
    fetchUnlinked()
  }

  useEffect(() => { fetchPlan() }, [effectiveUserId])

  // Preselecciona el plan en vigor (o el combinado si aún no hay plan y hay 2+ carreras).
  useEffect(() => {
    if (modeChosen.current || !planLoaded || goals.length === 0) return
    setMode(modeFor(plan, goals))
    modeChosen.current = true
  }, [plan, planLoaded, goals])

  // Escucha mutaciones del plan desde otras páginas (p.ej. chat Goggins) y
  // recarga también al volver el foco/visibilidad a la pestaña, por si la
  // mutación ocurrió mientras el Plan no estaba montado o en otra pestaña.
  useEffect(() => {
    const reload = () => fetchPlan()
    const onVisibility = () => {
      if (document.visibilityState === 'visible') reload()
    }
    window.addEventListener('plan-mutated', reload)
    window.addEventListener('focus', reload)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('plan-mutated', reload)
      window.removeEventListener('focus', reload)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [effectiveUserId])

  const handleGenerate = async () => {
    if (mode == null || effectiveUserId == null) return
    const combinado = mode === COMBINED
    // Cambiar de tipo de plan (p. ej. de combinado a uno solo) sustituye el plan entero.
    if (plan && plan.kind !== 'none' && !options.find(o => o.id === mode)?.inForce && options.length > 0) {
      if (!confirm('Esto sustituye tu plan actual por el que has elegido. Lo que ya has entrenado se conserva. ¿Seguimos?')) return
    }
    setGenerating(true)
    setProgress(0)
    setProgressMsg('Iniciando...')
    setStreamChars(0)
    setMsg(null)

    const url = combinado
      ? `${API_BASE}/api/plans/generate_stream_combined/${effectiveUserId}`
      : `${API_BASE}/api/plans/generate_stream/${effectiveUserId}/${mode}`

    try {
      let res: Response
      try {
        res = await fetch(url, { method: 'POST', headers: authHeaders() })
      } catch (netErr: any) {
        throw new Error(
          `No se pudo conectar con el backend (${url}). ` +
          `¿Está el servidor arrancado y VITE_API_URL configurada? Detalle: ${netErr?.message || netErr}`
        )
      }
      if (!res.ok || !res.body) {
        let body = ''
        try { body = await res.text() } catch { /* noop */ }
        throw new Error(`HTTP ${res.status} ${res.statusText}${body ? ` — ${body.slice(0, 200)}` : ''}`)
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let receivedChars = 0
      // Estimación inicial del tamaño total — se va recalibrando
      const expectedChars = 5000

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })

        const events = buffer.split('\n\n')
        buffer = events.pop() || ''

        for (const ev of events) {
          const line = ev.split('\n').find(l => l.startsWith('data: '))
          if (!line) continue
          let payload: any
          try {
            payload = JSON.parse(line.slice(6))
          } catch {
            continue
          }

          if (payload.phase === 'context') {
            setProgress(5)
            setProgressMsg(payload.message || 'Analizando perfil...')
          } else if (payload.phase === 'calling_ai') {
            setProgress(10)
            setProgressMsg(payload.message || 'Pidiendo plan a Claude...')
          } else if (payload.phase === 'streaming') {
            receivedChars = payload.chars || receivedChars
            setStreamChars(receivedChars)
            // Crece asintóticamente entre 10% y 88%
            const ratio = Math.min(1, receivedChars / expectedChars)
            const pct = 10 + ratio * 78
            setProgress(pct)
            setProgressMsg(`Recibiendo plan de Claude (${receivedChars} caracteres)`)
          } else if (payload.phase === 'parsing') {
            setProgress(90)
            setProgressMsg(payload.message || 'Procesando plan...')
          } else if (payload.phase === 'saving') {
            setProgress(95)
            setProgressMsg(payload.message || 'Guardando entrenos...')
          } else if (payload.phase === 'done') {
            setProgress(100)
            setProgressMsg(`✓ Plan creado: ${payload.workouts_created} entrenos`)
            setMsg({ text: `Plan creado: ${payload.workouts_created} entrenos`, ok: true })
            fetchPlan()
          } else if (payload.phase === 'error') {
            throw new Error(payload.detail || 'Error desconocido')
          }
        }
      }
    } catch (e: any) {
      setMsg({ text: `Error: ${e?.message || e}`, ok: false })
    } finally {
      // Pequeño delay para que el usuario vea el 100%
      setTimeout(() => {
        setGenerating(false)
        setProgress(0)
        setProgressMsg('')
        setStreamChars(0)
      }, 800)
    }
  }

  const handleMatch = async () => {
    setMsg(null)
    try {
      const r = await api.post(`/api/plans/match_strava/${effectiveUserId}`)
      setMsg({ text: `${r.data.matched} entrenos emparejados con Strava`, ok: true })
      fetchPlan()
    } catch (e: any) {
      setMsg({ text: `Error: ${e?.response?.data?.detail || e?.message}`, ok: false })
    }
  }

  // Vincular a mano una actividad de Strava al workout abierto en el modal.
  const linkActivity = async (workoutId: number, stravaId: number) => {
    setLinking(true)
    try {
      const r = await api.post(`/api/plans/workout/${workoutId}/link`, { strava_id: stravaId })
      setWorkouts(ws => ws.map(w => (w.id === workoutId ? r.data : w)))
      setSelectedWorkout(r.data)
      setLinkPickerOpen(false)
      fetchUnlinked()
    } catch (e) {
      const err = e as { response?: { data?: { detail?: string } }; message?: string }
      setMsg({ text: `No se pudo vincular: ${err?.response?.data?.detail || err?.message}`, ok: false })
    } finally {
      setLinking(false)
    }
  }

  const unlinkActivity = async (workoutId: number) => {
    if (!confirm('¿Desvincular esta actividad de Strava? El entreno volverá a planificado.')) return
    setLinking(true)
    try {
      const r = await api.delete(`/api/plans/workout/${workoutId}/link`)
      setWorkouts(ws => ws.map(w => (w.id === workoutId ? r.data : w)))
      setSelectedWorkout(r.data)
      fetchUnlinked()
    } catch (e) {
      const err = e as { response?: { data?: { detail?: string } }; message?: string }
      setMsg({ text: `No se pudo desvincular: ${err?.response?.data?.detail || err?.message}`, ok: false })
    } finally {
      setLinking(false)
    }
  }

  const updateWorkout = async (id: number, patch: Partial<Workout>) => {
    try {
      const r = await api.patch(`/api/plans/workout/${id}`, patch)
      setWorkouts(ws => ws.map(w => (w.id === id ? r.data : w)))
      if (selectedWorkout?.id === id) setSelectedWorkout(r.data)
    } catch (e) {
      console.error(e)
    }
  }

  const handleDropOnDay = (targetDateKey: string) => {
    const id = draggingId
    setDraggingId(null)
    setDragOverKey(null)
    if (id == null) return
    const w = workouts.find(x => x.id === id)
    if (!w || w.date === targetDateKey) return
    // Optimistic
    setWorkouts(ws => ws.map(x => (x.id === id ? { ...x, date: targetDateKey } : x)))
    updateWorkout(id, { date: targetDateKey })
  }

  // Pliega/despliega una semana pasada (solo presentación; no toca datos ni drag&drop)
  const togglePastWeek = (weekStart: string) => {
    setExpandedPastWeeks(prev => {
      const next = new Set(prev)
      if (next.has(weekStart)) next.delete(weekStart)
      else next.add(weekStart)
      return next
    })
  }

  // Agrupa workouts por semana (lunes)
  const weeks = useMemo(() => {
    if (workouts.length === 0) return []
    const map = new Map<string, Workout[]>()
    for (const w of workouts) {
      if (!w.date) continue
      // Parse LOCAL para que el lunes de la semana sea correcto (ver parseLocalDate)
      const d = parseLocalDate(w.date)
      const monday = startOfWeek(d)
      const key = formatDayKey(monday)
      const arr = map.get(key) || []
      arr.push(w)
      map.set(key, arr)
    }
    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([key, items]) => ({ weekStart: key, items }))
  }, [workouts])

  // Lunes de la semana de HOY como clave 'YYYY-MM-DD'. Comparar estas claves como
  // strings es cronológicamente correcto (orden lexicográfico = orden de fechas).
  const currentWeekKey = formatDayKey(startOfWeek(new Date()))

  const options = planOptions(goals, plan)

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight">🗓️ Plan de Entrenamiento</h1>
          <p className="text-gray-500 text-sm mt-1">Periodización generada por IA basada en tu objetivo.</p>
        </div>
        <button
          onClick={handleMatch}
          className="min-h-11 w-fit bg-gray-800 hover:bg-gray-700 active:bg-gray-600 text-white px-4 rounded-lg text-sm font-bold"
        >
          🔗 Emparejar Strava
        </button>
      </div>

      {/* Tu plan: UNO solo en vigor (combinado o individual) y qué plan generar */}
      <div className="bg-gray-900 border border-gray-800 rounded-xl p-4 space-y-4">
        {goals.length === 0 ? (
          <p className="text-sm text-gray-500">
            No tienes objetivos activos. Crea uno en la sección{' '}
            <a href="/goals" className="text-red-400 hover:underline">Objetivos</a>.
          </p>
        ) : (
          <>
            <div>
              <p className="text-[10px] font-black uppercase tracking-wider text-gray-500 mb-1">Tu plan</p>
              {plan && plan.kind !== 'none' ? (
                <>
                  <p className="text-base font-bold text-gray-100">
                    {plan.kind === 'combined' ? '🔀 Plan combinado' : '🎯 Plan individual'}
                  </p>
                  <ul className="mt-1 space-y-0.5">
                    {plan.goals.map(g => (
                      <li key={g.id} className="text-sm text-gray-400">
                        🏁 {g.description}
                        {g.target_race_date && (
                          <span className="text-gray-500">
                            {' · '}
                            {parseLocalDate(g.target_race_date).toLocaleDateString('es-ES', { day: '2-digit', month: 'short' })}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="text-sm text-gray-400">{planLoaded ? 'Aún no tienes plan.' : 'Cargando...'}</p>
              )}
            </div>

            {options.length > 0 && (
              <div>
                <p className="text-[10px] font-black uppercase tracking-wider text-gray-500 mb-1.5">¿Qué plan quieres?</p>
                <div role="radiogroup" aria-label="Plan a generar" className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
                  {options.map(o => {
                    const selected = mode === o.id
                    return (
                      <button
                        key={o.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={generating}
                        onClick={() => setMode(o.id)}
                        className={`min-h-11 w-full sm:w-auto px-3 py-2 rounded-lg border text-sm font-bold text-left flex items-center gap-3 transition-colors disabled:opacity-50 ${
                          selected
                            ? 'border-red-500 bg-red-950/40 text-white'
                            : 'border-gray-800 bg-gray-800/60 text-gray-300 hover:bg-gray-800 active:bg-gray-700'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`shrink-0 w-4 h-4 rounded-full border-2 flex items-center justify-center ${
                            selected ? 'border-red-400' : 'border-gray-600'
                          }`}
                        >
                          {selected && <span className="w-2 h-2 rounded-full bg-red-400" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          {o.id === COMBINED ? '🔀 ' : ''}
                          {o.label}
                        </span>
                        <span className="shrink-0 flex items-center gap-2 text-xs font-semibold opacity-80">
                          {o.sub}
                          {o.inForce && (
                            <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-black/30">en vigor</span>
                          )}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
              <button
                onClick={handleGenerate}
                disabled={generating || mode == null}
                className="min-h-11 w-full sm:w-auto bg-red-600 hover:bg-red-700 active:bg-red-800 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-bold"
              >
                {generating ? '⏳ Generando...' : generateLabel(mode, options, plan)}
              </button>
              <p className="text-xs text-gray-500">
                Sustituye lo que tienes por hacer; lo que ya has entrenado se conserva.
              </p>
            </div>
          </>
        )}
      </div>

      {msg && !generating && (
        <p className={`text-sm ${msg.ok ? 'text-green-400' : 'text-red-400'}`}>{msg.text}</p>
      )}

      {/* Leyenda de disciplinas (código de color) */}
      {weeks.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-gray-400">
          {LEGEND_DISCIPLINES.map(d => (
            <span key={d} className="flex items-center gap-1.5">
              <span className={`inline-block w-2.5 h-2.5 rounded-full ${DISCIPLINE_THEME[d].dot}`} />
              <span className="opacity-80">{DISCIPLINE_ICONS[d]}</span>
              {DISCIPLINE_LABELS[d]}
            </span>
          ))}
        </div>
      )}

      {/* Barra de progreso de generación */}
      {generating && (
        <div className="bg-gray-900 border border-red-900/40 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between text-sm">
            <span className="font-bold text-gray-200">{progressMsg || 'Generando plan...'}</span>
            <span className="font-mono text-xs text-gray-500">{progress.toFixed(0)}%</span>
          </div>
          <div className="w-full h-3 bg-gray-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-red-600 to-red-400 transition-all duration-300 ease-out"
              style={{ width: `${progress}%` }}
            />
          </div>
          {streamChars > 0 && (
            <p className="text-[11px] text-gray-600 font-mono">
              ⏳ Streaming desde Claude · {streamChars} caracteres recibidos
            </p>
          )}
        </div>
      )}

      {goals.length > 0 && plan?.kind === 'none' && !loading && (
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-8 text-center">
          <p className="text-gray-400 mb-2">Aún no hay plan.</p>
          <p className="text-xs text-gray-600">Elige qué plan quieres y pulsa «Generar plan» para que la IA cree uno periodizado.</p>
        </div>
      )}

      {loading && <p className="text-sm text-gray-500">Cargando...</p>}

      {/* Calendario semanal: pasadas plegadas en gris, actual destacada, futuras completas */}
      {weeks.length > 0 && (
        <div className="space-y-4">
          {weeks.map((wk, idx) => {
            // wk.weekStart es 'YYYY-MM-DD'; parsear LOCAL para no desfasar el día
            const monday = parseLocalDate(wk.weekStart)
            // Clasificación temporal de la semana respecto al lunes de HOY
            const isPast = wk.weekStart < currentWeekKey
            const isCurrent = wk.weekStart === currentWeekKey
            const isExpanded = !isPast || expandedPastWeeks.has(wk.weekStart)

            // Grid de 7 días. Solo se construye si la semana está expandida:
            // las pasadas plegadas no montan su grid (menos DOM en móvil).
            const dayGrid = isExpanded ? (
              <div className="grid grid-cols-1 md:grid-cols-7 gap-2">
                {DAY_NAMES.map((dn, i) => {
                  const dayDate = new Date(monday)
                  dayDate.setDate(dayDate.getDate() + i)
                  const dayKey = formatDayKey(dayDate)
                  const workoutsToday = wk.items.filter(w => w.date === dayKey)
                  const isToday = formatDayKey(new Date()) === dayKey
                  const isDragOver = dragOverKey === dayKey
                  return (
                    <div
                      key={i}
                      onDragOver={e => {
                        if (draggingId != null) {
                          e.preventDefault()
                          if (dragOverKey !== dayKey) setDragOverKey(dayKey)
                        }
                      }}
                      onDragLeave={() => {
                        if (dragOverKey === dayKey) setDragOverKey(null)
                      }}
                      onDrop={e => {
                        e.preventDefault()
                        handleDropOnDay(dayKey)
                      }}
                      className={`flex md:block gap-3 md:gap-0 rounded-lg p-2 min-h-[52px] md:min-h-[90px] transition-colors ${
                        isDragOver
                          ? 'border-2 border-red-400 bg-red-950/30'
                          : isToday
                            ? 'border-2 border-red-500/60 bg-gray-950'
                            : 'bg-gray-950/60 border border-gray-800'
                      }`}
                    >
                      <div className={`text-[10px] uppercase font-bold mb-0 md:mb-1 shrink-0 w-12 md:w-auto ${isToday ? 'text-red-400' : 'text-gray-500'}`}>
                        {dn} {dayDate.getDate()}
                      </div>
                      <div className="flex-1 space-y-1">
                        {workoutsToday.map(w => (
                          <WorkoutCard
                            key={w.id}
                            workout={w}
                            isDragging={draggingId === w.id}
                            onClick={() => setSelectedWorkout(w)}
                            onDragStart={e => {
                              setDraggingId(w.id)
                              e.dataTransfer.effectAllowed = 'move'
                              // Algunos navegadores requieren setData para iniciar el drag
                              try { e.dataTransfer.setData('text/plain', String(w.id)) } catch { /* noop */ }
                            }}
                            onDragEnd={() => {
                              setDraggingId(null)
                              setDragOverKey(null)
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : null

            // Semanas PASADAS: fila compacta gris apilada; se expande/pliega al pulsar
            if (isPast) {
              const completedCount = wk.items.filter(w => w.status === 'completed').length
              const totalKm = wk.items.reduce((sum, w) => sum + (w.planned_distance_km || 0), 0)
              return (
                <div key={wk.weekStart} className="bg-gray-900/50 border border-gray-800/60 rounded-xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => togglePastWeek(wk.weekStart)}
                    aria-expanded={isExpanded}
                    aria-label={`${isExpanded ? 'Plegar' : 'Desplegar'} semana ${idx + 1}`}
                    className="w-full min-h-11 px-4 py-2 flex items-center justify-between gap-2 text-left text-gray-500 hover:bg-gray-800/40 active:bg-gray-800/60 transition-colors"
                  >
                    <span className="flex items-baseline gap-2 min-w-0">
                      <span className="text-sm font-bold shrink-0">Semana {idx + 1}</span>
                      <span className="text-xs text-gray-600 truncate">
                        {monday.toLocaleDateString('es-ES', { day: '2-digit', month: 'short' })}
                      </span>
                    </span>
                    <span className="flex items-center gap-2 shrink-0 text-xs whitespace-nowrap">
                      <span title="Entrenos completados / planificados">✓ {completedCount}/{wk.items.length}</span>
                      {totalKm > 0 && <span>{totalKm.toFixed(1)} km</span>}
                      <span className="text-gray-600">{isExpanded ? '▾' : '▸'}</span>
                    </span>
                  </button>
                  {/* Grid con tinte apagado para distinguirla de la semana en curso */}
                  {isExpanded && <div className="px-4 pb-4 opacity-75">{dayGrid}</div>}
                </div>
              )
            }

            // Semana ACTUAL (borde de acento, siempre expandida) y FUTURAS (estilo normal)
            return (
              <div
                key={wk.weekStart}
                className={`bg-gray-900 border rounded-xl p-4 ${isCurrent ? 'border-red-700/60' : 'border-gray-800'}`}
              >
                <div className="flex items-start justify-between gap-3 mb-3 flex-wrap">
                  <h3 className="text-sm font-bold text-gray-300">
                    Semana {idx + 1}
                    <span className="text-gray-600 font-normal ml-2">
                      {monday.toLocaleDateString('es-ES', { day: '2-digit', month: 'short' })}
                    </span>
                    {isCurrent && (
                      <span className="ml-2 align-middle text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-red-500/15 text-red-300">
                        Semana actual
                      </span>
                    )}
                  </h3>
                  <div className="flex items-center gap-2 text-xs">
                    {/* Desglose de km por disciplina */}
                    {(() => {
                      const byDisc = new Map<Discipline, number>()
                      for (const w of wk.items) {
                        if (!w.planned_distance_km) continue
                        const d = disciplineOf(w.type)
                        byDisc.set(d, (byDisc.get(d) || 0) + w.planned_distance_km)
                      }
                      const total = Array.from(byDisc.values()).reduce((s, v) => s + v, 0)
                      return (
                        <>
                          {LEGEND_DISCIPLINES.filter(d => byDisc.has(d)).map(d => (
                            <span
                              key={d}
                              className={`px-1.5 py-0.5 rounded font-semibold ${DISCIPLINE_THEME[d].chipBg}`}
                              title={DISCIPLINE_LABELS[d]}
                            >
                              {DISCIPLINE_ICONS[d]} {(byDisc.get(d) || 0).toFixed(1)}
                            </span>
                          ))}
                          {total > 0 && (
                            <span className="text-gray-400 font-bold">{total.toFixed(1)} km</span>
                          )}
                        </>
                      )
                    })()}
                  </div>
                </div>
                {dayGrid}
              </div>
            )
          })}
        </div>
      )}

      {/* Modal detalle workout */}
      {/* Lo que has hecho y no estaba en el plan (actividades de Strava sin workout) */}
      {unlinked.length > 0 && (
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
          <div className="flex items-baseline justify-between gap-2 mb-3">
            <h3 className="text-sm font-bold text-gray-300">🧭 Fuera del plan</h3>
            <span className="text-xs text-gray-500">{unlinked.length} actividad{unlinked.length === 1 ? '' : 'es'} · últimos 60 días</span>
          </div>
          <p className="text-xs text-gray-500 mb-3">
            Actividades de Strava que no están vinculadas a ningún entreno. Para contarlas, abre el entreno correspondiente y pulsa «Vincular».
          </p>
          <div className="divide-y divide-gray-800/60">
            {unlinked.slice(0, 8).map(a => (
              <div key={a.strava_id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold truncate">{a.name || a.type}</p>
                  <p className="text-xs text-gray-500">
                    {a.start_date && new Date(a.start_date).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' })}
                    {a.type && ` · ${a.type}`}
                  </p>
                </div>
                <div className="shrink-0 text-right text-sm">
                  {a.distance_km != null && <p className="font-bold text-gray-200">{a.distance_km} km</p>}
                  {a.moving_time_min != null && <p className="text-xs text-gray-500">{a.moving_time_min}'</p>}
                </div>
              </div>
            ))}
          </div>
          {unlinked.length > 8 && (
            <p className="text-xs text-gray-600 mt-2">…y {unlinked.length - 8} más en Actividades.</p>
          )}
        </div>
      )}

      {selectedWorkout && (
        <div
          className="fixed inset-0 bg-black/70 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setSelectedWorkout(null)}
        >
          {/* En móvil: hoja a pantalla casi completa con scroll interno (el WOD
              estructurado es largo); en escritorio, modal centrado clásico. */}
          <div
            className="bg-gray-900 border border-gray-800 rounded-t-2xl sm:rounded-xl p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] max-w-md w-full space-y-4 max-h-[92dvh] sm:max-h-[88vh] overflow-y-auto overscroll-contain"
            onClick={e => e.stopPropagation()}
          >
            {(() => {
              const theme = themeOf(selectedWorkout.type)
              const disc = disciplineOf(selectedWorkout.type)
              const test = testName(selectedWorkout.instructions)
              return (
                <div className={`flex items-start justify-between border-l-4 ${theme.accentBorder} -ml-6 pl-5`}>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-xl">{test ? '🧪' : DISCIPLINE_ICONS[disc]}</span>
                      <h3 className="text-lg font-black">{test ?? TYPE_LABELS[selectedWorkout.type] ?? selectedWorkout.type}</h3>
                    </div>
                    <div className="flex items-center gap-2 mt-1">
                      <span className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${theme.chipBg}`}>
                        {DISCIPLINE_LABELS[disc]}
                      </span>
                      <span
                        className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${
                          selectedWorkout.status === 'completed'
                            ? 'bg-green-500/15 text-green-300'
                            : selectedWorkout.status === 'skipped'
                              ? 'bg-gray-500/20 text-gray-400'
                              : 'bg-red-500/15 text-red-300'
                        }`}
                      >
                        {STATUS_LABELS[selectedWorkout.status] || selectedWorkout.status}
                      </span>
                    </div>
                    {test && (
                      <p className="text-sm font-bold text-yellow-300 mt-1.5">
                        Es un test: ve a tope y apunta el resultado en{' '}
                        <Link to="/records" className="underline underline-offset-2">Marcas</Link> para ajustar tus ritmos.
                      </p>
                    )}
                    {selectedWorkout.type === 'race' && (
                      <p className="text-sm font-bold text-yellow-300 mt-1.5">
                        {plan?.goals.find(g => g.id === selectedWorkout.goal_id)?.description}
                      </p>
                    )}
                    <p className="text-xs text-gray-500 mt-1.5 capitalize">
                      {parseLocalDate(selectedWorkout.date).toLocaleDateString('es-ES', {
                        weekday: 'long',
                        day: 'numeric',
                        month: 'long',
                      })}
                    </p>
                  </div>
                  <button
                    onClick={() => setSelectedWorkout(null)}
                    aria-label="Cerrar"
                    className="shrink-0 -mt-2 -mr-2 min-h-11 min-w-11 flex items-center justify-center rounded-lg text-gray-500 hover:text-white active:text-white active:bg-gray-800 text-2xl leading-none transition-colors"
                  >
                    ×
                  </button>
                </div>
              )
            })()}

            <div className="grid grid-cols-3 gap-2 text-center">
              {selectedWorkout.planned_distance_km != null && (
                <div className="bg-black/30 rounded-lg p-2">
                  <p className="text-xs text-gray-500">Distancia</p>
                  <p className="font-bold text-red-400">{selectedWorkout.planned_distance_km} km</p>
                </div>
              )}
              {selectedWorkout.planned_duration_min != null && (
                <div className="bg-black/30 rounded-lg p-2">
                  <p className="text-xs text-gray-500">Duración</p>
                  <p className="font-bold text-red-400">{selectedWorkout.planned_duration_min}'</p>
                </div>
              )}
              {selectedWorkout.planned_heart_rate_zone && (
                <div className="bg-black/30 rounded-lg p-2">
                  <p className="text-xs text-gray-500">Zona</p>
                  <p className="font-bold text-red-400">{selectedWorkout.planned_heart_rate_zone}</p>
                </div>
              )}
              {(() => {
                if (testName(selectedWorkout.instructions)) return null   // la media de la sesión confunde
                const pace = paceOrSpeed(
                  selectedWorkout.type,
                  selectedWorkout.planned_distance_km,
                  selectedWorkout.planned_duration_min,
                )
                return pace ? (
                  <div className="bg-black/30 rounded-lg p-2">
                    <p className="text-xs text-gray-500">{pace.label}</p>
                    <p className="font-bold text-red-400">{pace.value}</p>
                  </div>
                ) : null
              })()}
            </div>

            {selectedWorkout.structure && <WodView structure={selectedWorkout.structure} />}

            {!selectedWorkout.structure && selectedWorkout.instructions && (() => {
              const sets = parseIntervals(selectedWorkout.instructions)
              return (
                <div className="space-y-2">
                  {sets.length > 0 && (
                    <div>
                      <p className="text-xs text-gray-500 uppercase mb-1.5">Series</p>
                      <div className="space-y-1.5">
                        {sets.map((s, i) => (
                          <div
                            key={i}
                            className="flex items-center gap-2 bg-black/30 border border-gray-800 rounded-lg px-3 py-2"
                          >
                            <span className="text-red-400 font-black text-sm shrink-0">{s.reps}×</span>
                            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
                              <span className="font-bold text-gray-100">{s.distance}</span>
                              {s.zone && (
                                <span className="text-xs font-semibold text-red-300">@ {s.zone}</span>
                              )}
                              {s.rest && (
                                <span className="text-xs text-gray-500">rec {s.rest}</span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  <div>
                    <p className="text-xs text-gray-500 uppercase mb-1">Instrucciones</p>
                    <p className="text-sm text-gray-300 whitespace-pre-wrap leading-relaxed">{selectedWorkout.instructions}</p>
                  </div>
                </div>
              )
            })()}

            {/* Actividad de Strava vinculada (datos reales) + desvincular */}
            {selectedWorkout.strava_activity_id ? (
              <div className="bg-green-900/20 border border-green-900/40 rounded-lg p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs text-green-400 uppercase font-bold mb-1">✓ Completado (Strava)</p>
                    <p className="text-sm text-gray-300">
                      {selectedWorkout.actual_distance_km != null && `${selectedWorkout.actual_distance_km} km`}
                      {selectedWorkout.actual_duration_min != null && ` · ${selectedWorkout.actual_duration_min}'`}
                      {selectedWorkout.actual_avg_heart_rate && ` · ${selectedWorkout.actual_avg_heart_rate} bpm`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => unlinkActivity(selectedWorkout.id)}
                    disabled={linking}
                    className="shrink-0 min-h-11 px-3 rounded-lg text-xs font-semibold text-gray-400 hover:text-white hover:bg-gray-800 active:bg-gray-700 disabled:opacity-50 transition-colors"
                  >
                    Desvincular
                  </button>
                </div>
              </div>
            ) : (
              <div className="bg-gray-800/40 border border-gray-800 rounded-lg p-3 space-y-2">
                <button
                  type="button"
                  onClick={() => setLinkPickerOpen(o => !o)}
                  aria-expanded={linkPickerOpen}
                  className="w-full min-h-11 flex items-center justify-between text-sm font-semibold text-gray-300 hover:text-white active:text-white transition-colors"
                >
                  <span>🔗 Vincular actividad de Strava</span>
                  <span className="text-gray-500">{linkPickerOpen ? '▾' : '▸'}</span>
                </button>
                {linkPickerOpen && (() => {
                  // Candidatas: sin emparejar y a ±3 días del entreno (el día real
                  // puede no coincidir con el planificado). Las del mismo deporte primero.
                  const target = parseLocalDate(selectedWorkout.date).getTime()
                  const DAY = 86400000
                  const disc = disciplineOf(selectedWorkout.type)
                  const sameSport = (t: string | null) => {
                    const x = (t || '').toLowerCase()
                    if (disc === 'run') return x.includes('run')
                    if (disc === 'swim') return x.includes('swim')
                    if (disc === 'bike') return x.includes('ride') || x.includes('bike')
                    if (disc === 'brick') return x.includes('ride') || x.includes('run')
                    return true
                  }
                  const cands = unlinked
                    .filter(a => a.start_date && Math.abs(new Date(a.start_date).getTime() - target) <= 3 * DAY)
                    .sort((a, b) => Number(sameSport(b.type)) - Number(sameSport(a.type)))
                  if (cands.length === 0) {
                    return <p className="text-xs text-gray-500">No hay actividades sin emparejar a ±3 días. Sincroniza Strava primero.</p>
                  }
                  return (
                    <div className="space-y-1 max-h-56 overflow-y-auto">
                      {cands.map(a => (
                        <button
                          key={a.strava_id}
                          type="button"
                          disabled={linking}
                          onClick={() => linkActivity(selectedWorkout.id, a.strava_id)}
                          className={`w-full min-h-11 text-left px-3 py-2 rounded-lg border transition-colors disabled:opacity-50 ${
                            sameSport(a.type)
                              ? 'border-gray-700 bg-gray-900 hover:bg-gray-800 active:bg-gray-700'
                              : 'border-gray-800/60 bg-gray-900/50 text-gray-500 hover:bg-gray-800/60'
                          }`}
                        >
                          <p className="text-sm font-semibold truncate">{a.name || a.type}</p>
                          <p className="text-xs text-gray-500">
                            {a.start_date && new Date(a.start_date).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' })}
                            {a.type && ` · ${a.type}`}
                            {a.distance_km != null && ` · ${a.distance_km} km`}
                            {a.moving_time_min != null && ` · ${a.moving_time_min}'`}
                          </p>
                        </button>
                      ))}
                    </div>
                  )
                })()}
              </div>
            )}

            <div className="flex gap-2">
              <select
                value={selectedWorkout.status}
                onChange={e => updateWorkout(selectedWorkout.id, { status: e.target.value })}
                className="flex-1 min-h-11 bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-base sm:text-sm"
              >
                <option value="planned">{STATUS_LABELS.planned}</option>
                <option value="completed">{STATUS_LABELS.completed}</option>
                <option value="skipped">{STATUS_LABELS.skipped}</option>
              </select>
              <button
                onClick={async () => {
                  if (!confirm('¿Eliminar este entreno?')) return
                  try {
                    await api.delete(`/api/plans/workout/${selectedWorkout.id}`)
                    setWorkouts(ws => ws.filter(w => w.id !== selectedWorkout.id))
                    setSelectedWorkout(null)
                  } catch (e) {
                    console.error(e)
                  }
                }}
                className="min-h-11 min-w-11 flex items-center justify-center bg-red-900/50 hover:bg-red-900 active:bg-red-800 text-red-300 px-3 rounded-lg text-sm transition-colors"
              >
                🗑
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
