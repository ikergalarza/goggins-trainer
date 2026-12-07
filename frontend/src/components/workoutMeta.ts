// Metadatos de presentación de los entrenos: disciplina, color e iconos.
// El backend NO almacena `discipline` (solo `type`), así que la derivamos aquí
// a partir del `type` para colorear y agrupar de forma consistente.

export type Discipline = 'swim' | 'bike' | 'run' | 'brick' | 'hyrox' | 'strength' | 'mobility' | 'rest' | 'race'

// Etiquetas legibles por tipo de entreno (es-ES).
export const TYPE_LABELS: Record<string, string> = {
  // Carrera
  easy_run: 'Suave',
  tempo: 'Tempo',
  intervals: 'Series',
  long_run: 'Tirada larga',
  recovery: 'Recuperación',
  fartlek: 'Fartlek',
  hill_repeats: 'Cuestas',
  cross_training: 'Cross-training',
  // Hyrox / fuerza
  hyrox_sim: 'Sim Hyrox',
  hyrox_stations: 'Estaciones',
  strength_upper: 'Fuerza tren sup',
  strength_lower: 'Fuerza tren inf',
  strength_full: 'Fuerza full body',
  mobility: 'Movilidad',
  // Triatlón / natación / ciclismo
  swim: 'Natación',
  swim_technique: 'Técnica natación',
  open_water: 'Aguas abiertas',
  bike: 'Ciclismo',
  brick: 'Brick',
  transition: 'Transiciones',
  // Otros
  rest: 'Descanso',
  race: 'Día de carrera',
}

// Un test (VAM, 5 km…) se marca empezando sus instrucciones por «TEST»: sin esto
// salía como un «Tempo» más y pasaba desapercibido. Devuelve su nombre o null.
export function testName(instructions?: string | null): string | null {
  const m = /^\s*test\b([^:.\n]{0,24})/i.exec(instructions ?? '')
  if (!m) return null
  const rest = m[1].trim().replace(/\bKM\b/, 'km')
  return rest ? `Test ${rest}` : 'Test'
}

// Mapa type -> disciplina, para colorear por deporte (no por intensidad).
const TYPE_TO_DISCIPLINE: Record<string, Discipline> = {
  // Natación
  swim: 'swim',
  swim_technique: 'swim',
  open_water: 'swim',
  // Ciclismo
  bike: 'bike',
  // Carrera
  easy_run: 'run',
  tempo: 'run',
  intervals: 'run',
  long_run: 'run',
  recovery: 'run',
  fartlek: 'run',
  hill_repeats: 'run',
  cross_training: 'run',
  // Brick / transiciones (multidisciplina encadenada)
  brick: 'brick',
  transition: 'brick',
  // Hyrox (disciplina propia: un WOD no es "fuerza" a secas)
  hyrox_sim: 'hyrox',
  hyrox_stations: 'hyrox',
  // Fuerza
  strength_upper: 'strength',
  strength_lower: 'strength',
  strength_full: 'strength',
  // Movilidad
  mobility: 'mobility',
  // Descanso
  rest: 'rest',
  // Día de la carrera (competición)
  race: 'race',
}

export function disciplineOf(type: string): Discipline {
  return TYPE_TO_DISCIPLINE[type] || 'run'
}

// Iconos por disciplina.
export const DISCIPLINE_ICONS: Record<Discipline, string> = {
  swim: '🏊',
  bike: '🚴',
  run: '🏃',
  brick: '🔁',
  hyrox: '🔥',
  strength: '🏋️',
  mobility: '🧘',
  rest: '😴',
  race: '🏁',
}

export const DISCIPLINE_LABELS: Record<Discipline, string> = {
  swim: 'Natación',
  bike: 'Ciclismo',
  run: 'Carrera',
  brick: 'Brick',
  hyrox: 'Hyrox',
  strength: 'Fuerza',
  mobility: 'Movilidad',
  rest: 'Descanso',
  race: 'Competición',
}

// Paleta por disciplina. Mantiene el tema oscuro existente (variantes 900/40)
// pero con un color dominante por deporte:
//   natación=azul · bici=verde · carrera=naranja · brick=morado · fuerza=gris · descanso=neutro
export interface DisciplineTheme {
  // Clases para la tarjeta compacta del calendario (fondo + borde + texto).
  card: string
  // Color del borde izquierdo (acento de la tarjeta).
  accentBorder: string
  // Texto de acento (para iconos / títulos en el modal).
  accentText: string
  // Punto/badge sólido para leyenda.
  dot: string
  // Fondo tenue para chips de la disciplina.
  chipBg: string
}

export const DISCIPLINE_THEME: Record<Discipline, DisciplineTheme> = {
  swim: {
    card: 'bg-blue-950/40 border-blue-800/50 text-blue-200',
    accentBorder: 'border-l-blue-500',
    accentText: 'text-blue-400',
    dot: 'bg-blue-500',
    chipBg: 'bg-blue-500/15 text-blue-300',
  },
  bike: {
    card: 'bg-green-950/40 border-green-800/50 text-green-200',
    accentBorder: 'border-l-green-500',
    accentText: 'text-green-400',
    dot: 'bg-green-500',
    chipBg: 'bg-green-500/15 text-green-300',
  },
  run: {
    card: 'bg-orange-950/40 border-orange-800/50 text-orange-200',
    accentBorder: 'border-l-orange-500',
    accentText: 'text-orange-400',
    dot: 'bg-orange-500',
    chipBg: 'bg-orange-500/15 text-orange-300',
  },
  brick: {
    card: 'bg-purple-950/40 border-purple-800/50 text-purple-200',
    accentBorder: 'border-l-purple-500',
    accentText: 'text-purple-400',
    dot: 'bg-purple-500',
    chipBg: 'bg-purple-500/15 text-purple-300',
  },
  hyrox: {
    card: 'bg-amber-950/40 border-amber-800/50 text-amber-200',
    accentBorder: 'border-l-amber-500',
    accentText: 'text-amber-400',
    dot: 'bg-amber-500',
    chipBg: 'bg-amber-500/15 text-amber-300',
  },
  strength: {
    card: 'bg-gray-800/50 border-gray-600/50 text-gray-200',
    accentBorder: 'border-l-gray-400',
    accentText: 'text-gray-300',
    dot: 'bg-gray-400',
    chipBg: 'bg-gray-500/20 text-gray-300',
  },
  mobility: {
    card: 'bg-teal-950/40 border-teal-800/50 text-teal-200',
    accentBorder: 'border-l-teal-500',
    accentText: 'text-teal-400',
    dot: 'bg-teal-500',
    chipBg: 'bg-teal-500/15 text-teal-300',
  },
  rest: {
    card: 'bg-gray-900/50 border-gray-800/60 text-gray-500',
    accentBorder: 'border-l-gray-700',
    accentText: 'text-gray-400',
    dot: 'bg-gray-600',
    chipBg: 'bg-gray-700/30 text-gray-400',
  },
  // El día de la prueba: dorado, para que destaque entre los entrenos.
  race: {
    card: 'bg-yellow-950/60 border-yellow-500/70 text-yellow-100',
    accentBorder: 'border-l-yellow-400',
    accentText: 'text-yellow-300',
    dot: 'bg-yellow-400',
    chipBg: 'bg-yellow-500/20 text-yellow-200',
  },
}

export function themeOf(type: string): DisciplineTheme {
  return DISCIPLINE_THEME[disciplineOf(type)]
}

// --- Parser de series / intervalos ---------------------------------------
// Las instrucciones de Claude suelen describir series como texto. Intentamos
// extraer líneas tipo "6x400m @ Z4, rec 90s" o "4 x 800 m" para mostrarlas
// como bloques legibles en lugar de un párrafo apelmazado.

export interface IntervalSet {
  raw: string        // texto original de la serie
  reps?: number      // nº de repeticiones (ej. 6)
  distance?: string  // distancia/duración por rep (ej. "400m")
  zone?: string      // zona/intensidad (ej. "Z4")
  rest?: string      // recuperación (ej. "rec 90s")
}

// Unidad de distancia/duración admitida (más específica primero para no dejar
// "min" reducido a "m"). El orden importa en la alternancia de regex.
const UNIT = "(?:km|metros?|min|seg|m|s|''|')"

// Detecta patrones NxDIST tipo "6x400m", "4 x 800 m", "10×1km".
// La unidad es opcional, pero si falta NO se capturan letras a continuación
// (evita absorber la "Z" de "200 Z5"): tras el número exigimos fin/espacio.
const REP_RE = new RegExp(
  `(\\d+)\\s*[x×]\\s*([\\d.,]+\\s*${UNIT}|[\\d.,]+(?=\\s|$|[,.;]))`,
  'i',
)

// Recuperación: "rec 90s", "r 1'", "descanso 2min", "rec: 2'". El keyword es
// obligatorio y el número debe ir pegado (hasta 4 chars de separación) para no
// capturar números lejanos del resto de la frase.
const REST_RE = new RegExp(
  `\\b(?:recuperaci[oó]n|recup|rec|descanso|r)\\b\\s*[:=]?\\s*([\\d.,]+\\s*${UNIT}?)`,
  'i',
)

export function parseIntervals(instructions: string | null | undefined): IntervalSet[] {
  if (!instructions) return []
  const sets: IntervalSet[] = []
  // Partimos por saltos de línea y por separadores comunes (; y •) para captar
  // varias series en una misma instrucción.
  const fragments = instructions
    .split(/\n|•|·|;|\s\|\s/)
    .map(f => f.trim())
    .filter(Boolean)

  for (const frag of fragments) {
    const m = frag.match(REP_RE)
    if (!m) continue
    const reps = parseInt(m[1], 10)
    const distance = m[2].replace(/\s+/g, '').replace(',', '.')

    // Zona: Z1..Z5.
    const zoneMatch = frag.match(/\bZ\s?([1-5])\b/i)
    const zone = zoneMatch ? `Z${zoneMatch[1]}` : undefined

    const restMatch = frag.match(REST_RE)
    const rest = restMatch ? restMatch[1].replace(/\s+/g, '') : undefined

    sets.push({ raw: frag, reps, distance, zone, rest })
  }
  return sets
}

// Formatea un set como una línea compacta: "6×400m @ Z4 · rec 90s".
export function formatIntervalSet(s: IntervalSet): string {
  let out = `${s.reps}×${s.distance}`
  if (s.zone) out += ` @ ${s.zone}`
  if (s.rest) out += ` · rec ${s.rest}`
  return out
}

// --- Ritmo / velocidad equivalente -----------------------------------------
// A partir de distancia (km) y duración (min) calcula el ritmo (carrera/natación)
// o la velocidad (bici) según la disciplina. Devuelve null si no aplica o faltan
// datos.
export interface PaceInfo {
  label: string  // "Ritmo" | "Velocidad"
  value: string  // "5:43 /km" | "1:55 /100m" | "32.4 km/h"
}

function mmss(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60)
  const s = Math.round(totalSeconds - m * 60)
  if (s === 60) return `${m + 1}:00`
  return `${m}:${s.toString().padStart(2, '0')}`
}

export function paceOrSpeed(
  type: string,
  distanceKm: number | null | undefined,
  durationMin: number | null | undefined,
): PaceInfo | null {
  if (!distanceKm || !durationMin || distanceKm <= 0 || durationMin <= 0) return null
  const disc = disciplineOf(type)
  if (disc === 'run') {
    const secPerKm = (durationMin * 60) / distanceKm
    return { label: 'Ritmo', value: `${mmss(secPerKm)} /km` }
  }
  if (disc === 'swim') {
    const secPer100 = (durationMin * 60) / (distanceKm * 10) // 1 km = 10 × 100 m
    return { label: 'Ritmo', value: `${mmss(secPer100)} /100m` }
  }
  if (disc === 'bike') {
    const kmh = distanceKm / (durationMin / 60)
    return { label: 'Velocidad', value: `${kmh.toFixed(1)} km/h` }
  }
  return null
}

export const STATUS_LABELS: Record<string, string> = {
  planned: 'Planificado',
  completed: 'Completado',
  skipped: 'Saltado',
}
