import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { p256 } from '@noble/curves/nist.js'
import { bytesToHex, concat, hexToBytes, keccak256, recoverAddress, recoverTypedDataAddress, sha256, stringToBytes, type Hex } from 'viem'
import { CONTRACT_MODULE, buildContractModule } from '../scripts/contract.ts'
import { GOLDEN, JOBS_FIXTURE, MANIFEST_FIXTURE, MANIFEST_RESPONSE_FIXTURE, buildVectors, toFile } from '../scripts/vectors.ts'
import {
  CustodyManifest,
  ListJobsResponse,
  ManifestResponse,
  SessionContext,
  TRANSFER_RECORD_FIELDS,
  TransferRecordBody,
  canonicalJson,
  contentsRoot,
  decodeQr,
  deviceCertificateTypes,
  deviceIdOf,
  deviceMessage,
  encodeQr,
  evidenceRoot,
  hashJson,
  poaDomain,
  recordFromJson,
  transferRecordDigest,
  verifyDeviceSignature,
} from '../src/index.ts'

const readJson = (file: string) => JSON.parse(readFileSync(file, 'utf8'))
const golden = readJson(GOLDEN)

test('known answers: SHA-256 and keccak256 match their published values', () => {
  assert.equal(sha256(stringToBytes('abc')), '0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(keccak256('0x'), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470')
})

test('canonicalJson follows RFC 8785 for the allowed subset', () => {
  assert.equal(canonicalJson({ b: 1, a: [true, null, 'x'], c: { z: 0, y: -0 } }), '{"a":[true,null,"x"],"b":1,"c":{"y":0,"z":0}}')
  assert.equal(canonicalJson({ '10': 1, '9': 2 }), '{"10":1,"9":2}')
  for (const [input, output] of golden.canonicalJson.map((v: { input: unknown; output: string }) => [v.input, v.output])) {
    assert.equal(canonicalJson(input), output)
  }
})

test('canonicalJson rejects values with more than one spelling', () => {
  for (const bad of [1.5, Number.NaN, Number.POSITIVE_INFINITY, 2n ** 64n, undefined, new Date(0), { a: undefined }]) {
    assert.throws(() => canonicalJson(bad))
  }
})

test('generated contract module matches the Solidity interface', () => {
  assert.equal(readFileSync(CONTRACT_MODULE, 'utf8'), buildContractModule())
})

test('golden vectors and fixtures match the current implementation', async () => {
  const fresh = await buildVectors()
  assert.equal(readFileSync(GOLDEN, 'utf8'), toFile(fresh.golden))
  assert.equal(readFileSync(MANIFEST_FIXTURE, 'utf8'), toFile(fresh.manifest))
  assert.equal(readFileSync(MANIFEST_RESPONSE_FIXTURE, 'utf8'), toFile(fresh.manifestResponse))
  assert.equal(readFileSync(JOBS_FIXTURE, 'utf8'), toFile(fresh.jobs))
})

test('EIP-712 digest equals keccak256(0x1901 || domainSeparator || structHash)', () => {
  const { eip712 } = golden
  assert.equal(eip712.transferRecordTypehash, keccak256(stringToBytes(eip712.transferRecordType)))
  assert.equal(eip712.digest, keccak256(concat(['0x1901', eip712.domainSeparator, eip712.structHash])))
  assert.equal(transferRecordDigest(eip712.domain, recordFromJson(eip712.record)), eip712.digest)
})

test('EIP-712 signatures recover sender, receiver and notary', async () => {
  const { eip712 } = golden
  for (const role of ['sender', 'receiver', 'notary'] as const) {
    assert.equal(await recoverAddress({ hash: eip712.digest, signature: eip712.signatures[role] }), eip712.signers[role])
  }
})

test('the JSON record body mirrors the Solidity TransferRecord struct', () => {
  assert.deepEqual(Object.keys(TransferRecordBody.shape), TRANSFER_RECORD_FIELDS.map((f) => f.name))
})

test('manifest fixture is valid and consistent with its commitments', async () => {
  const manifest = CustodyManifest.parse(readJson(MANIFEST_FIXTURE))
  assert.equal(hashJson(manifest), golden.manifest.manifestHash)

  const leaves = (quantity: 'declaredQuantity' | 'receivedQuantity') =>
    manifest.contents.map((c) => ({ itemId: c.itemId, quantity: c[quantity], description: c.description, salt: c.salt }))
  assert.equal(contentsRoot(leaves('declaredQuantity')), manifest.package.contentsRootBefore)
  assert.equal(contentsRoot(leaves('receivedQuantity')), manifest.package.contentsRootAfter)
  assert.equal(
    evidenceRoot(manifest.evidence.items.map((i) => ({ sha256: i.metadata.sha256, metadataHash: hashJson(i.metadata) }))),
    manifest.evidence.root,
  )

  const domain = poaDomain(manifest.chainId, manifest.contract)
  const keys = new Map<Hex, Hex>()
  for (const participant of manifest.participants) {
    const { signature, ...certificate } = participant.certificate
    const signer = await recoverTypedDataAddress({
      domain,
      types: deviceCertificateTypes,
      primaryType: 'DeviceCertificate',
      message: { ...certificate, issuedAt: BigInt(certificate.issuedAt) },
      signature,
    })
    assert.equal(signer.toLowerCase(), participant.address)
    keys.set(deviceIdOf(certificate.devicePublicKey), certificate.devicePublicKey)
  }
  for (const item of manifest.evidence.items) {
    assert.ok(verifyDeviceSignature(keys.get(item.deviceId)!, deviceMessage.evidence(item.metadata), item.deviceSignature))
  }
  for (const signal of manifest.proximity.signals) {
    assert.ok(verifyDeviceSignature(keys.get(signal.deviceId)!, deviceMessage.presence(signal.statement), signal.deviceSignature))
  }
})

test('API fixtures follow the API schemas', () => {
  const response = ManifestResponse.parse(readJson(MANIFEST_RESPONSE_FIXTURE))
  assert.equal(response.manifestHash, hashJson(response.manifest))
  assert.equal(response.record.manifestHash, response.manifestHash)
  assert.equal(transferRecordDigest(response.domain, recordFromJson(response.record)), response.digest)
  ListJobsResponse.parse(readJson(JOBS_FIXTURE))
})

test('schemas reject non-canonical data', () => {
  const manifest = readJson(MANIFEST_FIXTURE)
  const upperFrom = `0x${manifest.transfer.from.slice(2).toUpperCase()}`
  assert.notEqual(upperFrom, manifest.transfer.from)
  assert.equal(CustodyManifest.safeParse({ ...manifest, transfer: { ...manifest.transfer, from: upperFrom } }).success, false)
  assert.equal(CustodyManifest.safeParse({ ...manifest, extra: 1 }).success, false)
  const location = manifest.evidence.items[0].metadata.location
  const withFloat = structuredClone(manifest)
  withFloat.evidence.items[0].metadata.location = { ...location, latE7: 36.7213 }
  assert.equal(CustodyManifest.safeParse(withFloat).success, false)
})

test('device signatures: valid, tampered and high-S (Android Keystore) cases', () => {
  const { device } = golden
  const message = deviceMessage.approval(device.approvalMessage)
  assert.ok(verifyDeviceSignature(device.publicKey, message, device.approvalSignature))
  assert.equal(verifyDeviceSignature(device.publicKey, deviceMessage.approval(keccak256('0x01')), device.approvalSignature), false)

  const signature = hexToBytes(device.approvalSignature)
  const n = p256.Point.Fn.ORDER
  const s = BigInt(bytesToHex(signature.slice(32)))
  const highS = concat([bytesToHex(signature.slice(0, 32)), `0x${(n - s).toString(16).padStart(64, '0')}`])
  assert.ok(verifyDeviceSignature(device.publicKey, message, highS))
})

test('QR payload round-trips and rejects malformed text', () => {
  const nonce = keccak256('0x02')
  const text = encodeQr('00000000-0000-4000-8000-000000000001', nonce)
  assert.deepEqual(decodeQr(text), { sessionId: '00000000-0000-4000-8000-000000000001', nonce })
  assert.equal(decodeQr(`${text}x`), null)
  assert.equal(decodeQr('poa:2:00000000-0000-4000-8000-000000000001:' + nonce), null)
})

test('session context: the receiver gets the challenge and the baseline, in canonical form', () => {
  const manifest = CustodyManifest.parse(readJson(MANIFEST_FIXTURE))
  const context = {
    sessionId: manifest.transfer.sessionId,
    kind: 'HANDOVER',
    packageId: manifest.package.packageId,
    role: 'RECEIVER',
    from: manifest.transfer.from,
    to: manifest.transfer.to,
    toJobId: manifest.job.startedJobId,
    challenge: manifest.challenge,
    contents: manifest.contents.map((c) => ({ itemId: c.itemId, description: c.description, declaredQuantity: c.declaredQuantity })),
    decision: {
      decision: 'ACCEPT_WITH_EXCEPTION',
      received: manifest.contents.map((c) => ({ itemId: c.itemId, quantity: c.receivedQuantity })),
      exception: manifest.exception,
      rejection: null,
    },
    senderPosition: manifest.senderPosition,
  }
  assert.deepEqual(SessionContext.parse(context), context)
  assert.equal(SessionContext.safeParse({ ...context, to: null, decision: null, senderPosition: null }).success, true)
  assert.equal(SessionContext.safeParse({ ...context, from: context.from.toUpperCase().replace('0X', '0x') }).success, false)
  assert.equal(SessionContext.safeParse({ ...context, salt: '0x00' }).success, false)
})
