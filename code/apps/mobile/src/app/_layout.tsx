import { Stack, router, useSegments } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import { hydrate, useAppState } from '../state/store.ts'
import { colors } from '../ui/kit.tsx'
import { ModeBadge } from '../ui/mode.tsx'

export default function RootLayout() {
  const hydrated = useAppState((s) => s.hydrated)
  const signedIn = useAppState((s) => s.auth !== null)
  const segments = useSegments()
  useEffect(() => {
    void hydrate()
  }, [])
  // Without a sign-in (expired token, restarted mock), every screen except sign-in leads back to it.
  const first = segments[0] as string | undefined
  useEffect(() => {
    if (hydrated && !signedIn && first !== undefined && first !== 'sign-in') router.replace('/sign-in')
  }, [hydrated, signedIn, first])
  return (
    <>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.card },
          headerTintColor: colors.text,
          headerTitleStyle: { fontWeight: '700' },
          contentStyle: { backgroundColor: colors.bg },
          headerRight: () => <ModeBadge />,
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="sign-in" options={{ title: 'Trustify' }} />
        <Stack.Screen name="device" options={{ title: 'This device' }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="auction/[jobId]" options={{ title: 'Auction' }} />
        <Stack.Screen name="package/[packageId]" options={{ title: 'Package history' }} />
        <Stack.Screen name="handover/[packageId]" options={{ title: 'Hand over' }} />
        <Stack.Screen name="receive" options={{ title: 'Receive a package' }} />
        <Stack.Screen name="session/[sessionId]" options={{ title: 'Transfer session' }} />
      </Stack>
    </>
  )
}
