import { packageName } from '@poa/protocol'
import { router } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import type { Hex } from 'viem'
import { describeError } from '../core/api-client.ts'
import { joinByQr } from '../core/flows.ts'
import { currentLocation, startLocation, stopLocation } from '../platform/location.ts'
import { api, getDeviceKey, mock } from '../state/services.ts'
import { usePoll } from '../ui/hooks.ts'
import { rememberPackage, setState } from '../state/store.ts'
import { Button, Card, ErrorNotice, Heading, Notice, Screen, T } from '../ui/kit.tsx'
import { QrScanner } from '../ui/qr.tsx'

export default function ReceiveScreen() {
  const [error, setError] = useState<string | null>(null)
  const [joining, setJoining] = useState(false)
  const busy = useRef(false)

  useEffect(() => {
    void startLocation()
    return () => stopLocation()
  }, [])

  async function join(text: string) {
    if (busy.current) return
    busy.current = true
    setJoining(true)
    setError(null)
    try {
      const key = await getDeviceKey()
      const { session } = await joinByQr(api, key, text, currentLocation(), Date.now())
      rememberPackage(session.packageId)
      setState((s) => ({ sessions: { ...s.sessions, [session.sessionId]: session } }))
      router.replace(`/session/${session.sessionId}`)
    } catch (e) {
      setError(describeError(e))
    } finally {
      busy.current = false
      setJoining(false)
    }
  }

  const offers = usePoll(async () => (mock === null ? [] : mock.incomingHandovers()), 5_000)

  return (
    <Screen>
      <Heading>Scan the sender</Heading>
      <T muted>
        The sender opens the handover and shows a QR code. Scan it: this phone joins the session and proves that it saw the sender's screen in the last 15
        seconds.
      </T>
      <Card>
        <QrScanner onScan={(text) => void join(text)} />
        {joining ? <Notice tone="info">Joining the session…</Notice> : null}
        <ErrorNotice error={error} />
      </Card>
      {mock !== null ? (
        <Card title="Simulated senders (mock)">
          {(offers.data ?? []).length === 0 ? (
            <T small muted>
              No simulated custodian has a package for you. Win an auction first.
            </T>
          ) : null}
          {(offers.data ?? []).map((offer) => (
            <Button
              key={offer.packageId}
              kind="mock"
              label={`${offer.from} shows the code of ${packageName(offer.packageId as Hex)}`}
              onPress={() => {
                mock?.startIncomingHandover(offer.packageId).then(join, (e: unknown) => setError(describeError(e)))
              }}
              busy={joining}
            />
          ))}
        </Card>
      ) : null}
    </Screen>
  )
}
