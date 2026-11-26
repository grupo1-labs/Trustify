import { fallback, http, type HttpTransportConfig, type Transport } from 'viem'

/**
 * The chain RPC of the API and the indexer. With `fallbackUrl`, a request that the primary node refuses or
 * drops (HTTP 429, 5xx, timeout) goes to the fallback node. A revert is an answer: it never goes to the fallback.
 */
export function rpcTransport(url: string, fallbackUrl?: string, options: Pick<HttpTransportConfig, 'retryCount'> = {}): Transport {
  if (!fallbackUrl) return http(url, options)
  return fallback([http(url, options), http(fallbackUrl, options)], options)
}
