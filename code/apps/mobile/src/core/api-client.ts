import {
  ApiError,
  AuthChallengeRequest,
  AuthChallengeResponse,
  AuthSessionRequest,
  AuthSessionResponse,
  DecisionRequest,
  DecisionResponse,
  EvidenceUploadFields,
  EvidenceUploadResponse,
  HealthResponse,
  ListJobsQuery,
  ListJobsResponse,
  NonceResponse,
  OpenSessionRequest,
  OpenSessionResponse,
  PackageTimeline,
  PresenceRequest,
  PresenceResponse,
  RegisterDeviceRequest,
  RegisterDeviceResponse,
  SenderPositionRequest,
  SessionContext,
  SessionStatus,
  SignaturesRequest,
  canonicalJson,
  routes,
  type ApiErrorCode,
} from '@poa/protocol'
import type { z } from 'zod'
import { describeWalletError } from './wallet-errors.ts'

// Typed client for the HTTP contract in @poa/protocol (routes table).
// Every request body and every response is parsed with its protocol schema, in real and in mock mode.
// A response that does not match its schema raises ContractDriftError: the API and the app disagree.

export type HttpFile = { uri: string; name: string; type: string }

export type TransportRequest = {
  route: string
  method: 'GET' | 'POST'
  path: string
  query: Record<string, string> | null
  headers: Record<string, string>
  json: unknown
  /** Text fields first, then the file: the API hashes the file while it streams. */
  multipart: { fields: Record<string, string>; file: HttpFile } | null
}

export type TransportResponse = { status: number; body: unknown }
export type Transport = (request: TransportRequest) => Promise<TransportResponse>

/** The API answered with a protocol error (ApiError body). */
export class ApiRequestError extends Error {
  readonly kind = 'api'
  route: string
  status: number
  /** CLIENT: refused before sending. SERVER: a 5xx answer without an ApiError body (a crash or a proxy). */
  code: ApiErrorCode | 'CLIENT' | 'SERVER'
  constructor(route: string, status: number, code: ApiErrorCode | 'CLIENT' | 'SERVER', message: string) {
    super(message)
    this.name = 'ApiRequestError'
    this.route = route
    this.status = status
    this.code = code
  }
}

/** The API answered with a body that does not match the protocol schema. */
export class ContractDriftError extends Error {
  readonly kind = 'drift'
  route: string
  issues: string[]
  constructor(route: string, issues: string[]) {
    super(`Contract drift in ${route}: ${issues.join('; ')}`)
    this.name = 'ContractDriftError'
    this.route = route
    this.issues = issues
  }
}

/** The app tried to send a body that does not match the protocol schema: an app bug. */
export class RequestShapeError extends Error {
  readonly kind = 'request'
  route: string
  issues: string[]
  constructor(route: string, issues: string[]) {
    super(`Invalid request for ${route}: ${issues.join('; ')}`)
    this.name = 'RequestShapeError'
    this.route = route
    this.issues = issues
  }
}

/** The request did not reach the API or the response never arrived. */
export class NetworkError extends Error {
  readonly kind = 'network'
  route: string
  constructor(route: string, cause: unknown) {
    super(`${route}: ${cause instanceof Error ? cause.message : String(cause)}`)
    this.name = 'NetworkError'
    this.route = route
  }
}

export const zodIssues = (error: z.ZodError): string[] =>
  error.issues.slice(0, 6).map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : '(root)'}: ${issue.message}`)

type Spec = {
  method: 'GET' | 'POST'
  path: string
  auth: boolean
  body?: z.ZodType
  query?: z.ZodType
  multipart?: z.ZodType
  response: z.ZodType | 'binary'
}

type CallOptions = {
  params?: Record<string, string>
  query?: unknown
  json?: unknown
  multipart?: { fields: unknown; file: HttpFile }
}

export function fillPath(path: string, params: Record<string, string> = {}): string {
  return path.replace(/:([A-Za-z]+)/g, (_, name: string) => {
    const param = params[name]
    if (param === undefined || param === '') throw new Error(`Missing path parameter ${name} for ${path}`)
    return encodeURIComponent(param)
  })
}

export type ApiClientOptions = { transport: Transport; token: () => string | null }

export function createApiClient({ transport, token }: ApiClientOptions) {
  async function send(spec: Spec, options: CallOptions, parse: boolean): Promise<unknown> {
    const path = fillPath(spec.path, options.params)
    const route = `${spec.method} ${spec.path}`
    const headers: Record<string, string> = {}
    if (spec.auth) {
      const bearer = token()
      if (bearer === null) throw new ApiRequestError(route, 401, 'UNAUTHORIZED', 'Sign in before this request.')
      headers.Authorization = `Bearer ${bearer}`
    }

    const check = (schema: z.ZodType | undefined, input: unknown): unknown => {
      if (schema === undefined) return undefined
      const parsed = schema.safeParse(input)
      if (!parsed.success) throw new RequestShapeError(route, zodIssues(parsed.error))
      return parsed.data
    }

    const json = check(spec.body, options.json)
    const queryData = check(spec.query, options.query ?? {}) as Record<string, string | undefined> | undefined
    const query =
      queryData === undefined ? null : Object.fromEntries(Object.entries(queryData).filter((entry): entry is [string, string] => entry[1] !== undefined))
    let multipart: TransportRequest['multipart'] = null
    if (spec.multipart !== undefined && options.multipart !== undefined) {
      const fields = check(spec.multipart, options.multipart.fields) as Record<string, unknown>
      multipart = {
        fields: Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, typeof field === 'string' ? field : canonicalJson(field)])),
        file: options.multipart.file,
      }
    }

    let response: TransportResponse
    try {
      response = await transport({ route, method: spec.method, path, query, headers, json, multipart })
    } catch (error) {
      throw new NetworkError(route, error)
    }

    if (response.status >= 200 && response.status < 300) {
      if (!parse || spec.response === 'binary') return response.body
      const parsed = spec.response.safeParse(response.body)
      if (!parsed.success) throw new ContractDriftError(route, zodIssues(parsed.error))
      return parsed.data
    }
    const error = ApiError.safeParse(response.body)
    if (error.success) throw new ApiRequestError(route, response.status, error.data.error.code, error.data.error.message)
    if (response.status >= 500) throw new ApiRequestError(route, response.status, 'SERVER', 'The API failed. Try again in a few seconds.')
    throw new ContractDriftError(route, [`HTTP ${response.status} with a body that is not an ApiError`])
  }

  const call = <S extends z.ZodType>(spec: Spec & { response: S }, options: CallOptions = {}) => send(spec, options, true) as Promise<z.output<S>>

  return {
    health: () => call(routes.health),
    authChallenge: (body: z.input<typeof AuthChallengeRequest>) => call(routes.authChallenge, { json: body }),
    authSession: (body: z.input<typeof AuthSessionRequest>) => call(routes.authSession, { json: body }),
    registerDevice: (body: z.input<typeof RegisterDeviceRequest>) => call(routes.registerDevice, { json: body }),
    listJobs: (query: z.input<typeof ListJobsQuery> = {}) => call(routes.listJobs, { query }),
    getPackage: (packageId: string) => call(routes.getPackage, { params: { packageId } }),
    openSession: (body: z.input<typeof OpenSessionRequest>) => call(routes.openSession, { json: body }),
    getSession: (sessionId: string) => call(routes.getSession, { params: { sessionId } }),
    getNonce: (sessionId: string) => call(routes.getNonce, { params: { sessionId } }),
    postPresence: (sessionId: string, body: z.input<typeof PresenceRequest>) => call(routes.postPresence, { params: { sessionId }, json: body }),
    uploadEvidence: (sessionId: string, fields: z.input<typeof EvidenceUploadFields>, file: HttpFile) =>
      call(routes.uploadEvidence, { params: { sessionId }, multipart: { fields, file } }),
    postDecision: (sessionId: string, body: z.input<typeof DecisionRequest>) => call(routes.postDecision, { params: { sessionId }, json: body }),
    postSenderPosition: (sessionId: string, body: z.input<typeof SenderPositionRequest>) =>
      call(routes.postSenderPosition, { params: { sessionId }, json: body }),
    /** Unparsed on purpose: reviewManifest parses and checks it before anything is signed. */
    getManifestRaw: (sessionId: string) => send(routes.getManifest, { params: { sessionId } }, false),
    postSignatures: (sessionId: string, body: z.input<typeof SignaturesRequest>) => call(routes.postSignatures, { params: { sessionId }, json: body }),
    getSessionContext: (sessionId: string) => call(routes.getSessionContext, { params: { sessionId } }),
  }
}

export type ApiClient = ReturnType<typeof createApiClient>

// Response types, for the screens.
export type Health = z.output<typeof HealthResponse>
export type AuthChallenge = z.output<typeof AuthChallengeResponse>
export type AuthSession = z.output<typeof AuthSessionResponse>
export type RegisteredDevice = z.output<typeof RegisterDeviceResponse>
export type JobList = z.output<typeof ListJobsResponse>
export type Timeline = z.output<typeof PackageTimeline>
export type OpenedSession = z.output<typeof OpenSessionResponse>
export type Status = z.output<typeof SessionStatus>
export type Nonce = z.output<typeof NonceResponse>
export type Presence = z.output<typeof PresenceResponse>
export type EvidenceUpload = z.output<typeof EvidenceUploadResponse>
export type Decision = z.output<typeof DecisionRequest>
export type DecisionResult = z.output<typeof DecisionResponse>
export type Context = z.output<typeof SessionContext>

/** The refusal of apps/api (identity.ts ownDevice) when the device key has no certificate of the signed-in account. */
export const DEVICE_NOT_CERTIFIED = 'The device is not certified by the signed-in account.'

/** The API does not know this phone's certificate: the phone must sign a new one (for example after a new database). */
export const isDeviceNotCertified = (error: unknown): boolean =>
  error instanceof ApiRequestError && error.status === 403 && error.message === DEVICE_NOT_CERTIFIED

/** One line for the user: what failed and where. */
export function describeError(error: unknown): string {
  if (error instanceof ApiRequestError) return `${error.code} (${error.status}) · ${error.message}`
  if (error instanceof ContractDriftError) return `Contract drift in ${error.route}. ${error.issues.join('; ')}`
  if (error instanceof RequestShapeError) return `App error: invalid request for ${error.route}. ${error.issues.join('; ')}`
  if (error instanceof NetworkError) return `Network error: ${error.message}`
  const wallet = describeWalletError(error)
  if (wallet !== null) return wallet
  if (error instanceof Error) return error.message
  return String(error)
}
