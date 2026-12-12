/** Ejecutar: bun pruebas/lake-relevance-tests.ts */
import { createLake, type MatchMode, type ScoredItem, type SearchResults } from '../src'
import { rank } from '../src/rank'
import { buildIndex } from '../src/search-index'

let checks = 0

function equal (actual: unknown, expected: unknown, message: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${message}\nactual=${JSON.stringify(actual)}\nesperado=${JSON.stringify(expected)}`)
  }
  checks++
}

function ids (results: ScoredItem[]): string[] {
  return results.map(result => result.item.id)
}

function scores (results: ScoredItem[]) {
  return results.map(({ item, score }) => ({ id: item.id, score }))
}

async function main () {
  const data = [{ origin: 'catalog', items: [
    { id: 'ram', title: 'Memoria RAM 16 GB', subtitle: 'DDR4 3200 MHz, DIMM', sku: 'RAM-1600' },
    { id: 'kit', title: 'Memoria RAM 32 GB', subtitle: 'Kit 2 × 16 GB', sku: 'KIT-3200' },
    { id: 'other', title: 'Memoria RAM 32 GB', subtitle: 'Modelo 16, capacidad 32 GB', sku: 'RAM-3200' },
    { id: 'compact', title: 'SSD 16GB', subtitle: '', sku: 'SSD-1600' },
    { id: 'electric', title: 'Interruptor termomagnético', subtitle: '2P 16 A, 230 V', sku: '900010' },
    { id: 'sample', title: 'Producto de prueba USD', subtitle: 'Prueba monetaria', sku: 'ABC.123' },
    { id: 'fuse', title: 'Fusible de prueba', subtitle: '', sku: '900011' },
    { id: 'promo', title: 'Muestra promocional', subtitle: 'Pruebas', sku: '900012' },
    { id: 'connector', title: 'Bornera de conexión', subtitle: '', sku: '900013' },
    { id: 'transposed', title: 'acbd', subtitle: '', sku: 'PLAIN' },
    { id: 'code', title: 'Etiqueta', subtitle: '', sku: 'ACBD 000123 ZX.' },
    { id: 'phone', title: 'Samsung Galaxy S22', subtitle: '', sku: 'S22-128' },
    { id: 'phone2', title: 'Samsung Galaxy S23', subtitle: '', sku: 'S23-128' },
    { id: 'accent', title: 'Cañón térmico', subtitle: '', sku: 'THERMAL' }
  ] }]
  const fields = ['title', 'subtitle', 'sku']
  const weights = { id: 0, title: 10, subtitle: 3, sku: 20 }
  const codeFields = ['sku']
  const local = createLake({ indexed: data, fields, weights, codeFields })!
  const remote = createLake({ sources: [() => data[0]], fields, weights, codeFields })!

  equal(ids(await local.query('16gb')), ['ram', 'compact', 'kit'], 'Cantidad unida, sin combinar números y unidades separados')
  equal(scores(await local.query('16 GB')), scores(await local.query('16gb')), 'Equivalencia de espacio y mayúsculas')
  equal(scores(await local.query('16 GB,')), scores(await local.query('16gb')), 'Puntuación del texto')
  equal(ids(await local.query('16 a')), ['electric'], 'Unidad eléctrica exacta')
  equal(ids(await local.query('230v')), ['electric'], 'Unidad eléctrica con puntuación')
  equal(ids(await local.query('ram 16', { matchMode: 'partial' })), ['ram', 'other', 'kit'], 'Conservar búsqueda por cantidad sin unidad')
  equal(ids(await local.query('producto de prueba')), ['sample'], 'Todos los términos son obligatorios')
  equal(ids(await local.query('bornera')), ['connector'], 'Coincidencia en título')
  equal(ids(await local.query('s22')), ['phone'], 'No sustituir dígitos de un modelo')
  equal(ids(await local.query('galaxi s22')), ['phone'], 'Fuzzy de texto con modelo exacto')
  equal(ids(await local.query('galaxi s22', { matchMode: 'partial' })), [], 'Modo parcial sin fuzzy')
  equal(ids(await local.query('galax', { matchMode: 'exact' })), [], 'Modo exacto sin prefijos')
  equal(ids(await local.query('galax', { matchMode: 'partial' })), ['phone', 'phone2'], 'Modo parcial por prefijo')
  equal(ids(await local.query('abcd')), ['transposed'], 'Transposición sin bigramas compartidos; códigos sin fuzzy')
  equal(ids(await local.query('canon', { matchMode: 'exact' })), [], 'Conservar la ñ')
  equal(ids(await local.query('can\u0303on termico')), ['accent'], 'Ñ descompuesta y acentos')
  equal(ids(await local.query('900010')), ['electric'], 'Código numérico exacto')
  equal(ids(await local.query('90001')), ['electric', 'fuse', 'promo', 'connector'], 'Prefijo de códigos numéricos')
  equal(ids(await local.query('00010')), ['electric'], 'Fragmento interior de código')
  equal(ids(await local.query('90001', { matchMode: 'exact' })), [], 'Sin fragmentos en modo exacto')
  equal(ids(await local.query('00')), [], 'No aceptar fragmentos de código de dos caracteres')
  equal(ids(await local.query('000123')), ['code'], 'Conservar ceros iniciales')
  equal(ids(await local.query('ZX.', { matchMode: 'exact' })), ['code'], 'Conservar puntuación literal del código')
  equal(ids(await local.query('ABC.123', { matchMode: 'exact' })), ['sample'], 'Código con separador interno')
  equal(ids(await local.query('123')), ['sample', 'code'], 'Fragmentos de códigos alfanuméricos y numéricos')
  equal(ids(await local.query('16gb', { limit: 1 })), ['ram'], 'Límite con normalización')
  equal(ids(await local.query('')), [], 'Consulta vacía')

  const withoutCodes = createLake({ indexed: data, fields, weights })!
  equal(ids(await withoutCodes.query('90001')), [], 'Fragmentos numéricos requieren configurar codeFields')
  const disabled = createLake({ indexed: data, fields, codeFields, weights: { ...weights, sku: 0 } })!
  equal(ids(await disabled.query('900010')), [], 'Peso cero excluye códigos')

  const conflictData: SearchResults[] = [{ origin: 'text', items: [
    { id: 'both', title: 'cats cattle' },
    { id: 'single', title: 'cats' }
  ] }]
  const conflict = createLake({ indexed: conflictData, fields: ['title'], weights: { id: 0, title: 1 } })!
  equal(ids(await conflict.query('cat cats', { matchMode: 'partial' })), ['both'], 'Recuperar una asignación válida después de una elección voraz')
  equal(ids(await conflict.query('cats cat', { matchMode: 'partial' })), ['both'], 'Orden inverso de términos')
  equal(ids(await conflict.query('cats cats', { matchMode: 'exact' })), [], 'No usar un token dos veces')

  // El índice no debe perder coincidencias que rank sí admitiría.
  const queries = ['16gb', '16 GB,', '16', 'ram 16', 'gb', '230v', 's22', 'galaxi s22', 'galax', 'abcd', '90001', '00010', '00', 'ZX.', 'ABC.123', '123', 'producto de prueba', 'prueba', 'can\u0303on termico', 'xyz']
  const modes: MatchMode[] = ['exact', 'partial', 'fuzzy']
  for (const matchMode of modes) {
    for (const query of queries) {
      const results = await local.query(query, { matchMode })
      equal(scores(results), scores(await remote.query(query, { matchMode })), `Índice vs fuente: ${query} / ${matchMode}`)
      equal(scores(await local.query(query, { matchMode, limit: 2 })), scores(results.slice(0, 2)), `Top-K: ${query} / ${matchMode}`)
    }
  }

  const fuzzyData = [{ origin: 'fuzzy', items: [
    { id: '1', title: 'abcd' }, { id: '2', title: 'acbd' },
    { id: '3', title: 'abdc' }, { id: '4', title: 'bacd' },
    { id: '5', title: 'abcdefgh' }, { id: '6', title: 'acbdefhg' },
    { id: '7', title: 'abxd' }, { id: '8', title: 'abc' }
  ] }]
  const index = buildIndex(fuzzyData, ['title'])
  for (const query of ['abcd', 'acbd', 'abdc', 'bacd', 'abcdefgh', 'acbdefhg', 'abc', 'abxd']) {
    const textWeights = { id: 0, title: 1 }
    equal(scores(rank(query, index.search(query), textWeights)), scores(rank(query, fuzzyData, textWeights)), `Cobertura fuzzy: ${query}`)
  }

  local.reindex([{ origin: 'new', items: [{ id: 'new', title: 'Nuevo', sku: 'NEW-98765' }] }])
  equal(ids(await local.query('98765')), ['new'], 'Reindexación mantiene configuración de códigos')
  equal(ids(await local.query('900010')), [], 'Reindexación elimina códigos anteriores')

  let invalid = false
  try {
    await local.query('new', { matchMode: 'invalid' as MatchMode })
  } catch (error) {
    invalid = error instanceof RangeError
  }
  equal(invalid, true, 'Rechazar un modo inválido')

  console.log(`LAKE RELEVANCE: ${checks} comprobaciones superadas`)
}

void main().catch(error => { console.error(error); throw error })
