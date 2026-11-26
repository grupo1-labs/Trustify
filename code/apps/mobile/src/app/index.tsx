import { Redirect } from 'expo-router'
import { useAppState } from '../state/store.ts'
import { Loading, Screen } from '../ui/kit.tsx'

export default function Index() {
  const hydrated = useAppState((s) => s.hydrated)
  const auth = useAppState((s) => s.auth)
  const device = useAppState((s) => s.device)
  if (!hydrated) {
    return (
      <Screen>
        <Loading label="Loading" />
      </Screen>
    )
  }
  if (auth === null) return <Redirect href="/sign-in" />
  if (device === null || device.participant !== auth.address) return <Redirect href="/device" />
  return <Redirect href="/auctions" />
}
