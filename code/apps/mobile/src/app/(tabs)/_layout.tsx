import { MaterialIcons } from '@expo/vector-icons'
import { Redirect, Tabs } from 'expo-router'
import type { ComponentProps } from 'react'
import type { ColorValue } from 'react-native'
import { useAuctionPoller, useMyAuctions } from '../../state/auctions.ts'
import { useAppState } from '../../state/store.ts'
import { colors } from '../../ui/kit.tsx'
import { ModeBadge } from '../../ui/mode.tsx'

type IconName = ComponentProps<typeof MaterialIcons>['name']
const icon =
  (name: IconName) =>
  ({ color, size }: { color: ColorValue; size: number }) => <MaterialIcons name={name} color={color} size={size} />

export default function TabsLayout() {
  const auth = useAppState((s) => s.auth)
  const hydrated = useAppState((s) => s.hydrated)
  // Outbid and not-won auctions the bidder has not seen yet: a count on the Payouts tab.
  useAuctionPoller(hydrated && auth !== null)
  const { unseen } = useMyAuctions()
  if (hydrated && auth === null) return <Redirect href="/sign-in" />
  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.muted,
        headerStyle: { backgroundColor: colors.card },
        headerTitleStyle: { fontWeight: '700' },
        headerRight: () => <ModeBadge />,
      }}
    >
      <Tabs.Screen name="auctions" options={{ title: 'Auctions', tabBarIcon: icon('gavel') }} />
      <Tabs.Screen name="custody" options={{ title: 'My custody', tabBarIcon: icon('inventory') }} />
      <Tabs.Screen
        name="payouts"
        options={{ title: 'Payouts', tabBarIcon: icon('payments'), tabBarBadge: unseen.length > 0 ? unseen.length : undefined }}
      />
      <Tabs.Screen name="account" options={{ title: 'Account', tabBarIcon: icon('person') }} />
    </Tabs>
  )
}
