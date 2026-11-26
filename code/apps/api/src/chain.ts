import { JobState, proofOfAidAbi, rpcTransport, type TransferRecord } from '@poa/protocol'
import {
  BaseError,
  ContractFunctionRevertedError,
  HttpRequestError,
  LimitExceededRpcError,
  TimeoutError,
  createPublicClient,
  createWalletClient,
  defineChain,
  parseAbi,
  type Address,
  type ContractFunctionReturnType,
  type Hex,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

// hasRole comes from OpenZeppelin AccessControl, which ProofOfAid inherits. IProofOfAid does not declare it.
const accessControlAbi = parseAbi(['function hasRole(bytes32 role, address account) view returns (bool)'])

export type PackageView = ContractFunctionReturnType<typeof proofOfAidAbi, 'view', 'getPackage'>
export type JobView = ContractFunctionReturnType<typeof proofOfAidAbi, 'view', 'getJob'>

// viem returns checksummed addresses. The API hashes and compares lowercase hex only.
const lower = (address: Address) => address.toLowerCase() as Address

/** A transaction that the contract rejects, with the name of its custom error. */
export class ChainRevert extends Error {
  readonly errorName: string

  constructor(errorName: string) {
    super(`The contract reverted: ${errorName}`)
    this.errorName = errorName
  }
}

function revertOf(error: unknown): unknown {
  if (!(error instanceof BaseError)) return error
  const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError)
  if (!(reverted instanceof ContractFunctionRevertedError)) return error
  const args = reverted.data?.args?.map(String).join(', ')
  return new ChainRevert(reverted.data ? `${reverted.data.errorName}${args ? `(${args})` : ''}` : reverted.shortMessage)
}

// ponytail: one relayer account sends in order; add a nonce manager if two transactions must fly at once.
let queue: Promise<unknown> = Promise.resolve()
function serially<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task)
  queue = run.catch(() => undefined)
  return run
}

/**
 * Reads and writes of the ProofOfAid contract that the API needs. Tests replace it with an in-memory fake.
 * The notary key co-signs records and, as relayer, pays the gas to send them. Testnet keys only.
 */
export function createChain(rpcUrl: string, chainId: number, contract: Address, notaryKey: Hex, fallbackUrl?: string) {
  const chain = defineChain({
    id: chainId,
    name: `chain ${chainId}`,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  })
  const transport = rpcTransport(rpcUrl, fallbackUrl)
  const client = createPublicClient({ chain, transport, pollingInterval: 1_000 })
  const account = privateKeyToAccount(notaryKey)
  const wallet = createWalletClient({ account, chain, transport })
  return {
    notary: lower(account.address),
    /** The notary signs the EIP-712 digest that the participants signed. */
    signDigest: (digest: Hex): Promise<Hex> => account.sign({ hash: digest }),
    /** Simulates first, so that a revert costs no gas and returns the custom error. */
    submitTransfer: (record: TransferRecord, fromSig: Hex, toSig: Hex, notarySig: Hex): Promise<Hex> =>
      serially(async () => {
        try {
          const { request } = await client.simulateContract({
            account,
            address: contract,
            abi: proofOfAidAbi,
            functionName: 'recordTransfer',
            args: [record, fromSig, toSig, notarySig],
          })
          return await wallet.writeContract(request)
        } catch (error) {
          throw revertOf(error)
        }
      }),
    /** Closes an auction after its bidding time. Anyone may call; the relayer pays the gas and waits for the block. */
    closeAuction: (jobId: Hex): Promise<void> =>
      serially(async () => {
        try {
          const { request } = await client.simulateContract({ account, address: contract, abi: proofOfAidAbi, functionName: 'closeAuction', args: [jobId] })
          const receipt = await client.waitForTransactionReceipt({ hash: await wallet.writeContract(request) })
          if (receipt.status !== 'success') throw new ChainRevert('closeAuction reverted on-chain')
        } catch (error) {
          throw revertOf(error)
        }
      }),
    waitForTransfer: async (hash: Hex) => {
      const receipt = await client.waitForTransactionReceipt({ hash })
      const block = await client.getBlock({ blockNumber: receipt.blockNumber })
      return { status: receipt.status, blockNumber: receipt.blockNumber, blockTimeSec: Number(block.timestamp) }
    },
    orgOf: (account: Address): Promise<Hex> =>
      client.readContract({ address: contract, abi: proofOfAidAbi, functionName: 'orgOf', args: [account] }),
    hasRole: (role: Hex, account: Address): Promise<boolean> =>
      client.readContract({ address: contract, abi: accessControlAbi, functionName: 'hasRole', args: [role, account] }),
    getPackage: async (packageId: Hex): Promise<PackageView> => {
      const view = await client.readContract({ address: contract, abi: proofOfAidAbi, functionName: 'getPackage', args: [packageId] })
      return { ...view, custodian: lower(view.custodian), beneficiary: lower(view.beneficiary) }
    },
    /** The EIP-712 digest that the contract computes for its own domain. */
    hashTransferRecord: (record: TransferRecord): Promise<Hex> =>
      client.readContract({ address: contract, abi: proofOfAidAbi, functionName: 'hashTransferRecord', args: [record] }),
    /** The job that holds a leg: open, awarded or later. Zero once the leg is free again. */
    jobOfLeg: (packageId: Hex, leg: number): Promise<Hex> =>
      client.readContract({ address: contract, abi: proofOfAidAbi, functionName: 'jobOfLeg', args: [packageId, leg] }),
    getJob: async (jobId: Hex): Promise<JobView> => {
      const view = await client.readContract({ address: contract, abi: proofOfAidAbi, functionName: 'getJob', args: [jobId] })
      return { ...view, ngo: lower(view.ngo), taker: lower(view.taker) }
    },
  }
}

export type Chain = ReturnType<typeof createChain>

/** The RPC provider refused or did not answer: a rate limit (429), a server error or a timeout. Not a revert. */
export function isRpcUnavailable(error: unknown): boolean {
  if (!(error instanceof BaseError)) return false
  const cause = error.walk((e) => e instanceof HttpRequestError || e instanceof TimeoutError || e instanceof LimitExceededRpcError)
  if (cause instanceof HttpRequestError) return cause.status === undefined || cause.status === 429 || cause.status >= 500
  return cause !== null
}

const FINAL_JOB_STATES = new Set<number>([JobState.NONE, JobState.CANCELLED, JobState.EXPIRED, JobState.COMPLETED, JobState.RESOLVED])

/**
 * getJob for the job board, which every phone polls. A finished job never changes and is read once, like a job
 * that this contract does not know (a row from an earlier deployment); any other job
 * is read again after `ttlMs`. Callers in between share one read, and a failed read is not kept.
 */
export function cachedJobReader(getJob: (jobId: Hex) => Promise<JobView>, now: () => number, ttlMs = 10_000) {
  const cache = new Map<Hex, { at: number; final: boolean; view: Promise<JobView> }>()
  return (jobId: Hex): Promise<JobView> => {
    const hit = cache.get(jobId)
    if (hit !== undefined && (hit.final || now() - hit.at < ttlMs)) return hit.view
    const entry = { at: now(), final: false, view: getJob(jobId) }
    cache.set(jobId, entry)
    entry.view.then(
      (view) => {
        entry.final = FINAL_JOB_STATES.has(view.state)
      },
      () => {
        if (cache.get(jobId) === entry) cache.delete(jobId)
      },
    )
    return entry.view
  }
}
