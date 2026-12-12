import { fuzzy } from './fuzzy'
import { normalize, normalizeText, splitQuantity } from './normalize'

export type MatchMode = 'exact' | 'partial' | 'fuzzy'

export type PreparedValue = {
  normalized: string
  tokens: string[]
}

export function prepareValue (raw: string, isCode = false): PreparedValue {
  const normalized = isCode ? normalize(raw) : normalizeText(raw)
  return { normalized, tokens: normalized ? normalized.split(' ') : [] }
}

export function matchToken (query: string, value: string, mode: MatchMode, isCode = false): number {
  if (!query) return 0
  if (query === value) return 100
  if (mode === 'exact') return 0

  if (isCode) {
    // Los fragmentos cortos generan demasiado ruido en identificadores.
    if (query.length < 3) return 0
    if (value.startsWith(query)) return 70
    return value.includes(query) ? 50 : 0
  }

  // Las cantidades y modelos deben coincidir por completo. Solo los campos
  // declarados como códigos admiten fragmentos de tokens con dígitos.
  const quantity = splitQuantity(value)
  if (quantity?.includes(query)) return 70
  if (/\d/.test(query)) return 0
  if (value.startsWith(query)) return 70
  return mode === 'fuzzy' ? fuzzy(query, value) : 0
}
