import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JobState } from '@poa/protocol'
import type { Hex } from 'viem'
import { cachedJobReader } from '../src/chain.ts'

// The job board reads each job from the chain. The cache keeps the RPC provider under its rate limit.

const JOB = `0x${'01'.repeat(32)}` as Hex

function fakeChain(state: number) {
  const calls = { n: 0 }
  const current = { state }
  const getJob = async (_jobId: Hex) => {
    calls.n += 1
    return { state: current.state } as never
  }
  return { calls, current, getJob }
}

test('an open job is read again after the time to live; callers in between share one read', async () => {
  const clock = { t: 0 }
  const chain = fakeChain(JobState.OPEN)
  const read = cachedJobReader(chain.getJob, () => clock.t, 10_000)
  await Promise.all([read(JOB), read(JOB), read(JOB)])
  assert.equal(chain.calls.n, 1)
  clock.t = 9_999
  await read(JOB)
  assert.equal(chain.calls.n, 1)
  clock.t = 10_000
  chain.current.state = JobState.AWARDED
  assert.equal(((await read(JOB)) as { state: number }).state, JobState.AWARDED)
  assert.equal(chain.calls.n, 2)
})

test('a finished job never changes: it is read once', async () => {
  const clock = { t: 0 }
  const chain = fakeChain(JobState.COMPLETED)
  const read = cachedJobReader(chain.getJob, () => clock.t, 10_000)
  await read(JOB)
  clock.t = 1_000_000
  await read(JOB)
  assert.equal(chain.calls.n, 1)
})

test('a failed read is not kept: the next caller reads again', async () => {
  let fail = true
  let calls = 0
  const read = cachedJobReader(
    async () => {
      calls += 1
      if (fail) throw new Error('429')
      return { state: JobState.OPEN } as never
    },
    () => 0,
    10_000,
  )
  await assert.rejects(read(JOB))
  fail = false
  await read(JOB)
  assert.equal(calls, 2)
})

test('a job unknown to this contract (a row from an earlier deployment) is read once', async () => {
  const clock = { t: 0 }
  const chain = fakeChain(JobState.NONE)
  const read = cachedJobReader(chain.getJob, () => clock.t, 10_000)
  await read(JOB)
  clock.t = 1_000_000
  await read(JOB)
  assert.equal(chain.calls.n, 1)
})
