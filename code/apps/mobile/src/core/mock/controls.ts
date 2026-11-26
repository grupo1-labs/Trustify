import type { Address, Hex } from 'viem'
import type { BidHistory } from '../auction-outcome.ts'
import { MockRevert, type MockBackend } from './backend.ts'

// Mock-only controls, SIMULATED: the contract of the mock world and shortcuts that stand in for a
// camera pointed at the other phone. The in-app mock calls the backend directly; with the shared mock
// server (scripts/mock-server.ts) the same calls go over HTTP under /mock/.

export type Offer = { packageId: Hex; name: string; from: string; jobId: Hex }
export type Receipt = { status: 'pending' | 'success' | 'reverted'; errorName: string | null }
export type PackageView = { custodian: Address; seq: number; head: Hex; beneficiary: Address } | null

export type MockControls = {
  peerQrText: (sessionId: string) => Promise<string | null>
  incomingHandovers: () => Promise<Offer[]>
  startIncomingHandover: (packageId: Hex) => Promise<string>
  /** Checks the bid as eth_call would, then sends it. Throws MockRevert with the custom error name. */
  placeBid: (jobId: Hex, amountWei: bigint, stakeWei: bigint) => Promise<Hex>
  receipt: (hash: Hex) => Promise<Receipt>
  claimable: (account: Address) => Promise<bigint>
  bidHistory: (account: Address) => Promise<BidHistory>
  jobNgos: (jobIds: Hex[]) => Promise<Record<Hex, Address>>
  warehousePackages: (account: Address) => Promise<Hex[]>
  beneficiaryPackages: (account: Address) => Promise<Hex[]>
  withdraw: () => Promise<Hex>
  getPackage: (packageId: Hex) => Promise<PackageView>
}

export function localControls(backend: MockBackend, me: () => Address): MockControls {
  return {
    peerQrText: (sessionId) => backend.peerQrText(sessionId, me()),
    incomingHandovers: async () => backend.incomingHandovers(me()),
    startIncomingHandover: async (packageId) => backend.startIncomingHandover(packageId, me()),
    placeBid: async (jobId, amountWei, stakeWei) => {
      backend.chain.simulateBid(me(), jobId, amountWei, stakeWei)
      return backend.chain.placeBid(me(), jobId, amountWei, stakeWei)
    },
    receipt: async (hash) => backend.chain.receipt(hash),
    claimable: async (account) => backend.chain.claimable(account),
    bidHistory: async (account) => backend.chain.bidHistory(account),
    jobNgos: async (jobIds) => backend.chain.jobNgos(jobIds),
    warehousePackages: async (account) => backend.chain.warehousePackages(account),
    beneficiaryPackages: async (account) => backend.chain.beneficiaryPackages(account),
    withdraw: async () => backend.chain.withdraw(me()),
    getPackage: async (packageId) => backend.chain.getPackage(packageId),
  }
}

type Call = { method: 'GET' | 'POST'; path: string; body?: unknown }

export function remoteControls(baseUrl: string, headers: () => Record<string, string>): MockControls {
  async function call<T>({ method, path, body }: Call): Promise<T> {
    const response = await fetch(`${baseUrl}/mock${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers() },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const json = (await response.json()) as { result?: T; revert?: string; error?: { message: string } }
    if (json.revert !== undefined) throw new MockRevert(json.revert)
    if (!response.ok || json.result === undefined) throw new Error(json.error?.message ?? `Mock server answered ${response.status}`)
    return json.result
  }
  return {
    peerQrText: (sessionId) => call({ method: 'GET', path: `/peer-qr/${sessionId}` }),
    incomingHandovers: () => call({ method: 'GET', path: '/incoming' }),
    startIncomingHandover: (packageId) => call({ method: 'POST', path: `/incoming/${packageId}` }),
    placeBid: (jobId, amountWei, stakeWei) =>
      call({ method: 'POST', path: '/chain/bids', body: { jobId, amountWei: amountWei.toString(), stakeWei: stakeWei.toString() } }),
    receipt: (hash) => call({ method: 'GET', path: `/chain/receipts/${hash}` }),
    claimable: async (account) => BigInt(await call<string>({ method: 'GET', path: `/chain/claimable/${account}` })),
    bidHistory: (account) => call({ method: 'GET', path: `/chain/bid-history/${account}` }),
    jobNgos: (jobIds) => call({ method: 'POST', path: '/chain/job-ngos', body: { jobIds } }),
    warehousePackages: (account) => call({ method: 'GET', path: `/chain/warehouse-packages/${account}` }),
    beneficiaryPackages: (account) => call({ method: 'GET', path: `/chain/beneficiary-packages/${account}` }),
    withdraw: () => call({ method: 'POST', path: '/chain/withdraw' }),
    getPackage: (packageId) => call({ method: 'GET', path: `/chain/packages/${packageId}` }),
  }
}
