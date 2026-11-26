import { IndexerStatus, ListPackagesResponse, Overview, PackageDetail, type PackageStatus } from '@poa/protocol'
import type { Address, Hex } from 'viem'
import type { z } from 'zod'
import { config } from './config'

/** exclude: package ids to leave out, for example the withdrawn ones. */
export type Filter = { ngo?: Address; state?: PackageStatus; from?: number; to?: number; exclude?: readonly Hex[] }

async function get<T extends z.ZodType>(path: string, schema: T): Promise<z.infer<T>> {
  const response = await fetch(`${config.indexerUrl}${path}`)
  if (!response.ok) throw new Error(`The indexer answered ${response.status} for ${path}.`)
  return schema.parse(await response.json())
}

const query = (filter: Filter) => {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filter)) {
    if (Array.isArray(value)) {
      if (value.length > 0) params.set(key, value.join(','))
    } else if (value !== undefined) params.set(key, String(value))
  }
  const text = params.toString()
  return text ? `?${text}` : ''
}

export const indexer = {
  status: () => get('/status', IndexerStatus),
  overview: (filter: Filter) => get(`/overview${query(filter)}`, Overview),
  packages: (filter: Filter) => get(`/packages${query(filter)}`, ListPackagesResponse).then((r) => r.packages),
  package: (packageId: Hex) => get(`/packages/${packageId}`, PackageDetail),
}
