// Errors in words for the person holding the phone. describeError (api-client.ts) keeps the technical text:
// it stays available under "Details".

export type ExplainedError = { title: string; body: string | null; detail: string | null }

const API_TITLES: Record<string, string> = {
  VALIDATION_FAILED: 'The server refused the request',
  UNAUTHORIZED: 'Your sign-in expired',
  FORBIDDEN: 'Not allowed',
  NOT_FOUND: 'Not found',
  INVALID_STATE: 'Not possible now',
  EXPIRED: 'Expired',
  PROXIMITY_INSUFFICIENT: 'The phones are not close enough',
  EVIDENCE_MISSING: 'Evidence is missing',
  HASH_MISMATCH: 'The data does not match',
  SIGNATURE_INVALID: 'The signature was refused',
  CHAIN_REVERTED: 'The contract refused it',
}

export function explainError(message: string): ExplainedError {
  if (message.startsWith('Network error:')) {
    return {
      title: 'No connection to the server',
      body: 'Check that this phone is on the PhoneHotspot network and that the API runs on the laptop. Then pull down to refresh.',
      detail: message,
    }
  }
  if (message.startsWith('Contract drift')) {
    return { title: 'The app and the server do not match', body: 'Install the latest app, or update the API.', detail: message }
  }
  const api = /^([A-Z_]+) \((\d{3})\) · (.*)$/s.exec(message)
  if (api !== null) {
    const [, code, status, text] = api as unknown as [string, string, string, string]
    const detail = `${code} (${status})`
    if (code === 'CHAIN_UNAVAILABLE') return { title: 'The blockchain node is busy', body: 'Try again in a few seconds.', detail: `${detail} · ${text}` }
    if (code === 'SERVER') return { title: 'The server failed', body: 'Try again in a few seconds. If it keeps failing, restart the API.', detail }
    if (code === 'UNAUTHORIZED') return { title: API_TITLES.UNAUTHORIZED!, body: 'Sign in again.', detail: `${detail} · ${text}` }
    return { title: API_TITLES[code] ?? 'The server refused the request', body: text, detail }
  }
  if (message.startsWith('App error:')) return { title: 'App error', body: message.slice('App error:'.length).trim(), detail: null }
  if (/MetaMask/.test(message)) return { title: 'MetaMask', body: message, detail: null }
  return { title: 'Something went wrong', body: message, detail: null }
}
