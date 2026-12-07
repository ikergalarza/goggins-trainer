import { disciplineOf, themeOf, testName, TYPE_LABELS, DISCIPLINE_ICONS, paceOrSpeed } from './workoutMeta'

interface WorkoutCardWorkout {
  id: number
  type: string
  status: string
  planned_distance_km: number | null
  planned_duration_min: number | null
  planned_heart_rate_zone: string | null
  instructions?: string | null
}

interface WorkoutCardProps {
  workout: WorkoutCardWorkout
  isDragging?: boolean
  onClick?: () => void
  onDragStart?: (e: React.DragEvent) => void
  onDragEnd?: (e: React.DragEvent) => void
}

// Tarjeta compacta del calendario. Código de color por disciplina, icono,
// y jerarquía clara: título (tipo) arriba, métricas debajo. El estado se
// refleja con un acento de color y un check.
export default function WorkoutCard({
  workout: w,
  isDragging = false,
  onClick,
  onDragStart,
  onDragEnd,
}: WorkoutCardProps) {
  const theme = themeOf(w.type)
  const discipline = disciplineOf(w.type)
  const test = testName(w.instructions)
  const icon = test ? '🧪' : DISCIPLINE_ICONS[discipline]
  const label = test ?? TYPE_LABELS[w.type] ?? w.type
  const completed = w.status === 'completed'
  const skipped = w.status === 'skipped'

  // Métrica principal: distancia si existe, si no duración.
  const metric = w.planned_distance_km
    ? `${w.planned_distance_km} km`
    : w.planned_duration_min
      ? `${w.planned_duration_min}'`
      : null

  // Ritmo (carrera/natación) o velocidad (bici) equivalente. En un test no: la media
  // de la sesión entera (con calentamiento) se confundiría con el ritmo objetivo.
  const pace = test ? null : paceOrSpeed(w.type, w.planned_distance_km, w.planned_duration_min)

  return (
    <button
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onClick}
      title={label}
      className={[
        'group block w-full text-left rounded-md border border-l-[3px] pl-1.5 pr-1 py-1',
        'cursor-grab active:cursor-grabbing transition-all',
        'hover:brightness-125',
        theme.card,
        theme.accentBorder,
        completed ? 'ring-1 ring-green-500/60' : test ? 'ring-2 ring-yellow-400' : '',
        skipped ? 'opacity-50 line-through decoration-1' : '',
        isDragging ? 'opacity-40' : '',
      ].join(' ')}
    >
      <div className="flex items-center gap-1 min-w-0">
        <span className="text-[11px] leading-none shrink-0">{icon}</span>
        <span className={`font-bold text-[10px] leading-tight truncate flex-1 ${test ? 'text-yellow-300' : ''}`}>
          {label}
        </span>
        {completed && <span className="text-green-400 text-[9px] shrink-0">✓</span>}
      </div>
      {(metric || w.planned_heart_rate_zone) && (
        <div className="flex items-center gap-1 mt-0.5 text-[9px] opacity-80">
          {metric && <span className="font-semibold">{metric}</span>}
          {metric && w.planned_heart_rate_zone && <span className="opacity-50">·</span>}
          {w.planned_heart_rate_zone && (
            <span className="opacity-90">{w.planned_heart_rate_zone}</span>
          )}
        </div>
      )}
      {pace && (
        <div className="mt-0.5 text-[9px] font-semibold opacity-90">{pace.value}</div>
      )}
    </button>
  )
}
