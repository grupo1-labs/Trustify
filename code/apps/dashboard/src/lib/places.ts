// Places of the demo, around Málaga. Public buildings with their street address, so that any carrier can find them.
// A household stays a neighbourhood: the public terms carry no personal data. The winner gets the exact door
// after the award (designed only). SIMULATED: the NGO has no real agreement with these places.

export type Place = { id: string; name: string; address: string; kind: 'warehouse' | 'hub' | 'health' | 'social' | 'household' }

export const PLACES: Place[] = [
  { id: 'warehouse', name: 'NonGovOrg warehouse', address: 'Calle Alfred Nobel, Polígono Guadalhorce, 29004 Málaga', kind: 'warehouse' },
  { id: 'mercamalaga', name: 'Mercamálaga', address: 'Avenida José Ortega y Gasset 553, 29196 Málaga', kind: 'hub' },
  { id: 'antequera-hub', name: 'Puerto Seco de Antequera', address: 'Centro Logístico de Andalucía, 29200 Antequera', kind: 'hub' },
  { id: 'antequera-hospital', name: 'Hospital de Antequera', address: 'Avenida Poeta Muñoz Rojas, 29200 Antequera', kind: 'health' },
  { id: 'ronda-hospital', name: 'Hospital de la Serranía', address: 'Carretera de El Burgo km 1, 29400 Ronda', kind: 'health' },
  { id: 'ronda-town-hall', name: 'Ayuntamiento de Ronda', address: 'Plaza Duquesa de Parcent 3, 29400 Ronda', kind: 'social' },
  { id: 'velez-hospital', name: 'Hospital de la Axarquía', address: 'Calle El Tomillar, 29700 Vélez-Málaga', kind: 'health' },
  { id: 'malaga-merced', name: 'Plaza de la Merced', address: 'Plaza de la Merced, 29012 Málaga', kind: 'social' },
  { id: 'household-velez', name: 'Household in Vélez-Málaga', address: 'Vélez-Málaga centre, 29700 · exact door to the winner after the award', kind: 'household' },
  { id: 'household-ronda', name: 'Household in Ronda', address: 'Barrio de San Francisco, 29400 Ronda · exact door to the winner after the award', kind: 'household' },
]

/** The text of a place in the job terms: "Name · address". Terms are free text on-chain (hashed), max 200 chars. */
export const placeText = (place: Place) => `${place.name} · ${place.address}`

/** Splits a terms place into a name and an address. Older terms have only a name. */
export function parsePlace(text: string): { name: string; address: string | null } {
  const index = text.indexOf(' · ')
  if (index < 0) return { name: text, address: null }
  return { name: text.slice(0, index), address: text.slice(index + 3) }
}

/** A map search for the address part. Households have no exact address, so no link. */
export function mapUrl(text: string): string | null {
  const { name, address } = parsePlace(text)
  if (!address || address.includes('exact door')) return null
  return `https://www.openstreetmap.org/search?query=${encodeURIComponent(`${name}, ${address}`)}`
}
