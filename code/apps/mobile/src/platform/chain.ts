import { proofOfAidAbi } from '@poa/protocol'
import {
  BaseError,
  ContractFunctionRevertedError,
  UserRejectedRequestError,
  createPublicClient,
  defineChain,
  getAbiItem,
  http,
  type Address,
  type Hex,
} from 'viem'
import type { BidEvent, BidHistory } from '../core/auction-outcome.ts'
import { deploymentBlock, type AppConfig } from '../core/config.ts'
import type { ChainTarget } from '../core/flows.ts'
import { MockRevert } from '../core/mock/backend.ts'
import type { MockControls } from '../core/mock/controls.ts'
import type { Wallet } from './wallet.ts'

// Direct contract access: bids and withdrawals through MetaMask, reads through the RPC.
// In mock mode the SIMULATED contract of the mock backend answers instead.

export type Receipt = { status: 'success' | 'reverted'; errorName: string | null }

export type ChainPort = {
  kind: 'rpc' | 'mock'
  placeBid: (jobId: Hex, amountWei: bigint, stakeWei: bigint) => Promise<Hex>
  withdraw: () => Promise<Hex>
  waitForReceipt: (hash: Hex) => Promise<Receipt>
  claimable: (account: Address) => Promise<bigint>
  /** BidPlaced events of every job the account bid on, and its PayoutDeferred transactions. */
  bidHistory: (account: Address) => Promise<BidHistory>
  /** The NGO that created each job (getJob().ngo). */
  jobNgos: (jobIds: Hex[]) => Promise<Record<Hex, Address>>
  /** Packages registered with `account` as the first custodian (PackageRegistered events): its warehouse. */
  warehousePackages: (account: Address) => Promise<Hex[]>
  /** Packages whose beneficiary is `account` now (PackageRegistered events, checked with getPackage). */
  beneficiaryPackages: (account: Address) => Promise<Hex[]>
  /** On-chain package state, to cross-check the timeline of the API. */
  getPackage: (packageId: Hex) => Promise<{ custodian: Address; seq: number; head: Hex; beneficiary: Address } | null>
}

/** A contract revert or a refusal in the wallet, with the custom error name when there is one. */
export class ChainError extends Error {
  errorName: string | null
  constructor(errorName: string | null, message: string) {
    super(message)
    this.name = 'ChainError'
    this.errorName = errorName
  }
}

function asChainError(error: unknown): ChainError {
  if (error instanceof MockRevert) return new ChainError(error.errorName, error.message)
  if (error instanceof BaseError) {
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError)
    if (revert instanceof ContractFunctionRevertedError) return new ChainError(revert.data?.errorName ?? null, revert.shortMessage)
    if (error.walk((e) => e instanceof UserRejectedRequestError) !== null) return new ChainError('UserRejected', 'You rejected the request in MetaMask.')
    return new ChainError(null, error.shortMessage)
  }
  return new ChainError(null, error instanceof Error ? error.message : String(error))
}

const bidPlaced = getAbiItem({ abi: proofOfAidAbi, name: 'BidPlaced' })
const payoutDeferred = getAbiItem({ abi: proofOfAidAbi, name: 'PayoutDeferred' })
const packageRegistered = getAbiItem({ abi: proofOfAidAbi, name: 'PackageRegistered' })
const beneficiaryChanged = getAbiItem({ abi: proofOfAidAbi, name: 'BeneficiaryChanged' })

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export function mockChain(controls: MockControls): ChainPort {
  const guard = async <T>(action: () => Promise<T>): Promise<T> => {
    try {
      return await action()
    } catch (error) {
      throw asChainError(error)
    }
  }
  return {
    kind: 'mock',
    placeBid: (jobId, amountWei, stakeWei) => guard(() => controls.placeBid(jobId, amountWei, stakeWei)),
    withdraw: () => guard(() => controls.withdraw()),
    waitForReceipt: async (hash) => {
      for (;;) {
        const receipt = await controls.receipt(hash)
        if (receipt.status !== 'pending') return { status: receipt.status, errorName: receipt.errorName }
        await sleep(1_000)
      }
    },
    claimable: (account) => controls.claimable(account),
    bidHistory: (account) => controls.bidHistory(account),
    jobNgos: (jobIds) => controls.jobNgos(jobIds),
    warehousePackages: (account) => controls.warehousePackages(account),
    beneficiaryPackages: (account) => controls.beneficiaryPackages(account),
    getPackage: (packageId) => controls.getPackage(packageId),
  }
}

export function rpcChain(config: AppConfig, target: ChainTarget, wallet: () => Promise<Wallet>): ChainPort {
  if (config.rpcUrl === null) throw new Error('Set EXPO_PUBLIC_RPC_URL to read the contract.')
  const chain = defineChain({
    id: target.chainId,
    name: target.chainId === 11_155_111 ? 'Sepolia' : `Chain ${target.chainId}`,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [config.rpcUrl] } },
  })
  const client = createPublicClient({ chain, transport: http(config.rpcUrl) })
  const contract = { address: target.contract, abi: proofOfAidAbi } as const
  const ngoOfJob = new Map<Hex, Address>()

  async function send(functionName: 'placeBid' | 'withdraw', args: readonly unknown[], value: bigint): Promise<Hex> {
    const { signer, walletClient } = await wallet()
    if (walletClient === null) throw new ChainError(null, 'This wallet cannot send transactions.')
    try {
      await signer.ensureChain(target.chainId)
      // MetaMask: a JSON-RPC account, so the wallet signs and sends. A local account (scripts) signs here.
      const account = walletClient.account ?? signer.address
      // eth_call first: a revert shows its custom error before MetaMask opens.
      if (functionName === 'placeBid') {
        const { request } = await client.simulateContract({ ...contract, account: signer.address, functionName, args: args as [Hex, bigint], value })
        return await walletClient.writeContract({ ...request, chain, account })
      }
      const { request } = await client.simulateContract({ ...contract, account: signer.address, functionName })
      return await walletClient.writeContract({ ...request, chain, account })
    } catch (error) {
      throw asChainError(error)
    }
  }

  return {
    kind: 'rpc',
    placeBid: (jobId, amountWei, stakeWei) => send('placeBid', [jobId, amountWei], stakeWei),
    withdraw: () => send('withdraw', [], 0n),
    waitForReceipt: async (hash) => {
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 180_000, pollingInterval: 3_000 })
      return { status: receipt.status, errorName: null }
    },
    claimable: (account) => client.readContract({ ...contract, functionName: 'claimable', args: [account] }),
    bidHistory: async (account) => {
      const fromBlock = deploymentBlock(target.chainId, target.contract)
      const logs = { address: target.contract, fromBlock, toBlock: 'latest' } as const
      const own = await client.getLogs({ ...logs, event: bidPlaced, args: { bidder: account } })
      const jobIds = [...new Set(own.map((log) => log.args.jobId as Hex))]
      const [all, deferred] = await Promise.all([
        jobIds.length === 0 ? Promise.resolve([]) : client.getLogs({ ...logs, event: bidPlaced, args: { jobId: jobIds } }),
        client.getLogs({ ...logs, event: payoutDeferred, args: { account } }),
      ])
      const bids: BidEvent[] = [...all]
        .sort((a, b) => Number((a.blockNumber ?? 0n) - (b.blockNumber ?? 0n)) || (a.logIndex ?? 0) - (b.logIndex ?? 0))
        .map((log) => ({
          jobId: log.args.jobId as Hex,
          bidder: (log.args.bidder as Address).toLowerCase() as Address,
          amountWei: (log.args.amount as bigint).toString(),
          txHash: log.transactionHash as Hex,
        }))
      return { bids, deferredTxs: deferred.map((log) => log.transactionHash as Hex) }
    },
    jobNgos: async (jobIds) => {
      // The NGO of a job never changes: read each job once.
      const missing = jobIds.filter((id) => !ngoOfJob.has(id))
      const views = await Promise.all(missing.map((id) => client.readContract({ ...contract, functionName: 'getJob', args: [id] })))
      missing.forEach((id, i) => ngoOfJob.set(id, views[i]!.ngo.toLowerCase() as Address))
      return Object.fromEntries(jobIds.flatMap((id) => (ngoOfJob.has(id) ? [[id, ngoOfJob.get(id)!]] : [])))
    },
    warehousePackages: async (account) => {
      const logs = await client.getLogs({
        address: target.contract,
        event: packageRegistered,
        args: { initialCustodian: account },
        fromBlock: deploymentBlock(target.chainId, target.contract),
        toBlock: 'latest',
      })
      return [...new Set(logs.map((log) => log.args.packageId as Hex))]
    },
    beneficiaryPackages: async (account) => {
      // At registration the beneficiary is not an indexed topic: read every registration and keep this account's.
      // A later change names it as an indexed topic. getPackage then says who the beneficiary is now.
      const range = { address: target.contract, fromBlock: deploymentBlock(target.chainId, target.contract), toBlock: 'latest' } as const
      const [registered, changed] = await Promise.all([
        client.getLogs({ ...range, event: packageRegistered }),
        client.getLogs({ ...range, event: beneficiaryChanged, args: { beneficiary: account } }),
      ])
      const named = [
        ...new Set([
          ...registered.filter((log) => (log.args.beneficiary as Address).toLowerCase() === account).map((log) => log.args.packageId as Hex),
          ...changed.map((log) => log.args.packageId as Hex),
        ]),
      ]
      const views = await Promise.all(named.map((id) => client.readContract({ ...contract, functionName: 'getPackage', args: [id] })))
      return named.filter((_, i) => views[i]!.beneficiary.toLowerCase() === account)
    },
    getPackage: async (packageId) => {
      const view = await client.readContract({ ...contract, functionName: 'getPackage', args: [packageId] })
      return { custodian: view.custodian.toLowerCase() as Address, seq: Number(view.seq), head: view.head, beneficiary: view.beneficiary.toLowerCase() as Address }
    },
  }
}
