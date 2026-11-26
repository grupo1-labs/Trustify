import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { ApiErrorCode } from '@poa/protocol'
import type { Address } from 'viem'
import { z } from 'zod'

/** The authenticated account of a request. */
export type Caller = { address: Address }

declare module 'fastify' {
  interface FastifyInstance {
    /** Resolves the bearer token. Throws ApiFailure('UNAUTHORIZED'). Set by buildApp. */
    authenticate(request: FastifyRequest): Promise<Caller>
  }
}

/** An expected failure. The error handler answers with ApiError and the status from API_ERRORS. */
export class ApiFailure extends Error {
  readonly code: ApiErrorCode

  constructor(code: ApiErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

/** The ApiErrorCode that each failed request returned. The session log reads it. */
export const failureCodes = new WeakMap<FastifyRequest, ApiErrorCode>()

/** The shape of an entry of `routes` in @poa/protocol. */
type RouteSpec = {
  method: 'GET' | 'POST'
  path: string
  auth: boolean
  body?: z.ZodType
  query?: z.ZodType
  response: z.ZodType | 'binary'
}

type Parsed<T> = T extends z.ZodType ? z.output<T> : undefined

export type HandlerInput<S extends RouteSpec> = {
  body: Parsed<S['body']>
  query: Parsed<S['query']>
  params: Record<string, string>
  caller: S['auth'] extends true ? Caller : null
  request: FastifyRequest
  reply: FastifyReply
}

type HandlerOutput<S extends RouteSpec> = S['response'] extends z.ZodType ? z.input<S['response']> : unknown

export function parse<T extends z.ZodType>(schema: T, value: unknown, where: string): z.output<T> {
  const result = schema.safeParse(value)
  if (!result.success) throw new ApiFailure('VALIDATION_FAILED', `${where}: ${z.prettifyError(result.error)}`)
  return result.data
}

/** Registers one route of the protocol table. It authenticates, and input and output pass through its schemas. */
export function handle<S extends RouteSpec>(
  app: FastifyInstance,
  spec: S,
  handler: (input: HandlerInput<S>) => Promise<HandlerOutput<S>>,
): void {
  app.route({
    method: spec.method,
    url: spec.path,
    handler: async (request, reply) => {
      const caller = spec.auth ? await app.authenticate(request) : null
      const input = {
        body: spec.body ? parse(spec.body, request.body, 'body') : undefined,
        query: spec.query ? parse(spec.query, request.query, 'query') : undefined,
        params: request.params as Record<string, string>,
        caller,
        request,
        reply,
      } as HandlerInput<S>
      const output = await handler(input)
      // A response that breaks its schema is a server bug: the parse error becomes a 500.
      return spec.response === 'binary' ? output : spec.response.parse(output)
    },
  })
}
