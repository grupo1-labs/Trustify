import { AuditBundle, AuthChallengeResponse, AuthSessionResponse, ListJobsResponse, ListWithdrawalsResponse, PackageWithdrawal, RegisterJobResponse, RegisterPackageResponse, SyncBeneficiaryResponse, type JobTerms } from '@poa/protocol'
import type { Address, Hex } from 'viem'
import { config } from './config'

/** Tells the package page that the API stored new terms. */
export const TERMS_EVENT = 'poa:terms'

// The custody API, through the dashboard's own origin (Vite proxy): no CORS. When SIWE_DOMAIN lists this host,
// the sign-in message names this page.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

async function call(path: string, init: RequestInit & { token?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  if (init.token) headers.set('authorization', `Bearer ${init.token}`)
  if (init.body) headers.set('content-type', 'application/json')
  const response = await fetch(`${config.apiUrl}${path}`, { ...init, headers })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { code: string; message: string } } | null
    throw new ApiError(response.status, body?.error?.code ?? 'HTTP', body?.error?.message ?? `The API answered ${response.status}.`)
  }
  return response
}

export const api = {
  challenge: async (address: Address) =>
    AuthChallengeResponse.parse(await (await call('/auth/challenge', { method: 'POST', body: JSON.stringify({ address }) })).json()),
  session: async (message: string, signature: Hex) =>
    AuthSessionResponse.parse(await (await call('/auth/session', { method: 'POST', body: JSON.stringify({ message, signature }) })).json()),
  auditBundle: async (packageId: Hex, token: string) =>
    AuditBundle.parse(await (await call(`/packages/${packageId}/audit-bundle`, { token })).json()),
  /** The off-chain part of a package, after registerPackage on-chain. */
  registerPackage: async (body: { packageId: Hex; beneficiary: Address; items: Array<{ itemId: Hex; description: string; salt: Hex; quantity: number }> }, token: string) =>
    RegisterPackageResponse.parse(await (await call('/packages', { method: 'POST', body: JSON.stringify(body), token })).json()),
  /** The terms of a job, after createJob on-chain. The route of the package page loads them again. */
  registerJob: async (body: { jobId: Hex; terms: JobTerms }, token: string) => {
    const response = RegisterJobResponse.parse(await (await call('/jobs', { method: 'POST', body: JSON.stringify(body), token })).json())
    window.dispatchEvent(new Event(TERMS_EVENT))
    return response
  },
  /** The NGO's terms of each job of a package: origin, destination, instructions. */
  jobs: async (packageId: Hex, token: string) =>
    ListJobsResponse.parse(await (await call(`/jobs?packageId=${packageId}`, { token })).json()).jobs,
  /** Public: the packages that their NGO withdrew or replaced. */
  withdrawals: async () => ListWithdrawalsResponse.parse(await (await call('/packages/withdrawn')).json()).packages,
  /** After the open auctions of the package are cancelled on-chain. The API checks the chain again. */
  withdraw: async (packageId: Hex, replacedBy: Hex | null, token: string) =>
    PackageWithdrawal.parse(await (await call(`/packages/${packageId}/withdraw`, { method: 'POST', body: JSON.stringify({ replacedBy }), token })).json()),
  /** After changeBeneficiary on-chain: the API reads the chain again for its copy of the beneficiary. */
  syncBeneficiary: async (packageId: Hex, token: string) =>
    SyncBeneficiaryResponse.parse(await (await call(`/packages/${packageId}/beneficiary`, { method: 'POST', token })).json()),
  /** Each download enters the evidence access log of the API. */
  evidence: async (sha256: Hex, token: string) => new Uint8Array(await (await call(`/evidence/${sha256}`, { token })).arrayBuffer()),
}
