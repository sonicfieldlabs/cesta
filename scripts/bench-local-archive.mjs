import { performance } from 'node:perf_hooks'
import { InMemoryItemRepository } from '../packages/client/dist/index.js'
import { seedItems } from '../packages/testing/dist/index.js'

const source = seedItems.find(
  (item) => item.audioAssets.length === 0 && item.listeningRecords.length,
)
if (!source) throw new Error('A listening-only fixture is required for the archive benchmark.')

function itemsFor(count) {
  const serialized = JSON.stringify(source)
  return Array.from({ length: count }, (_, index) => {
    const id = `urn:uuid:019c0000-0000-7000-8000-${String(index + 1000).padStart(12, '0')}`
    const item = JSON.parse(serialized.replaceAll(source.id, id))
    item.title = index === count - 1 ? 'Unique benchmark needle' : `Field record ${index}`
    return item
  })
}

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b)
  return Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(2))
}

async function measure(operation, repetitions = 12) {
  const times = []
  for (let run = 0; run < repetitions; run += 1) {
    const start = performance.now()
    await operation()
    times.push(performance.now() - start)
  }
  return { p50Ms: percentile(times, 0.5), p95Ms: percentile(times, 0.95) }
}

for (const count of [1000, 10000]) {
  const items = itemsFor(count)
  const repository = new InMemoryItemRepository(items)
  await repository.search({ text: 'Unique benchmark needle' })
  const search = await measure(() => repository.search({ text: 'Unique benchmark needle' }))
  const list = await measure(() => repository.list(), 5)
  const usedHeapMiB = Number((process.memoryUsage().heapUsed / 1024 / 1024).toFixed(1))
  process.stdout.write(`${JSON.stringify({ count, search, list, usedHeapMiB })}\n`)
}
