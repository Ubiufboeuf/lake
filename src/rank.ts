import type { SearchResults, ScoredItem, Weights, SearchItem } from '.'
import { matchToken, prepareValue, type MatchMode, type PreparedValue } from './matching'
import { searchTerms } from './normalize'
import { PREPARED_DOCUMENTS, type PreparedDocument, type PreparedSearchResults } from './search-index'

type MatchingOptions = {
  codeFields?: ReadonlySet<string>
  matchMode?: MatchMode
}

type WeightedField = {
  value: PreparedValue
  weight: number
  isCode: boolean
}

type TokenScore = (queryIndex: number, value: string, weight: number, isCode: boolean) => number

type WeightedToken = {
  value: string
  weight: number
  isCode: boolean
}

export function rank<T extends SearchItem> (
  query: string,
  resultsList: SearchResults[],
  weights: Weights<T> | undefined,
  limit?: number,
  { codeFields = new Set(), matchMode = 'fuzzy' }: MatchingOptions = {}
): ScoredItem[] {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) {
    throw new RangeError('limit debe ser un entero no negativo')
  }
  if (limit === 0) return []

  const queryTokens = searchTerms(query)
  if (!queryTokens.length) return []

  const textQuery = queryTokens.map(term => term.text).join(' ')
  const codeQuery = queryTokens.map(term => term.code).join(' ')
  const textCache = queryTokens.map(() => new Map<string, number>())
  const codeCache = queryTokens.map(() => new Map<string, number>())
  const valueCache = new Map<string, PreparedValue>()
  const results: ScoredItem[] = []
  const topK = limit === undefined ? null : new TopK(limit)

  function getTokenScore (queryIndex: number, value: string, weight: number, isCode: boolean): number {
    const cache = (isCode ? codeCache : textCache)[queryIndex]
    let score = cache.get(value)

    if (score === undefined) {
      const term = queryTokens[queryIndex]
      score = matchToken(isCode ? term.code : term.text, value, matchMode, isCode)
      cache.set(value, score)
    }

    return score * weight
  }

  function getPreparedDocument (item: SearchItem): PreparedDocument {
    const keys: string[] = []
    const values: PreparedValue[] = []

    for (const [key, value] of Object.entries(item)) {
      if (typeof value !== 'string' && typeof value !== 'number') continue

      const raw = String(value)
      const isCode = codeFields.has(key)
      const cacheKey = (isCode ? 'c:' : 't:') + raw
      let prepared = valueCache.get(cacheKey)

      if (!prepared) {
        prepared = prepareValue(raw, isCode)
        if (valueCache.size < 16_384) valueCache.set(cacheKey, prepared)
      }

      keys.push(key)
      values.push(prepared)
    }

    return { keys, values }
  }

  for (const group of resultsList) {
    const { items, origin } = group
    const prepared = (group as PreparedSearchResults)[PREPARED_DOCUMENTS]

    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      const document = prepared?.[i] ?? getPreparedDocument(item)
      const fieldWeights = typeof weights === 'function' ? weights(item as T, origin) : weights
      let score = 0
      const fields: WeightedField[] = []

      for (let fi = 0; fi < document.keys.length; fi++) {
        const key = document.keys[fi]
        const weight = fieldWeights?.[key as keyof T] ?? 1
        const value = document.values[fi]
        if (!(weight > 0) || !Number.isFinite(weight) || !value.tokens.length) continue

        const isCode = codeFields.has(key)
        if (queryTokens.length === 1) {
          // Evita construir listas temporales para una búsqueda de un término.
          for (const token of value.tokens) {
            score = Math.max(score, getTokenScore(0, token, weight, isCode))
          }
        } else {
          fields.push({ value, weight, isCode })
        }
      }

      if (queryTokens.length > 1) {
        score = calculateScore(textQuery, codeQuery, queryTokens.length, fields, getTokenScore)
      }

      if (score > 0) {
        const result = { item, origin, score }
        if (topK) topK.add(result)
        else results.push(result)
      }
    }
  }

  return topK ? topK.toSortedArray() : results.sort((a, b) => b.score - a.score)
}

type RankedEntry = { result: ScoredItem; order: number }

/**
 * Heap mínimo con el peor resultado en la raíz.
 * En empates se conserva el orden de aparición, igual que Array.sort() estable.
 * Coste: O(n log k) para seleccionar los k mejores y O(k log k) para ordenarlos.
 */
class TopK {
  private readonly heap: RankedEntry[] = []
  private nextOrder = 0

  constructor (private readonly limit: number) {}

  private worse (a: RankedEntry, b: RankedEntry): boolean {
    return a.result.score < b.result.score ||
      (a.result.score === b.result.score && a.order > b.order)
  }

  add (result: ScoredItem): void {
    const entry: RankedEntry = { result, order: this.nextOrder++ }
    const heap = this.heap

    if (heap.length < this.limit) {
      heap.push(entry)
      let index = heap.length - 1
      while (index > 0) {
        const parent = Math.floor((index - 1) / 2)
        if (!this.worse(heap[index], heap[parent])) break
        ;[heap[index], heap[parent]] = [heap[parent], heap[index]]
        index = parent
      }
      return
    }

    // El nuevo candidato no mejora al peor de los seleccionados.
    if (!this.worse(heap[0], entry)) return

    heap[0] = entry
    let index = 0
    while (true) {
      const left = 2 * index + 1
      const right = left + 1
      let worst = index
      if (left < heap.length && this.worse(heap[left], heap[worst])) worst = left
      if (right < heap.length && this.worse(heap[right], heap[worst])) worst = right
      if (worst === index) break
      ;[heap[index], heap[worst]] = [heap[worst], heap[index]]
      index = worst
    }
  }

  toSortedArray (): ScoredItem[] {
    return this.heap
      .sort((a, b) => b.result.score - a.result.score || a.order - b.order)
      .map(entry => entry.result)
  }
}

function calculateScore (
  textQuery: string,
  codeQuery: string,
  queryCount: number,
  fields: WeightedField[],
  getTokenScore: TokenScore
): number {
  let tokenCount = 0
  let phraseBonus = 0

  for (const { value, weight, isCode } of fields) {
    tokenCount += value.tokens.length

    // Solo las frases completas reciben la bonificación, no subcadenas que
    // empiezan o terminan a mitad de una palabra.
    const query = isCode ? codeQuery : textQuery
    if (value.normalized === query) {
      phraseBonus = Math.max(phraseBonus, 100 * weight)
    } else if (` ${value.normalized} `.includes(` ${query} `)) {
      phraseBonus = Math.max(phraseBonus, 50 * weight)
    }
  }

  if (tokenCount < queryCount) return 0

  const used = new Set<number>()
  let score = 0

  for (let qi = 0; qi < queryCount; qi++) {
    let bestIndex = -1
    let bestScore = 0

    let tokenIndex = 0

    for (const { value, weight, isCode } of fields) {
      for (const token of value.tokens) {
        const index = tokenIndex++
        if (used.has(index)) continue
        const tokenScore = getTokenScore(qi, token, weight, isCode)

        if (tokenScore > bestScore) {
          bestScore = tokenScore
          bestIndex = index
        }
      }
    }

    // Si la elección voraz consumió un token que otro término necesita,
    // buscamos una asignación alternativa antes de descartar el documento.
    if (bestIndex === -1) {
      const tokens: WeightedToken[] = []
      for (const { value, weight, isCode } of fields) {
        for (const token of value.tokens) tokens.push({ value: token, weight, isCode })
      }
      const reassignedScore = assignTokens(queryCount, tokens, getTokenScore)
      return reassignedScore > 0 ? reassignedScore + phraseBonus : 0
    }

    used.add(bestIndex)
    score += bestScore
  }

  return score + phraseBonus
}

function assignTokens (
  queryCount: number,
  tokens: WeightedToken[],
  getTokenScore: TokenScore
): number {
  const candidates = Array.from({ length: queryCount }, (_, qi) => tokens
    .map(({ value, weight, isCode }, index) => ({ index, score: getTokenScore(qi, value, weight, isCode) }))
    .filter(candidate => candidate.score > 0)
    .sort((a, b) => b.score - a.score))

  // Cada token del documento puede satisfacer un solo término de la consulta.
  const owners = new Map<number, number>()

  function assign (queryIndex: number, visited: Set<number>): boolean {
    for (const { index } of candidates[queryIndex]) {
      if (visited.has(index)) continue
      visited.add(index)

      const owner = owners.get(index)
      if (owner === undefined || assign(owner, visited)) {
        owners.set(index, queryIndex)
        return true
      }
    }

    return false
  }

  for (let qi = 0; qi < queryCount; qi++) {
    if (!assign(qi, new Set())) return 0
  }

  let score = 0
  for (const [tokenIndex, queryIndex] of owners) {
    const { value, weight, isCode } = tokens[tokenIndex]
    score += getTokenScore(queryIndex, value, weight, isCode)
  }

  return score
}
