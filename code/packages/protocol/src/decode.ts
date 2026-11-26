import { proofOfAidAbi } from './generated/contract.ts'
import type { StoredEvent } from './indexer.ts'
import { decodeEventLog, type AbiEvent, type Address, type Hex } from 'viem'

/** A log as eth_getLogs returns it. */
export type RawLog = {
  blockNumber: bigint
  logIndex: number
  transactionHash: Hex
  data: Hex
  topics: readonly Hex[]
}

export const EVENTS = proofOfAidAbi.filter((item): item is AbiEvent & (typeof proofOfAidAbi)[number] => item.type === 'event')
const INPUT_TYPES = new Map<string, Map<string, string>>(EVENTS.map((event) => [event.name, new Map(event.inputs.map((input) => [input.name!, input.type]))]))

/** uint256 amounts become decimal strings; smaller integers become numbers; addresses and hashes lowercase. */
function jsonValue(type: string, value: unknown): string | number | boolean {
  if (typeof value === 'bigint') return type === 'uint256' ? value.toString() : Number(value)
  if (typeof value === 'number') return type === 'uint256' ? String(value) : value
  if (typeof value === 'string') return value.toLowerCase()
  if (typeof value === 'boolean') return value
  throw new TypeError(`unsupported event value of type ${type}`)
}

/** Decodes a log of the ProofOfAid contract into the stored shape. Returns null for events outside the ABI. */
export function decodeLog(log: RawLog, txFrom: Address, blockTimeSec: number): StoredEvent | null {
  let decoded: { eventName: string; args: Record<string, unknown> }
  try {
    decoded = decodeEventLog({ abi: EVENTS, data: log.data, topics: log.topics as [Hex, ...Hex[]] }) as never
  } catch {
    return null
  }
  const types = INPUT_TYPES.get(decoded.eventName)!
  const args: StoredEvent['args'] = {}
  for (const [name, value] of Object.entries(decoded.args)) args[name] = jsonValue(types.get(name) ?? 'bytes32', value)
  return {
    blockNumber: Number(log.blockNumber),
    logIndex: log.logIndex,
    txHash: log.transactionHash.toLowerCase() as Hex,
    txFrom: txFrom.toLowerCase() as Address,
    blockTimeSec,
    event: decoded.eventName,
    args,
  }
}
