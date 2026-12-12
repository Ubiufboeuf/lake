// Unidades que pueden escribirse pegadas a una cantidad o separadas por espacios.
// No se separan identificadores alfanuméricos arbitrarios (S22, AM4, DDR5...).
const UNITS = new Set([
  'b', 'kb', 'mb', 'gb', 'tb', 'pb', 'kib', 'mib', 'gib', 'tib',
  'hz', 'khz', 'mhz', 'ghz', 'bps', 'kbps', 'mbps', 'gbps',
  'mm', 'cm', 'm', 'km', 'mm²', 'cm²', 'm²', 'mm³', 'cm³', 'm³',
  'mg', 'g', 'kg', 'ml', 'l', 'v', 'mv', 'kv', 'a', 'ma', 'w', 'kw', 'wh', 'kwh', 'mah', 'ah'
])

export type SearchTerm = {
  text: string
  code: string
}

export function normalize (value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/n\u0303/g, 'ñ')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
}

export function splitQuantity (token: string): [string, string] | undefined {
  if (!/^\d/.test(token)) return undefined
  const match = /^(\d+(?:[.,]\d+)?)([a-z]+[²³]?)$/.exec(token)
  if (match && UNITS.has(match[2])) return [match[1], match[2]]
}

export function searchTerms (value: string): SearchTerm[] {
  const normalized = normalize(value)
  if (!normalized) return []

  const tokens = normalized.split(' ').map(code => ({
    code,
    text: code.replace(/^[,;:!?()[\]{}"“”'‘’]+|[,.;:!?()[\]{}"“”'‘’]+$/g, '')
  }))
  const result: SearchTerm[] = []

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const next = tokens[i + 1]

    if (/^\d+(?:[.,]\d+)?$/.test(token.text) && next && UNITS.has(next.text)) {
      result.push({ text: token.text + next.text, code: token.code + next.code })
      i++
    } else if (token.text || tokens.length === 1) {
      result.push(token)
    }
  }

  return result
}

export function normalizeText (value: string): string {
  return searchTerms(value).map(term => term.text).filter(Boolean).join(' ')
}
