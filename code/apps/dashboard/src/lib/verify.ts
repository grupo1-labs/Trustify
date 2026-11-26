// Browser checks of one handover against the chain. Pure functions: the runner (checks.ts) fetches the inputs.
// The chain wins: every check compares the off-chain data (index, audit bundle, photos) with on-chain values.
import {
  evidenceRoot,
  fileHash,
  hashJson,
  poaDomain,
  recordFromJson,
  transferRecordDigest,
  type AuditBundle,
  type Link,
} from '@poa/protocol'
import { recoverAddress, type Address, type Hex } from 'viem'

export type CheckId = 'record' | 'manifest' | 'photos' | 'signers' | 'chain'
export type CheckState = 'checking' | 'verified' | 'mismatch' | 'erased' | 'unavailable'
export type CheckResult = { id: CheckId; state: CheckState; detail: string }

export type BundleLink = AuditBundle['links'][number]

/** The TransferRecorded values read from the chain (the receipt of the link's transaction). */
export type OnChainRecord = {
  packageId: Hex
  seq: number
  from: Address
  to: Address
  jobId: Hex
  outcome: number
  head: Hex
  contentsRoot: Hex
  manifestHash: Hex
  evidenceRoot: Hex
  challenge: Hex
  blockNumber: number
}

const ok = (id: CheckId, detail: string): CheckResult => ({ id, state: 'verified', detail })
const bad = (id: CheckId, detail: string): CheckResult => ({ id, state: 'mismatch', detail })
const lower = (value: string) => value.toLowerCase()

/** 1. The chain has this link, and the index and the audit bundle agree with it. */
export function checkRecord(indexed: Link, chain: OnChainRecord | null, bundle: BundleLink | null): CheckResult {
  if (!chain) return bad('record', 'No TransferRecorded event in this transaction.')
  const fields: Array<[string, unknown, unknown]> = [
    ['seq', indexed.seq, chain.seq],
    ['head', indexed.head, chain.head],
    ['manifest hash', indexed.manifestHash, chain.manifestHash],
    ['evidence root', indexed.evidenceRoot, chain.evidenceRoot],
    ['from', indexed.from, lower(chain.from)],
    ['to', indexed.to, lower(chain.to)],
  ]
  if (bundle) {
    fields.push(
      ['bundle seq', bundle.record.seq, chain.seq],
      ['bundle manifest hash', bundle.record.manifestHash, chain.manifestHash],
      ['bundle evidence root', bundle.record.evidenceRoot, chain.evidenceRoot],
      ['bundle challenge', bundle.record.challenge, chain.challenge],
    )
  }
  const wrong = fields.filter(([, a, b]) => a !== b).map(([name]) => name)
  if (wrong.length > 0) return bad('record', `Differs from the chain: ${wrong.join(', ')}.`)
  return ok('record', `Recorded on-chain in block ${chain.blockNumber.toLocaleString('en-GB')}.`)
}

/** 2. The manifest of the audit bundle hashes to the manifestHash on-chain. */
export function checkManifest(bundle: BundleLink | null, chain: OnChainRecord | null): CheckResult {
  if (!bundle) return { id: 'manifest', state: 'unavailable', detail: 'The API has no manifest for this handover.' }
  if (!chain) return bad('manifest', 'No on-chain record to compare with.')
  const hash = hashJson(bundle.manifest)
  if (hash !== chain.manifestHash) return bad('manifest', 'The manifest changed after it was signed: its hash differs from the chain.')
  return ok('manifest', 'The manifest matches the on-chain hash.')
}

/**
 * 3. Each photo hashes to the SHA-256 in the manifest, and the evidence root recomputed from the manifest
 *    equals the one on-chain. A photo that the store no longer serves is erased (retention) or unavailable.
 */
export function checkPhotos(bundle: BundleLink | null, chain: OnChainRecord | null, files: Map<Hex, Uint8Array | 'erased' | 'unavailable'>): CheckResult {
  if (!bundle) return { id: 'photos', state: 'unavailable', detail: 'No manifest, so no photo list.' }
  const items = bundle.manifest.evidence.items
  const root = evidenceRoot(items.map((item) => ({ sha256: item.metadata.sha256, metadataHash: hashJson(item.metadata) })))
  if (chain && root !== chain.evidenceRoot) return bad('photos', 'The photo list differs from the evidence root on-chain.')
  let matched = 0
  let erased = 0
  let missing = 0
  for (const item of items) {
    const file = files.get(item.metadata.sha256)
    if (file === 'erased') erased++
    else if (file === 'unavailable' || file === undefined) missing++
    else if (fileHash(file) !== item.metadata.sha256) return bad('photos', `A photo does not match its hash (${item.metadata.sha256.slice(0, 10)}…).`)
    else matched++
  }
  if (erased > 0) return { id: 'photos', state: 'erased', detail: `${matched} of ${items.length} photos match; ${erased} erased. Their hashes stay on-chain.` }
  if (missing > 0) return { id: 'photos', state: 'unavailable', detail: `${matched} of ${items.length} photos match; ${missing} could not be downloaded.` }
  return ok('photos', `${matched} of ${items.length} photos match their hashes.`)
}

/** 4. Sender, receiver and notary signed the EIP-712 digest, and the digest is the on-chain head. */
export async function checkSigners(
  bundle: BundleLink | null,
  chain: OnChainRecord | null,
  target: { chainId: number; contract: Address },
  isNotary: (address: Address) => Promise<boolean>,
): Promise<CheckResult> {
  if (!bundle) return { id: 'signers', state: 'unavailable', detail: 'No signatures without the audit bundle.' }
  if (!chain) return bad('signers', 'No on-chain record to compare with.')
  const digest = transferRecordDigest(poaDomain(target.chainId, target.contract), recordFromJson(bundle.record))
  if (digest !== chain.head) return bad('signers', 'The signed record does not produce the on-chain head.')
  const expected = new Map<string, Address>([
    ['SENDER', lower(chain.from) as Address],
    ['RECEIVER', lower(chain.to) as Address],
    ['REPORTER', lower(chain.from) as Address],
  ])
  const signed: string[] = []
  for (const approval of bundle.finalization.approvals) {
    const signer = lower(await recoverAddress({ hash: digest, signature: approval.participantSignature }))
    if (signer !== expected.get(approval.role)) return bad('signers', `The ${approval.role.toLowerCase()} signature is not from ${expected.get(approval.role)}.`)
    signed.push(approval.role.toLowerCase())
  }
  const notary = lower(await recoverAddress({ hash: digest, signature: bundle.finalization.notarySignature })) as Address
  if (!(await isNotary(notary))) return bad('signers', 'The notary signature is not from an account with the notary role.')
  return ok('signers', `Signed by ${[...signed, 'notary'].join(', ')}.`)
}

/** 5. The link points to the head before it: head_0 for the first link. */
export function checkChain(indexed: Link, previousHead: Hex, bundle: BundleLink | null): CheckResult {
  const prevHead = bundle?.record.prevHead ?? indexed.prevHead
  if (prevHead !== previousHead) return bad('chain', 'The link does not point to the link before it.')
  if (bundle && bundle.manifest.transfer.prevHead !== previousHead) return bad('chain', 'The manifest names another previous link.')
  return ok('chain', indexed.seq === 1 ? 'Chained to the registration of the package.' : `Chained to handover #${indexed.seq - 1}.`)
}

/** The overall state of a handover: the worst of its checks. */
export function overall(results: readonly CheckResult[]): CheckState {
  const order: CheckState[] = ['mismatch', 'checking', 'erased', 'unavailable', 'verified']
  for (const state of order) if (results.some((result) => result.state === state)) return state
  return 'verified'
}
