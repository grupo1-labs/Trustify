import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  GetBucketVersioningCommand,
  GetObjectCommand,
  GetObjectLockConfigurationCommand,
  GetObjectRetentionCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'

// Smoke test of the evidence store: versioning and Object Lock must work on the configured S3 endpoint.
// If a versioned delete without the bypass header succeeds, the store is not WORM:
// switch to S3Proxy and declare the evidence store as simulated.
// Needs the local stack: docker compose up -d --wait

const s3 = new S3Client({
  endpoint: process.env.S3_ENDPOINT || 'http://localhost:9000',
  region: process.env.S3_REGION || 'us-east-1',
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY || 'rustfsadmin',
    secretAccessKey: process.env.S3_SECRET_KEY || 'rustfsadmin',
  },
})
const Bucket = `smoke-${Date.now()}`
const Key = 'sha256/ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
const DAY_MS = 86_400_000

const put = (body: string) =>
  s3.send(
    new PutObjectCommand({
      Bucket,
      Key,
      Body: body,
      ObjectLockMode: 'GOVERNANCE',
      ObjectLockRetainUntilDate: new Date(Date.now() + DAY_MS),
    }),
  )

const read = async (VersionId?: string) =>
  (await s3.send(new GetObjectCommand({ Bucket, Key, VersionId }))).Body!.transformToString()

before(() => s3.send(new CreateBucketCommand({ Bucket, ObjectLockEnabledForBucket: true })))

// Reset path of the local demo: GOVERNANCE retention yields to the bypass header.
after(async () => {
  const listing = await s3.send(new ListObjectVersionsCommand({ Bucket }))
  for (const entry of [...(listing.Versions ?? []), ...(listing.DeleteMarkers ?? [])]) {
    await s3.send(new DeleteObjectCommand({ Bucket, Key: entry.Key, VersionId: entry.VersionId, BypassGovernanceRetention: true }))
  }
  await s3.send(new DeleteBucketCommand({ Bucket }))
})

test('a bucket created with Object Lock has versioning enabled', async () => {
  const versioning = await s3.send(new GetBucketVersioningCommand({ Bucket }))
  assert.equal(versioning.Status, 'Enabled')
  const lock = await s3.send(new GetObjectLockConfigurationCommand({ Bucket }))
  assert.equal(lock.ObjectLockConfiguration?.ObjectLockEnabled, 'Enabled')
})

test('a version under GOVERNANCE retention cannot be deleted without the bypass header', async () => {
  const { VersionId } = await put('original')
  assert.ok(VersionId)
  const retention = await s3.send(new GetObjectRetentionCommand({ Bucket, Key, VersionId }))
  assert.equal(retention.Retention?.Mode, 'GOVERNANCE')

  await assert.rejects(s3.send(new DeleteObjectCommand({ Bucket, Key, VersionId })), { name: 'AccessDenied' })
  assert.equal(await read(VersionId), 'original')
})

test('a new version or a delete marker leaves the original version readable by its version id', async () => {
  const { VersionId: original } = await put('original')
  const { VersionId: tampered } = await put('tampered')
  assert.ok(original && tampered && original !== tampered)
  assert.equal(await read(), 'tampered')
  assert.equal(await read(original), 'original')

  await s3.send(new DeleteObjectCommand({ Bucket, Key }))
  await assert.rejects(read(), { name: 'NoSuchKey' })
  assert.equal(await read(original), 'original')
})
