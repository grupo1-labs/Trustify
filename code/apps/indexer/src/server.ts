import { Hex32, ListPackagesQuery, PACKAGE_STATUSES, indexerRoutes, type IndexerStatus, type StoredEvent } from '@poa/protocol'
import Fastify, { type FastifyInstance } from 'fastify'
import type { Address } from 'viem'
import { z } from 'zod'
import { buildIndex, detail, listPackages, overview, type Index, type PackageFilter } from '@poa/protocol/derive'

export type ServerDeps = {
  target: { chainId: number; contract: Address; startBlock: bigint; confirmations: number }
  events(): Promise<StoredEvent[]>
  state(): Promise<{ nextBlock: bigint; syncedAt: number } | null>
  now: () => number
}

const AddressQuery = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((value) => value.toLowerCase() as Address)
const Seconds = z.coerce.number().int().min(0)

function filterOf(query: unknown): PackageFilter {
  const parsed = ListPackagesQuery.parse(query)
  return {
    ngo: parsed.ngo ? AddressQuery.parse(parsed.ngo) : undefined,
    status: parsed.state ? z.enum(PACKAGE_STATUSES).parse(parsed.state) : undefined,
    fromSec: parsed.from ? Seconds.parse(parsed.from) : undefined,
    toSec: parsed.to ? Seconds.parse(parsed.to) : undefined,
    exclude: parsed.exclude ? parsed.exclude.split(',').filter(Boolean).map((id) => Hex32.parse(id.toLowerCase())) : undefined,
  }
}

/** Public read routes. The events are public, so there is no sign-in; any origin may read them. */
export function buildServer(deps: ServerDeps, options: { logger?: boolean } = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false })
  let cache: { count: number; last: string; index: Index } | null = null

  async function index(): Promise<Index> {
    const events = await deps.events()
    const last = events.at(-1)
    const key = last ? `${last.blockNumber}/${last.logIndex}` : ''
    if (!cache || cache.count !== events.length || cache.last !== key) cache = { count: events.length, last: key, index: buildIndex(events) }
    return cache.index
  }
  const nowSec = () => Math.floor(deps.now() / 1000)

  app.addHook('onSend', async (_request, reply) => {
    reply.header('access-control-allow-origin', '*')
    reply.header('cache-control', 'no-store')
  })
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError) return reply.status(400).send({ error: { code: 'VALIDATION_FAILED', message: z.prettifyError(error) } })
    reply.log.error(error)
    return reply.status(500).send({ error: { code: 'INTERNAL', message: 'The indexer failed. See its log.' } })
  })

  app.get(indexerRoutes.status.path, async (): Promise<IndexerStatus> => {
    const state = await deps.state()
    const events = await deps.events()
    return {
      chainId: deps.target.chainId,
      contract: deps.target.contract,
      startBlock: Number(deps.target.startBlock),
      syncedBlock: state ? Number(state.nextBlock) - 1 : null,
      syncedAt: state?.syncedAt ?? null,
      confirmations: deps.target.confirmations,
      events: events.length,
    }
  })
  app.get(indexerRoutes.listPackages.path, async (request) => ({ packages: listPackages(await index(), filterOf(request.query), nowSec()) }))
  app.get(indexerRoutes.overview.path, async (request) => overview(await index(), filterOf(request.query), nowSec()))
  app.get<{ Params: { packageId: string } }>(indexerRoutes.getPackage.path, async (request, reply) => {
    const packageId = Hex32.parse(request.params.packageId.toLowerCase())
    const idx = await index()
    const pkg = idx.packages.get(packageId)
    if (!pkg) return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'The index has no such package.' } })
    return detail(pkg, idx, nowSec())
  })
  return app
}
