// Runs the five browser checks of one handover: chain reads with viem, the audit bundle and photos from the API.
import { ROLES, proofOfAidAbi, type AuditBundle, type Link, type PackageDetail } from '@poa/protocol'
import { decodeEventLog, parseAbi, type Address, type Hex } from 'viem'
import { publicClient } from './chain'
import { ApiError, api } from './api'
import { config } from './config'
import { checkChain, checkManifest, checkPhotos, checkRecord, checkSigners, type BundleLink, type CheckId, type CheckResult, type OnChainRecord } from './verify'

export const CHECKS: Array<{ id: CheckId; title: string }> = [
  { id: 'record', title: 'Record on-chain' },
  { id: 'manifest', title: 'Manifest matches the on-chain hash' },
  { id: 'photos', title: 'Photos match their hashes' },
  { id: 'signers', title: 'Signed by sender, receiver and notary' },
  { id: 'chain', title: 'Chained to the link before it' },
]

// OpenZeppelin AccessControl: not part of the IProofOfAid interface ABI.
const ACCESS_CONTROL = parseAbi(['function hasRole(bytes32 role, address account) view returns (bool)'])

const chain = publicClient

const notaryCache = new Map<Address, Promise<boolean>>()
const isNotary = (address: Address) => {
  if (!notaryCache.has(address)) {
    notaryCache.set(
      address,
      chain().readContract({ address: config.contract, abi: ACCESS_CONTROL, functionName: 'hasRole', args: [ROLES.NOTARY, address] }),
    )
  }
  return notaryCache.get(address)!
}

/** The TransferRecorded event of this link, read from the transaction receipt on the chain. */
export async function readOnChain(link: Link): Promise<OnChainRecord | null> {
  const receipt = await chain().getTransactionReceipt({ hash: link.txHash })
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== config.contract) continue
    try {
      const event = decodeEventLog({ abi: proofOfAidAbi, data: log.data, topics: log.topics })
      if (event.eventName !== 'TransferRecorded') continue
      const args = event.args as unknown as Record<string, unknown>
      if (Number(args.seq) !== link.seq) continue
      return {
        packageId: String(args.packageId).toLowerCase() as Hex,
        seq: Number(args.seq),
        from: String(args.from).toLowerCase() as Address,
        to: String(args.to).toLowerCase() as Address,
        jobId: args.jobId as Hex,
        outcome: Number(args.outcome),
        head: args.head as Hex,
        contentsRoot: args.contentsRoot as Hex,
        manifestHash: args.manifestHash as Hex,
        evidenceRoot: args.evidenceRoot as Hex,
        challenge: args.challenge as Hex,
        blockNumber: Number(receipt.blockNumber),
      }
    } catch {
      // Another event of the contract.
    }
  }
  return null
}

/** Retries server errors (5xx): the API reads roles from an RPC that sometimes rate-limits. 4xx answers are final. */
async function retrying<T>(call: () => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call()
    } catch (error) {
      const final = error instanceof ApiError && error.status < 500
      if (final || attempt >= attempts) throw error
      await new Promise((resolve) => setTimeout(resolve, 600 * attempt))
    }
  }
}

const bundles = new Map<string, Promise<AuditBundle>>()

/** The audit bundle of a package, once per token and tab. A failed request is not cached. */
export function loadBundle(packageId: Hex, token: string): Promise<AuditBundle> {
  const key = `${token}/${packageId}`
  if (!bundles.has(key)) {
    bundles.set(
      key,
      retrying(() => api.auditBundle(packageId, token)).catch((error) => {
        bundles.delete(key)
        throw error
      }),
    )
  }
  return bundles.get(key)!
}

export type PhotoFile = { sha256: Hex; state: 'loaded' | 'erased' | 'unavailable'; url: string | null; bytes: Uint8Array | null }

/** Downloads every photo of the manifest. Each download enters the access log of the API. */
export async function downloadPhotos(bundle: BundleLink, token: string): Promise<Map<Hex, PhotoFile>> {
  const files = new Map<Hex, PhotoFile>()
  await Promise.all(
    bundle.manifest.evidence.items.map(async (item) => {
      const sha256 = item.metadata.sha256
      try {
        const bytes = await retrying(() => api.evidence(sha256, token))
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: item.metadata.mime }))
        files.set(sha256, { sha256, state: 'loaded', url, bytes })
      } catch (error) {
        const erased = error instanceof ApiError && (error.status === 404 || error.status === 410)
        files.set(sha256, { sha256, state: erased ? 'erased' : 'unavailable', url: null, bytes: null })
      }
    }),
  )
  return files
}

export type CheckRun = {
  results: Map<CheckId, CheckResult>
  onChain: OnChainRecord | null
}

/**
 * Runs the checks in order and reports each result as it arrives. Without a bundle (no sign-in, or no stored
 * manifest) the on-chain checks still run; the others say why they cannot.
 */
export async function runChecks(
  detail: PackageDetail,
  link: Link,
  bundle: BundleLink | null,
  photos: Map<Hex, PhotoFile> | null,
  report: (result: CheckResult) => void,
): Promise<CheckRun> {
  const results = new Map<CheckId, CheckResult>()
  const done = (result: CheckResult) => {
    results.set(result.id, result)
    report(result)
  }
  let onChain: OnChainRecord | null = null
  let rpcFailed: string | null = null
  try {
    onChain = await readOnChain(link)
  } catch (error) {
    rpcFailed = `The RPC did not answer: ${(error as Error).message.split('\n')[0]}`
  }
  const noChain = (id: CheckId): CheckResult => ({ id, state: 'unavailable', detail: rpcFailed! })
  done(rpcFailed ? noChain('record') : checkRecord(link, onChain, bundle))
  done(rpcFailed && bundle ? noChain('manifest') : checkManifest(bundle, onChain))
  const files = new Map<Hex, Uint8Array | 'erased' | 'unavailable'>()
  for (const [sha, file] of photos ?? []) files.set(sha, file.bytes ?? (file.state === 'erased' ? 'erased' : 'unavailable'))
  done(checkPhotos(bundle, onChain, files))
  try {
    done(rpcFailed && bundle ? noChain('signers') : await checkSigners(bundle, onChain, { chainId: config.chainId, contract: config.contract }, isNotary))
  } catch (error) {
    done({ id: 'signers', state: 'unavailable', detail: `The signer check failed: ${(error as Error).message.split('\n')[0]}` })
  }
  const index = detail.links.findIndex((l) => l.seq === link.seq)
  const previous = index > 0 ? detail.links[index - 1]!.head : detail.headZero
  done(checkChain(link, previous, bundle))
  return { results, onChain }
}
