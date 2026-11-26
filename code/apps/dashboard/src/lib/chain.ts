// Chain access of the dashboard: reads through a public RPC, writes through the browser wallet (MetaMask).
import { proofOfAidAbi } from '@poa/protocol'
import { decodeLog } from '@poa/protocol/decode'
import { BaseError, ContractFunctionRevertedError, createPublicClient, createWalletClient, custom, http, numberToHex, type Address, type Hex, type TransactionReceipt } from 'viem'
import { sepolia } from 'viem/chains'
import { config } from './config'
import { addPendingEvents } from './pending-store'
import { provider } from './wallet'

let client: ReturnType<typeof createPublicClient> | null = null
export const publicClient = () => (client ??= createPublicClient({ chain: sepolia, transport: http(config.rpcUrl) }))

/** Asks the wallet to use Sepolia. MetaMask knows Sepolia, so a switch is enough. */
async function ensureChain() {
  const wallet = provider()
  if (!wallet) throw new Error('No browser wallet found. Install MetaMask.')
  const current = (await wallet.request({ method: 'eth_chainId' })) as string
  if (Number(current) === config.chainId) return wallet
  await wallet.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: numberToHex(config.chainId) }] })
  return wallet
}

/** The custom error name of a revert, for example BiddingOpen, or the first line of the message. */
export function reason(error: unknown): string {
  if (error instanceof BaseError) {
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError)
    if (revert instanceof ContractFunctionRevertedError && revert.data?.errorName) return revert.data.errorName
    return error.shortMessage
  }
  return (error as Error).message?.split('\n')[0] ?? 'The transaction failed.'
}

/** Simulates, asks the wallet to send, and waits for the receipt. Throws the revert name on failure. */
export async function write(account: Address, functionName: string, args: readonly unknown[], value?: bigint): Promise<Hex> {
  const wallet = await ensureChain()
  const walletClient = createWalletClient({ account, chain: sepolia, transport: custom(wallet) })
  const { request } = await publicClient().simulateContract({ account, address: config.contract, abi: proofOfAidAbi, functionName, args, value } as never)
  const hash = await walletClient.writeContract(request as never)
  const receipt = await publicClient().waitForTransactionReceipt({ hash, pollingInterval: 2_000 })
  if (receipt.status !== 'success') throw new Error(`The transaction reverted: ${hash}`)
  await rememberEvents(receipt, account)
  return hash
}

/** The contract events of a receipt, for the pages to show before the index has them (pending.ts). */
async function rememberEvents(receipt: TransactionReceipt, account: Address) {
  try {
    const block = await publicClient().getBlock({ blockNumber: receipt.blockNumber })
    const events = receipt.logs
      .filter((log) => log.address.toLowerCase() === config.contract)
      .map((log) => decodeLog({ ...log, logIndex: Number(log.logIndex) }, account, Number(block.timestamp)))
      .filter((event) => event !== null)
    // The package of each event, for the overview: named in the event, else read from its job.
    const named = events.map((event) => ('packageId' in event.args ? (String(event.args.packageId) as Hex) : null)).find((id) => id !== null) ?? null
    const packageIds = await Promise.all(
      events.map(async (event) => {
        if ('packageId' in event.args) return String(event.args.packageId) as Hex
        if ('jobId' in event.args) return (await read<{ packageId: Hex }>('getJob', [event.args.jobId])).packageId.toLowerCase() as Hex
        return named
      }),
    )
    addPendingEvents(events.map((event, i) => ({ event, packageId: packageIds[i] ?? null })))
  } catch {
    // Only a faster page is lost: the index shows the events after 5 confirmations.
  }
}

export const read = <T>(functionName: string, args: readonly unknown[]) =>
  publicClient().readContract({ address: config.contract, abi: proofOfAidAbi, functionName, args } as never) as Promise<T>

export const latestBlockTime = async () => Number((await publicClient().getBlock()).timestamp)
