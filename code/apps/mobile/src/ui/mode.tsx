import { View } from 'react-native'
import { config } from '../platform/env.ts'
import { Badge, Notice, T } from './kit.tsx'

/** Header badge: a simulated component is never shown as real. */
export function ModeBadge() {
  if (!config.mockApi) return null
  return (
    <View style={{ marginRight: 12 }}>
      <Badge tone="mock" label={`${config.mockServer ? 'MOCK SERVER' : 'MOCK'}${config.mockWallet ? ' · test key' : ''}`} />
    </View>
  )
}

export function MockNotice() {
  if (!config.mockApi) return null
  const wallet = config.mockWallet ? ' A public test key signs instead of MetaMask.' : ' MetaMask signs; bids go to the simulated contract.'
  return (
    <Notice tone="mock" title={config.mockServer ? 'Mock server mode' : 'Mock mode'}>
      <T small>
        {config.mockServer
          ? `The API, the notary and the contract are simulated by the mock server on the laptop. The other phone is real.${wallet}`
          : `The API, the notary, the contract and the other phone are simulated from the protocol fixtures.${wallet}`}{' '}
        Nothing reaches a real chain.
      </T>
    </Notice>
  )
}
