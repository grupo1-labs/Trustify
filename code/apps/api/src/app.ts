import multipart from '@fastify/multipart'
import Fastify, { type FastifyInstance } from 'fastify'
import { API_ERRORS, routes, type ApiErrorCode } from '@poa/protocol'
import type { Address } from 'viem'
import { auctionRoutes } from './auctions.ts'
import { isRpcUnavailable, type Chain } from './chain.ts'
import type { Db } from './db/index.ts'
import { decisionRoutes } from './decisions.ts'
import { evidenceRoutes, type EvidenceStore } from './evidence.ts'
import { manifestRoutes } from './manifest.ts'
import { packageRoutes } from './packages.ts'
import { relayRoutes } from './relay.ts'
import { ApiFailure, failureCodes, handle } from './http.ts'
import { authenticate, identityRoutes } from './identity.ts'
import { sessionRoutes } from './sessions.ts'

export type Deps = {
  /** siweDomain: the sites that the clients declare to MetaMask, comma-separated. Unset: trustify.app, the app's site. */
  /** jobCacheMs: how long GET /jobs reuses a job read from the chain (0 or unset: no cache). */
  config: { chainId: number; contract: Address; siweDomain?: string; jobCacheMs?: number }
  /** Server clock in Unix milliseconds. The server clock is the reference for every TTL. */
  now: () => number
  db: Db
  chain: Chain
  evidence: { store: EvidenceStore; masterKey: Uint8Array }
}

const errorBody = (code: ApiErrorCode, message: string) => ({ error: { code, message } })

export function buildApp(deps: Deps, options: { logger?: boolean } = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false })
  app.decorate('authenticate', (request) => authenticate(deps, request))
  // Photos are several megabytes. One file and a few text fields per upload.
  app.register(multipart, { limits: { fileSize: 25 * 1024 * 1024, files: 1, fields: 5, parts: 6 } })

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiFailure) {
      failureCodes.set(request, error.code)
      return reply.status(API_ERRORS[error.code]).send(errorBody(error.code, error.message))
    }
    // Fastify rejects malformed requests (bad JSON, wrong content type) with a 4xx status.
    const status = (error as { statusCode?: number }).statusCode
    if (status !== undefined && status >= 400 && status < 500) {
      return reply.status(400).send(errorBody('VALIDATION_FAILED', (error as Error).message))
    }
    if (isRpcUnavailable(error)) {
      request.log.warn({ err: error }, 'the chain RPC refused or timed out')
      return reply.status(API_ERRORS.CHAIN_UNAVAILABLE).send(errorBody('CHAIN_UNAVAILABLE', 'The chain RPC is busy or unreachable. Try again in a few seconds.'))
    }
    request.log.error(error)
    return reply.status(500).send({ statusCode: 500, error: 'Internal Server Error', message: 'Internal Server Error' })
  })
  app.setNotFoundHandler((request, reply) =>
    reply.status(404).send(errorBody('NOT_FOUND', `${request.method} ${request.url} does not exist`)),
  )

  handle(app, routes.health, async () => ({
    ok: true as const,
    chainId: deps.config.chainId,
    contract: deps.config.contract,
    serverTime: deps.now(),
  }))
  identityRoutes(app, deps)
  sessionRoutes(app, deps)
  evidenceRoutes(app, deps)
  decisionRoutes(app, deps)
  manifestRoutes(app, deps)
  relayRoutes(app, deps)
  auctionRoutes(app, deps)
  packageRoutes(app, deps)

  return app
}
