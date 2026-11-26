// Errors from MetaMask Connect, in words for the user. MetaMask Connect waits 60 seconds for each
// wallet answer (a fixed default of connect-multichain 2.1); a later confirmation in MetaMask is lost.

export const WALLET_ANSWER_TIMEOUT_S = 60

type ErrorLike = { message?: unknown; details?: unknown; shortMessage?: unknown; code?: unknown; cause?: unknown }

function chain(error: unknown): ErrorLike[] {
  const list: ErrorLike[] = []
  let current: unknown = error
  while (typeof current === 'object' && current !== null && list.length < 8) {
    list.push(current as ErrorLike)
    current = (current as ErrorLike).cause
  }
  return list
}

/** A sentence for a wallet error, or null when the error does not come from the wallet. */
export function describeWalletError(error: unknown): string | null {
  const links = chain(error)
  const text = links.map((e) => [e.message, e.details, e.shortMessage].filter((v) => typeof v === 'string').join(' ')).join(' ')
  const codes = links.map((e) => e.code)
  if (codes.includes(4001) || /user (rejected|denied)/i.test(text)) return 'You rejected the request in MetaMask.'
  if (/transport request timed out/i.test(text)) {
    return `MetaMask did not answer within ${WALLET_ANSWER_TIMEOUT_S} seconds. Try again, and confirm in MetaMask right away.`
  }
  if (/existing connection is pending/i.test(text)) return 'A connection request is already open in MetaMask. Approve or reject it there, then try again.'
  return null
}
