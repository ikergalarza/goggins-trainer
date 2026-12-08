import { useState } from 'react'
import api from '../api'

// Cambiar la propia contraseña (p. ej. la temporal que da el maestro al restablecerla).
export default function ChangePassword() {
  const [open, setOpen] = useState(false)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (next !== repeat) {
      setMsg({ text: 'Las dos contraseñas nuevas no coinciden.', ok: false })
      return
    }
    setSaving(true)
    setMsg(null)
    try {
      await api.post('/api/auth/change_password', { current_password: current, new_password: next })
      setCurrent(''); setNext(''); setRepeat('')
      setOpen(false)
      setMsg({ text: 'Contraseña cambiada.', ok: true })
    } catch (err) {
      const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
      setMsg({ text: typeof detail === 'string' ? detail : 'No se pudo cambiar. Inténtalo otra vez.', ok: false })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="bg-gray-900 border border-gray-800 rounded-xl px-4 py-2">
      <button
        type="button"
        onClick={() => { setOpen((o) => !o); setMsg(null) }}
        aria-expanded={open}
        className="w-full min-h-11 flex items-center justify-between text-left font-semibold"
      >
        <span>🔑 Cambiar contraseña</span>
        <span className="text-gray-500">{open ? '▾' : '▸'}</span>
      </button>
      {msg && <p role="status" className={`text-sm py-2 ${msg.ok ? 'text-green-400' : 'text-red-400'}`}>{msg.text}</p>}
      {open && (
        <form onSubmit={submit} className="space-y-3 py-2">
          <PasswordInput label="Contraseña actual" autoComplete="current-password" value={current} onChange={setCurrent} />
          <PasswordInput label="Nueva (mínimo 8 caracteres)" autoComplete="new-password" value={next} onChange={setNext} />
          <PasswordInput label="Repite la nueva" autoComplete="new-password" value={repeat} onChange={setRepeat} />
          <button
            type="submit"
            disabled={saving}
            className="w-full sm:w-auto min-h-11 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white px-6 rounded-lg text-sm font-bold"
          >
            {saving ? 'Guardando…' : 'Guardar contraseña'}
          </button>
        </form>
      )}
    </div>
  )
}

function PasswordInput({ label, autoComplete, value, onChange }: {
  label: string
  autoComplete: string
  value: string
  onChange: (v: string) => void
}) {
  return (
    <label className="block">
      <span className="block text-xs text-gray-400 mb-1">{label}</span>
      <input
        type="password"
        required
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full min-h-11 bg-gray-800 border border-gray-700 rounded-lg px-3 text-base text-gray-100 focus:outline-none focus:border-red-500"
      />
    </label>
  )
}
