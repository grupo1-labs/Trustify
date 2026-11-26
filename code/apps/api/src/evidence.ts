import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import {
  CreateBucketCommand,
  GetObjectCommand,
  GetObjectLockConfigurationCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { eq } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { EvidenceUploadFields, Hex32, deviceMessage, routes, verifyDeviceSignature, type StorageReceipt } from '@poa/protocol'
import { hexToBytes, type Hex } from 'viem'
import { z } from 'zod'
import type { Deps } from './app.ts'
import { evidence, evidenceAccessLog, sessions } from './db/schema.ts'
import { ApiFailure, handle, parse } from './http.ts'
import { ownDevice } from './identity.ts'
import { mayAudit } from './packages.ts'
import { loadSession, logEvent, requireState } from './sessions.ts'

// Envelope encryption (AES-256-GCM): each file has its own data key, wrapped with EVIDENCE_MASTER_KEY.
// Both layers bind the SHA-256 of the original file as additional data.
// Layout of each sealed value: iv (12 bytes) || ciphertext || tag (16 bytes).

function seal(key: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Buffer {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(aad)
  return Buffer.concat([iv, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()])
}

function open(key: Uint8Array, sealed: Uint8Array, aad: Uint8Array): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12)).setAAD(aad)
  decipher.setAuthTag(sealed.subarray(sealed.length - 16))
  return Buffer.concat([decipher.update(sealed.subarray(12, sealed.length - 16)), decipher.final()])
}

export type SealedFile = { ciphertext: Buffer; wrappedKey: Buffer }

export function sealFile(bytes: Uint8Array, sha256: Hex, masterKey: Uint8Array): SealedFile {
  const dataKey = randomBytes(32)
  const aad = hexToBytes(sha256)
  return { ciphertext: seal(dataKey, bytes, aad), wrappedKey: seal(masterKey, dataKey, aad) }
}

/** Throws when any byte, the master key or the file hash differs. */
export function openFile({ ciphertext, wrappedKey }: SealedFile, sha256: Hex, masterKey: Uint8Array): Buffer {
  const aad = hexToBytes(sha256)
  return open(open(masterKey, wrappedKey, aad), ciphertext, aad)
}

// ─── Evidence store: any S3 service with versioning and Object Lock (RustFS on the local stack).

/** Local retention: GOVERNANCE for 1 day, so that the demo can be reset. Production: COMPLIANCE, legal period. */
const RETENTION_MS = 86_400_000

export function createEvidenceStore(config: {
  endpoint: string
  region: string
  accessKeyId: string
  secretAccessKey: string
  bucket: string
}) {
  const s3 = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: true,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  })
  const Bucket = config.bucket
  return {
    bucket: Bucket,
    /** Creates the bucket with Object Lock if it is missing. Refuses a bucket without Object Lock. */
    async ensureBucket(): Promise<void> {
      await s3.send(new HeadBucketCommand({ Bucket })).catch(() => s3.send(new CreateBucketCommand({ Bucket, ObjectLockEnabledForBucket: true })))
      const lock = await s3.send(new GetObjectLockConfigurationCommand({ Bucket })).catch(() => null)
      if (lock?.ObjectLockConfiguration?.ObjectLockEnabled !== 'Enabled') throw new Error(`Bucket ${Bucket} has no Object Lock.`)
    },
    /** Stores a new version under GOVERNANCE retention and returns its version id. */
    async put(key: string, body: Buffer, retainUntil: number): Promise<string> {
      const result = await s3.send(
        new PutObjectCommand({ Bucket, Key: key, Body: body, ObjectLockMode: 'GOVERNANCE', ObjectLockRetainUntilDate: new Date(retainUntil) }),
      )
      if (!result.VersionId) throw new Error('The evidence store returned no version id: versioning is off.')
      return result.VersionId
    },
    /** The latest version, or the version named. */
    async get(key: string, versionId?: string): Promise<{ body: Buffer; versionId: string }> {
      const result = await s3.send(new GetObjectCommand({ Bucket, Key: key, VersionId: versionId }))
      return { body: Buffer.from(await result.Body!.transformToByteArray()), versionId: result.VersionId ?? '' }
    },
  }
}

export type EvidenceStore = ReturnType<typeof createEvidenceStore>

const sha256Hex = (bytes: Uint8Array): Hex => `0x${createHash('sha256').update(bytes).digest('hex')}`

/** Reads the multipart upload. The SHA-256 of the file is computed while the bytes arrive. */
async function readUpload(request: FastifyRequest) {
  const fields: Record<string, string> = {}
  let file: { sha256: Hex; bytes: Buffer } | null = null
  for await (const part of request.parts()) {
    if (part.type === 'file') {
      if (part.fieldname !== 'file' || file) throw new ApiFailure('VALIDATION_FAILED', 'Send exactly one file part, named file.')
      const hash = createHash('sha256')
      const chunks: Buffer[] = []
      for await (const chunk of part.file) {
        hash.update(chunk)
        chunks.push(chunk)
      }
      file = { sha256: `0x${hash.digest('hex')}`, bytes: Buffer.concat(chunks) }
    } else {
      fields[part.fieldname] = String(part.value)
    }
  }
  if (!file) throw new ApiFailure('VALIDATION_FAILED', 'The file part is missing.')
  let metadata: unknown
  try {
    metadata = JSON.parse(fields.metadata ?? '')
  } catch {
    throw new ApiFailure('VALIDATION_FAILED', 'The metadata part must be JSON.')
  }
  return { file, ...parse(EvidenceUploadFields, { ...fields, metadata }, 'multipart') }
}

export function evidenceRoutes(app: FastifyInstance, deps: Deps): void {
  const { db, now } = deps

  // Stored before signed: the manifest lists only files that already have a receipt.
  handle(app, routes.uploadEvidence, async ({ params, caller, request }) => {
    const receivedAt = now()
    const { store, masterKey } = deps.evidence
    const session = await loadSession(deps, params.sessionId, caller.address)
    requireState(session, ['OPEN', 'PRESENCE_OK', 'DECIDED'])
    const { file, metadata, deviceId, deviceSignature } = await readUpload(request)

    if (metadata.sessionId !== session.sessionId || metadata.challenge !== session.challenge) {
      throw new ApiFailure('VALIDATION_FAILED', 'The metadata must carry this session and its challenge.')
    }
    const device = await ownDevice(db, deviceId, caller.address)
    const sessionDevice = caller.address === session.sender ? session.senderDevice : session.receiverDevice
    if (deviceId !== sessionDevice) throw new ApiFailure('FORBIDDEN', 'Use the same device for the whole session.')
    if (!verifyDeviceSignature(device.certificate.devicePublicKey, deviceMessage.evidence(metadata), deviceSignature)) {
      throw new ApiFailure('SIGNATURE_INVALID', 'The device signature does not match the metadata.')
    }
    if (file.sha256 !== metadata.sha256 || file.bytes.length !== metadata.sizeBytes) {
      throw new ApiFailure('HASH_MISMATCH', 'The file does not match the signed hash and size.')
    }
    const [existing] = await db.select({ sha256: evidence.sha256 }).from(evidence).where(eq(evidence.sha256, metadata.sha256))
    if (existing) throw new ApiFailure('INVALID_STATE', 'This file is already stored. Each photo is evidence once.')

    const sealed = sealFile(file.bytes, metadata.sha256, masterKey)
    const objectKey = `sha256/${metadata.sha256.slice(2)}`
    const storedAt = now()
    const retainUntil = storedAt + RETENTION_MS
    const versionId = await store.put(objectKey, sealed.ciphertext, retainUntil)
    const receipt: StorageReceipt = {
      sha256: metadata.sha256,
      objectKey,
      versionId,
      storedAt,
      retainUntil,
      ciphertextSha256: sha256Hex(sealed.ciphertext),
    }
    try {
      await db.insert(evidence).values({
        evidenceId: metadata.evidenceId,
        sessionId: session.sessionId,
        sha256: metadata.sha256,
        item: { metadata, deviceId, deviceSignature, receivedAt },
        receipt,
        wrappedKey: sealed.wrappedKey.toString('base64'),
      })
    } catch (error) {
      if ([error, (error as { cause?: unknown }).cause].some((e) => (e as { code?: string })?.code === '23505')) {
        throw new ApiFailure('INVALID_STATE', 'This file or evidence id is already stored.')
      }
      throw error
    }
    await logEvent(db, session.sessionId, storedAt, 'EVIDENCE_STORED', { evidenceId: metadata.evidenceId })
    return { receipt }
  })

  // Authorized download of the current version (or of ?versionId=). Every download enters the access log.
  // A version that someone added after the receipt shows up here: an auditor compares its hash with the chain.
  handle(app, routes.getEvidence, async ({ params, caller, request, reply }) => {
    const sha256 = parse(Hex32, params.sha256, 'sha256')
    const { versionId } = parse(z.object({ versionId: z.string().min(1).max(256).optional() }), request.query, 'query')
    const [row] = await db
      .select({ item: evidence.item, receipt: evidence.receipt, wrappedKey: evidence.wrappedKey, session: sessions })
      .from(evidence)
      .innerJoin(sessions, eq(evidence.sessionId, sessions.sessionId))
      .where(eq(evidence.sha256, sha256))
    if (!row) throw new ApiFailure('NOT_FOUND', 'No evidence file has this hash.')
    const participant = caller.address === row.session.sender || caller.address === row.session.receiver
    if (!participant && !(await mayAudit(deps, row.session.packageId, caller.address))) {
      throw new ApiFailure('FORBIDDEN', 'Only participants, the NGO and the arbiter download evidence.')
    }

    const stored = await deps.evidence.store.get(row.receipt.objectKey, versionId).catch((error: Error) => {
      if (['NoSuchKey', 'NoSuchVersion', 'InvalidArgument'].includes(error.name)) throw new ApiFailure('NOT_FOUND', 'The store has no such version.')
      throw error
    })
    let bytes: Buffer
    try {
      bytes = openFile({ ciphertext: stored.body, wrappedKey: Buffer.from(row.wrappedKey, 'base64') }, sha256, deps.evidence.masterKey)
    } catch {
      throw new ApiFailure('HASH_MISMATCH', 'The stored object does not decrypt: it changed after its storage receipt.')
    }
    await db.insert(evidenceAccessLog).values({ sha256, versionId: stored.versionId, address: caller.address, at: now() })
    reply.header('content-type', row.item.metadata.mime)
    return bytes
  })
}
