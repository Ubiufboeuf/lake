import type { SearchItem, SearchResults } from '.'
import { searchTerms, splitQuantity, type SearchTerm } from './normalize'
import { matchToken, prepareValue, type MatchMode, type PreparedValue } from './matching'

export const PREPARED_DOCUMENTS = Symbol('lake.preparedDocuments')

export type PreparedDocument = {
  // Los nombres de los campos se comparten entre documentos con el mismo esquema.
  keys: string[]
  values: PreparedValue[]
}

export type PreparedSearchResults = SearchResults & {
  [PREPARED_DOCUMENTS]?: PreparedDocument[]
}

type Document = {
  item: SearchItem
  origin: string
  prepared: PreparedDocument
}

function bigrams (value: string): string[] {
  const result: string[] = []

  for (let i = 0; i < value.length - 1; i++) {
    result.push(value.slice(i, i + 2))
  }

  return result
}

export function buildIndex<T extends SearchItem> (
  resultsList: SearchResults[],
  fields: (keyof T)[],
  codeFields: ReadonlySet<string> = new Set()
) {
  const documents: Document[] = []
  const postings = new Map<string, Set<number>>()
  const quantityPostings = new Map<string, Set<string>>()
  const codePostings = new Map<string, Set<number>>()
  const gramIndex = new Map<string, Set<string>>()

  // Internar valores frecuentes evita duplicar tokens normalizados entre artículos.
  // El límite impide que el diccionario crezca indefinidamente con textos únicos.
  const valuePool = new Map<string, PreparedValue>()
  const schemaPool = new Map<string, string[]>()
  const VALUE_POOL_LIMIT = 65_536

  function getPreparedValue (raw: string, isCode: boolean): PreparedValue {
    const key = (isCode ? 'c:' : 't:') + raw
    const cached = valuePool.get(key)
    if (cached) return cached

    const prepared = prepareValue(raw, isCode)
    if (valuePool.size < VALUE_POOL_LIMIT) valuePool.set(key, prepared)
    return prepared
  }

  for (const { origin, items } of resultsList) {
    for (const item of items) {
      const documentId = documents.length
      const fieldKeys: string[] = []
      const fieldValues: PreparedValue[] = []
      const preparedValues = new Map<string, PreparedValue>()

      // Rank evalúa todos los campos enumerables, no solo los elegidos para
      // recuperar candidatos. Respetamos esa distinción.
      for (const [key, value] of Object.entries(item)) {
        if (typeof value !== 'string' && typeof value !== 'number') continue

        const prepared = getPreparedValue(String(value), codeFields.has(key))
        fieldKeys.push(key)
        fieldValues.push(prepared)
        preparedValues.set(key, prepared)
      }

      const schemaKey = JSON.stringify(fieldKeys)
      let sharedKeys = schemaPool.get(schemaKey)
      if (!sharedKeys) {
        sharedKeys = fieldKeys
        schemaPool.set(schemaKey, sharedKeys)
      }
      documents.push({ item, origin, prepared: { keys: sharedKeys, values: fieldValues } })

      for (const field of fields) {
        const rawValue = (item as T)[field]
        if (typeof rawValue !== 'string' && typeof rawValue !== 'number') continue

        const key = String(field)
        const isCode = codeFields.has(key)
        const prepared = preparedValues.get(key) ?? getPreparedValue(String(rawValue), isCode)
        const vocabulary = isCode ? codePostings : postings

        for (const token of prepared.tokens) {
          let ids = vocabulary.get(token)
          if (!ids) {
            ids = new Set()
            vocabulary.set(token, ids)

            const quantity = isCode ? undefined : splitQuantity(token)
            if (quantity) {
              for (const part of quantity) {
                if (!quantityPostings.has(part)) quantityPostings.set(part, new Set())
                quantityPostings.get(part)!.add(token)
              }
            }

            if (!isCode && token.length >= 3 && !/\d/.test(token)) {
              for (const gram of bigrams(token)) {
                if (!gramIndex.has(gram)) gramIndex.set(gram, new Set())
                gramIndex.get(gram)!.add(token)
              }
            }
          }

          ids.add(documentId)
        }
      }
    }
  }

  function findToken ({ text: token, code }: SearchTerm, mode: MatchMode): Set<number> {
    const matches = new Set<number>()

    const add = (ids?: Set<number>) => {
      for (const id of ids ?? []) matches.add(id)
    }

    add(postings.get(token))
    add(codePostings.get(code))
    if (mode === 'exact') return matches

    for (const word of quantityPostings.get(token) ?? []) add(postings.get(word))

    if (token && !/\d/.test(token)) {
      for (const [word, ids] of postings) {
        if (word.startsWith(token)) add(ids)
      }
    }

    if (mode === 'fuzzy' && token.length >= 3 && !/\d/.test(token)) {
      const candidates = new Set<string>()

      for (const gram of bigrams(token)) {
        for (const word of gramIndex.get(gram) ?? []) candidates.add(word)
      }

      // Una transposición puede destruir hasta tres bigramas. Si el presupuesto
      // de edición permite perderlos todos, el índice de bigramas por sí solo
      // no garantiza recuperar la coincidencia (ej. abcd / acbd).
      for (const word of postings.keys()) {
        if (word.length < 3 || /\d/.test(word)) continue
        const maxDistance = Math.floor(Math.max(token.length, word.length) * 0.25)
        if (Math.abs(token.length - word.length) > maxDistance) continue
        if (token.length - 1 <= 3 * maxDistance) candidates.add(word)
      }

      for (const word of candidates) {
        if (matchToken(token, word, mode) > 0) add(postings.get(word))
      }
    }

    if (code.length >= 3) {
      for (const [word, ids] of codePostings) {
        if (matchToken(code, word, mode, true) > 0) add(ids)
      }
    }

    return matches
  }

  function search (query: string, mode: MatchMode = 'fuzzy'): SearchResults[] {
    const queryTokens = searchTerms(query)
    if (!queryTokens.length) return []

    let matchedIds: Set<number> | undefined

    for (const token of queryTokens) {
      const tokenMatches = findToken(token, mode)
      if (!tokenMatches.size) return []

      matchedIds = matchedIds
        ? new Set([...matchedIds].filter(id => tokenMatches.has(id)))
        : tokenMatches

      if (!matchedIds.size) return []
    }

    const grouped = new Map<string, PreparedSearchResults>()

    for (const id of [...(matchedIds ?? [])].sort((a, b) => a - b)) {
      const { item, origin, prepared } = documents[id]

      let group = grouped.get(origin)
      if (!group) {
        group = { origin, items: [] }
        // Metadatos internos invisibles para Object.keys(), JSON y comparaciones públicas.
        Object.defineProperty(group, PREPARED_DOCUMENTS, { value: [] })
        grouped.set(origin, group)
      }

      group.items.push(item)
      group[PREPARED_DOCUMENTS]!.push(prepared)
    }

    return [...grouped.values()]
  }

  return {
    search,
    size: documents.length,
    vocabularySize: postings.size + codePostings.size
  }
}
