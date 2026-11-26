import assert from 'node:assert/strict'
import { test } from 'node:test'
import { StoredEvent } from '@poa/protocol'
import { encodeAbiParameters, encodeEventTopics, getAddress, type AbiParameter, type Hex } from 'viem'
import { EVENTS, decodeLog } from '@poa/protocol/decode'

const TX = `0x${'ab'.repeat(32)}` as Hex
const FROM = getAddress(`0x${'cd'.repeat(20)}`)

/** A sample value for each ABI type, and the value the indexer must store for it. */
function sample(type: string, i: number): { value: unknown; stored: string | number | boolean } {
  if (type === 'address') {
    const value = getAddress(`0x${(i + 1).toString(16).padStart(2, '0').repeat(20)}`)
    return { value, stored: value.toLowerCase() }
  }
  if (type === 'bytes32') {
    const value = `0x${(i + 10).toString(16).padStart(2, '0').repeat(32)}` as Hex
    return { value, stored: value }
  }
  if (type === 'bool') return { value: true, stored: true }
  if (type === 'uint256') return { value: 10n ** 30n + BigInt(i), stored: (10n ** 30n + BigInt(i)).toString() }
  if (type === 'uint8') return { value: 3, stored: 3 }
  const match = /^uint(\d+)$/.exec(type)
  if (match) {
    const bits = Number(match[1])
    const value = bits <= 48 ? 1234 + i : 1_790_000_000n + BigInt(i)
    return { value, stored: Number(value) }
  }
  throw new Error(`no sample for ${type}`)
}

test('every event of the ABI decodes into the stored shape', () => {
  assert.ok(EVENTS.length >= 19)
  for (const event of EVENTS) {
    const inputs = event.inputs as readonly (AbiParameter & { indexed?: boolean })[]
    const samples = inputs.map((input, i) => sample(input.type, i))
    const args = Object.fromEntries(inputs.map((input, i) => [input.name!, samples[i]!.value]))
    const topics = encodeEventTopics({ abi: [event], eventName: event.name, args: args as never }) as Hex[]
    const dataInputs = inputs.filter((input) => !input.indexed)
    const data = encodeAbiParameters(
      dataInputs,
      dataInputs.map((input) => args[input.name!]),
    )
    const stored = decodeLog({ blockNumber: 42n, logIndex: 7, transactionHash: TX, data, topics }, FROM, 1_790_000_000)
    assert.ok(stored, `${event.name} decodes`)
    StoredEvent.parse(stored)
    assert.equal(stored.event, event.name)
    assert.equal(stored.txFrom, FROM.toLowerCase())
    assert.deepEqual(stored.args, Object.fromEntries(inputs.map((input, i) => [input.name!, samples[i]!.stored])), event.name)
  }
})

test('a log of another contract or event is skipped', () => {
  const stored = decodeLog({ blockNumber: 1n, logIndex: 0, transactionHash: TX, data: '0x', topics: [`0x${'11'.repeat(32)}`] }, FROM, 1)
  assert.equal(stored, null)
})
